// @vitest-environment happy-dom
// ============================================================
// WrappedShell — Session share controls
// ============================================================
// * a player with games gets Share + Save image + Copy link
// * a 0-game player gets no image option (Copy link only)
// * Copy link builds the canonical route for both route families and
//   never copies the current ?recap=1 URL
// * a cancelled share is silent
// * downloaded and failed outcomes surface the right status/alert
// ============================================================

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const { push, dismiss, shareMock, downloadMock, copyMock, clubSlugRef } = vi.hoisted(() => ({
  push: vi.fn(),
  dismiss: vi.fn(),
  shareMock: vi.fn(),
  downloadMock: vi.fn(),
  copyMock: vi.fn(),
  clubSlugRef: { current: null as string | null },
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push }),
  usePathname: () => "/wrapped/session-1/player-1",
}));
vi.mock("@/hooks/use-club-slug", () => ({ useClubSlug: () => clubSlugRef.current }));
vi.mock("@/app/actions/wrapped", () => ({ dismissWrappedIntro: dismiss }));
vi.mock("@/components/wrapped/wrapped-intro", () => ({ WrappedIntro: () => null }));
vi.mock("@/components/wrapped/wrapped-stats-card", () => ({ WrappedStatsCard: () => null }));
vi.mock("@/components/wrapped/wrapped-awards-feed", () => ({ WrappedAwardsFeed: () => null }));
vi.mock("@/components/wrapped/wrapped-compare", () => ({ WrappedCompare: () => null }));
vi.mock("@/components/wrapped/wrapped-match-recap", () => ({ WrappedMatchRecap: () => null }));
vi.mock("@/components/wrapped/session-wrapped-share", () => ({
  shareSessionShareCard: shareMock,
  downloadSessionShareCard: downloadMock,
}));
vi.mock("@/components/wrapped/share-canvas", () => ({ copyShareText: copyMock }));

import { WrappedShell, type WrappedStats } from "@/components/wrapped/wrapped-shell";

const STATS: WrappedStats = {
  playerName: "Miggy",
  games: 8,
  wins: 5,
  losses: 3,
  pointsFor: 168,
  pointsAgainst: 140,
  pointDiff: 28,
  winPct: 62.5,
  sessionRank: 3,
  earnedAwards: [],
  awardData: {},
};

const EMPTY_STATS: WrappedStats = {
  ...STATS,
  games: 0,
  wins: 0,
  losses: 0,
  pointsFor: 0,
  pointsAgainst: 0,
  pointDiff: 0,
  winPct: 0,
  sessionRank: null,
};

function renderShell(stats: WrappedStats = STATS) {
  return render(
    <WrappedShell
      stats={stats}
      sessionId="session-1"
      playerId="player-1"
      matchHistory={[]}
      introDismissed={true}
      sessionName="Friday Night"
      sessionDate="2027-01-02T12:00:00Z"
      clubName="Chillax"
    />
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  clubSlugRef.current = null;
  copyMock.mockResolvedValue(true);
  window.history.replaceState({}, "", "/");
});

describe("WrappedShell — share control availability", () => {
  it("shows Share, Save image and Copy link for a player with games", () => {
    renderShell();
    expect(screen.getByRole("button", { name: /^share$/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /save image/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /copy link/i })).toBeInTheDocument();
  });

  it("gives a 0-game player no image option, only Copy link", () => {
    renderShell(EMPTY_STATS);
    expect(screen.queryByRole("button", { name: /^share$/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /save image/i })).toBeNull();
    expect(screen.getByRole("button", { name: /copy link/i })).toBeInTheDocument();
  });
});

describe("WrappedShell — Copy link", () => {
  it("root route: copies the canonical root link, not the ?recap=1 URL", async () => {
    const user = userEvent.setup();
    window.history.replaceState({}, "", "/wrapped/session-1/player-1?recap=1");
    renderShell();

    await user.click(screen.getByRole("button", { name: /copy link/i }));

    expect(copyMock).toHaveBeenCalledWith(`${window.location.origin}/wrapped/session-1/player-1`);
    expect(copyMock.mock.calls[0][0]).not.toContain("recap");
    expect(await screen.findByRole("status")).toHaveTextContent(/link copied/i);
  });

  it("club route: copies the canonical club link, with no query", async () => {
    const user = userEvent.setup();
    clubSlugRef.current = "chillax";
    window.history.replaceState({}, "", "/c/chillax/wrapped/session-1/player-1?recap=1");
    renderShell();

    await user.click(screen.getByRole("button", { name: /copy link/i }));

    expect(copyMock).toHaveBeenCalledWith(
      `${window.location.origin}/c/chillax/wrapped/session-1/player-1`
    );
    expect(copyMock.mock.calls[0][0]).not.toContain("recap");
  });

  it("reports a copy failure instead of pretending it worked", async () => {
    const user = userEvent.setup();
    copyMock.mockResolvedValueOnce(false);
    renderShell();

    await user.click(screen.getByRole("button", { name: /copy link/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/couldn't copy the link/i);
  });
});

describe("WrappedShell — Share outcomes", () => {
  it("cancelled share is silent: no alert and no status message", async () => {
    const user = userEvent.setup();
    shareMock.mockResolvedValueOnce("cancelled");
    renderShell();

    await user.click(screen.getByRole("button", { name: /^share$/i }));

    await waitFor(() => expect(shareMock).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    expect(shareMock.mock.calls[0][1]).toEqual({
      url: `${window.location.origin}/wrapped/session-1/player-1`,
    });
  });

  it("Shows 'Image saved.' after a download fallback", async () => {
    const user = userEvent.setup();
    shareMock.mockResolvedValueOnce("downloaded");
    renderShell();

    await user.click(screen.getByRole("button", { name: /^share$/i }));

    expect(await screen.findByRole("status")).toHaveTextContent(/image saved/i);
  });

  it("shows an alert when the card cannot be built", async () => {
    const user = userEvent.setup();
    shareMock.mockResolvedValueOnce("error");
    renderShell();

    await user.click(screen.getByRole("button", { name: /^share$/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/couldn't build the card/i);
  });

  it("shows an alert when sharing throws", async () => {
    const user = userEvent.setup();
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    shareMock.mockRejectedValueOnce(new Error("boom"));
    renderShell();

    await user.click(screen.getByRole("button", { name: /^share$/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/couldn't build the card/i);
    errorSpy.mockRestore();
  });

  it("Save image reports success and failure without sharing", async () => {
    const user = userEvent.setup();
    downloadMock.mockResolvedValueOnce("downloaded");
    renderShell();

    await user.click(screen.getByRole("button", { name: /save image/i }));
    expect(await screen.findByRole("status")).toHaveTextContent(/image saved/i);
    expect(shareMock).not.toHaveBeenCalled();

    downloadMock.mockResolvedValueOnce("error");
    await user.click(screen.getByRole("button", { name: /save image/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/couldn't build the card/i);
  });

  it("disables both image actions while a share is in flight", async () => {
    const user = userEvent.setup();
    let resolveShare!: (value: string) => void;
    shareMock.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          resolveShare = resolve;
        })
    );
    renderShell();

    const shareButton = screen.getByRole("button", { name: /^share$/i });
    const saveButton = screen.getByRole("button", { name: /save image/i });
    await user.click(shareButton);

    await waitFor(() => {
      expect(shareButton).toHaveTextContent(/preparing/i);
      expect(shareButton).toHaveAttribute("aria-disabled", "true");
      expect(saveButton).toHaveAttribute("aria-disabled", "true");
    });

    resolveShare("cancelled");
    await waitFor(() => {
      expect(shareButton).toHaveTextContent(/^share$/i);
      expect(shareButton).toHaveAttribute("aria-disabled", "false");
    });
  });
});
