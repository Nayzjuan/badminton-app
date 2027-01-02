// ============================================================
// wrapped-compare — rows, coercion, markers and the award close
// ============================================================

import { describe, it, expect } from "vitest";
import {
  buildWrappedComparison,
  ordinal,
  rarestAward,
  type WrappedComparePlayer,
} from "@/lib/wrapped-compare";

function player(overrides: Partial<WrappedComparePlayer> = {}): WrappedComparePlayer {
  return {
    playerId: "a",
    displayName: "Ana",
    gamesPlayed: 8,
    wins: 5,
    losses: 3,
    pointsFor: 168,
    pointsAgainst: 140,
    winPct: 62.5,
    winStreak: 4,
    pointDiff: 28,
    sessionRank: 3,
    earnedAwards: [],
    ...overrides,
  };
}

describe("buildWrappedComparison — rows", () => {
  const a = player({
    playerId: "a",
    displayName: "Ana",
    gamesPlayed: "8",
    wins: "5",
    losses: "3",
    pointsFor: "168",
    pointsAgainst: "140",
    winPct: "62.5",
    winStreak: "4",
    pointDiff: "28",
    sessionRank: "3",
    earnedAwards: ["glass_half_full", "session_mvp"],
  });
  const b = player({
    playerId: "b",
    displayName: "Ben",
    gamesPlayed: 6,
    wins: 3,
    losses: 3,
    pointsFor: 140,
    pointsAgainst: 130,
    winPct: 50,
    winStreak: 2,
    pointDiff: 10,
    sessionRank: 5,
    earnedAwards: ["dominant_night"],
  });

  it("coerces numeric strings and marks the better side per row", () => {
    const comparison = buildWrappedComparison(a, b, 24);
    const row = (key: string) => comparison.rows.find((r) => r.key === key);

    expect(comparison.playerA).toEqual({ playerId: "a", displayName: "Ana" });
    expect(comparison.playerB).toEqual({ playerId: "b", displayName: "Ben" });
    expect(row("games")).toMatchObject({ a: "8", b: "6", better: "a" });
    expect(row("wins")).toMatchObject({ a: "5", b: "3", better: "a" });
    expect(row("losses")).toMatchObject({ a: "3", b: "3", better: null });
    expect(row("win_pct")).toMatchObject({ a: "63%", b: "50%", better: "a" });
    expect(row("points_for")).toMatchObject({ a: "168", b: "140", better: "a" });
    expect(row("points_against")).toMatchObject({ a: "140", b: "130", better: "b" });
    expect(row("point_diff")).toMatchObject({ a: "+28", b: "+10", better: "a" });
    expect(row("win_streak")).toMatchObject({ a: "4", b: "2", better: "a" });
  });

  it("prints rank as an ordinal of the stored participant count and treats lower as better", () => {
    const comparison = buildWrappedComparison(a, b, 24);
    const rank = comparison.rows.find((r) => r.key === "rank");
    expect(rank).toMatchObject({ a: "3rd of 24", b: "5th of 24", better: "a" });

    const reversed = buildWrappedComparison(
      player({ sessionRank: 5 }),
      player({ playerId: "b", sessionRank: 2 }),
      24
    );
    expect(reversed.rows.find((r) => r.key === "rank")?.better).toBe("b");
  });

  it("handles an unranked side: the ranked side is better; both unranked is no marker", () => {
    const oneRanked = buildWrappedComparison(
      player({ sessionRank: null }),
      player({ playerId: "b", sessionRank: 4 }),
      12
    );
    expect(oneRanked.rows.find((r) => r.key === "rank")).toMatchObject({
      a: "—",
      b: "4th of 12",
      better: "b",
    });

    const neither = buildWrappedComparison(
      player({ sessionRank: null }),
      player({ playerId: "b", sessionRank: null }),
      12
    );
    expect(neither.rows.find((r) => r.key === "rank")).toMatchObject({
      a: "—",
      b: "—",
      better: null,
    });
  });

  it("ends with each player's rarest award and never marks that row", () => {
    const comparison = buildWrappedComparison(a, b, 24);
    const last = comparison.rows[comparison.rows.length - 1];
    expect(last).toEqual({
      key: "rarest_award",
      label: "Rarest award",
      a: "Session MVP",
      b: "Dominant Night",
      better: null,
    });
  });

  it("formats a negative point difference and equal values without a marker", () => {
    const comparison = buildWrappedComparison(
      player({ playerId: "a", pointDiff: -4 }),
      player({ playerId: "b", pointDiff: 0 }),
      4
    );
    expect(comparison.rows.find((r) => r.key === "point_diff")).toMatchObject({
      a: "-4",
      b: "0",
      better: "b",
    });

    const identical = buildWrappedComparison(player(), player({ playerId: "b" }), 4);
    expect(identical.rows.every((row) => row.better === null)).toBe(true);
  });

  it("shows an em dash for win rate when a player had no games", () => {
    const comparison = buildWrappedComparison(
      player({ playerId: "a", gamesPlayed: 0, winPct: 0 }),
      player({ playerId: "b", gamesPlayed: 0, winPct: 0 }),
      0
    );
    expect(comparison.rows.find((r) => r.key === "win_pct")).toMatchObject({
      a: "—",
      b: "—",
      better: null,
    });
  });

  it("falls back to an unknown award's readable slug and 'No awards'", () => {
    expect(rarestAward(["future_legend_award"])).toBe("Future Legend Award");
    expect(rarestAward([])).toBe("No awards");
    expect(rarestAward(undefined)).toBe("No awards");
  });
});

describe("ordinal", () => {
  it("handles 1st/2nd/3rd and the 11th–13th exceptions", () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 24, 111].map(ordinal)).toEqual([
      "1st",
      "2nd",
      "3rd",
      "4th",
      "11th",
      "12th",
      "13th",
      "21st",
      "22nd",
      "23rd",
      "24th",
      "111th",
    ]);
  });
});
