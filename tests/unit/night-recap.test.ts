// ============================================================
// night-recap — the printed results sheet's pure model
// ============================================================
// Totals and widest win come from completed matches only; players come
// from stored session_wrapped_stats. Night's best is shared with the
// story model; rare awards are distinct by slug, rarest first, up to 3;
// milestones are read from stored award_data (never club_milestones).
// ============================================================

import { describe, it, expect } from "vitest";
import { buildNightRecap, type NightRecapMatch, type NightRecapStatsRow } from "@/lib/night-recap";

function stat(
  playerId: string,
  displayName: string,
  overrides: Partial<NightRecapStatsRow> = {}
): NightRecapStatsRow {
  return {
    playerId,
    displayName,
    gamesPlayed: 6,
    wins: 4,
    losses: 2,
    pointsFor: 126,
    pointsAgainst: 100,
    winPct: 66.7,
    winStreak: 3,
    pointDiff: 26,
    sessionRank: 1,
    earnedAwards: [],
    awardData: {},
    ...overrides,
  };
}

function match(
  id: string,
  scoreA: number | null,
  scoreB: number | null,
  overrides: Partial<NightRecapMatch> = {}
): NightRecapMatch {
  return {
    id,
    status: "completed",
    teamAScore: scoreA,
    teamBScore: scoreB,
    teamANames: ["Ana", "Ben"],
    teamBNames: ["Cid", "Dee"],
    ...overrides,
  };
}

describe("buildNightRecap — empty night and cancelled matches", () => {
  it("returns an empty recap for a night with no stored rows and no matches", () => {
    expect(buildNightRecap({ statsRows: [], matches: [] })).toEqual({
      isEmpty: true,
      players: [],
      playerCount: 0,
      matchCount: 0,
      totalPoints: 0,
      widestWin: null,
      nightBest: [],
      rareAwards: [],
      milestones: [],
    });
  });

  it("excludes cancelled and pending matches from counts, points and widest win", () => {
    const recap = buildNightRecap({
      statsRows: [stat("p1", "Ana")],
      matches: [
        match("m1", 21, 15),
        match("m2", 30, 0, { status: "cancelled" }),
        match("m3", 21, 0, { status: "pending" }),
      ],
    });

    expect(recap.matchCount).toBe(1);
    expect(recap.totalPoints).toBe(36);
    expect(recap.widestWin).toMatchObject({
      matchId: "m1",
      margin: 6,
      winnerScore: 21,
      loserScore: 15,
      winnerNames: ["Ana", "Ben"],
      loserNames: ["Cid", "Dee"],
    });
    expect(recap.isEmpty).toBe(false);
  });

  it("a night with only cancelled matches is still empty and has no widest win", () => {
    const recap = buildNightRecap({
      statsRows: [],
      matches: [match("c1", 21, 0, { status: "cancelled" })],
    });
    expect(recap.isEmpty).toBe(true);
    expect(recap.matchCount).toBe(0);
    expect(recap.totalPoints).toBe(0);
    expect(recap.widestWin).toBeNull();
  });
});

describe("buildNightRecap — totals and widest win", () => {
  it("sums both teams' points over completed matches and picks the widest margin", () => {
    const recap = buildNightRecap({
      statsRows: [],
      matches: [
        match("m1", 21, 10), // 11
        match("m2", 30, 18), // 12, and the higher winner score
        match("m3", 21, 12), // 9
      ],
    });
    expect(recap.matchCount).toBe(3);
    expect(recap.totalPoints).toBe(112);
    expect(recap.widestWin).toMatchObject({
      matchId: "m2",
      margin: 12,
      winnerScore: 30,
      loserScore: 18,
    });
  });

  it("breaks a margin + winner-score tie by match id and orients the winner names", () => {
    const recap = buildNightRecap({
      statsRows: [],
      matches: [
        match("m-b", 9, 21), // team B won by 12, 21-9
        match("m-a", 21, 9), // team A won by 12, 21-9
      ],
    });
    expect(recap.widestWin).toMatchObject({
      matchId: "m-a",
      margin: 12,
      winnerScore: 21,
      loserScore: 9,
      winnerNames: ["Ana", "Ben"],
      loserNames: ["Cid", "Dee"],
    });
  });

  it("a draw is not a widest win, and string scores coerce", () => {
    const recap = buildNightRecap({
      statsRows: [],
      matches: [
        match("draw", 15, 15),
        { ...match("str", 0, 0), teamAScore: "21", teamBScore: "18" },
      ],
    });
    expect(recap.widestWin).toMatchObject({
      matchId: "str",
      margin: 3,
      winnerScore: 21,
      loserScore: 18,
    });
    expect(recap.totalPoints).toBe(30 + 39);
  });
});

describe("buildNightRecap — players", () => {
  it("sorts players by rank, then games, name and id, coercing numeric strings", () => {
    const recap = buildNightRecap({
      statsRows: [
        stat("p-null", "Zoe", { sessionRank: null, gamesPlayed: "8" }),
        stat("p-3", "Ben", { sessionRank: "3", gamesPlayed: "5" }),
        stat("p-1", "Ana", { sessionRank: "1", gamesPlayed: "6" }),
      ],
      matches: [],
    });

    expect(recap.players.map((player) => player.playerId)).toEqual(["p-1", "p-3", "p-null"]);
    expect(recap.players[2]).toMatchObject({ gamesPlayed: 8, sessionRank: null });
    expect(recap.players[0]).toMatchObject({ gamesPlayed: 6, sessionRank: 1, pointDiff: 26 });
    expect(recap.playerCount).toBe(3);
  });

  it("keeps each player's awards rarest-first and coerces the night-best inputs", () => {
    const recap = buildNightRecap({
      statsRows: [
        stat("p1", "Ana", {
          gamesPlayed: "8",
          winPct: "62.5",
          winStreak: "4",
          earnedAwards: ["glass_half_full", "session_mvp", "point_machine"],
        }),
      ],
      matches: [],
    });
    expect(recap.players[0].awards).toEqual(["session_mvp", "point_machine", "glass_half_full"]);
    expect(recap.nightBest[0]).toMatchObject({
      metric: "most_games",
      value: "8",
      names: ["Ana"],
    });
    expect(recap.nightBest.find((entry) => entry.metric === "win_pct")?.value).toBe("63%");
  });

  it("collapses duplicate player rows by player id instead of counting them twice", () => {
    const recap = buildNightRecap({
      statsRows: [stat("p1", "Ana"), stat("p1", "Ana again")],
      matches: [],
    });
    expect(recap.playerCount).toBe(1);
    expect(recap.players[0].displayName).toBe("Ana again");
  });
});

describe("buildNightRecap — awards and milestones", () => {
  it("takes up to three distinct non-milestone award slugs, rarest first, from the best-ranked player", () => {
    const recap = buildNightRecap({
      statsRows: [
        stat("p1", "Ana", {
          sessionRank: 1,
          earnedAwards: ["solid_outing", "session_mvp", "century_club"],
          awardData: { century_club: { alltime_games: 120 } },
        }),
        stat("p2", "Ben", {
          sessionRank: 2,
          earnedAwards: ["dominant_night", "session_mvp"],
        }),
        stat("p3", "Cid", {
          sessionRank: 3,
          earnedAwards: ["point_machine"],
        }),
      ],
      matches: [],
    });

    expect(recap.rareAwards.map((award) => award.slug)).toEqual([
      "session_mvp",
      "dominant_night",
      "point_machine",
    ]);
    expect(recap.rareAwards[0]).toMatchObject({
      slug: "session_mvp",
      title: "Session MVP",
      playerId: "p1",
      playerName: "Ana",
      rarity: "legendary",
    });
    // The duplicate session_mvp from Ben is not repeated.
    expect(recap.rareAwards).toHaveLength(3);
    // Milestone slugs belong in the milestone section, not the rare-award list.
    expect(recap.rareAwards.some((award) => award.slug === "century_club")).toBe(false);
  });

  it("reads milestones from stored award_data and orders first_to_100, century_club, the_veteran", () => {
    const recap = buildNightRecap({
      statsRows: [
        stat("p1", "Ana", {
          awardData: {
            century_club: { alltime_games: "120" },
            first_to_100: { alltime_games: "120" },
          },
        }),
        stat("p2", "Ben", {
          awardData: { the_veteran: { alltime_games: 250 } },
        }),
      ],
      matches: [],
    });

    expect(recap.milestones).toEqual([
      {
        slug: "first_to_100",
        title: "First to 100",
        playerId: "p1",
        playerName: "Ana",
        alltimeGames: 120,
      },
      {
        slug: "century_club",
        title: "Century Club",
        playerId: "p1",
        playerName: "Ana",
        alltimeGames: 120,
      },
      {
        slug: "the_veteran",
        title: "The Veteran",
        playerId: "p2",
        playerName: "Ben",
        alltimeGames: 250,
      },
    ]);
  });

  it("has no milestones when award_data has none, even if awards were earned", () => {
    const recap = buildNightRecap({
      statsRows: [
        stat("p1", "Ana", {
          earnedAwards: ["century_club"],
          awardData: {},
        }),
      ],
      matches: [],
    });
    expect(recap.milestones).toEqual([]);
  });
});
