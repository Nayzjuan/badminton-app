import { describe, expect, it } from "vitest";
import { shareCardFootLine, shareTextFor } from "@/components/year-wrapped/year-wrapped-share";
import type { YearWrappedData } from "@/lib/year-wrapped-types";

function dataWith(games: number, sessions = games, activeMonths = 1): YearWrappedData {
  return {
    playerName: "Stelle",
    year: 2026,
    stats: { games, sessions, activeMonths },
  } as unknown as YearWrappedData;
}

describe("Year Wrapped share copy", () => {
  it("pluralizes share text for self and public shares", () => {
    expect(shareTextFor(dataWith(1))).toBe("I played 1 game in 2026. 🏸");
    expect(shareTextFor(dataWith(1), { publicView: true })).toBe(
      "Stelle played 1 game in 2026. 🏸"
    );
    expect(shareTextFor(dataWith(2))).toBe("I played 2 games in 2026. 🏸");
    expect(shareTextFor(dataWith(2), { publicView: true })).toBe(
      "Stelle played 2 games in 2026. 🏸"
    );
  });

  it("uses the right zero-game share copy", () => {
    expect(shareTextFor(dataWith(0, 0))).toBe("Here's my 2026 Year Wrapped. 🏸");
    expect(shareTextFor(dataWith(0, 0), { publicView: true })).toBe(
      "Stelle’s 2026 Year Wrapped. 🏸"
    );
  });

  it("uses singular session and month units on the share card", () => {
    expect(shareCardFootLine(dataWith(1, 1, 1))).toBe("1 SESSION · 1 MONTH");
    expect(shareCardFootLine(dataWith(2, 2, 3))).toBe("2 SESSIONS · 3 MONTHS");
  });
});
