// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  makeShareCardBlob,
  shareCardFootLine,
  shareTextFor,
  shareYearWrapped,
} from "@/components/year-wrapped/year-wrapped-share";
import type { YearWrappedData } from "@/lib/year-wrapped-types";

function dataWith(games: number, sessions = games, activeMonths = 1): YearWrappedData {
  return {
    playerName: "Stelle",
    year: 2026,
    stats: { games, sessions, activeMonths, wins: 1, losses: 0, winPct: 100 },
    monthly: [],
    honors: [],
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

  it("names a partial season against the club's active months", () => {
    const data = dataWith(12, 12, 4);
    data.stats.clubActiveMonths = 9;
    expect(shareCardFootLine(data)).toBe("12 SESSIONS · 4 OF 9 MONTHS");
  });

  it("appends the public share URL when one is provided", () => {
    const url = "https://app.example/c/chillax/wrapped/year/2026/player-1";
    expect(shareTextFor(dataWith(2), { url })).toBe(`I played 2 games in 2026. 🏸\n${url}`);
    expect(shareTextFor(dataWith(2), { publicView: true, url })).toBe(
      `Stelle played 2 games in 2026. 🏸\n${url}`
    );
  });
});

describe("shareYearWrapped payload", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("puts the public URL in share text once, not also as url", async () => {
    const ctx = new Proxy(
      {},
      {
        get(_target, prop) {
          if (prop === "measureText") return () => ({ width: 12 });
          if (prop === "createRadialGradient") return () => ({ addColorStop() {} });
          return () => {};
        },
        set() {
          return true;
        },
      }
    );
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as never);
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (cb) {
      cb(new Blob(["png"], { type: "image/png" }));
    });
    Object.defineProperty(document, "fonts", {
      configurable: true,
      value: { ready: Promise.resolve() },
    });

    const share = vi.fn<(data: ShareData) => Promise<void>>(async () => {});
    Object.defineProperty(navigator, "canShare", {
      configurable: true,
      value: vi.fn(() => true),
    });
    Object.defineProperty(navigator, "share", { configurable: true, value: share });

    const url = "https://app.example/c/chillax/wrapped/year/2026/player-1";
    const outcome = await shareYearWrapped(dataWith(2), { url });
    expect(outcome).toBe("shared");
    const payload = share.mock.calls[0][0];
    expect(payload.url).toBeUndefined();
    expect(payload.text).toContain(url);
    expect(payload.text?.split(url).length).toBe(2);
  });

  it("draws a recap of every chapter onto the share PNG", async () => {
    const texts: string[] = [];
    const ctx = new Proxy(
      {},
      {
        get(_target, prop) {
          if (prop === "measureText") return (text: string) => ({ width: String(text).length * 8 });
          if (prop === "createRadialGradient") return () => ({ addColorStop() {} });
          if (prop === "fillText") {
            return (text: string) => {
              texts.push(String(text));
            };
          }
          return () => {};
        },
        set() {
          return true;
        },
      }
    );
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as never);
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (cb) {
      cb(new Blob(["png"], { type: "image/png" }));
    });
    Object.defineProperty(document, "fonts", {
      configurable: true,
      value: { ready: Promise.resolve() },
    });

    const blob = await makeShareCardBlob({
      playerName: "Stelle",
      year: 2026,
      clubName: "Chillax",
      stats: {
        games: 302,
        wins: 207,
        losses: 95,
        winPct: 68.5,
        sessions: 51,
        activeMonths: 9,
        clubActiveMonths: 9,
        longestWinStreak: 13,
        streakStart: "2026-07-23",
        streakEnd: "2026-08-06",
      },
      monthly: Array.from({ length: 12 }, (_, i) => ({
        month: i + 1,
        games: i === 9 ? 55 : i >= 3 ? 20 : 0,
      })),
      topPartners: [{ name: "Frank", games: 26, wins: 18, losses: 8 }],
      topRivals: [{ name: "Veejay Banda", games: 56, wins: 44, losses: 12 }],
      honors: [
        { slug: "volume", data: { tier: "iron_court", games: 302 } },
        { slug: "night_of_year", data: { wins: 7, losses: 0, date: "2026-07-25" } },
        { slug: "longest_night", data: { games: 8, date: "2026-07-04" } },
        { slug: "best_month", data: { month: 7, games: 41, win_pct: 80.5 } },
      ],
    } as unknown as YearWrappedData);

    expect(blob).toBeInstanceOf(Blob);
    const drawn = texts.join("\n");
    expect(drawn).toContain("STELLE");
    expect(drawn).toContain("YEAR WRAPPED");
    expect(drawn).toContain("IRON COURT");
    expect(drawn).toContain("302");
    expect(drawn).toContain("207–95");
    expect(drawn).toContain("68.5%");
    expect(drawn).toContain("51 SESSIONS · 9 MONTHS");
    expect(drawn).toContain("BUSIEST");
    expect(drawn).toContain("October · 55");
    expect(drawn).toContain("STREAK");
    expect(drawn).toContain("13 wins");
    expect(drawn).toContain("PARTNER");
    expect(drawn).toContain("Frank");
    expect(drawn).toContain("RIVAL");
    expect(drawn).toContain("Veejay Banda");
    expect(drawn).toContain("NIGHT OF THE YEAR");
    expect(drawn).toContain("LONGEST NIGHT");
    expect(drawn).toContain("BEST MONTH");
    expect(drawn).not.toContain("GAMES PLAYED\nGAMES PLAYED");
  });
});
