import { describe, expect, it } from "vitest";
import {
  buildHonorView,
  buildHonorViews,
  formatMonthName,
  formatPercent,
  formatShortDate,
  formatStreakRange,
  formatWholeNumber,
  parseSnapshotDate,
  plural,
  volumeTierForGames,
  VOLUME_HONORS,
} from "@/lib/year-wrapped-honors";
import type { YearWrappedHonor } from "@/lib/year-wrapped-types";

describe("Year Wrapped honor display helpers", () => {
  it("maps all five volume thresholds at their boundaries", () => {
    expect(volumeTierForGames(0)).toBe("season_starter");
    expect(volumeTierForGames(49)).toBe("season_starter");
    expect(volumeTierForGames(50)).toBe("on_the_board");
    expect(volumeTierForGames(99)).toBe("on_the_board");
    expect(volumeTierForGames(100)).toBe("century_season");
    expect(volumeTierForGames(199)).toBe("century_season");
    expect(volumeTierForGames(200)).toBe("double_century");
    expect(volumeTierForGames(299)).toBe("double_century");
    expect(volumeTierForGames(300)).toBe("iron_court");
    expect(volumeTierForGames(302)).toBe("iron_court");

    expect(Object.keys(VOLUME_HONORS)).toEqual([
      "season_starter",
      "on_the_board",
      "century_season",
      "double_century",
      "iron_court",
    ]);
  });

  it("renders the mock's six honors from slugs, with titles and data kept in code", () => {
    const volume = buildHonorView({
      slug: "volume",
      data: { tier: "iron_court", games: 302 },
    });
    expect(volume).toMatchObject({
      title: "Iron Court",
      category: "Volume",
      description: "You basically moved in.",
      value: "302",
      unit: "games",
      rarity: "legendary",
      icon: "medal",
      wide: true,
    });

    const values = [
      buildHonorView({
        slug: "night_of_year",
        data: { wins: 7, losses: 0, date: "2026-07-25" },
      }),
      buildHonorView({
        slug: "longest_night",
        data: { games: 8, date: "2026-07-04" },
      }),
      buildHonorView({
        slug: "best_month",
        data: { month: 7, games: 41, win_pct: 80.5 },
      }),
      buildHonorView({
        slug: "closest_win",
        data: {
          points_for: 31,
          points_against: 30,
          margin: 1,
          date: "2026-12-05",
        },
      }),
      buildHonorView({
        slug: "biggest_blowout",
        data: {
          points_for: 31,
          points_against: 12,
          margin: 19,
          date: "2026-06-25",
        },
      }),
    ];

    expect(values[0]).toMatchObject({
      title: "Night of the Year",
      category: "Peak night",
      description: "7–0 on 25 Jul. A perfect night.",
    });
    expect(values[1]).toMatchObject({
      title: "Longest Night",
      description: "8 games on 4 Jul. You stayed for every one.",
    });
    expect(values[2]).toMatchObject({
      title: "Best Month",
      description: "July. 80.5% across 41 games.",
    });
    expect(values[3]).toMatchObject({
      title: "Closest Win",
      description: "31–30 on 5 Dec. One point was enough.",
    });
    expect(values[4]).toMatchObject({
      title: "Biggest Blowout",
      description: "31–12 on 25 Jun. A statement win.",
      value: "19",
      unit: "point margin",
      wide: true,
      rarity: "legendary",
    });
  });

  it("handles a non-perfect night and a non-one-point closest win with honest copy", () => {
    expect(
      buildHonorView({
        slug: "night_of_year",
        data: { wins: 6, losses: 1, date: "2026-06-25" },
      }).description
    ).toBe("6–1 on 25 Jun. A night to remember.");
    expect(
      buildHonorView({
        slug: "closest_win",
        data: { points_for: 31, points_against: 28, margin: 3, date: "2026-06-25" },
      }).description
    ).toBe("31–28 on 25 Jun. A photo finish.");
  });

  it("uses third-person public honor copy and singular units", () => {
    const volume = buildHonorView(
      { slug: "volume", data: { tier: "season_starter", games: 1 } },
      { viewerMode: "public", playerName: "Stelle" }
    );
    expect(volume.description).toBe("Stelle put their first games in the book.");
    expect(volume.unit).toBe("game");

    for (const tier of [
      "season_starter",
      "on_the_board",
      "century_season",
      "double_century",
      "iron_court",
    ] as const) {
      const view = buildHonorView(
        { slug: "volume", data: { tier, games: 1 } },
        { viewerMode: "public", playerName: "Stelle" }
      );
      expect(view.description).not.toMatch(/\byou\b/i);
    }

    expect(
      buildHonorView(
        { slug: "volume", data: { tier: "iron_court", games: 1 } },
        { viewerMode: "public", playerName: "Stelle" }
      ).description
    ).toBe("Stelle basically moved in.");
    expect(
      buildHonorView(
        { slug: "longest_night", data: { games: 1, date: "2026-06-25" } },
        { viewerMode: "public", playerName: "Stelle" }
      ).description
    ).toBe("1 game on 25 Jun. Stelle stayed for every one.");
    expect(
      buildHonorView({ slug: "longest_night", data: { games: 1, date: "2026-06-25" } }).description
    ).toBe("1 game on 25 Jun. You stayed for every one.");
    expect(
      buildHonorView({
        slug: "best_month",
        data: { month: 7, games: 1, win_pct: 80.5 },
      }).description
    ).toBe("July. 80.5% across 1 game.");
    expect(plural(1, "game")).toBe("game");
    expect(plural(2, "game")).toBe("games");
    expect(plural(1, "match")).toBe("match");
    expect(plural(0, "match")).toBe("matches");
    expect(plural(2, "match")).toBe("matches");
    expect(plural(2, "loss")).toBe("losses");
  });

  it("sorts honors in canonical family order regardless of stored order", () => {
    const stored: YearWrappedHonor[] = [
      { slug: "biggest_blowout", data: {} },
      { slug: "volume", data: { tier: "season_starter", games: 7 } },
      { slug: "best_month", data: { month: 1, games: 12, win_pct: 50 } },
    ];
    expect(buildHonorViews(stored).map((h) => h.slug)).toEqual([
      "volume",
      "best_month",
      "biggest_blowout",
    ]);
  });

  it("formats dates, percentages, months and numbers without local-timezone drift", () => {
    expect(formatShortDate("2026-12-05")).toBe("5 Dec");
    expect(parseSnapshotDate("2026-07-25")).toEqual({ year: 2026, month: 7, day: 25 });
    expect(formatMonthName(7)).toBe("July");
    expect(formatMonthName(0)).toBe("");
    expect(formatPercent(80.5)).toBe("80.5%");
    expect(formatPercent(66.666, 1)).toBe("66.7%");
    expect(formatWholeNumber(1919)).toBe("1,919");
    expect(formatStreakRange("2026-07-04", "2026-07-04")).toBe("4 Jul 2026");
    expect(formatStreakRange("2026-07-23", "2026-08-06")).toBe("23 Jul → 6 Aug 2026");
  });
});
