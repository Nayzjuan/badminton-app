import { describe, expect, it } from "vitest";
import {
  buildShareCardModel,
  fitShareCardText,
  shareCardSessionsLine,
} from "@/lib/year-wrapped-share-card";
import type { YearWrappedData } from "@/lib/year-wrapped-types";

const monthly = Array.from({ length: 12 }, (_, i) => ({
  month: i + 1,
  games: i >= 3 ? (i === 9 ? 55 : 20) : 0,
  wins: i >= 3 ? 12 : 0,
  losses: i >= 3 ? 8 : 0,
  points_for: 0,
  points_against: 0,
  win_pct: i >= 3 ? 60 : 0,
}));

function makeData(overrides: Partial<YearWrappedData> = {}): YearWrappedData {
  return {
    year: 2026,
    clubSlug: "chillax",
    clubName: "Chillax",
    playerId: "player-1",
    playerName: "Stelle",
    sharePath: "/c/chillax/wrapped/year/2026/player-1",
    stats: {
      games: 302,
      wins: 207,
      losses: 95,
      pointsFor: 8791,
      pointsAgainst: 7914,
      pointDiff: 877,
      winPct: 68.5,
      sessions: 51,
      activeMonths: 9,
      clubActiveMonths: 9,
      clubPlayers: 327,
      clubMatches: 1919,
      longestWinStreak: 13,
      streakStart: "2026-07-23",
      streakEnd: "2026-08-06",
    },
    monthly,
    topPartners: [
      {
        player_id: "p1",
        name: "Frank",
        games: 26,
        wins: 18,
        losses: 8,
        win_pct: 69.2,
        sessions: 19,
      },
    ],
    topRivals: [
      {
        player_id: "r1",
        name: "Veejay Banda",
        games: 56,
        wins: 44,
        losses: 12,
        win_pct: 78.6,
        sessions: 34,
      },
    ],
    honors: [
      { slug: "volume", data: { tier: "iron_court", games: 302 } },
      {
        slug: "night_of_year",
        data: { wins: 7, losses: 0, date: "2026-07-25", games: 7 },
      },
      { slug: "longest_night", data: { games: 8, date: "2026-07-04" } },
      { slug: "best_month", data: { month: 7, games: 41, win_pct: 80.5 } },
      {
        slug: "closest_win",
        data: { points_for: 31, points_against: 30, margin: 1, date: "2026-12-05" },
      },
      {
        slug: "biggest_blowout",
        data: { points_for: 31, points_against: 12, margin: 19, date: "2026-06-25" },
      },
    ],
    ...overrides,
  };
}

describe("Year Wrapped share card model", () => {
  it("summarizes every chapter instead of repeating the opening card", () => {
    const card = buildShareCardModel(makeData());
    expect(card.games).toBe(302);
    expect(card.gamesLabel).toBe("games played");
    expect(card.record).toBe("207–95");
    expect(card.winPct).toBe("68.5%");
    expect(card.volumeTitle).toBe("Iron Court");
    expect(card.sessionsLine).toBe("51 sessions · 9 months");
    expect(card.rows).toEqual([
      { label: "Busiest", value: "October · 55", sub: null },
      { label: "Streak", value: "13 wins", sub: "23 Jul → 6 Aug 2026" },
      { label: "Partner", value: "Frank", sub: "26 games · 18–8" },
      { label: "Rival", value: "Veejay Banda", sub: "56 games · 44–12" },
    ]);
    expect(card.honors.map((h) => h.title)).toEqual([
      "Night of the Year",
      "Longest Night",
      "Best Month",
      "Closest Win",
      "Biggest Blowout",
    ]);
    expect(card.honors.map((h) => h.detail)).toEqual([
      "7–0 · 25 Jul",
      "8 games · 4 Jul",
      "July · 80.5%",
      "31–30",
      "31–12",
    ]);
    expect(card.honors.some((h) => h.slug === "volume")).toBe(false);
    const october = card.months.find((m) => m.month === 10);
    expect(october?.peak).toBe(true);
    expect(october?.height).toBe(1);
    expect(card.months[0]?.games).toBe(0);
    expect(card.months[0]?.height).toBe(0);
  });

  it("keeps a zero-game recap empty instead of inventing people or honors", () => {
    const card = buildShareCardModel(
      makeData({
        stats: {
          ...makeData().stats,
          games: 0,
          wins: 0,
          losses: 0,
          winPct: 0,
          sessions: 0,
          activeMonths: 0,
          longestWinStreak: 0,
          streakStart: null,
          streakEnd: null,
        },
        monthly: monthly.map((m) => ({ ...m, games: 0, wins: 0, losses: 0, win_pct: 0 })),
        topPartners: [],
        topRivals: [],
        honors: [],
      })
    );
    expect(card.volumeTitle).toBe("2026 Wrapped");
    expect(card.sessionsLine).toBe("0 sessions · 0 months");
    expect(card.rows).toEqual([]);
    expect(card.honors).toEqual([]);
    expect(card.months.every((m) => m.games === 0 && !m.peak)).toBe(true);
  });

  it("truncates fitted canvas text on grapheme boundaries", () => {
    const racket = "A".repeat(57) + "\u{1F3F8}B";
    const fitted = fitShareCardText((text) => text.length * 12, racket, 708);
    expect(fitted.isWellFormed()).toBe(true);
    expect(fitted.endsWith("…")).toBe(true);
  });

  it("names a partial season against the club's active months", () => {
    expect(
      shareCardSessionsLine(
        makeData({
          stats: { ...makeData().stats, sessions: 12, activeMonths: 4, clubActiveMonths: 9 },
        })
      )
    ).toBe("12 sessions · 4 of 9 months");
  });
});
