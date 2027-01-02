// @vitest-environment happy-dom
// ============================================================
// WrappedStory — chapter rendering, navigation and reachability
// ============================================================
// * chapters selected by the pure model are the only ones rendered
// * Prev / Next buttons and keyboard activation update the live label
// * every award is reachable through "See all N awards" in place
// * every match is in the DOM immediately (no animation gate)
// * reduced motion shows the final count-up values
// ============================================================

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@/components/wrapped/wrapped-compare", () => ({ WrappedCompare: () => null }));
vi.mock("@/components/wrapped/wrapped-match-recap", () => ({
  WrappedMatchRecap: ({ matchHistory }: { matchHistory: unknown[] }) => (
    <div data-testid="match-recap">matches:{matchHistory.length}</div>
  ),
}));

import { WrappedStory } from "@/components/wrapped/wrapped-story";
import type { WrappedStats } from "@/components/wrapped/wrapped-shell";
import type { MatchHistory } from "@/types/database";

const AWARDS = [
  "glass_half_full", // common
  "point_machine", // uncommon
  "dominant_night", // rare
  "session_mvp", // legendary
  "undefeated_champion", // legendary
  "solid_outing", // uncommon
  "on_fire", // rare
];

const AWARD_TITLES: Record<string, string> = {
  glass_half_full: "Glass Half Full",
  point_machine: "Point Machine",
  dominant_night: "Dominant Night",
  session_mvp: "Session MVP",
  undefeated_champion: "Undefeated Champion",
  solid_outing: "Solid Outing",
  on_fire: "On Fire",
};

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
  earnedAwards: AWARDS,
  awardData: {
    loyal_partner: { partner_name: "Ana", shared_games: 5 },
    my_nemesis: { nemesis_name: "Marco", loss_count: 3 },
  },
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
  earnedAwards: [],
  awardData: {},
};

const MATCHES = [{}, {}] as unknown as MatchHistory[];

let scrollIntoView: ReturnType<typeof vi.fn>;

type MockEntry = { isIntersecting: boolean; target: Element };
type MockObserver = {
  callback: (entries: MockEntry[]) => void;
  targets: Element[];
  observe: (target: Element) => void;
  unobserve: () => void;
  disconnect: () => void;
  takeRecords: () => MockEntry[];
};

/** A controllable IntersectionObserver for testing scroll-spy boundaries. */
function installMockObserver(): MockObserver[] {
  const observers: MockObserver[] = [];
  class MockIntersectionObserver implements MockObserver {
    targets: Element[] = [];
    constructor(public callback: (entries: MockEntry[]) => void) {
      observers.push(this);
    }
    observe(target: Element) {
      this.targets.push(target);
    }
    unobserve() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  }
  vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);
  return observers;
}

function renderStory(overrides: Partial<Parameters<typeof WrappedStory>[0]> = {}) {
  return render(
    <WrappedStory
      stats={STATS}
      matchHistory={MATCHES}
      sessionId="session-1"
      playerId="player-1"
      sessionName="Friday Night"
      sessionDate="2027-01-02T12:00:00Z"
      clubName="Chillax"
      {...overrides}
    />
  );
}

function metricValue(label: string): string | null | undefined {
  return screen.getByText(label).nextElementSibling?.textContent;
}

beforeEach(() => {
  scrollIntoView = vi.fn();
  (HTMLElement.prototype as unknown as { scrollIntoView: typeof scrollIntoView }).scrollIntoView =
    scrollIntoView;

  vi.stubGlobal("IntersectionObserver", undefined);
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
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    callback(0);
    return 0;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {});
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("WrappedStory — chapters", () => {
  it("renders the five chapters with the existing recap and people from award_data", () => {
    renderStory();

    expect(screen.getByRole("heading", { name: /friday night/i })).toBeInTheDocument();
    expect(screen.getByText(/5–3/)).toBeInTheDocument();
    expect(screen.getByText(/8 games · 5 wins · 3 losses/)).toBeInTheDocument();

    expect(screen.getByRole("heading", { name: /the numbers/i })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /the awards/i })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /the people/i })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /every match/i })).toBeInTheDocument();

    expect(screen.getByText("Ana")).toBeInTheDocument();
    expect(screen.getByText(/5 games together tonight/i)).toBeInTheDocument();
    expect(screen.getByText("Marco")).toBeInTheDocument();
    expect(screen.getByText(/3 losses to them tonight/i)).toBeInTheDocument();

    expect(screen.getByTestId("match-recap")).toHaveTextContent("matches:2");
  });

  it("a 0-game night with no awards or matches renders only The night and The numbers", () => {
    renderStory({ stats: EMPTY_STATS, matchHistory: [] });

    expect(screen.getByRole("heading", { name: /friday night/i })).toBeInTheDocument();
    expect(screen.getByText("0–0")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /the numbers/i })).toBeInTheDocument();

    expect(screen.queryByRole("heading", { name: /the awards/i })).toBeNull();
    expect(screen.queryByRole("heading", { name: /the people/i })).toBeNull();
    expect(screen.queryByRole("heading", { name: /every match/i })).toBeNull();
    expect(screen.queryByTestId("match-recap")).toBeNull();

    const nav = screen.getByRole("navigation", { name: "Wrapped chapters" });
    expect(within(nav).getByText(/01\s*\/\s*02/)).toBeInTheDocument();
    expect(within(nav).getByRole("button", { name: "Previous chapter" })).toBeDisabled();
  });

  it("shows only the partner when there is no nemesis", () => {
    renderStory({
      stats: {
        ...STATS,
        awardData: { loyal_partner: { partner_name: "Ana", shared_games: 1 } },
      },
    });
    expect(screen.getByRole("heading", { name: /the people/i })).toBeInTheDocument();
    expect(screen.getByText("Ana")).toBeInTheDocument();
    expect(screen.getByText(/1 game together tonight/i)).toBeInTheDocument();
    expect(screen.queryByText("Nemesis")).toBeNull();
  });

  it("does not split a number with the same label elsewhere in the DOM", async () => {
    renderStory();
    await waitFor(() => expect(metricValue("Points scored")).toBe("168"));
    expect(metricValue("Night rank")).toBe("#3");
  });
});

describe("WrappedStory — reduced motion", () => {
  it("shows final numbers without waiting for a count-up animation", async () => {
    renderStory();

    await waitFor(() => {
      expect(metricValue("Win rate")).toBe("63%");
      expect(metricValue("Points scored")).toBe("168");
      expect(metricValue("Point difference")).toBe("+28");
      expect(metricValue("Night rank")).toBe("#3");
    });
  });
});

describe("WrappedStory — navigation", () => {
  it("hands focus across the boundary when the sibling was disabled before the move", async () => {
    const user = userEvent.setup();
    // The two-chapter, 0-game story is the case where the sibling is disabled
    // at the moment of the click (Prev at chapter 1, Next at chapter 2).
    renderStory({ stats: EMPTY_STATS, matchHistory: [] });
    const nav = screen.getByRole("navigation", { name: "Wrapped chapters" });
    const prev = within(nav).getByRole("button", { name: "Previous chapter" });
    const next = within(nav).getByRole("button", { name: "Next chapter" });

    next.focus();
    await user.keyboard("{Enter}");
    expect(within(nav).getByText(/02\s*\/\s*02/)).toBeInTheDocument();
    expect(next).toBeDisabled();
    expect(document.activeElement).toBe(prev);

    // Prev was disabled at chapter 1 until this commit; Next must get focus back.
    await user.click(prev);
    expect(within(nav).getByText(/01\s*\/\s*02/)).toBeInTheDocument();
    expect(prev).toBeDisabled();
    expect(document.activeElement).toBe(next);
  });

  it("updates the live chapter label with Prev / Next and keyboard activation", async () => {
    const user = userEvent.setup();
    renderStory();

    const nav = screen.getByRole("navigation", { name: "Wrapped chapters" });
    const prev = within(nav).getByRole("button", { name: "Previous chapter" });
    const next = within(nav).getByRole("button", { name: "Next chapter" });
    const live = nav.querySelector('[aria-live="polite"]');

    expect(within(nav).getByText(/01\s*\/\s*05/)).toBeInTheDocument();
    expect(within(nav).getByText("The night")).toBeInTheDocument();
    expect(prev).toBeDisabled();
    expect(next).not.toBeDisabled();
    expect(live).toHaveTextContent("The night");

    await user.click(next);
    expect(within(nav).getByText(/02\s*\/\s*05/)).toBeInTheDocument();
    expect(within(nav).getByText("The numbers")).toBeInTheDocument();
    expect(live).toHaveTextContent("The numbers");
    expect(prev).not.toBeDisabled();
    expect(scrollIntoView).toHaveBeenCalledWith({ behavior: "auto", block: "start" });

    // Keyboard activation of the focused Next button.
    next.focus();
    await user.keyboard("{Enter}");
    expect(within(nav).getByText(/03\s*\/\s*05/)).toBeInTheDocument();
    expect(within(nav).getByText("The awards")).toBeInTheDocument();

    await user.click(next);
    await user.click(next);
    expect(within(nav).getByText(/05\s*\/\s*05/)).toBeInTheDocument();
    expect(within(nav).getByText("Every match")).toBeInTheDocument();
    expect(next).toBeDisabled();
    // Next disabled itself while focused: focus hands off to Prev rather than
    // dropping to <body> (the Year Wrapped pattern).
    expect(document.activeElement).toBe(prev);

    await user.click(prev);
    expect(within(nav).getByText(/04\s*\/\s*05/)).toBeInTheDocument();
    expect(within(nav).getByText("The people")).toBeInTheDocument();
    expect(next).not.toBeDisabled();

    // Walking back to the first chapter hands focus from Prev to Next.
    await user.click(prev);
    await user.click(prev);
    await user.click(prev);
    expect(within(nav).getByText(/01\s*\/\s*05/)).toBeInTheDocument();
    expect(prev).toBeDisabled();
    expect(document.activeElement).toBe(next);
  });

  it("ignores intermediate IntersectionObserver entries during a programmatic scroll", async () => {
    const observers = installMockObserver();
    const user = userEvent.setup();
    renderStory();
    expect(observers).toHaveLength(1);

    const nav = screen.getByRole("navigation", { name: "Wrapped chapters" });
    const next = within(nav).getByRole("button", { name: "Next chapter" });
    await user.click(next);
    await user.click(next);
    expect(within(nav).getByText(/03\s*\/\s*05/)).toBeInTheDocument();

    // A smooth scroll to chapter 3 passes chapter 2; that crossing must not
    // overwrite the navigation target while the scroll is in flight.
    act(() => {
      observers[0].callback([
        { isIntersecting: true, target: document.getElementById("story-numbers")! },
      ]);
    });
    expect(within(nav).getByText(/03\s*\/\s*05/)).toBeInTheDocument();

    await user.click(next);
    expect(within(nav).getByText(/04\s*\/\s*05/)).toBeInTheDocument();
  });

  it("hands focus off Next when scrolling to the last chapter disables it", async () => {
    const observers = installMockObserver();
    renderStory();
    const nav = screen.getByRole("navigation", { name: "Wrapped chapters" });
    const prev = within(nav).getByRole("button", { name: "Previous chapter" });
    const next = within(nav).getByRole("button", { name: "Next chapter" });
    next.focus();

    act(() => {
      observers[0].callback([
        { isIntersecting: true, target: document.getElementById("story-matches")! },
      ]);
    });

    expect(within(nav).getByText(/05\s*\/\s*05/)).toBeInTheDocument();
    expect(next).toBeDisabled();
    expect(document.activeElement).toBe(prev);
  });
});

describe("WrappedStory — awards", () => {
  it("shows the top three, then expands every award in place", async () => {
    const user = userEvent.setup();
    renderStory();

    for (const slug of ["session_mvp", "undefeated_champion", "dominant_night"]) {
      expect(screen.getByText(AWARD_TITLES[slug])).toBeInTheDocument();
    }
    for (const slug of ["glass_half_full", "point_machine", "solid_outing", "on_fire"]) {
      expect(screen.queryByText(AWARD_TITLES[slug])).toBeNull();
    }

    const more = screen.getByRole("button", { name: "See all 7 awards" });
    expect(more).toHaveAttribute("aria-expanded", "false");
    expect(more).toHaveAttribute("aria-controls", "story-awards-list");

    await user.click(more);

    for (const title of Object.values(AWARD_TITLES)) {
      expect(screen.getByText(title)).toBeInTheDocument();
    }
    expect(more).toHaveAttribute("aria-expanded", "true");
    expect(more).toHaveTextContent("Show top 3 awards");

    await user.click(more);
    expect(screen.queryByText(AWARD_TITLES.on_fire)).toBeNull();
    expect(more).toHaveAttribute("aria-expanded", "false");
  });

  it("has no See all button when only three awards were earned", () => {
    renderStory({
      stats: {
        ...STATS,
        earnedAwards: ["session_mvp", "dominant_night", "point_machine"],
      },
    });
    expect(screen.queryByRole("button", { name: /see all/i })).toBeNull();
    expect(screen.getByText("Session MVP")).toBeInTheDocument();
  });
});

describe("WrappedStory — reachability without animation", () => {
  it("renders every match and every award immediately, with no timer advance", async () => {
    const user = userEvent.setup();
    renderStory();

    // No fake timers, no animation completion: the recap is already here.
    expect(screen.getByTestId("match-recap")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "See all 7 awards" }));
    for (const title of Object.values(AWARD_TITLES)) {
      expect(screen.getByText(title)).toBeInTheDocument();
    }
  });
});
