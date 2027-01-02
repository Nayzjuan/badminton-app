// @vitest-environment happy-dom
// ============================================================
// NightRecapView — the public printed results sheet
// ============================================================
// Masthead (club/date), three totals on one line, widest win,
// night's best, award highlights, milestones, player names linking
// to their Wrapped, the public-leaderboard footer, and the empty night.
// ============================================================

import { describe, it, expect, vi, afterEach } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: { href: string; children: React.ReactNode } & Record<string, unknown>) => (
    <a href={String(href)} {...rest}>
      {children}
    </a>
  ),
}));

import { NightRecapView } from "@/components/recap/night-recap-view";
import { buildNightRecap, type NightRecapData, type NightRecapStatsRow } from "@/lib/night-recap";

const SESSION = "session-1";
const CLUB = "chillax";

function stat(
  playerId: string,
  displayName: string,
  overrides: Partial<NightRecapStatsRow> = {}
): NightRecapStatsRow {
  return {
    playerId,
    displayName,
    gamesPlayed: 4,
    wins: 2,
    losses: 2,
    pointsFor: 80,
    pointsAgainst: 80,
    winPct: 50,
    winStreak: 1,
    pointDiff: 0,
    sessionRank: null,
    earnedAwards: [],
    awardData: {},
    ...overrides,
  };
}

function data(overrides: Partial<NightRecapData> = {}): NightRecapData {
  const recap = buildNightRecap({
    statsRows: [
      stat("p1", "Ana", {
        gamesPlayed: 8,
        wins: 5,
        losses: 3,
        pointsFor: 168,
        pointsAgainst: 140,
        winPct: "62.5",
        winStreak: 4,
        pointDiff: 28,
        sessionRank: 1,
        earnedAwards: ["session_mvp"],
        awardData: { first_to_100: { alltime_games: 120 } },
      }),
      stat("p2", "Ben", {
        gamesPlayed: 5,
        wins: 3,
        losses: 2,
        pointsFor: 140,
        pointsAgainst: 128,
        winPct: "60",
        winStreak: 2,
        pointDiff: 12,
        sessionRank: 2,
        earnedAwards: ["dominant_night"],
      }),
      stat("p3", "Cid", {
        gamesPlayed: 3,
        wins: 1,
        losses: 2,
        sessionRank: 3,
      }),
    ],
    matches: [
      {
        id: "m1",
        status: "completed",
        teamAScore: 21,
        teamBScore: 15,
        teamANames: ["Ana", "Ben"],
        teamBNames: ["Cid", "Dee"],
      },
    ],
  });
  return {
    sessionId: SESSION,
    sessionName: "Friday Night",
    clubSlug: CLUB,
    clubName: "Chillax",
    sessionDate: "2027-01-02T12:00:00Z",
    endedAt: "2027-01-02T15:00:00Z",
    recap,
    ...overrides,
  };
}

afterEach(() => cleanup());

describe("NightRecapView — printed results sheet", () => {
  it("renders the masthead and three totals on one line", () => {
    render(<NightRecapView data={data()} />);

    expect(screen.getByRole("heading", { name: "Chillax" })).toBeInTheDocument();
    expect(screen.getByText("Club Night Recap")).toBeInTheDocument();
    expect(screen.getByText(/Friday Night · 2 Jan 2027/)).toBeInTheDocument();

    const totals = screen.getByRole("group", { name: "Night totals" });
    const valueOf = (label: string) =>
      within(totals).getByText(label).nextElementSibling?.textContent;
    expect(valueOf("Players")).toBe("3");
    expect(valueOf("Matches")).toBe("1");
    expect(valueOf("Points")).toBe("36");
    expect(screen.getByRole("button", { name: "Share night recap" })).toBeInTheDocument();
  });

  it("shows widest win, night's best, award highlights and the first_to_100 milestone", () => {
    render(<NightRecapView data={data()} />);

    expect(screen.getByText("Ana & Ben")).toBeInTheDocument();
    expect(screen.getByText("21–15")).toBeInTheDocument();
    expect(screen.getByText(/by 6 over Cid & Dee/i)).toBeInTheDocument();

    expect(screen.getByText("Most games")).toBeInTheDocument();
    expect(screen.getByText("Best win rate")).toBeInTheDocument();
    expect(screen.getByText("Best run")).toBeInTheDocument();
    expect(screen.getByText("Biggest point difference")).toBeInTheDocument();

    const awards = screen.getByRole("list", { name: "Award highlights" });
    expect(within(awards).getByText("Session MVP")).toBeInTheDocument();
    expect(within(awards).getByText("Dominant Night")).toBeInTheDocument();
    expect(within(awards).getByRole("link", { name: "Ana" })).toHaveAttribute(
      "href",
      `/c/${CLUB}/wrapped/${SESSION}/p1`
    );

    const milestones = screen.getByRole("list", { name: "Milestones" });
    expect(within(milestones).getByText("First to 100")).toBeInTheDocument();
    expect(within(milestones).getByText("120 all-time games")).toBeInTheDocument();
  });

  it("links each player name to their Wrapped and the footer to the public leaderboard", () => {
    render(<NightRecapView data={data()} />);

    const players = screen.getByRole("list", { name: "Player results" });
    expect(within(players).getByRole("link", { name: "Ana" })).toHaveAttribute(
      "href",
      `/c/${CLUB}/wrapped/${SESSION}/p1`
    );
    expect(within(players).getByText("8 games · 5–3 · 63%")).toBeInTheDocument();
    expect(within(players).getByRole("link", { name: "Cid" })).toBeInTheDocument();

    expect(screen.getByRole("link", { name: "Session leaderboard" })).toHaveAttribute(
      "href",
      `/leaderboard/${SESSION}`
    );
  });

  it("exposes the roster as a list and announces each player's rank", () => {
    render(<NightRecapView data={data()} />);

    const players = screen.getByRole("list", { name: "Player results" });
    expect(players.tagName).toBe("OL");
    expect(players).toHaveAttribute("role", "list");
    expect(within(players).getByText("1.")).not.toHaveAttribute("aria-hidden");
    expect(within(players).getAllByText("Rank")).toHaveLength(3);
  });

  it("gives the award and milestone lists explicit list semantics", () => {
    render(<NightRecapView data={data()} />);

    for (const name of ["Award highlights", "Milestones"]) {
      expect(screen.getByRole("list", { name })).toHaveAttribute("role", "list");
    }
  });

  it("renders an empty night without share controls or player rows", () => {
    const empty = data({
      recap: buildNightRecap({ statsRows: [], matches: [] }),
    });
    render(<NightRecapView data={empty} />);

    expect(screen.getByRole("heading", { name: /no completed matches/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /share night recap/i })).toBeNull();
    expect(screen.queryByRole("list", { name: "Player results" })).toBeNull();
    expect(screen.getByRole("link", { name: "Session leaderboard" })).toBeInTheDocument();
  });
});
