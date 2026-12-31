import "server-only";

// ============================================================
// Year Wrapped — data mapping and reads
// ============================================================
// Gate/replay self reads always go through authenticated RPCs so RLS/definer
// authorization remains the server's contract. Launch writes are service-role
// RPCs called only by the authenticated launch server action, which passes the
// resolved user id. Public share reads use the Session-Wrapped-style
// service-role path and validate publication.
// ============================================================

import { getClubBySlug, getRequestUser, isClubMember } from "@/lib/clubs";
import { clubBase, clubYearWrappedPublic } from "@/lib/club-paths";
import type { YearWrappedStats as YearWrappedStatsRow } from "@/types/database";
import type { Club } from "@/types/database";
import type {
  YearWrappedData,
  YearWrappedHonor,
  YearWrappedHonorSlug,
} from "@/lib/year-wrapped-types";
import type { YearWrappedMonth, YearWrappedPerson } from "@/types/database";
import { createServiceClient } from "@/utils/supabase/service";
import { isValidUUID } from "@/lib/validate";

const HONOR_SLUGS = new Set<YearWrappedHonorSlug>([
  "volume",
  "night_of_year",
  "longest_night",
  "best_month",
  "closest_win",
  "biggest_blowout",
]);

function normalizePeople(value: unknown): YearWrappedPerson[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((p): p is Record<string, unknown> => !!p && typeof p === "object")
    .map((p) => ({
      player_id: String(p.player_id ?? ""),
      name: String(p.name ?? "Unknown player"),
      games: Number(p.games ?? 0),
      wins: Number(p.wins ?? 0),
      losses: Number(p.losses ?? 0),
      win_pct: Number(p.win_pct ?? 0),
      sessions: Number(p.sessions ?? 0),
    }));
}

function normalizeMonthly(value: unknown): YearWrappedMonth[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((m): m is Record<string, unknown> => !!m && typeof m === "object")
    .map((m) => ({
      month: Number(m.month ?? 0),
      games: Number(m.games ?? 0),
      wins: Number(m.wins ?? 0),
      losses: Number(m.losses ?? 0),
      points_for: Number(m.points_for ?? 0),
      points_against: Number(m.points_against ?? 0),
      win_pct: Number(m.win_pct ?? 0),
    }));
}

function normalizeHonors(row: YearWrappedStatsRow): YearWrappedHonor[] {
  const data = row.honor_data;
  if (!Array.isArray(row.earned_honors)) return [];
  return row.earned_honors
    .filter((slug): slug is YearWrappedHonorSlug => HONOR_SLUGS.has(slug as YearWrappedHonorSlug))
    .map((slug) => ({
      slug,
      data:
        data && typeof data === "object" && !Array.isArray(data)
          ? ((data[slug] as Record<string, unknown> | undefined) ?? {})
          : {},
    }));
}

export function mapYearWrappedStatsRow(
  row: YearWrappedStatsRow,
  ctx: { clubSlug: string; clubName: string; playerId: string; playerName: string }
): YearWrappedData {
  return {
    year: row.year,
    clubSlug: ctx.clubSlug,
    clubName: ctx.clubName,
    playerId: ctx.playerId,
    playerName: ctx.playerName,
    sharePath: clubYearWrappedPublic(ctx.clubSlug, row.year, ctx.playerId),
    stats: {
      games: row.games_played,
      wins: row.wins,
      losses: row.losses,
      pointsFor: row.points_for,
      pointsAgainst: row.points_against,
      pointDiff: row.point_diff,
      winPct: Number(row.win_pct),
      sessions: row.sessions_played,
      activeMonths: row.active_months,
      clubActiveMonths: row.club_active_months,
      clubPlayers: row.club_players,
      clubMatches: row.club_matches,
      longestWinStreak: row.longest_win_streak,
      streakStart: row.streak_start,
      streakEnd: row.streak_end,
    },
    monthly: normalizeMonthly(row.monthly),
    topPartners: normalizePeople(row.top_partners),
    topRivals: normalizePeople(row.top_rivals),
    honors: normalizeHonors(row),
  };
}

type SelfResult = { success: true; data: YearWrappedData } | { success: false; error: string };

/**
 * Ensure the caller's snapshot exists, then return it. This is insert-only:
 * it never overwrites an already-computed snapshot.
 */
export async function ensureYearWrappedData(
  club: Club,
  year: number,
  playerId: string,
  playerName: string
): Promise<SelfResult> {
  const service = createServiceClient();
  const { data, error } = await service.rpc("ensure_year_wrapped", {
    p_club_id: club.id,
    p_year: year,
    p_player_id: playerId,
  });

  if (error) {
    console.error("[year-wrapped] ensure failed:", error.message);
    return { success: false, error: "Couldn't load your Year Wrapped just now. Please try again." };
  }

  const row = (data as YearWrappedStatsRow[] | null)?.[0];
  if (!row) {
    return { success: false, error: "Your Year Wrapped is not available yet." };
  }

  return {
    success: true,
    data: mapYearWrappedStatsRow(row, {
      clubSlug: club.slug,
      clubName: club.name,
      playerId,
      playerName,
    }),
  };
}

/** Public share read; validates club/year publication and the player row. */
export async function getPublicYearWrappedData(
  clubSlug: string,
  year: number,
  playerId: string
): Promise<YearWrappedData | null> {
  if (!Number.isInteger(year) || year < 2000 || !isValidUUID(playerId)) return null;

  const club = await getClubBySlug(clubSlug);
  // A deactivated club is closed to public Year Wrapped just like the
  // self/gate/replay RPCs; active membership is intentionally not required
  // for a share link while the club is active.
  if (!club || !club.is_active) return null;

  const service = createServiceClient();
  const [{ data: publication }, { data: row }, { data: profile }] = await Promise.all([
    service
      .from("year_wrapped_publications")
      .select("year")
      .eq("club_id", club.id)
      .eq("year", year)
      .lte("published_at", new Date().toISOString())
      .maybeSingle(),
    service
      .from("year_wrapped_stats")
      .select("*")
      .eq("player_id", playerId)
      .eq("club_id", club.id)
      .eq("year", year)
      .maybeSingle(),
    service.from("profiles").select("display_name").eq("id", playerId).maybeSingle(),
  ]);

  if (!publication || !row || !profile) return null;

  return mapYearWrappedStatsRow(row as YearWrappedStatsRow, {
    clubSlug: club.slug,
    clubName: club.name,
    playerId,
    playerName: profile.display_name,
  });
}

/**
 * In-app leave target for a public share page. Guests and non-members get
 * null so the recap cannot send them through login → /start → launch.
 * Club members may continue to the club lobby.
 */
export async function yearWrappedPublicExit(
  clubSlug: string
): Promise<{ href: string; label: string } | null> {
  const user = await getRequestUser();
  if (!user) return null;

  const club = await getClubBySlug(clubSlug);
  if (!club || !club.is_active) return null;
  if (!(await isClubMember(user.id, club.id))) return null;

  return { href: clubBase(club.slug), label: "Back to club" };
}
