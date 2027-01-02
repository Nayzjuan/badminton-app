// ============================================================
// Leaderboard lens helpers — availability and Momentum ordering
// ============================================================

import { describe, it, expect } from "vitest";
import { getAvailableLenses, momentumRows } from "@/lib/leaderboard-lens";
import type { LeaderboardRow } from "@/types/leaderboard";

function row(overrides: Partial<LeaderboardRow> = {}): LeaderboardRow {
  return {
    player_id: "p",
    display_name: "Player",
    games_played: 5,
    wins: 0,
    losses: 0,
    points_for: 0,
    points_against: 0,
    point_diff: 0,
    win_pct: 0,
    rank: 1,
    win_streak: 0,
    rank_movement: null,
    vip_tag: null,
    vip_theme: null,
    ...overrides,
  };
}

describe("leaderboard lens helpers", () => {
  it("offers Momentum only on the session scope", () => {
    expect(getAvailableLenses("session")).toEqual(["standings", "momentum"]);
    expect(getAvailableLenses("monthly")).toEqual(["standings"]);
    expect(getAvailableLenses("annual")).toEqual(["standings"]);
  });

  it("filters streaks below 2 and sorts by streak, wins, then name", () => {
    const input = [
      row({ player_id: "low", display_name: "Low", win_streak: 1, wins: 99 }),
      row({ player_id: "d", display_name: "Dana", win_streak: 2, wins: 9 }),
      row({ player_id: "c", display_name: "Charlie", win_streak: 4, wins: 2 }),
      row({ player_id: "b", display_name: "Zed", win_streak: 4, wins: 5 }),
      row({ player_id: "a", display_name: "Alice", win_streak: 4, wins: 5 }),
      row({ player_id: "zero", display_name: "Zero", win_streak: 0, wins: 99 }),
    ];
    const before = input.map((r) => r.player_id);

    const result = momentumRows(input);

    expect(result.map((r) => r.player_id)).toEqual(["a", "b", "c", "d"]);
    expect(input.map((r) => r.player_id)).toEqual(before);
  });

  it("breaks an exact name tie deterministically and ignores streaks below 2", () => {
    const result = momentumRows([
      row({ player_id: "p-b", display_name: "Same Name", win_streak: 3, wins: 4 }),
      row({ player_id: "p-a", display_name: "Same Name", win_streak: 3, wins: 4 }),
      row({ player_id: "p-c", display_name: "Almost", win_streak: 1, wins: 4 }),
    ]);
    expect(result.map((r) => r.player_id)).toEqual(["p-a", "p-b"]);
  });
});
