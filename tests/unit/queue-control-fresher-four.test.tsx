// @vitest-environment happy-dom

// ============================================================
// QueueControl — "Suggest a fresher four" for manual matches
// ============================================================
// The contract, in one line: when the full selected four contains a last-game
// pair, offer ONE explicit swap (who out, who in, which slot/team) from the
// waiting bench; apply only on tap; never block or auto-apply; and when no
// legal swap exists show exactly "No fresher group is waiting."
//
// The search itself is covered by fresher-four.test.ts and the hook state by
// use-fresher-four.test.tsx. This file drives the real component end to end:
// selection → suggestion → apply / ignore → slot model + creation.
//
// IDs: FFQ-1 … FFQ-10
// ============================================================

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within, act } from "@testing-library/react";
import { QueueControl } from "@/components/organizer/queue-control";
import { ANNOUNCE_DEBOUNCE_MS } from "@/hooks/use-repeat-pairing";
import type { QueueFullWithWaitTime } from "@/types/database";

vi.mock("@/app/actions/profile", () => ({
  getPlayerPin: vi.fn(),
  resetPlayerPin: vi.fn(),
  updatePlayerPin: vi.fn(),
  updatePlayerSkill: vi.fn(),
}));

vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

vi.mock("@/app/actions/repeat-pairing", () => ({
  getSessionPairCounts: vi.fn(),
  getPairMatches: vi.fn(),
}));

import { getSessionPairCounts } from "@/app/actions/repeat-pairing";

const SESSION_ID = "sess-fresher";

const ROSTER: Array<[string, string]> = [
  ["p1", "Alice"],
  ["p2", "Bob"],
  ["p3", "Carol"],
  ["p4", "Dave"],
  ["p5", "Eve"],
  ["p6", "Frank"],
];

function makeQueueEntry(overrides: Partial<QueueFullWithWaitTime> = {}): QueueFullWithWaitTime {
  return {
    id: "entry-1",
    session_id: SESSION_ID,
    player_id: "p1",
    joined_at: new Date().toISOString(),
    games_played: 3,
    status: "waiting",
    position: 1,
    is_paused: false,
    paused_at: null,
    ready_at: null,
    created_at: new Date().toISOString(),
    display_name: "Test Player",
    skill_level: "intermediate",
    skill_level_int: 3,
    wait_minutes: 5,
    is_bottleneck: false,
    status_priority: 2,
    ...overrides,
  };
}

function buildQueue(
  overrides: Partial<Record<string, Partial<QueueFullWithWaitTime>>> = {}
): QueueFullWithWaitTime[] {
  return ROSTER.map(([id, name], i) =>
    makeQueueEntry({
      id: `entry-${id}`,
      player_id: id,
      display_name: name,
      position: i + 1,
      ...overrides[id],
    })
  );
}

const QUEUE = buildQueue();

/**
 * Last game: Alice and Bob were PARTNERS. Nobody else in the selected four
 * played it, so Alice–Bob is the only last-game pair in [p1, p2, p3, p4].
 * Swapping Alice (slot 0, Team A, A1) for clean bench player Eve clears it.
 */
const LAST_PARTNERS_P1_P2 = {
  success: true as const,
  data: {
    partnerships: [] as [string, number][],
    opponents: [] as [string, number][],
    lastPartners: [
      ["p1", ["p2"]],
      ["p2", ["p1"]],
    ] as [string, string[]][],
    lastOpponents: [] as [string, string[]][],
  },
};

const onCreateManualMatch = vi.fn().mockResolvedValue({});

function queueControl(props: Partial<React.ComponentProps<typeof QueueControl>> = {}) {
  return (
    <QueueControl
      sessionId={SESSION_ID}
      queue={QUEUE}
      onCreateManualMatch={onCreateManualMatch}
      onRemoveFromQueue={vi.fn().mockResolvedValue({})}
      onPausePlayer={vi.fn().mockResolvedValue({})}
      matchesRevision={0}
      {...props}
    />
  );
}

function renderQueue(props: Partial<React.ComponentProps<typeof QueueControl>> = {}) {
  return render(queueControl(props));
}

/** The flat-List table row for a player (the team preview repeats the names). */
function row(name: string): HTMLTableRowElement {
  const cell = within(screen.getByRole("table")).getByText(name);
  const tr = cell.closest("tr");
  expect(tr).not.toBeNull();
  return tr as HTMLTableRowElement;
}

function tapRow(name: string) {
  fireEvent.click(row(name));
}

async function countsLoaded() {
  await waitFor(() => expect(vi.mocked(getSessionPairCounts)).toHaveBeenCalled());
}

/** Tap the four default players in slot order: Alice, Bob, Carol, Dave. */
function tapFour() {
  ["Alice", "Bob", "Carol", "Dave"].forEach(tapRow);
}

beforeEach(() => {
  vi.clearAllMocks();
  onCreateManualMatch.mockResolvedValue({});
  vi.mocked(getSessionPairCounts).mockResolvedValue(LAST_PARTNERS_P1_P2);
});

describe("FFQ: fresher-four suggestion — found, applicable only to a full last-game four", () => {
  it("FFQ-1: offers the explicit swap (who out, who in, slot/team) and never auto-applies", async () => {
    renderQueue();
    await countsLoaded();
    tapFour();

    expect(await screen.findByTestId("fresher-four-suggestion")).toBeInTheDocument();
    expect(screen.getByTestId("fresher-four-swap")).toHaveTextContent(
      "Alice out, Eve in · Team A, slot A1"
    );
    // The action carries the whole swap in its accessible name.
    const apply = screen.getByRole("button", {
      name: "Use this swap: replace Alice with Eve in Team A, slot A1",
    });
    expect(apply).toHaveAttribute("data-testid", "apply-fresher-four");

    // Nothing happened by itself: the four are still the original four, and
    // the CTA is still there and enabled.
    expect(onCreateManualMatch).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Move Alice to Team B" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Move Eve to Team B" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /add to on deck/i })).not.toBeDisabled();

    // The advisory warning is untouched alongside the suggestion.
    expect(screen.getByTestId("repeat-headline")).toHaveTextContent(
      "Alice & Bob played together last game — auto-matchmaking won't rematch them"
    );
    // And the "none waiting" copy is not shown when a swap exists.
    expect(screen.queryByTestId("fresher-four-none")).toBeNull();
  });

  it("FFQ-2: stays hidden until the selection is FULL — the same build turns it on at 4/4", async () => {
    renderQueue();
    await countsLoaded();

    ["Alice", "Bob", "Carol"].forEach(tapRow);
    await waitFor(() => expect(screen.getByTestId("repeat-headline")).toBeInTheDocument());
    expect(screen.queryByTestId("fresher-four-suggestion")).toBeNull();
    expect(screen.queryByTestId("fresher-four-none")).toBeNull();

    tapRow("Dave");
    await screen.findByTestId("fresher-four-suggestion");
  });

  it("FFQ-3: a full four with NO last-game pair gets no fresher-four surface", async () => {
    // Same A–B pairing, but as a partnership-cap warning only — nobody from
    // the last game is in the selection.
    vi.mocked(getSessionPairCounts).mockResolvedValue({
      success: true,
      data: { partnerships: [["p1:p2", 2]], opponents: [] },
    });
    renderQueue();
    await countsLoaded();
    tapFour();

    await waitFor(() => expect(screen.getByTestId("repeat-headline")).toBeInTheDocument());
    expect(screen.queryByTestId("fresher-four-suggestion")).toBeNull();
    expect(screen.queryByTestId("fresher-four-none")).toBeNull();
  });

  it("FFQ-4a: shows EXACTLY 'No fresher group is waiting.' when the bench is empty", async () => {
    renderQueue({ queue: QUEUE.slice(0, 4) });
    await countsLoaded();
    tapFour();

    const none = await screen.findByTestId("fresher-four-none");
    expect(none.textContent).toBe("No fresher group is waiting.");
    expect(screen.queryByTestId("fresher-four-suggestion")).toBeNull();
    expect(screen.queryByTestId("apply-fresher-four")).toBeNull();
    // Never blocks: the original four can still be added as-is.
    expect(screen.getByRole("button", { name: /add to on deck/i })).not.toBeDisabled();
  });

  it("FFQ-4b: shows the same message when the bench exists but no candidate is legal", async () => {
    // Eve and Frank are 3 levels above the group: outside the ±2 skill window.
    renderQueue({ queue: buildQueue({ p5: { skill_level_int: 6 }, p6: { skill_level_int: 6 } }) });
    await countsLoaded();
    tapFour();

    const none = await screen.findByTestId("fresher-four-none");
    expect(none.textContent).toBe("No fresher group is waiting.");
    expect(screen.queryByTestId("fresher-four-suggestion")).toBeNull();
  });

  it("FFQ-5: paused and locked rows are not part of the bench the suggestion draws from", async () => {
    // Eve is paused, Frank is already drafted: neither is selectable, so the
    // only waiting four has no legal fresher swap waiting.
    renderQueue({
      queue: buildQueue({
        p5: { is_paused: true },
        p6: { status: "drafted", status_priority: 1 },
      }),
    });
    await countsLoaded();
    tapFour();

    const none = await screen.findByTestId("fresher-four-none");
    expect(none.textContent).toBe("No fresher group is waiting.");
  });
});

describe("FFQ: applying the suggestion updates the selection; ignoring it still creates", () => {
  it("FFQ-6: applying swaps the ONE positional slot and the preview/checks follow", async () => {
    renderQueue();
    await countsLoaded();
    tapFour();
    await screen.findByTestId("fresher-four-suggestion");

    expect(screen.getByLabelText("Select Alice")).toBeChecked();
    expect(screen.getByLabelText("Select Eve")).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Move Alice to Team B" })).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("apply-fresher-four"));

    // Same positional slot, same team: Eve takes A1; Bob, Carol and Dave keep
    // their exact slots.
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Move Eve to Team B" })).toBeInTheDocument()
    );
    expect(screen.queryByRole("button", { name: "Move Alice to Team B" })).toBeNull();
    const preview = screen.getByTestId("team-preview");
    expect(preview).toHaveTextContent("Eve");
    expect(preview).not.toHaveTextContent("Alice");
    expect(within(preview).getByRole("button", { name: "Move Eve to Team B" })).toBeInTheDocument();
    expect(within(preview).getByRole("button", { name: "Move Bob to Team B" })).toBeInTheDocument();
    expect(
      within(preview).getByRole("button", { name: "Move Carol to Team A" })
    ).toBeInTheDocument();
    expect(
      within(preview).getByRole("button", { name: "Move Dave to Team A" })
    ).toBeInTheDocument();

    // The selection checkboxes follow the slots.
    expect(screen.getByLabelText("Select Eve")).toBeChecked();
    expect(screen.getByLabelText("Select Alice")).not.toBeChecked();

    // The last-game pair is gone, so the callout goes with it.
    expect(screen.queryByTestId("fresher-four-suggestion")).toBeNull();
    expect(screen.queryByTestId("fresher-four-none")).toBeNull();
    expect(screen.queryByTestId("repeat-headline")).toBeNull();

    // And the created match is exactly the previewed roster — slot order kept.
    fireEvent.click(screen.getByRole("button", { name: /add to on deck/i }));
    await waitFor(() =>
      expect(onCreateManualMatch).toHaveBeenCalledWith(["p5", "p2"], ["p3", "p4"], false)
    );
    expect(onCreateManualMatch).toHaveBeenCalledTimes(1);
  });

  it("FFQ-7: ignoring the suggestion still creates the ORIGINAL match", async () => {
    renderQueue();
    await countsLoaded();
    tapFour();
    await screen.findByTestId("fresher-four-suggestion");

    // Do NOT touch the swap: press the ordinary CTA.
    const cta = screen.getByRole("button", { name: /add to on deck/i });
    expect(cta).not.toBeDisabled();
    fireEvent.click(cta);

    await waitFor(() =>
      expect(onCreateManualMatch).toHaveBeenCalledWith(["p1", "p2"], ["p3", "p4"], false)
    );
    expect(onCreateManualMatch).toHaveBeenCalledTimes(1);
  });

  it("FFQ-8: applying is a user-initiated selection change — the episode warning is re-announced away", async () => {
    renderQueue();
    await countsLoaded();
    await act(async () => {});

    vi.useFakeTimers();
    try {
      tapFour();
      await act(async () => {
        vi.advanceTimersByTime(ANNOUNCE_DEBOUNCE_MS + 50);
      });
      expect(screen.getByRole("status").textContent).toContain("played together last game");
      expect(screen.getByTestId("apply-fresher-four")).toBeInTheDocument();

      fireEvent.click(screen.getByTestId("apply-fresher-four"));
      await act(async () => {
        vi.advanceTimersByTime(ANNOUNCE_DEBOUNCE_MS + 50);
      });
      // Only a bumped selectionEpoch schedules the new debounce; without it
      // the stale warning would stay frozen in the live region.
      expect(screen.getByRole("status").textContent).toBe("");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("FFQ: the positive suggestion is independent of the warning suppression", () => {
  it("FFQ-9: cap saturation hides the warning but keeps the concrete swap on screen", async () => {
    renderQueue({ capSaturationActive: true, capSaturationReason: "session_cap" });
    await countsLoaded();
    tapFour();

    const suggestion = await screen.findByTestId("fresher-four-suggestion");
    expect(suggestion).toBeInTheDocument();
    // Existing warning behaviour is unchanged: session_cap suppresses it all.
    expect(screen.queryByTestId("repeat-headline")).toBeNull();
    expect(screen.queryAllByTestId("repeat-marker")).toHaveLength(0);
    expect(screen.getByRole("button", { name: /add to on deck/i })).not.toBeDisabled();
  });

  it("FFQ-10: cap saturation does not hide 'No fresher group is waiting.' either", async () => {
    renderQueue({
      queue: QUEUE.slice(0, 4),
      capSaturationActive: true,
      capSaturationReason: "session_cap",
    });
    await countsLoaded();
    tapFour();

    const none = await screen.findByTestId("fresher-four-none");
    expect(none.textContent).toBe("No fresher group is waiting.");
    expect(screen.queryByTestId("repeat-headline")).toBeNull();
    expect(screen.getByRole("button", { name: /add to on deck/i })).not.toBeDisabled();
  });
});
