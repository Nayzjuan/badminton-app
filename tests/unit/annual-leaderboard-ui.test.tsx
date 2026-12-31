// @vitest-environment happy-dom

import { describe, it, expect } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { AnnualLeaderboard } from "@/components/leaderboard/annual-leaderboard";
import { rankAnnualLeaderboard } from "@/lib/annual-leaderboard";
import type { AnnualLeaderboardEntry, AnnualLeaderboardRow } from "@/types/leaderboard";

function entry(
  index: number,
  overrides: Partial<AnnualLeaderboardEntry> = {}
): AnnualLeaderboardEntry {
  const playerId = `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`;
  return {
    player_id: playerId,
    display_name: `Player ${String(index + 1).padStart(3, "0")}`,
    games_played: 1,
    wins: 1,
    losses: 0,
    points_for: 21,
    points_against: 10,
    point_diff: 11,
    ...overrides,
  };
}

function rankedWithVip(entries: AnnualLeaderboardEntry[]): AnnualLeaderboardRow[] {
  return rankAnnualLeaderboard(entries).map((row) => ({
    ...row,
    vip_tag: null,
    vip_theme: null,
  }));
}

describe("AnnualLeaderboard", () => {
  it("renders every ranked player and preserves the podium when searching", () => {
    const rows = Array.from(
      { length: 327 },
      (_, index) =>
        ({
          ...entry(index),
          rank: index + 1,
          score: 1,
          score_mode: "wins",
          raw_win_pct: 100,
          win_pct: 100,
          win_streak: 0,
          rank_movement: null,
          vip_tag: null,
          vip_theme: null,
        }) satisfies AnnualLeaderboardRow
    );

    render(<AnnualLeaderboard year={2026} rows={rows} currentUserId={null} />);

    const table = screen.getByRole("table");
    expect(within(table).getAllByRole("row")).toHaveLength(328);
    expect(screen.getByText("327 players")).toBeTruthy();

    const podium = screen.getByText("Top 3").closest("section");
    expect(podium).not.toBeNull();
    expect(within(podium!).getByText("Player 001")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Find a player"), {
      target: { value: "Player 300" },
    });

    expect(screen.getByText("1 of 327 players")).toBeTruthy();
    expect(within(table).getAllByRole("row")).toHaveLength(2);
    expect(within(podium!).getByText("Player 001")).toBeTruthy();
    expect(within(table).getByText("Player 300")).toBeTruthy();
    expect(within(table).getByText("300")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Find a player"), { target: { value: "nobody" } });
    expect(screen.getByText("No players match “nobody”.")).toBeTruthy();
  });

  it("labels tied podium players from row.rank, not from visual slots", () => {
    const rows = [
      { ...entry(0), rank: 1, score: 2, score_mode: "wins" as const, raw_win_pct: 100 },
      { ...entry(1), rank: 1, score: 2, score_mode: "wins" as const, raw_win_pct: 100 },
      { ...entry(2), rank: 1, score: 2, score_mode: "wins" as const, raw_win_pct: 100 },
    ].map((row) => ({
      ...row,
      win_pct: 100,
      win_streak: 0,
      rank_movement: null,
      vip_tag: null,
      vip_theme: null,
    })) satisfies AnnualLeaderboardRow[];

    render(<AnnualLeaderboard year={2026} rows={rows} currentUserId={null} />);
    const podium = screen.getByText("Top 3").closest("section")!;
    expect(within(podium).getAllByText("#1")).toHaveLength(3);
  });

  it("shows wins and win-% modes and explains a display-score collision", () => {
    const rows = rankedWithVip([
      entry(0, { display_name: "Ninety Nine", games_played: 99, wins: 68, losses: 31 }),
      entry(1, { display_name: "One Hundred", games_played: 100, wins: 68, losses: 32 }),
    ]);

    render(<AnnualLeaderboard year={2026} rows={rows} currentUserId={null} />);

    expect(screen.getAllByText("wins").length).toBeGreaterThan(0);
    expect(screen.getAllByText("win %").length).toBeGreaterThan(0);
    expect(
      screen.getByText("#1 is ahead by win %: 68/99 (68.6869%) vs 68/100 (68.0000%)")
    ).toBeTruthy();
  });

  it("explains a raw-win-percentage tie using point differential", () => {
    const rows = rankedWithVip([
      entry(0, {
        display_name: "Higher Diff",
        games_played: 2,
        wins: 0,
        points_for: 20,
        points_against: 10,
        point_diff: 10,
      }),
      entry(1, {
        display_name: "Lower Diff",
        games_played: 2,
        wins: 0,
        points_for: 20,
        points_against: 15,
        point_diff: 5,
      }),
    ]);

    render(<AnnualLeaderboard year={2026} rows={rows} currentUserId={null} />);

    expect(screen.getByText("#1 is ahead by point differential: +10 vs +5")).toBeTruthy();
    expect(screen.getAllByText("0.00").length).toBeGreaterThan(0);
  });

  it("shows the 99-game switch hint, score mode, and no minimum-games copy", () => {
    const rows = rankedWithVip([
      entry(0, {
        display_name: "At Ninety Nine",
        games_played: 99,
        wins: 68,
        losses: 31,
      }),
    ]);
    const { container } = render(
      <AnnualLeaderboard year={2026} rows={rows} currentUserId={rows[0].player_id} />
    );

    expect(screen.getByText("One more completed game switches you to win % scoring.")).toBeTruthy();
    expect(screen.getByText("How ranking works")).toBeTruthy();
    expect(
      screen.getByText(/Every player with at least one completed game is included/)
    ).toBeTruthy();
    expect(container.textContent).not.toMatch(/minimum games|play \d+ more games/i);
    expect(screen.getAllByText("99 GP · 68W–31L").length).toBeGreaterThan(0);
  });

  it("renders a VIP badge from the caller-provided annual row", () => {
    const rows = rankedWithVip([entry(0)]).map((row) => ({
      ...row,
      vip_tag: "MVP",
      vip_theme: "cyber-neon",
    }));

    render(<AnnualLeaderboard year={2026} rows={rows} currentUserId={null} />);

    expect(screen.getAllByText("MVP")).toHaveLength(2);
  });
});
