// @vitest-environment happy-dom
// ============================================================
// WrappedCompare — Night's best + in-place searchable comparison
// ============================================================
// * night's best shows names and the +N tie count
// * compare opens in place, excludes the page owner, filters as you type
// * the table is name A | metric | name B, better is bold + marked
// * no stored rows hides the section; a failed read says so
// * a refused comparison shows an alert, never an empty table
// ============================================================

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@/app/actions/wrapped-social", () => ({
  getNightBoard: vi.fn(),
  getWrappedComparison: vi.fn(),
}));

import { getNightBoard, getWrappedComparison } from "@/app/actions/wrapped-social";
import { WrappedCompare } from "@/components/wrapped/wrapped-compare";
import { buildWrappedComparison } from "@/lib/wrapped-compare";

type Board = NonNullable<Awaited<ReturnType<typeof getNightBoard>>>;

const BOARD: Board = {
  participants: [
    { playerId: "p1", displayName: "Miggy" },
    { playerId: "p2", displayName: "Ana" },
    { playerId: "p3", displayName: "Ben" },
  ],
  nightBest: [
    { metric: "most_games", label: "Most games", value: "8", names: ["Ana", "Ben"], extra: 1 },
    { metric: "win_pct", label: "Best win rate", value: "63%", names: ["Miggy"], extra: 0 },
  ],
};

const COMPARISON = buildWrappedComparison(
  {
    playerId: "p1",
    displayName: "Miggy",
    gamesPlayed: 8,
    wins: 5,
    losses: 3,
    pointsFor: 168,
    pointsAgainst: 140,
    winPct: 62.5,
    winStreak: 4,
    pointDiff: 28,
    sessionRank: 3,
    earnedAwards: ["session_mvp"],
  },
  {
    playerId: "p2",
    displayName: "Ana",
    gamesPlayed: 6,
    wins: 3,
    losses: 3,
    pointsFor: 140,
    pointsAgainst: 130,
    winPct: 50,
    winStreak: 2,
    pointDiff: 10,
    sessionRank: 5,
    earnedAwards: ["dominant_night"],
  },
  24
);

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getNightBoard).mockResolvedValue(BOARD);
  vi.mocked(getWrappedComparison).mockResolvedValue(COMPARISON);
});

afterEach(() => cleanup());

function renderCompare() {
  return render(<WrappedCompare sessionId="session-1" playerId="p1" />);
}

describe("WrappedCompare — night's best", () => {
  it("shows loading, then the four-line list with the +N tie count", async () => {
    renderCompare();
    expect(screen.getByRole("status")).toHaveTextContent(/loading the night/i);

    expect(await screen.findByRole("heading", { name: /night.s best/i })).toBeInTheDocument();
    expect(screen.getByText("Most games")).toBeInTheDocument();
    expect(screen.getByText("Ana · Ben +1")).toBeInTheDocument();
    expect(screen.getByText("Best win rate")).toBeInTheDocument();
    expect(screen.getByText("63%")).toBeInTheDocument();
    expect(screen.getByText("Miggy")).toBeInTheDocument();
    expect(getNightBoard).toHaveBeenCalledWith("session-1");
  });

  it("hides the whole section when the session has no stored rows", async () => {
    vi.mocked(getNightBoard).mockResolvedValue({ participants: [], nightBest: [] });
    const { container } = renderCompare();
    await waitFor(() => expect(container).toBeEmptyDOMElement());
    expect(screen.queryByRole("heading", { name: /night.s best/i })).toBeNull();
  });

  it("says the read failed instead of pretending the night was empty", async () => {
    vi.mocked(getNightBoard).mockResolvedValue(null);
    renderCompare();
    expect(await screen.findByRole("alert")).toHaveTextContent(/can.t load/i);
    expect(screen.queryByRole("button", { name: /compare with/i })).toBeNull();
  });
});

describe("WrappedCompare — compare", () => {
  it("excludes the owner even when the URL player UUID is uppercase", async () => {
    const user = userEvent.setup();
    render(<WrappedCompare sessionId="session-1" playerId="P1" />);
    await screen.findByRole("heading", { name: /night.s best/i });
    await user.click(screen.getByRole("button", { name: "Compare with…" }));
    const list = screen.getByRole("list", { name: "Players" });
    expect(within(list).queryByRole("button", { name: "Miggy" })).toBeNull();
    expect(within(list).getByRole("button", { name: "Ana" })).toBeInTheDocument();
  });

  it("opens a searchable list in place, excludes the page owner and filters by name", async () => {
    const user = userEvent.setup();
    renderCompare();
    await screen.findByRole("heading", { name: /night.s best/i });

    await user.click(screen.getByRole("button", { name: "Compare with…" }));
    const input = screen.getByLabelText("Search players");
    const list = screen.getByRole("list", { name: "Players" });
    expect(within(list).getByRole("button", { name: "Ana" })).toBeInTheDocument();
    expect(within(list).getByRole("button", { name: "Ben" })).toBeInTheDocument();
    expect(within(list).queryByRole("button", { name: "Miggy" })).toBeNull();

    await user.type(input, "be");
    const filtered = screen.getByRole("list", { name: "Players" });
    expect(within(filtered).getByRole("button", { name: "Ben" })).toBeInTheDocument();
    expect(within(filtered).queryByRole("button", { name: "Ana" })).toBeNull();

    await user.clear(input);
    await user.type(input, "zzz");
    expect(screen.queryByRole("list", { name: "Players" })).toBeNull();
    expect(screen.getByText(/no players match/i)).toBeInTheDocument();
  });

  it("renders name A | metric | name B with only the better cell marked", async () => {
    const user = userEvent.setup();
    renderCompare();
    await screen.findByRole("heading", { name: /night.s best/i });

    await user.click(screen.getByRole("button", { name: "Compare with…" }));
    await user.click(screen.getByRole("button", { name: "Ana" }));
    await waitFor(() => expect(getWrappedComparison).toHaveBeenCalledWith("session-1", "p1", "p2"));

    const table = await screen.findByRole("table");
    expect(within(table).getByRole("columnheader", { name: "Miggy" })).toBeInTheDocument();
    expect(within(table).getByRole("columnheader", { name: "Metric" })).toBeInTheDocument();
    expect(within(table).getByRole("columnheader", { name: "Ana" })).toBeInTheDocument();

    const gamesRow = within(table).getByText("Games played").closest("tr")!;
    expect(within(gamesRow).getByText("8")).toBeInTheDocument();
    expect(within(gamesRow).getByText("6")).toBeInTheDocument();
    expect(within(gamesRow).getByText("better")).toBeInTheDocument();

    // Rank is the inverse comparison: Ana (5th) is NOT better than Miggy (3rd).
    const rankRow = within(table).getByText("Night rank").closest("tr")!;
    expect(within(rankRow).getByText("3rd of 24")).toBeInTheDocument();
    expect(within(rankRow).getByText("5th of 24")).toBeInTheDocument();
    expect(within(rankRow).getByText("better")).toBeInTheDocument();

    const lastRow = within(table).getByText("Rarest award").closest("tr")!;
    expect(within(lastRow).getByText("Session MVP")).toBeInTheDocument();
    expect(within(lastRow).getByText("Dominant Night")).toBeInTheDocument();
    expect(within(lastRow).queryByText("better")).toBeNull();

    // The picker closed after the successful pick; the table stays.
    expect(screen.queryByRole("list", { name: "Players" })).toBeNull();
    expect(screen.getByRole("button", { name: "Compare with someone else" })).toBeInTheDocument();
  });

  it("moves focus to the surviving toggle and announces the result after a successful pick", async () => {
    const user = userEvent.setup();
    renderCompare();
    await screen.findByRole("heading", { name: /night.s best/i });
    await user.click(screen.getByRole("button", { name: "Compare with…" }));
    const option = screen.getByRole("button", { name: "Ana" });
    option.focus();
    await user.keyboard("{Enter}");

    await screen.findByRole("table");
    const toggle = screen.getByRole("button", { name: "Compare with someone else" });
    expect(document.activeElement).toBe(toggle);
    expect(screen.getByRole("status")).toHaveTextContent(/comparison ready: miggy and ana/i);
  });

  it("shows an alert when the comparison is refused, never an empty table", async () => {
    const user = userEvent.setup();
    vi.mocked(getWrappedComparison).mockResolvedValue(null);
    renderCompare();
    await screen.findByRole("heading", { name: /night.s best/i });

    await user.click(screen.getByRole("button", { name: "Compare with…" }));
    await user.click(screen.getByRole("button", { name: "Ana" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/isn.t available/i);
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("shows a pending status while the comparison is in flight", async () => {
    const user = userEvent.setup();
    let resolveComparison!: (value: typeof COMPARISON) => void;
    vi.mocked(getWrappedComparison).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveComparison = resolve;
        })
    );
    renderCompare();
    await screen.findByRole("heading", { name: /night.s best/i });
    await user.click(screen.getByRole("button", { name: "Compare with…" }));
    await user.click(screen.getByRole("button", { name: "Ana" }));

    expect(await screen.findByText("Comparing…")).toBeInTheDocument();

    resolveComparison(COMPARISON);
    const table = await screen.findByRole("table");
    expect(within(table).getByRole("columnheader", { name: "Ana" })).toBeInTheDocument();
  });
});
