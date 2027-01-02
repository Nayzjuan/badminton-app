// @vitest-environment happy-dom
// ============================================================
// WrappedShell — dismiss failure/rejection shows an alert and lets the player retry
// ============================================================
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const { push, dismiss } = vi.hoisted(() => ({
  push: vi.fn(),
  dismiss: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push }),
  usePathname: () => "/wrapped/session-1/player-1",
}));
vi.mock("@/hooks/use-club-slug", () => ({ useClubSlug: () => null }));
vi.mock("@/app/actions/wrapped", () => ({ dismissWrappedIntro: dismiss }));
vi.mock("@/components/wrapped/wrapped-intro", () => ({ WrappedIntro: () => null }));
vi.mock("@/components/wrapped/wrapped-stats-card", () => ({ WrappedStatsCard: () => null }));
vi.mock("@/components/wrapped/wrapped-awards-feed", () => ({ WrappedAwardsFeed: () => null }));
vi.mock("@/components/wrapped/wrapped-compare", () => ({ WrappedCompare: () => null }));
vi.mock("@/components/wrapped/wrapped-match-recap", () => ({ WrappedMatchRecap: () => null }));

import { WrappedShell } from "@/components/wrapped/wrapped-shell";

const STATS = {
  playerName: "Miggy",
  games: 0,
  wins: 0,
  losses: 0,
  pointsFor: 0,
  pointsAgainst: 0,
  pointDiff: 0,
  winPct: 0,
  sessionRank: null,
  earnedAwards: [],
  awardData: {},
};

describe("WrappedShell dismiss", () => {
  beforeEach(() => vi.clearAllMocks());

  it("WS-1: a rejected dismiss shows an alert, resets the guard, and the second attempt can navigate", async () => {
    const user = userEvent.setup();
    dismiss.mockRejectedValueOnce(new Error("network down"));
    dismiss.mockResolvedValueOnce({ success: true, dismissed: true });
    render(
      <WrappedShell
        stats={STATS}
        sessionId="session-1"
        playerId="player-1"
        matchHistory={[]}
        introDismissed={true}
        sessionName="Friday Night"
        sessionDate="2027-01-02T12:00:00Z"
        clubName="Chillax"
      />
    );
    await user.click(screen.getByRole("button", { name: /^done$/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/couldn't save this recap/i);
    await user.click(screen.getByRole("button", { name: /^done$/i }));
    await vi.waitFor(() => expect(dismiss).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(push).toHaveBeenCalledWith("/play"));
  });
});
