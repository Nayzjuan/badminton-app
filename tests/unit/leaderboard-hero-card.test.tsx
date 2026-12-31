// @vitest-environment happy-dom

import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { LeaderboardHeroCard } from "@/components/leaderboard/leaderboard-hero-card";
import type { AnnualLeaderboardRow } from "@/types/leaderboard";

function annualRow(overrides: Partial<AnnualLeaderboardRow> = {}): AnnualLeaderboardRow {
  const base: AnnualLeaderboardRow = {
    player_id: "00000000-0000-4000-8000-000000000001",
    display_name: "At Ninety Nine",
    games_played: 99,
    wins: 68,
    losses: 31,
    points_for: 1400,
    points_against: 1200,
    point_diff: 200,
    win_pct: 68.686868,
    rank: 1,
    win_streak: 0,
    rank_movement: null,
    vip_tag: null,
    vip_theme: null,
    score: 68,
    score_mode: "wins",
    raw_win_pct: 68.686868,
  };
  return { ...base, ...overrides };
}

describe("LeaderboardHeroCard — annual scope", () => {
  it("shows the score, mode, rank, record, and player total", () => {
    render(<LeaderboardHeroCard row={annualRow()} totalPlayers={327} scope="annual" year={2026} />);

    expect(
      screen.getByLabelText("Your current rank: #1 of 327 players, score 68.00 wins")
    ).toBeTruthy();
    expect(screen.getByText("#1")).toBeTruthy();
    expect(screen.getByText("68.00")).toBeTruthy();
    expect(screen.getByText("wins")).toBeTruthy();
    expect(screen.getByText("of 327")).toBeTruthy();
    expect(screen.getByText("99 GP")).toBeTruthy();
  });

  it("labels a 100-game player as win-percentage scoring", () => {
    render(
      <LeaderboardHeroCard
        row={annualRow({
          games_played: 100,
          wins: 68,
          losses: 32,
          score_mode: "win_pct",
          win_pct: 68,
          raw_win_pct: 68,
        })}
        totalPlayers={327}
        scope="annual"
        year={2026}
      />
    );

    expect(screen.getByText("win %")).toBeTruthy();
    expect(screen.getByLabelText(/score 68\.00 win %/)).toBeTruthy();
  });

  it("uses a year-specific zero-games state and never shows a minimum-games prompt", () => {
    render(<LeaderboardHeroCard row={null} totalPlayers={327} scope="annual" year={2026} />);

    expect(screen.getByText("You haven't completed a game in 2026 yet")).toBeTruthy();
    expect(screen.getByText("Complete a match to enter the 2026 leaderboard")).toBeTruthy();
    expect(screen.queryByText(/play \d+ more games/i)).toBeNull();
  });
});
