// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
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
});
