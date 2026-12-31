"use server";

// ============================================================
// Leaderboard Server Actions
// ============================================================
// Three boards, three different access models. Read this before changing which
// client any of them uses (TENANCY_AUDIT_2026-07-21.md #6, PR2):
//
//   SESSION  — public, no auth. /leaderboard/[sessionId] is the documented
//     share-link contract (same class as /tv and /wrapped): it needs one
//     already-known session UUID and works logged out. Reads run on the SERVICE
//     client because migration 20260722010001 revoked anon/authenticated from
//     get_session_leaderboard_public — the revoke closes the *unscoped* PostgREST
//     dump (any caller could enumerate), not this deliberate per-session surface.
//
//   ANNUAL — the year-scoped board reads the service-only
//     get_year_leaderboard() function after the SAME explicit authorization:
//     a caller must be logged in, and only ever sees clubs they are an active
//     member of. A logged-out caller gets an empty result with
//     emptyReason:"unauthenticated", deliberately.
//
//   MONTHLY  — untouched, on the CALLER's client. get_monthly_leaderboard and
//     get_leaderboard_months are invoker-rights over the base tables, so RLS
//     already scopes them correctly (anon gets [] at every join). Moving them to
//     the service role would delete working RLS and replace it with hand-written
//     checks.
//
// getSessionLeaderboard(sessionId)
//   Fetches get_session_leaderboard_public, merges win streaks,
//   assigns ranks with tie-breaker chain, returns enriched rows.
//   Anti-ghost: players with < MIN_SESSION_GP are excluded.
//
// getYearLeaderboard(year, clubSlug?)
//   Reads the exact integer totals for one Manila calendar year, ranks them
//   with the annual score rule, and attaches the caller-visible VIP fields.
//   There is no minimum-games threshold.
// ============================================================

import { createServerSupabaseClient } from "@/utils/supabase/server";
import { createServiceClient } from "@/utils/supabase/service";
import { isValidUUID } from "@/lib/validate";
import { formatMonthLabel, getCurrentManilaYear } from "@/lib/month";
import { getClubBySlug, getMyActiveClubIds } from "@/lib/clubs";
import { rankAnnualLeaderboard } from "@/lib/annual-leaderboard";
import type {
  SessionLeaderboardEntry,
  AnnualLeaderboardEntry,
  AnnualLeaderboardRow,
  MonthlyLeaderboardEntry,
  LeaderboardMonth,
  PlayerStreak,
  LeaderboardRow,
  GetSessionLeaderboardResult,
  GetYearLeaderboardResult,
  GetLeaderboardYearsResult,
  GetMonthlyLeaderboardResult,
  GetLeaderboardMonthsResult,
  GetPlayerStatsResult,
} from "@/types/leaderboard";

// ── Constants ─────────────────────────────────────────────────
const MIN_SESSION_GP = 1; // minimum games to appear on session board
const MIN_MONTH_GP = 8; // minimum games to appear on monthly board (one+ session's worth)
const SESSION_CONFIDENCE_K = 3; // confidence smoothing constant for session ranking
const MONTH_CONFIDENCE_K = 6; // confidence smoothing constant for monthly ranking
const MIN_ANNUAL_YEAR = 2000;

// ── Confidence-Weighted Score ─────────────────────────────────
// Adjusts raw win% to reward playing more games.
// Formula: win% × GP / (GP + k)
//   - A player with 100% win rate across 3 GP (k=3) scores 50.0
//   - A player with  80% win rate across 10 GP (k=3) scores 61.5
// This prevents a player who played the minimum games and won all of
// them from outranking a veteran with a strong long-term record.
function computeConfidenceScore(win_pct: number, games_played: number, k: number): number {
  return (win_pct * games_played) / (games_played + k);
}

// ── Tie-Breaker Sort ─────────────────────────────────────────
// Primary: confidence-weighted win rate DESC
// Then:    raw win% DESC → point diff DESC → points for DESC → name ASC
function sortLeaderboard<
  T extends {
    win_pct: number;
    games_played: number;
    point_diff: number;
    points_for: number;
    display_name: string;
  },
>(rows: T[], confidenceK: number): T[] {
  return [...rows].sort((a, b) => {
    const scoreA = computeConfidenceScore(a.win_pct, a.games_played, confidenceK);
    const scoreB = computeConfidenceScore(b.win_pct, b.games_played, confidenceK);
    if (Math.abs(scoreB - scoreA) > 0.001) return scoreB - scoreA;
    if (b.win_pct !== a.win_pct) return b.win_pct - a.win_pct;
    if (b.point_diff !== a.point_diff) return b.point_diff - a.point_diff;
    if (b.points_for !== a.points_for) return b.points_for - a.points_for;
    return a.display_name.localeCompare(b.display_name);
  });
}

// ── Rank Assignment ───────────────────────────────────────────
// Assigns 1-based ranks using standard (competition) ranking:
// two players tied at position 1 both receive rank 1, and the
// next distinct player receives rank 3 — not rank 2 (dense).
function assignRanks<
  T extends { win_pct: number; games_played: number; point_diff: number; points_for: number },
>(sorted: T[], confidenceK: number): (T & { rank: number })[] {
  let currentRank = 1;
  return sorted.map((row, i) => {
    if (i > 0) {
      const prev = sorted[i - 1];
      const scoreRow = computeConfidenceScore(row.win_pct, row.games_played, confidenceK);
      const scorePrev = computeConfidenceScore(prev.win_pct, prev.games_played, confidenceK);
      const tied =
        Math.abs(scoreRow - scorePrev) <= 0.001 &&
        row.win_pct === prev.win_pct &&
        row.point_diff === prev.point_diff &&
        row.points_for === prev.points_for;
      if (!tied) currentRank = i + 1;
    }
    return { ...row, rank: currentRank };
  });
}

// ── Streak Map Builder ────────────────────────────────────────
function buildStreakMap(streaks: PlayerStreak[]): Map<string, number> {
  return new Map(streaks.map((s) => [s.player_id, s.win_streak]));
}

// ── VIP Map Builder ───────────────────────────────────────────
// Fetches vip_tag + vip_theme from profiles for a list of player IDs.
// Returns a Map<player_id, { vip_tag, vip_theme }>.
//
// Deliberately stays on the CALLER's client even though its only caller now
// reads the board itself with the service client. Escalating would ADD data for
// logged-out callers — the exact opposite of PR2's goal — and a caller-client
// read narrows automatically as profiles_select narrows, while a service-role
// read would silently keep bypassing it. CLAUDE.md restricts the service role
// to bypassing RLS, and RLS is exactly what this read is supposed to obey.
//
// `pin` never reaches a response here regardless of the row policy: the COLUMN
// grants (20260701000010) only expose id / vip_tag / vip_theme and friends to
// `authenticated`, and this select names its three columns explicitly.
//
// The row policy has now narrowed: `20260723200000` replaced `USING (true)`
// with shared-club-or-shared-session visibility (§11.8). This is the ONE
// leaderboard read still bound by that policy, and every annual board entry
// comes from a completed match in the caller's club scope, so arm 3 (target
// played a match in a session the caller can reach) covers every id. A VIP tag
// that does resolve to null here degrades to a plain name, never to a blank.
//
// The annual board has no minimum-games filter, so it can ask for all 327
// players at once. Batch the .in() calls to keep authenticated GET URLs bounded.
const VIP_BATCH_SIZE = 100;

async function buildVipMap(
  supabase: Awaited<
    ReturnType<typeof import("@/utils/supabase/server").createServerSupabaseClient>
  >,
  playerIds: string[]
): Promise<Map<string, { vip_tag: string | null; vip_theme: string | null }>> {
  if (playerIds.length === 0) return new Map();
  const batches: string[][] = [];
  for (let i = 0; i < playerIds.length; i += VIP_BATCH_SIZE) {
    batches.push(playerIds.slice(i, i + VIP_BATCH_SIZE));
  }
  const results = await Promise.all(
    batches.map((ids) => supabase.from("profiles").select("id, vip_tag, vip_theme").in("id", ids))
  );
  return new Map(
    results
      .flatMap(({ data }) => data ?? [])
      .map((p) => [p.id, { vip_tag: p.vip_tag ?? null, vip_theme: p.vip_theme ?? null }])
  );
}

// ============================================================
// getSessionLeaderboard
// ============================================================
export async function getSessionLeaderboard(
  sessionId: string
): Promise<GetSessionLeaderboardResult> {
  if (!isValidUUID(sessionId)) return { success: false, error: "Invalid session ID." };
  try {
    // Service client, deliberately: 20260722010001 revoked anon/authenticated
    // EXECUTE on both RPCs below to close the unscoped PostgREST dump. This
    // action stays a fully public surface — it is what /leaderboard/[sessionId]
    // renders, and it must keep working logged out — but it is now reachable
    // only with a session UUID the caller already has, instead of by
    // enumerating with the bundled anon key. Nothing else about the action
    // changed.
    const db = createServiceClient();

    // Fetch session stats and streaks in parallel
    const [statsResult, streaksResult] = await Promise.all([
      db
        .rpc("get_session_leaderboard_public", { p_session_id: sessionId })
        .gte("games_played", MIN_SESSION_GP),
      db.rpc("get_player_streaks", { p_session_id: sessionId }),
    ]);

    if (statsResult.error) {
      console.error("[getSessionLeaderboard] stats error:", statsResult.error);
      return { success: false, error: statsResult.error.message };
    }

    // Streak failure is non-fatal — degrade gracefully with empty streak map
    if (streaksResult.error) {
      console.warn(
        "[getSessionLeaderboard] streaks unavailable (non-fatal):",
        streaksResult.error.message
      );
    }

    const rawStats = (statsResult.data ?? []) as SessionLeaderboardEntry[];
    const streakMap = buildStreakMap(
      streaksResult.error ? [] : ((streaksResult.data ?? []) as PlayerStreak[])
    );

    // Sort, assign ranks, merge streaks
    const sorted = sortLeaderboard(rawStats, SESSION_CONFIDENCE_K);
    const ranked = assignRanks(sorted, SESSION_CONFIDENCE_K);

    // VIP fields are folded into get_session_leaderboard_public (2026-07 DB
    // audit) — no separate buildVipMap round trip per board fetch.
    const rows: LeaderboardRow[] = ranked.map((entry) => ({
      player_id: entry.player_id,
      display_name: entry.display_name,
      games_played: entry.games_played,
      wins: entry.wins,
      losses: entry.losses,
      points_for: entry.points_for,
      points_against: entry.points_against,
      point_diff: entry.point_diff,
      win_pct: entry.win_pct,
      rank: entry.rank,
      win_streak: streakMap.get(entry.player_id) ?? 0,
      rank_movement: null, // session tab never shows rank movement
      vip_tag: entry.vip_tag ?? null,
      vip_theme: entry.vip_theme ?? null,
    }));

    return { success: true, rows };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    console.error("[getSessionLeaderboard] unexpected error:", message);
    return { success: false, error: message };
  }
}

// ============================================================
// Annual leaderboard — shared authorization
// ============================================================
// Both annual reads run on the service client after the same fail-closed
// authorization. A caller sees only their active clubs, or one club they
// actively belong to; no nullable "all clubs" path reaches the RPC.

type AnnualClubScope =
  | {
      ok: true;
      supabase: Awaited<ReturnType<typeof createServerSupabaseClient>>;
      clubIds: string[];
    }
  | { ok: false; reason: "unauthenticated" | "no_clubs" | "unauthorized_club" };

async function resolveAnnualClubScope(clubSlug?: string | null): Promise<AnnualClubScope> {
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, reason: "unauthenticated" };

  const myClubIds = await getMyActiveClubIds(user.id);
  if (myClubIds.length === 0) return { ok: false, reason: "no_clubs" };

  if (clubSlug) {
    const club = await getClubBySlug(clubSlug);
    if (!club || !myClubIds.includes(club.id)) {
      return { ok: false, reason: "unauthorized_club" };
    }
    return { ok: true, supabase, clubIds: [club.id] };
  }

  return { ok: true, supabase, clubIds: myClubIds };
}

// ============================================================
// getYearLeaderboard
// ============================================================
export async function getYearLeaderboard(
  year: number,
  clubSlug?: string | null
): Promise<GetYearLeaderboardResult> {
  if (!Number.isInteger(year) || year < MIN_ANNUAL_YEAR || year > getCurrentManilaYear()) {
    return { success: false, error: "Invalid leaderboard year." };
  }

  try {
    const scope = await resolveAnnualClubScope(clubSlug);
    if (!scope.ok) return { success: true, rows: [], emptyReason: scope.reason };

    const db = createServiceClient();
    const { data, error } = await db.rpc("get_year_leaderboard", {
      p_year: year,
      p_club_ids: scope.clubIds,
    });

    if (error) {
      console.error("[getYearLeaderboard] error:", error);
      return { success: false, error: error.message };
    }

    const entries = (data ?? []) as AnnualLeaderboardEntry[];
    if (entries.length === 0) return { success: true, rows: [], emptyReason: "no_data" };

    const ranked = rankAnnualLeaderboard(entries);
    const vipMap = await buildVipMap(
      scope.supabase,
      ranked.map((entry) => entry.player_id)
    );

    const rows: AnnualLeaderboardRow[] = ranked.map((entry) => ({
      ...entry,
      vip_tag: vipMap.get(entry.player_id)?.vip_tag ?? null,
      vip_theme: vipMap.get(entry.player_id)?.vip_theme ?? null,
    }));

    return { success: true, rows, emptyReason: null };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    console.error("[getYearLeaderboard] unexpected error:", message);
    return { success: false, error: message };
  }
}

// ============================================================
// getLeaderboardYears
// ============================================================
export async function getLeaderboardYears(
  clubSlug?: string | null
): Promise<GetLeaderboardYearsResult> {
  try {
    const scope = await resolveAnnualClubScope(clubSlug);
    if (!scope.ok) return { success: true, years: [] };

    const db = createServiceClient();
    const { data, error } = await db.rpc("get_leaderboard_years", {
      p_club_ids: scope.clubIds,
    });
    if (error) {
      console.error("[getLeaderboardYears] error:", error);
      return { success: false, error: error.message };
    }

    return {
      success: true,
      years: ((data ?? []) as { year: number }[]).map((row) => row.year),
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    console.error("[getLeaderboardYears] unexpected error:", message);
    return { success: false, error: message };
  }
}

// ============================================================
// getMonthlyLeaderboard
// ============================================================
// Live aggregation of one Manila-month slice (via get_monthly_leaderboard RPC),
// reusing the shared confidence-sort + rank + VIP helpers. No streak (O-2:
// the streak RPC isn't month-scoped) and no rank movement (monthly omits Δ).
// Anti-ghost: players with < MIN_MONTH_GP are excluded.
// ============================================================
export async function getMonthlyLeaderboard(
  year: number,
  month: number,
  clubSlug?: string | null
): Promise<GetMonthlyLeaderboardResult> {
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
    return { success: false, error: "Invalid year or month." };
  }
  try {
    const supabase = await createServerSupabaseClient();
    const clubId = clubSlug ? ((await getClubBySlug(clubSlug))?.id ?? null) : null;

    const { data, error } = await supabase.rpc("get_monthly_leaderboard", {
      p_year: year,
      p_month: month,
      p_club_id: clubId,
    });

    if (error) {
      console.error("[getMonthlyLeaderboard] error:", error);
      return { success: false, error: error.message };
    }

    const rawStats = ((data ?? []) as MonthlyLeaderboardEntry[]).filter(
      (r) => r.games_played >= MIN_MONTH_GP
    );

    const sorted = sortLeaderboard(rawStats, MONTH_CONFIDENCE_K);
    const ranked = assignRanks(sorted, MONTH_CONFIDENCE_K);

    // VIP fields folded into get_monthly_leaderboard (2026-07 DB audit).
    const rows: LeaderboardRow[] = ranked.map((entry) => ({
      player_id: entry.player_id,
      display_name: entry.display_name,
      games_played: entry.games_played,
      wins: entry.wins,
      losses: entry.losses,
      points_for: entry.points_for,
      points_against: entry.points_against,
      point_diff: entry.point_diff,
      win_pct: entry.win_pct,
      rank: entry.rank,
      win_streak: 0, // O-2: monthly omits win-streak
      rank_movement: null, // monthly omits Δ
      vip_tag: entry.vip_tag ?? null,
      vip_theme: entry.vip_theme ?? null,
    }));

    return { success: true, rows };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    console.error("[getMonthlyLeaderboard] unexpected error:", message);
    return { success: false, error: message };
  }
}

// ============================================================
// getLeaderboardMonths
// ============================================================
// Months selectable in the monthly picker: distinct Manila-months with
// completed matches, plus the current month (always present), newest first.
// ============================================================
export async function getLeaderboardMonths(
  clubSlug?: string | null
): Promise<GetLeaderboardMonthsResult> {
  try {
    const supabase = await createServerSupabaseClient();
    const clubId = clubSlug ? ((await getClubBySlug(clubSlug))?.id ?? null) : null;
    const { data, error } = await supabase.rpc("get_leaderboard_months", { p_club_id: clubId });
    if (error) {
      console.error("[getLeaderboardMonths] error:", error);
      return { success: false, error: error.message };
    }
    const months: LeaderboardMonth[] = ((data ?? []) as { year: number; month: number }[]).map(
      (m) => ({ year: m.year, month: m.month, label: formatMonthLabel(m.year, m.month) })
    );
    return { success: true, months };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    console.error("[getLeaderboardMonths] unexpected error:", message);
    return { success: false, error: message };
  }
}

// ============================================================
// getPlayerMonthlyStats
// ============================================================
// A single player's monthly stats (incl. below-threshold) for the hero card.
// Reuses the monthly RPC and finds the player; the month slice is small so this
// is cheap.
// ============================================================
export async function getPlayerMonthlyStats(
  playerId: string,
  year: number,
  month: number,
  clubSlug?: string | null
): Promise<GetPlayerStatsResult> {
  if (!isValidUUID(playerId)) return { success: false, error: "Invalid player ID." };
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
    return { success: false, error: "Invalid year or month." };
  }
  try {
    const supabase = await createServerSupabaseClient();
    const clubId = clubSlug ? ((await getClubBySlug(clubSlug))?.id ?? null) : null;
    const { data, error } = await supabase.rpc("get_monthly_leaderboard", {
      p_year: year,
      p_month: month,
      p_club_id: clubId,
    });
    if (error) {
      console.error("[getPlayerMonthlyStats] error:", error);
      return { success: false, error: error.message };
    }
    const entry = ((data ?? []) as MonthlyLeaderboardEntry[]).find((r) => r.player_id === playerId);
    if (!entry) return { success: true, row: null }; // zero games this month

    const row: LeaderboardRow = {
      ...entry,
      rank: 0, // not on ranked board
      win_streak: 0, // not shown in below-threshold state
      rank_movement: null,
      vip_tag: null,
      vip_theme: null,
    };
    return { success: true, row };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    console.error("[getPlayerMonthlyStats] unexpected error:", message);
    return { success: false, error: message };
  }
}

// ============================================================
// getPlayerStats
// ============================================================
// Fetches one player's raw stats for a session, including a game count below
// the session board's threshold. Used by LeaderboardHeroCard for its session
// below-threshold and zero-games states. The annual board needs no such lookup:
// every player with at least one game is already in its full row set.
// ============================================================
export async function getPlayerStats(
  playerId: string,
  sessionId: string
): Promise<GetPlayerStatsResult> {
  if (!isValidUUID(playerId)) return { success: false, error: "Invalid player ID." };
  if (!isValidUUID(sessionId)) return { success: false, error: "Invalid session ID." };

  try {
    // 20260722010001 revoked anon/authenticated EXECUTE on this RPC. The
    // session id is the public share-link capability, so the service client is
    // the intentional caller here.
    const db = createServiceClient();
    const { data, error } = await db
      .rpc("get_session_leaderboard_public", { p_session_id: sessionId })
      .eq("player_id", playerId)
      .maybeSingle();

    if (error) {
      console.error("[getPlayerStats] session error:", error);
      return { success: false, error: error.message };
    }

    if (!data) return { success: true, row: null }; // zero games this session

    const entry = data as SessionLeaderboardEntry;
    const row: LeaderboardRow = {
      player_id: entry.player_id,
      display_name: entry.display_name,
      games_played: entry.games_played,
      wins: entry.wins,
      losses: entry.losses,
      points_for: entry.points_for,
      points_against: entry.points_against,
      point_diff: entry.point_diff,
      win_pct: entry.win_pct,
      rank: 0, // not on ranked board
      win_streak: 0, // not shown in below-threshold state
      rank_movement: null,
      vip_tag: null,
      vip_theme: null,
    };

    return { success: true, row };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    console.error("[getPlayerStats] unexpected error:", message);
    return { success: false, error: message };
  }
}
