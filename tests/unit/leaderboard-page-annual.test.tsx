// @vitest-environment happy-dom

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { LeaderboardPage } from "@/components/leaderboard/leaderboard-page";
import type { UseLeaderboardResult } from "@/hooks/use-leaderboard";

const pageState = vi.hoisted(() => ({
  hook: null as unknown as UseLeaderboardResult,
}));

vi.mock("@/hooks/use-leaderboard", () => ({
  useLeaderboard: () => pageState.hook,
}));

function makeHook(overrides: Partial<UseLeaderboardResult> = {}): UseLeaderboardResult {
  return {
    scopeTab: "annual",
    setScopeTab: vi.fn(),
    lens: "standings",
    setLens: vi.fn(),
    lenses: ["standings"],
    activeSessionId: null,
    activeSessionName: undefined,
    handleSessionPick: vi.fn(),
    handleClearSession: vi.fn(),
    sessionRows: [],
    monthlyRows: [],
    annualRows: [],
    activeMonth: { year: 2026, month: 12 },
    availableMonths: [],
    handleMonthPick: vi.fn(),
    annualYear: 2026,
    availableYears: [2026],
    followsCurrentYear: true,
    handleYearPick: vi.fn(),
    annualEmptyReason: "no_data",
    sessionLoading: false,
    monthlyLoading: false,
    annualLoading: false,
    error: null,
    flashedIds: new Set(),
    myStats: null,
    myStatsLoading: false,
    activeRows: [],
    activeLoading: false,
    minGP: null,
    myRow: null,
    handleRefresh: vi.fn(),
    ...overrides,
  };
}

beforeEach(() => {
  pageState.hook = makeHook();
});

describe("LeaderboardPage — annual scope", () => {
  it("uses the year as the tab label and gives logged-out visitors a sign-in reason", () => {
    pageState.hook = makeHook({ annualEmptyReason: "unauthenticated" });

    render(<LeaderboardPage currentUserId={null} variant="standalone" />);

    expect(screen.getByRole("tab", { name: "2026" })).toBeTruthy();
    expect(screen.queryByRole("tab", { name: /all-time/i })).toBeNull();
    expect(screen.getByText("Sign in to see the 2026 leaderboard.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Refresh leaderboard" })).toBeNull();
  });

  it("shows the join-club reason without a zero-games hero card", () => {
    pageState.hook = makeHook({ annualEmptyReason: "no_clubs" });

    render(<LeaderboardPage currentUserId="user-without-club" variant="standalone" />);

    expect(screen.getByText("Join a club to see its 2026 leaderboard.")).toBeTruthy();
    expect(screen.queryByText(/haven't completed a game/i)).toBeNull();
  });

  it("shows no-data copy, keeps retry, and renders a year selector when a past year exists", () => {
    const handleYearPick = vi.fn();
    const handleRefresh = vi.fn();
    pageState.hook = makeHook({
      annualYear: 2026,
      availableYears: [2026, 2025],
      annualEmptyReason: "no_data",
      handleYearPick,
      handleRefresh,
    });

    render(<LeaderboardPage currentUserId="player" variant="standalone" />);

    expect(screen.getByText("No completed games in 2026 yet.")).toBeTruthy();
    const yearSelect = screen.getByLabelText("Season");
    fireEvent.change(yearSelect, { target: { value: "2025" } });
    expect(handleYearPick).toHaveBeenCalledWith(2025);

    fireEvent.click(screen.getByRole("button", { name: "Refresh leaderboard" }));
    expect(handleRefresh).toHaveBeenCalledTimes(1);
  });

  it("renders the annual skeleton instead of an empty state while loading", () => {
    pageState.hook = makeHook({
      annualLoading: true,
      activeLoading: true,
      annualEmptyReason: null,
      activeRows: [],
    });

    render(<LeaderboardPage currentUserId="player" variant="standalone" />);

    expect(screen.getByText("Loading the 2026 leaderboard")).toBeTruthy();
    expect(screen.queryByText("No completed games in 2026 yet.")).toBeNull();
  });
});
