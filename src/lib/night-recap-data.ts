// ============================================================
// night-recap-data — server-only loader for the Night Recap
// ============================================================
// Reads a CLOSED session that belongs to the club in the URL:
//   * unknown slug / wrong club / open (or close-in-flight) -> null
//   * hidden sessions are NOT excluded (unlisted-by-link, like Wrapped/TV)
//   * service-role reads only; no auth gate (the public page is shareable)
//   * profiles are read as (id, display_name) only
//   * milestones come from the stored session_wrapped_stats.award_data,
//     never from club_milestones
// Any read error refuses with null; no writes and no recompute happen here.
// ============================================================

import "server-only";

import { createServiceClient } from "@/utils/supabase/service";
import { isValidSlug, isValidUUID } from "@/lib/validate";
import {
  buildNightRecap,
  type NightRecapData,
  type NightRecapMatch,
  type NightRecapStatsRow,
} from "@/lib/night-recap";

export async function loadNightRecap(
  sessionId: string,
  clubSlug: string
): Promise<NightRecapData | null> {
  try {
    if (!isValidUUID(sessionId)) return null;
    if (!isValidSlug(clubSlug)) return null;
    const sessionKey = sessionId.toLowerCase();

    const db = createServiceClient();

    const { data: club, error: clubErr } = await db
      .from("clubs")
      .select("id, name, slug")
      .eq("slug", clubSlug)
      .maybeSingle();
    if (clubErr || !club) return null;

    const { data: session, error: sessionErr } = await db
      .from("sessions")
      .select("id, name, club_id, created_at, ended_at, is_active")
      .eq("id", sessionKey)
      .eq("club_id", club.id)
      .maybeSingle();
    if (sessionErr || !session) return null;
    // Closed only: an active session (or a close still in flight, where
    // ended_at is already stamped but is_active is still true) refuses.
    if (session.is_active !== false) return null;

    const { data: statsRows, error: statsErr } = await db
      .from("session_wrapped_stats")
      .select(
        "player_id, games_played, wins, losses, points_for, points_against, win_pct, win_streak, point_diff, session_rank, earned_awards, award_data"
      )
      .eq("session_id", sessionKey);
    if (statsErr || !statsRows) return null;

    const { data: matchRows, error: matchErr } = await db
      .from("matches")
      .select("id, team_a_score, team_b_score, status")
      .eq("session_id", sessionKey)
      .eq("status", "completed");
    if (matchErr || !matchRows) return null;

    const matchIds = matchRows.map((match) => match.id);
    let matchPlayerRows: { match_id: string; player_id: string; team: string }[] = [];
    if (matchIds.length > 0) {
      const { data, error } = await db
        .from("match_players")
        .select("match_id, player_id, team")
        .in("match_id", matchIds);
      if (error || !data) return null;
      matchPlayerRows = data;
    }

    const profileIds = [
      ...new Set([
        ...statsRows.map((row) => row.player_id),
        ...matchPlayerRows.map((row) => row.player_id),
      ]),
    ];
    let profiles: { id: string; display_name: string }[] = [];
    if (profileIds.length > 0) {
      const { data, error } = await db
        .from("profiles")
        .select("id, display_name")
        .in("id", profileIds);
      if (error || !data) return null;
      profiles = data;
    }

    const names = new Map(profiles.map((profile) => [profile.id, profile.display_name]));
    const nameOf = (id: string) => names.get(id) ?? "Player";

    // Keep team slots as player ids until after de-duplication: two distinct
    // players can share a display name (and several missing profiles all read
    // "Player"), so deduping names would drop a real teammate.
    const teamPlayers = new Map<string, { a: string[]; b: string[] }>();
    for (const row of matchPlayerRows) {
      const entry = teamPlayers.get(row.match_id) ?? { a: [], b: [] };
      if (row.team === "a") entry.a.push(row.player_id);
      else if (row.team === "b") entry.b.push(row.player_id);
      teamPlayers.set(row.match_id, entry);
    }

    const matches: NightRecapMatch[] = matchRows.map((row) => {
      const teams = teamPlayers.get(row.id) ?? { a: [], b: [] };
      const teamNames = (ids: string[]) =>
        [...new Set(ids)].map(nameOf).sort((a, b) => a.localeCompare(b));
      return {
        id: row.id,
        status: row.status,
        teamAScore: row.team_a_score,
        teamBScore: row.team_b_score,
        teamANames: teamNames(teams.a),
        teamBNames: teamNames(teams.b),
      };
    });

    const stats: NightRecapStatsRow[] = statsRows.map((row) => ({
      playerId: row.player_id,
      displayName: nameOf(row.player_id),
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
      awardData: (row.award_data as Record<string, Record<string, unknown>> | null) ?? {},
    }));

    return {
      sessionId: session.id,
      sessionName: session.name,
      clubSlug: club.slug,
      clubName: club.name,
      sessionDate: session.created_at,
      endedAt: session.ended_at,
      recap: buildNightRecap({ statsRows: stats, matches }),
    };
  } catch {
    return null;
  }
}
