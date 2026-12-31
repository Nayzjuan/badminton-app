import { describe, it, expect } from "vitest";
import {
  annualScoreModeFor,
  annualScoreModeLabel,
  compareAnnualLeaderboardEntries,
  describeAnnualOrderingReason,
  formatAnnualScore,
  rankAnnualLeaderboard,
} from "@/lib/annual-leaderboard";
import type { AnnualLeaderboardEntry } from "@/types/leaderboard";

function entry(
  overrides: Partial<AnnualLeaderboardEntry> & Pick<AnnualLeaderboardEntry, "games_played" | "wins">
): AnnualLeaderboardEntry {
  const id = overrides.player_id ?? "00000000-0000-4000-8000-000000000001";
  const pointsFor = overrides.points_for ?? 0;
  const pointsAgainst = overrides.points_against ?? 0;
  return {
    player_id: overrides.player_id ?? id,
    display_name: overrides.display_name ?? id.slice(-4),
    games_played: overrides.games_played,
    wins: overrides.wins,
    losses: overrides.games_played - overrides.wins,
    points_for: pointsFor,
    points_against: pointsAgainst,
    point_diff: pointsFor - pointsAgainst,
  };
}

describe("annual score rule", () => {
  it("uses wins below 100 and exact win percentage at 100+", () => {
    expect(annualScoreModeFor(1)).toBe("wins");
    expect(annualScoreModeFor(99)).toBe("wins");
    expect(annualScoreModeFor(100)).toBe("win_pct");
    expect(annualScoreModeLabel("wins")).toBe("wins");
    expect(annualScoreModeLabel("win_pct")).toBe("win %");

    const ranked = rankAnnualLeaderboard([
      entry({ player_id: "a", games_played: 99, wins: 68 }),
      entry({ player_id: "b", games_played: 100, wins: 68 }),
    ]);

    expect(ranked[0]).toMatchObject({
      player_id: "a",
      score: 68,
      score_mode: "wins",
      raw_win_pct: (68 / 99) * 100,
    });
    expect(ranked[1]).toMatchObject({
      player_id: "b",
      score: 68,
      score_mode: "win_pct",
      raw_win_pct: 68,
    });
    expect(ranked[0].rank).toBe(1);
    expect(ranked[1].rank).toBe(2);
  });

  it("keeps scores live after 100 games rather than freezing them", () => {
    const base = rankAnnualLeaderboard([entry({ games_played: 100, wins: 68 })])[0];
    const win = rankAnnualLeaderboard([entry({ games_played: 101, wins: 69 })])[0];
    const loss = rankAnnualLeaderboard([entry({ games_played: 101, wins: 68 })])[0];

    expect(base.score).toBe(68);
    expect(win.score).toBeCloseTo(68.3168, 4);
    expect(loss.score).toBeCloseTo(67.3267, 4);
    expect(win.score).toBeGreaterThan(base.score);
    expect(loss.score).toBeLessThan(base.score);
  });

  it("includes one-game players and drops zero-game rows", () => {
    const ranked = rankAnnualLeaderboard([
      entry({ player_id: "one", games_played: 1, wins: 1 }),
      entry({ player_id: "zero", games_played: 1, wins: 0 }),
      entry({ player_id: "absent", games_played: 0, wins: 0 }),
    ]);

    expect(ranked.map((row) => row.player_id)).toEqual(["one", "zero"]);
    expect(ranked[1].score).toBe(0);
  });

  it("uses the 100-game threshold once on a combined player total", () => {
    const ranked = rankAnnualLeaderboard([entry({ games_played: 100, wins: 50 })]);
    expect(ranked[0]).toMatchObject({ score: 50, score_mode: "win_pct" });
  });
});

describe("annual ordering", () => {
  it("breaks equal score by raw win percentage", () => {
    const ranked = rankAnnualLeaderboard([
      entry({ player_id: "fewer", games_played: 99, wins: 68 }),
      entry({ player_id: "more", games_played: 100, wins: 68 }),
    ]);

    expect(ranked.map((row) => row.player_id)).toEqual(["fewer", "more"]);
  });

  it("breaks equal score and raw win percentage by point differential", () => {
    const ranked = rankAnnualLeaderboard([
      entry({
        player_id: "lower-diff",
        games_played: 100,
        wins: 50,
        points_for: 120,
        points_against: 115,
      }),
      entry({
        player_id: "higher-diff",
        games_played: 100,
        wins: 50,
        points_for: 120,
        points_against: 100,
      }),
    ]);

    expect(ranked.map((row) => row.player_id)).toEqual(["higher-diff", "lower-diff"]);
  });

  it("breaks equal score, raw percentage, and differential by points for", () => {
    const ranked = rankAnnualLeaderboard([
      entry({
        player_id: "lower-pf",
        games_played: 100,
        wins: 50,
        points_for: 110,
        points_against: 100,
      }),
      entry({
        player_id: "higher-pf",
        games_played: 100,
        wins: 50,
        points_for: 130,
        points_against: 120,
      }),
    ]);

    expect(ranked.map((row) => row.player_id)).toEqual(["higher-pf", "lower-pf"]);
  });

  it("breaks equal statistics by case-insensitive name", () => {
    const ranked = rankAnnualLeaderboard([
      entry({
        player_id: "z",
        display_name: "zoe",
        games_played: 2,
        wins: 1,
      }),
      entry({
        player_id: "a",
        display_name: "Alice",
        games_played: 2,
        wins: 1,
      }),
    ]);

    expect(ranked.map((row) => row.display_name)).toEqual(["Alice", "zoe"]);
  });

  it("shares a competition rank only when every criterion including exact name is tied", () => {
    const ranked = rankAnnualLeaderboard([
      entry({ player_id: "id-b", display_name: "Same", games_played: 2, wins: 1 }),
      entry({ player_id: "id-a", display_name: "Same", games_played: 2, wins: 1 }),
      entry({ player_id: "id-c", display_name: "Other", games_played: 2, wins: 0 }),
    ]);

    expect(ranked.map((row) => row.player_id)).toEqual(["id-a", "id-b", "id-c"]);
    expect(ranked.map((row) => row.rank)).toEqual([1, 1, 3]);
  });

  it("uses exact rational comparisons rather than rounded display values", () => {
    const a = entry({ player_id: "a", games_played: 3, wins: 2 });
    const b = entry({ player_id: "b", games_played: 4, wins: 2 });
    expect(compareAnnualLeaderboardEntries(a, b)).toBeLessThan(0);
    expect(compareAnnualLeaderboardEntries(b, a)).toBeGreaterThan(0);
    expect(compareAnnualLeaderboardEntries(a, a)).toBe(0);
  });

  it("formats scores to two decimals", () => {
    expect(formatAnnualScore(68)).toBe("68.00");
    expect(formatAnnualScore(68.316831)).toBe("68.32");
  });
});

describe("explaining display-score collisions", () => {
  it("returns null when the displayed scores differ", () => {
    const ranked = rankAnnualLeaderboard([
      entry({ games_played: 2, wins: 2 }),
      entry({ games_played: 2, wins: 1 }),
    ]);
    expect(describeAnnualOrderingReason(ranked[0], ranked[1])).toBeNull();
  });

  it("shows exact score when equal two-decimal displays differ", () => {
    const ranked = rankAnnualLeaderboard([
      entry({ player_id: "a", games_played: 201, wins: 100 }),
      entry({ player_id: "b", games_played: 199, wins: 99 }),
    ]);
    expect(formatAnnualScore(ranked[0].score)).toBe("49.75");
    expect(formatAnnualScore(ranked[1].score)).toBe("49.75");
    expect(describeAnnualOrderingReason(ranked[0], ranked[1])).toEqual({
      criterion: "exact_score",
      previous: "100/201 x 100",
      current: "99/199 x 100",
    });
  });

  it("shows raw win percentage when the exact score is tied", () => {
    const ranked = rankAnnualLeaderboard([
      entry({ games_played: 99, wins: 68 }),
      entry({ games_played: 100, wins: 68 }),
    ]);
    expect(describeAnnualOrderingReason(ranked[0], ranked[1])).toEqual({
      criterion: "raw_win_pct",
      previous: "68/99 (68.6869%)",
      current: "68/100 (68.0000%)",
    });
  });

  it("shows point differential when score and raw percentage tie", () => {
    const ranked = rankAnnualLeaderboard([
      entry({ player_id: "a", games_played: 2, wins: 0, points_for: 20, points_against: 10 }),
      entry({ player_id: "b", games_played: 2, wins: 0, points_for: 20, points_against: 15 }),
    ]);
    expect(describeAnnualOrderingReason(ranked[0], ranked[1])).toEqual({
      criterion: "point_diff",
      previous: "+10",
      current: "+5",
    });
  });

  it("shows points for when differential ties", () => {
    const ranked = rankAnnualLeaderboard([
      entry({ player_id: "a", games_played: 2, wins: 1, points_for: 50, points_against: 40 }),
      entry({ player_id: "b", games_played: 2, wins: 1, points_for: 30, points_against: 20 }),
    ]);
    expect(describeAnnualOrderingReason(ranked[0], ranked[1])).toEqual({
      criterion: "points_for",
      previous: "50",
      current: "30",
    });
  });

  it("shows name when all numeric criteria tie", () => {
    const ranked = rankAnnualLeaderboard([
      entry({ player_id: "a", display_name: "Alice", games_played: 2, wins: 1 }),
      entry({ player_id: "b", display_name: "Bob", games_played: 2, wins: 1 }),
    ]);
    expect(describeAnnualOrderingReason(ranked[0], ranked[1])).toEqual({
      criterion: "name",
      previous: "Alice",
      current: "Bob",
    });
  });

  it("uses exact spelling after a case-insensitive name tie", () => {
    const ranked = rankAnnualLeaderboard([
      entry({ player_id: "a", display_name: "Same", games_played: 2, wins: 1 }),
      entry({ player_id: "b", display_name: "same", games_played: 2, wins: 1 }),
    ]);
    expect(ranked[0].rank).toBe(1);
    expect(ranked[1].rank).toBe(2);
    expect(describeAnnualOrderingReason(ranked[0], ranked[1])).toEqual({
      criterion: "name",
      previous: "Same",
      current: "same",
    });
  });

  it("returns null when every criterion through exact name ties", () => {
    const ranked = rankAnnualLeaderboard([
      entry({ player_id: "a", display_name: "Same", games_played: 2, wins: 1 }),
      entry({ player_id: "b", display_name: "Same", games_played: 2, wins: 1 }),
    ]);
    expect(ranked.map((row) => row.rank)).toEqual([1, 1]);
    expect(describeAnnualOrderingReason(ranked[0], ranked[1])).toBeNull();
  });
});
