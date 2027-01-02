// @vitest-environment happy-dom
// ============================================================
// LeaderboardPage — lens selector and Momentum surface
// ============================================================

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { LeaderboardPage } from "@/components/leaderboard/leaderboard-page";
import { momentumRows } from "@/lib/leaderboard-lens";
import type { UseLeaderboardResult } from "@/hooks/use-leaderboard";
import type { LeaderboardRow } from "@/types/leaderboard";

const pageState = vi.hoisted(() => ({
  hook: null as unknown as UseLeaderboardResult,
}));

vi.mock("@/hooks/use-leaderboard", () => ({
  useLeaderboard: () => pageState.hook,
}));

function row(overrides: Partial<LeaderboardRow> = {}): LeaderboardRow {
  return {
    player_id: "p",
    display_name: "Player",
    games_played: 5,
    wins: 0,
    losses: 0,
    points_for: 0,
    points_against: 0,
    point_diff: 0,
    win_pct: 50,
    rank: 1,
    win_streak: 0,
    rank_movement: null,
    vip_tag: null,
    vip_theme: null,
    ...overrides,
  };
}

const ROWS = [
  row({ player_id: "low", display_name: "Low", win_streak: 1, wins: 99, rank: 1 }),
  row({ player_id: "a", display_name: "Alice", win_streak: 4, wins: 5, rank: 2 }),
  row({ player_id: "b", display_name: "Zed", win_streak: 4, wins: 5, rank: 3 }),
  row({ player_id: "d", display_name: "Dana", win_streak: 2, wins: 9, rank: 4 }),
];

function makeHook(overrides: Partial<UseLeaderboardResult> = {}): UseLeaderboardResult {
  const lens = overrides.lens ?? "standings";
  return {
    scopeTab: "session",
    setScopeTab: vi.fn(),
    lens,
    setLens: vi.fn(),
    lenses: ["standings", "momentum"],
    activeSessionId: "sess-1",
    activeSessionName: "Tuesday Session",
    handleSessionPick: vi.fn(),
    handleClearSession: vi.fn(),
    sessionRows: ROWS,
    monthlyRows: [],
    annualRows: [],
    activeMonth: { year: 2026, month: 12 },
    availableMonths: [],
    handleMonthPick: vi.fn(),
    annualYear: 2026,
    availableYears: [2026],
    followsCurrentYear: true,
    handleYearPick: vi.fn(),
    annualEmptyReason: null,
    sessionLoading: false,
    monthlyLoading: false,
    annualLoading: false,
    error: null,
    flashedIds: new Set(),
    myStats: null,
    myStatsLoading: false,
    activeRows: lens === "momentum" ? momentumRows(ROWS) : ROWS,
    activeLoading: false,
    minGP: 1,
    myRow: null,
    handleRefresh: vi.fn(),
    ...overrides,
  };
}

describe("LeaderboardPage — lens selector", () => {
  beforeEach(() => {
    pageState.hook = makeHook();
  });

  it("renders the quiet lens tabs on session scope and handles click and arrow keys", () => {
    const setLens = vi.fn();
    pageState.hook = makeHook({ setLens });

    render(<LeaderboardPage currentUserId={null} variant="standalone" />);

    expect(screen.getByRole("tablist", { name: "Leaderboard lens" })).toBeTruthy();
    const standings = screen.getByRole("tab", { name: "Standings" });
    const momentum = screen.getByRole("tab", { name: "Momentum" });
    expect(standings.getAttribute("aria-selected")).toBe("true");

    fireEvent.click(momentum);
    expect(setLens).toHaveBeenCalledWith("momentum");

    fireEvent.keyDown(standings, { key: "ArrowRight" });
    expect(setLens).toHaveBeenLastCalledWith("momentum");
  });

  it("wraps keyboard focus to the previous lens and focuses it", () => {
    const setLens = vi.fn();
    pageState.hook = makeHook({ lens: "momentum", setLens });

    render(<LeaderboardPage currentUserId={null} variant="standalone" />);

    const momentum = screen.getByRole("tab", { name: "Momentum" });
    fireEvent.keyDown(momentum, { key: "ArrowLeft" });
    expect(setLens).toHaveBeenCalledWith("standings");
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Standings" }));
  });

  it("hides the selector when a scope has only Standings", () => {
    pageState.hook = makeHook({
      scopeTab: "monthly",
      lenses: ["standings"],
      sessionRows: ROWS,
      monthlyRows: ROWS,
      activeRows: ROWS,
    });

    render(<LeaderboardPage currentUserId={null} variant="standalone" />);

    expect(screen.queryByRole("tablist", { name: "Leaderboard lens" })).toBeNull();
  });

  it("renders only streaks of 2+ in Momentum and still works logged out", () => {
    pageState.hook = makeHook({ lens: "momentum" });

    render(<LeaderboardPage currentUserId={null} variant="standalone" />);

    expect(screen.getByRole("table", { name: "Momentum leaderboard" })).toBeTruthy();
    expect(screen.getByText("Alice")).toBeTruthy();
    expect(screen.getByText("Zed")).toBeTruthy();
    expect(screen.getByText("Dana")).toBeTruthy();
    expect(screen.queryByText("Low")).toBeNull();
    expect(screen.queryByLabelText(/Your current rank/)).toBeNull();
  });

  it("shows the exact Momentum empty state", () => {
    pageState.hook = makeHook({ lens: "momentum", activeRows: [] });

    render(<LeaderboardPage currentUserId={null} variant="standalone" />);

    expect(
      screen.getByText("No one's on a run yet. Two straight wins gets you here.")
    ).toBeTruthy();
  });
});
