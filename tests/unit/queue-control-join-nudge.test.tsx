// @vitest-environment happy-dom
// ============================================================
// QueueControl — organizer Join Queue nudge vs row visibility
// ============================================================
// The banner is idle-only. These pins also assert the organizer's NAME
// stays on the surface that matches their status, so a sloppy "hide
// whenever they are the organizer" patch cannot land.
//
//   OJQ-W   waiting in the list → name in the table, no Join Queue
//   OJQ-D   drafted in the list → name in the table, no Join Queue
//   OJQ-OD  on_deck in the list → name + On Deck chip, no Join Queue
//   OJQ-P   absent from the list, on a live roster → no name, no Join Queue
//   OJQ-IDLE absent from the list and roster → Join Queue
// ============================================================

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within, waitFor } from "@testing-library/react";
import { QueueControl } from "@/components/organizer/queue-control";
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

const SESSION_ID = "sess-ojq";
const ORG = "org-miggy";

function makeQueueEntry(overrides: Partial<QueueFullWithWaitTime> = {}): QueueFullWithWaitTime {
  return {
    id: "entry-1",
    session_id: SESSION_ID,
    player_id: "p1",
    joined_at: new Date().toISOString(),
    games_played: 1,
    status: "waiting",
    position: 1,
    is_paused: false,
    paused_at: null,
    ready_at: null,
    created_at: new Date().toISOString(),
    display_name: "Player",
    skill_level: "intermediate",
    skill_level_int: 3,
    wait_minutes: 4,
    is_bottleneck: false,
    status_priority: 2,
    ...overrides,
  };
}

const BENCH = [
  makeQueueEntry({ id: "e-a", player_id: "p-a", display_name: "Alice", position: 1 }),
  makeQueueEntry({ id: "e-b", player_id: "p-b", display_name: "Bob", position: 2 }),
];

function renderControl(
  queue: QueueFullWithWaitTime[],
  over: {
    organizerOnRoster?: boolean;
    organizerHasQueueEntry?: boolean;
    organizerPlayerId?: string;
  } = {}
) {
  return render(
    <QueueControl
      sessionId={SESSION_ID}
      queue={queue}
      onCreateManualMatch={vi.fn().mockResolvedValue({})}
      onRemoveFromQueue={vi.fn().mockResolvedValue({})}
      onPausePlayer={vi.fn().mockResolvedValue({})}
      organizerPlayerId={over.organizerPlayerId ?? ORG}
      onJoinQueue={vi.fn().mockResolvedValue(undefined)}
      organizerOnRoster={over.organizerOnRoster ?? false}
      organizerHasQueueEntry={over.organizerHasQueueEntry}
      matchesRevision={0}
    />
  );
}

function queueTable() {
  const table = document.querySelector("table");
  if (!table) throw new Error("queue table not rendered");
  return table as HTMLElement;
}

beforeEach(() => {
  vi.mocked(getSessionPairCounts).mockResolvedValue({
    success: true,
    data: { partnerships: [], opponents: [] },
  });
});

async function countsLoaded() {
  await waitFor(() => expect(vi.mocked(getSessionPairCounts)).toHaveBeenCalled());
}

describe("QueueControl — organizer Join Queue nudge", () => {
  it("OJQ-W: waiting organizer stays in the table; Join Queue is hidden", async () => {
    renderControl([
      ...BENCH,
      makeQueueEntry({
        id: "e-org",
        player_id: ORG,
        display_name: "Miggy",
        position: 3,
        status: "waiting",
        status_priority: 2,
      }),
    ]);
    await countsLoaded();

    expect(within(queueTable()).getByText("Miggy")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /join queue/i })).not.toBeInTheDocument();
  });

  it("OJQ-D: drafted organizer stays in the table; Join Queue is hidden", async () => {
    renderControl([
      ...BENCH,
      makeQueueEntry({
        id: "e-org",
        player_id: ORG,
        display_name: "Miggy",
        position: 3,
        status: "drafted",
        status_priority: 1,
      }),
    ]);
    await countsLoaded();

    expect(within(queueTable()).getByText("Miggy")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /join queue/i })).not.toBeInTheDocument();
  });

  it("OJQ-OD: on-deck organizer stays in the table with the On Deck chip; Join Queue is hidden", async () => {
    renderControl([
      ...BENCH,
      makeQueueEntry({
        id: "e-org",
        player_id: ORG,
        display_name: "Miggy",
        position: 3,
        status: "on_deck",
        status_priority: 0,
      }),
    ]);
    await countsLoaded();

    const table = queueTable();
    expect(within(table).getByText("Miggy")).toBeInTheDocument();
    expect(within(table).getByText("On Deck")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /join queue/i })).not.toBeInTheDocument();
  });

  it("OJQ-P: playing organizer is absent from the table and Join Queue stays hidden", async () => {
    renderControl(BENCH, { organizerOnRoster: true });
    await countsLoaded();

    expect(screen.queryByText("Miggy")).not.toBeInTheDocument();
    expect(within(queueTable()).getByText("Alice")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /join queue/i })).not.toBeInTheDocument();
  });

  it("OJQ-IDLE: not in the list and not on a roster shows Join Queue", async () => {
    renderControl(BENCH);
    await countsLoaded();

    expect(screen.queryByText("Miggy")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /join queue/i })).toBeInTheDocument();
  });

  it("OJQ-P2: a playing organizer omitted from the view but holding a non-left queue row stays hidden", async () => {
    // Live-swap-in / revert-to-active: the view drops the `playing` row before
    // the debounced match-roster refetch adds them. The own-row read covers
    // that gap, so there must be no Join Queue banner even with an empty queue.
    renderControl(BENCH, { organizerHasQueueEntry: true });
    await countsLoaded();

    expect(screen.queryByText("Miggy")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /join queue/i })).not.toBeInTheDocument();
  });
});
