// ============================================================
// night-best — thresholds, ties and numeric string coercion
// ============================================================
// Most games (>=1), best win % (>=3 games), best run (>=2), biggest
// point difference (>0). A tie shows up to two names ordered by
// display name then id, then the remaining count as "+N".
// ============================================================

import { describe, it, expect } from "vitest";
import { buildNightBest, type NightBestPlayer, type NightBestEntry } from "@/lib/night-best";

function player(
  playerId: string,
  displayName: string,
  overrides: Partial<Omit<NightBestPlayer, "playerId" | "displayName">> = {}
): NightBestPlayer {
  return {
    playerId,
    displayName,
    gamesPlayed: 4,
    winPct: 50,
    winStreak: 1,
    pointDiff: 0,
    ...overrides,
  };
}

function byMetric(entries: NightBestEntry[], metric: NightBestEntry["metric"]) {
  return entries.find((entry) => entry.metric === metric);
}

describe("buildNightBest — the four metrics and thresholds", () => {
  it("returns the four metrics with formatted values, in display order", () => {
    const entries = buildNightBest([
      player("a", "Ana", { gamesPlayed: 8, winPct: 62.5, winStreak: 4, pointDiff: 28 }),
      player("b", "Ben", { gamesPlayed: 5, winPct: 71.4, winStreak: 3, pointDiff: 15 }),
      player("c", "Cid", { gamesPlayed: 2, winPct: 100, winStreak: 1, pointDiff: 10 }),
    ]);

    expect(entries.map((entry) => entry.metric)).toEqual([
      "most_games",
      "win_pct",
      "win_streak",
      "point_diff",
    ]);
    expect(byMetric(entries, "most_games")).toEqual({
      metric: "most_games",
      label: "Most games",
      value: "8",
      names: ["Ana"],
      extra: 0,
    });
    expect(byMetric(entries, "win_pct")).toMatchObject({ value: "71%", names: ["Ben"] });
    expect(byMetric(entries, "win_streak")).toMatchObject({
      label: "Best run",
      value: "4 wins",
      names: ["Ana"],
    });
    expect(byMetric(entries, "point_diff")).toMatchObject({
      value: "+28",
      names: ["Ana"],
    });
  });

  it("excludes a 2-game 100% player from best win %, includes a 3-game player", () => {
    const twoGames = buildNightBest([
      player("a", "Ana", { gamesPlayed: 2, winPct: 100 }),
      player("b", "Ben", { gamesPlayed: 3, winPct: 60 }),
    ]);
    expect(byMetric(twoGames, "win_pct")?.names).toEqual(["Ben"]);

    const noQualifier = buildNightBest([
      player("a", "Ana", { gamesPlayed: 2, winPct: 100 }),
      player("b", "Ben", { gamesPlayed: 1, winPct: 100 }),
    ]);
    expect(byMetric(noQualifier, "win_pct")).toBeUndefined();
  });

  it("requires a best run of 2+ and a positive point difference", () => {
    const entries = buildNightBest([
      player("a", "Ana", { gamesPlayed: 2, winStreak: 1, pointDiff: 0 }),
      player("b", "Ben", { gamesPlayed: 1, winStreak: 0, pointDiff: -5 }),
    ]);
    expect(byMetric(entries, "most_games")?.value).toBe("2");
    expect(byMetric(entries, "win_pct")).toBeUndefined();
    expect(byMetric(entries, "win_streak")).toBeUndefined();
    expect(byMetric(entries, "point_diff")).toBeUndefined();

    const withRun = buildNightBest([
      player("a", "Ana", { gamesPlayed: 2, winStreak: 2, pointDiff: 1 }),
    ]);
    expect(byMetric(withRun, "win_streak")?.value).toBe("2 wins");
    expect(byMetric(withRun, "point_diff")?.value).toBe("+1");
  });

  it("returns nothing for a night with no completed games", () => {
    expect(
      buildNightBest([
        player("a", "Ana", { gamesPlayed: 0, winPct: 0, winStreak: 0, pointDiff: 0 }),
        player("b", "Ben", { gamesPlayed: 0, winPct: 0, winStreak: 0, pointDiff: 0 }),
      ])
    ).toEqual([]);
  });
});

describe("buildNightBest — ties", () => {
  it("orders tied names by display name and shows at most two, then +N", () => {
    const entries = buildNightBest([
      player("z", "Zoe", { gamesPlayed: 6 }),
      player("a", "Ana", { gamesPlayed: 6 }),
      player("l", "Lee", { gamesPlayed: 6 }),
      player("m", "Marco", { gamesPlayed: 6 }),
    ]);
    expect(byMetric(entries, "most_games")).toMatchObject({
      names: ["Ana", "Lee"],
      extra: 2,
    });
  });

  it("shows both names for a two-way tie and no +N", () => {
    const entries = buildNightBest([
      player("z", "Zoe", { gamesPlayed: 6, winPct: 75, winStreak: 4, pointDiff: 12 }),
      player("a", "Ana", { gamesPlayed: 6, winPct: 75, winStreak: 4, pointDiff: 12 }),
    ]);
    expect(byMetric(entries, "most_games")).toMatchObject({ names: ["Ana", "Zoe"], extra: 0 });
    expect(byMetric(entries, "win_pct")).toMatchObject({ names: ["Ana", "Zoe"], extra: 0 });
    expect(byMetric(entries, "win_streak")).toMatchObject({ names: ["Ana", "Zoe"], extra: 0 });
    expect(byMetric(entries, "point_diff")).toMatchObject({ names: ["Ana", "Zoe"], extra: 0 });
  });

  it("orders equal display names deterministically by id", () => {
    const entries = buildNightBest([
      player("id-z", "Marco", { gamesPlayed: 6 }),
      player("id-a", "Marco", { gamesPlayed: 6 }),
      player("id-m", "Marco", { gamesPlayed: 6 }),
    ]);
    expect(byMetric(entries, "most_games")).toMatchObject({
      names: ["Marco", "Marco"],
      extra: 1,
    });
  });

  it("only ties the metrics' qualifying players (a 2-game 100% does not tie)", () => {
    const entries = buildNightBest([
      player("a", "Ana", { gamesPlayed: 4, winPct: 100 }),
      player("b", "Ben", { gamesPlayed: 2, winPct: 100 }),
    ]);
    expect(byMetric(entries, "win_pct")).toMatchObject({ names: ["Ana"], extra: 0 });
  });
});

describe("buildNightBest — numeric string coercion", () => {
  it("coerces PostgREST numeric strings", () => {
    const entries = buildNightBest([
      player("a", "Ana", {
        gamesPlayed: "5",
        winPct: "62.5",
        winStreak: "3",
        pointDiff: "12",
      }),
    ]);
    expect(byMetric(entries, "most_games")?.value).toBe("5");
    expect(byMetric(entries, "win_pct")?.value).toBe("63%");
    expect(byMetric(entries, "win_streak")?.value).toBe("3 wins");
    expect(byMetric(entries, "point_diff")?.value).toBe("+12");
  });

  it("treats a non-numeric value as zero (and omits it when it no longer qualifies)", () => {
    const entries = buildNightBest([
      player("a", "Ana", {
        gamesPlayed: "not-a-number",
        winPct: "nope",
        winStreak: "",
        pointDiff: "  ",
      }),
    ]);
    expect(entries).toEqual([]);
  });
});
