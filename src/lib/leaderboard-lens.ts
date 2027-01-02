// ============================================================
// Leaderboard lens helpers
// ============================================================
// A lens is a presentation of the board already loaded for the active scope.
// Momentum is derived from the session rows' existing win_streak; it makes no
// request of its own.
// ============================================================

import type { LeaderboardRow } from "@/types/leaderboard";

export type LeaderboardLens = "standings" | "momentum";

export const LEADERBOARD_LENS_LABELS: Record<LeaderboardLens, string> = {
  standings: "Standings",
  momentum: "Momentum",
};

/**
 * Lenses available for a scope. Monthly and annual boards have only Standings;
 * the session board carries the win_streak needed for Momentum.
 */
export function getAvailableLenses(scope: "session" | "monthly" | "annual"): LeaderboardLens[] {
  return scope === "session" ? ["standings", "momentum"] : ["standings"];
}

/**
 * Momentum list: only players on a run of 2+ wins, ordered by current streak,
 * then total wins, then name (player id keeps exact ties deterministic).
 * Does not mutate the standings rows.
 */
export function momentumRows(rows: LeaderboardRow[]): LeaderboardRow[] {
  return rows
    .filter((row) => row.win_streak >= 2)
    .sort(
      (a, b) =>
        b.win_streak - a.win_streak ||
        b.wins - a.wins ||
        a.display_name.localeCompare(b.display_name) ||
        a.player_id.localeCompare(b.player_id)
    );
}
