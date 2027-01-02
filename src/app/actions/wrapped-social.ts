"use server";

// ============================================================
// wrapped-social — public night board and two-player comparison
// ============================================================
// Session Wrapped is public by session id (like Wrapped itself): the
// viewer may not be signed in and is not necessarily a player. Reads
// run with the service role, so every caller check that matters lives
// here:
//   * session id must be a well-formed UUID and the session must exist
//   * an optional clubSlug must resolve to the session's own club
//   * only id + display_name are ever read from profiles
//   * a comparison requires a STORED session_wrapped_stats row for
//     BOTH players in that exact session
// Any read error refuses (null), never an empty/zero answer.
// ============================================================

import { createServiceClient } from "@/utils/supabase/service";
import { isValidUUID } from "@/lib/validate";
import { buildNightBest, type NightBest } from "@/lib/night-best";
import {
  buildWrappedComparison,
  type WrappedComparePlayer,
  type WrappedComparison,
} from "@/lib/wrapped-compare";

type NightBoardParticipant = { playerId: string; displayName: string };
type NightBoard = { participants: NightBoardParticipant[]; nightBest: NightBest };

/**
 * Participants and the four "night's best" lines for a session.
 * `clubSlug` is the optional club route's session↔club cross-check.
 * Returns null for an unknown session, a club mismatch, or any read error.
 * A session with no stored rows returns an empty board (the story hides it).
 */
export async function getNightBoard(
  sessionId: string,
  clubSlug?: string
): Promise<NightBoard | null> {
  try {
    if (!isValidUUID(sessionId)) return null;
    const sessionKey = sessionId.toLowerCase();

    const db = createServiceClient();

    const { data: session, error: sessionErr } = await db
      .from("sessions")
      .select("id, club_id")
      .eq("id", sessionKey)
      .maybeSingle();
    if (sessionErr || !session) return null;

    if (clubSlug !== undefined) {
      const { data: club, error: clubErr } = await db
        .from("clubs")
        .select("id")
        .eq("slug", clubSlug)
        .maybeSingle();
      if (clubErr || !club || club.id !== session.club_id) return null;
    }

    const { data: rows, error: statsErr } = await db
      .from("session_wrapped_stats")
      .select("player_id, games_played, win_pct, win_streak, point_diff")
      .eq("session_id", sessionKey);
    if (statsErr || !rows) return null;
    if (rows.length === 0) return { participants: [], nightBest: [] };

    const ids = [...new Set(rows.map((row) => row.player_id))];
    const { data: profiles, error: profileErr } = await db
      .from("profiles")
      .select("id, display_name")
      .in("id", ids);
    if (profileErr || !profiles) return null;

    const names = new Map(profiles.map((profile) => [profile.id, profile.display_name]));
    const players = rows.map((row) => ({
      playerId: row.player_id,
      displayName: names.get(row.player_id) ?? "Player",
      gamesPlayed: row.games_played,
      winPct: row.win_pct,
      winStreak: row.win_streak,
      pointDiff: row.point_diff,
    }));

    const participants = players
      .map(({ playerId, displayName }) => ({ playerId, displayName }))
      .sort(
        (a, b) => a.displayName.localeCompare(b.displayName) || a.playerId.localeCompare(b.playerId)
      );

    return { participants, nightBest: buildNightBest(players) };
  } catch {
    return null;
  }
}

/**
 * One comparison table for two players in the same session. Both must have
 * a stored Wrapped row; an outsider id (or a missing row) is refused before
 * any profile is read. `rows.length` of the session is the "of N" rank total.
 */
export async function getWrappedComparison(
  sessionId: string,
  playerA: string,
  playerB: string
): Promise<WrappedComparison | null> {
  try {
    if (!isValidUUID(sessionId) || !isValidUUID(playerA) || !isValidUUID(playerB)) {
      return null;
    }
    // UUIDs compare as uuids in Postgres but as JS strings here; canonical
    // lowercase keeps a valid uppercase URL id working for stored rows.
    const sessionKey = sessionId.toLowerCase();
    const playerAKey = playerA.toLowerCase();
    const playerBKey = playerB.toLowerCase();

    const db = createServiceClient();

    const { data: rows, error: statsErr } = await db
      .from("session_wrapped_stats")
      .select(
        "player_id, games_played, wins, losses, points_for, points_against, win_pct, win_streak, point_diff, session_rank, earned_awards"
      )
      .eq("session_id", sessionKey);
    if (statsErr || !rows) return null;

    const rowA = rows.find((row) => row.player_id.toLowerCase() === playerAKey);
    const rowB = rows.find((row) => row.player_id.toLowerCase() === playerBKey);
    if (!rowA || !rowB) return null;

    const ids = playerAKey === playerBKey ? [playerAKey] : [playerAKey, playerBKey];
    const { data: profiles, error: profileErr } = await db
      .from("profiles")
      .select("id, display_name")
      .in("id", ids);
    if (profileErr || !profiles) return null;

    const names = new Map(profiles.map((profile) => [profile.id, profile.display_name]));
    const toPlayer = (row: (typeof rows)[number]): WrappedComparePlayer => ({
      playerId: row.player_id,
      displayName: names.get(row.player_id) ?? "Player",
      gamesPlayed: row.games_played,
      wins: row.wins,
      losses: row.losses,
      pointsFor: row.points_for,
      pointsAgainst: row.points_against,
      winPct: row.win_pct,
      winStreak: row.win_streak,
      pointDiff: row.point_diff,
      sessionRank: row.session_rank,
      earnedAwards: row.earned_awards ?? [],
    });

    return buildWrappedComparison(toPlayer(rowA), toPlayer(rowB), rows.length);
  } catch {
    return null;
  }
}
