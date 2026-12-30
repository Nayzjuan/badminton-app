// @vitest-environment happy-dom
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { YearWrappedShell } from "@/components/year-wrapped/year-wrapped-shell";
import type { YearWrappedData } from "@/lib/year-wrapped-types";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

beforeEach(() => {
  vi.stubGlobal(
    "matchMedia",
    vi.fn().mockImplementation((query: string) => ({
      matches: query === "(prefers-reduced-motion: reduce)",
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }))
  );
  vi.stubGlobal("scrollTo", vi.fn());
});

const zeroData: YearWrappedData = {
  year: 2026,
  clubSlug: "chillax",
  clubName: "Chillax",
  playerId: "player-1",
  playerName: "Stelle",
  sharePath: "/c/chillax/wrapped/year/2026/player-1",
  stats: {
    games: 0,
    wins: 0,
    losses: 0,
    pointsFor: 0,
    pointsAgainst: 0,
    pointDiff: 0,
    winPct: 0,
    sessions: 0,
    activeMonths: 0,
    clubActiveMonths: 0,
    clubPlayers: 0,
    clubMatches: 0,
    longestWinStreak: 0,
    streakStart: null,
    streakEnd: null,
  },
  monthly: Array.from({ length: 12 }, (_, i) => ({
    month: i + 1,
    games: 0,
    wins: 0,
    losses: 0,
    points_for: 0,
    points_against: 0,
    win_pct: 0,
  })),
  topPartners: [],
  topRivals: [],
  honors: [],
};

describe("Year Wrapped reduced motion", () => {
  it("does not open the timed intro when Replay the opening is clicked", () => {
    const { container } = render(
      <YearWrappedShell data={zeroData} autoStart exitHref="/" exitLabel="Home" />
    );

    expect(container.querySelector(".intro")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Replay the opening" }));
    expect(container.querySelector(".intro")).toBeNull();
    expect(window.scrollTo).toHaveBeenCalledWith(0, 0);
  });

  it("zeroes animation and transition delays in the reduced-motion CSS block", () => {
    const css = fs.readFileSync(
      path.join(process.cwd(), "src/components/year-wrapped/year-wrapped.css"),
      "utf8"
    );
    const block =
      css.match(/@media \(prefers-reduced-motion: reduce\) \{\s*\.yw-root \*[\s\S]*?\n\}/)?.[0] ??
      "";
    expect(block).toContain("animation-delay: 0s !important");
    expect(block).toContain("transition-delay: 0s !important");
  });
});
