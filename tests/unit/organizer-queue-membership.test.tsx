// @vitest-environment happy-dom
// ============================================================
// Organizer queue membership — the own-row source of truth
// ============================================================
// v_queue_full_with_wait_time omits `playing`, so the queue list alone
// cannot tell "on court" from "idle". The hook reads the organizer's own
// queue_entries row (all statuses) in the same refresh as the view:
//
//   OJM-1  waiting organizer -> own row waiting, no banner
//   OJM-2  live-swap-in: view drops the playing organizer before the
//          match-roster refetch lands -> own row says playing, NO banner
//   OJM-3  after checkout (left) and with no roster -> banner returns
//   OJM-4  no organizer id -> no queue_entries read (optional param)
// ============================================================

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, act } from "@testing-library/react";
import type { QueueFullWithWaitTime } from "@/types/database";

const db = vi.hoisted(() => ({
  viewRows: [] as QueueFullWithWaitTime[],
  ownRow: null as { status: string } | null,
  ownError: null as { message: string } | null,
  viewError: null as { message: string } | null,
  queries: [] as { table: string; ops: string[] }[],
  queueHandlers: [] as (() => void)[],
}));

vi.mock("@/lib/realtime", () => ({
  subscribeToQueue: (_client: unknown, _sessionId: unknown, handler: () => void) => {
    db.queueHandlers.push(handler);
    return () => {};
  },
  subscribeToProfiles: () => () => {},
}));

vi.mock("@/app/actions/queue", () => ({
  togglePlayerPause: vi.fn(),
  removePlayerFromQueue: vi.fn(),
}));

vi.mock("@/app/actions/profile", () => ({
  getPlayerPin: vi.fn(),
  resetPlayerPin: vi.fn(),
  updatePlayerPin: vi.fn(),
  updatePlayerSkill: vi.fn(),
}));

vi.mock("@/app/actions/repeat-pairing", () => ({
  getSessionPairCounts: vi.fn(),
  getPairMatches: vi.fn(),
}));

vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

import { getSessionPairCounts } from "@/app/actions/repeat-pairing";
import { useOrganizerQueue } from "@/hooks/use-organizer-queue";
import { QueueControl } from "@/components/organizer/queue-control";

const SESSION_ID = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const ORG = "11111111-1111-4111-8111-111111111111";
const P2 = "22222222-2222-4222-8222-222222222222";

function makeRow(
  playerId: string,
  displayName: string,
  over: Partial<QueueFullWithWaitTime> = {}
): QueueFullWithWaitTime {
  return {
    id: `qe-${playerId}`,
    session_id: SESSION_ID,
    player_id: playerId,
    joined_at: "2026-08-21T09:00:00.000Z",
    games_played: 0,
    status: "waiting",
    position: null,
    is_paused: false,
    paused_at: null,
    ready_at: null,
    created_at: "2026-08-21T09:00:00.000Z",
    display_name: displayName,
    skill_level: "intermediate",
    skill_level_int: 3,
    wait_minutes: 5,
    is_bottleneck: false,
    status_priority: 2,
    ...over,
  };
}

function makeSupabase() {
  return {
    from(table: string) {
      const ops: string[] = [];
      db.queries.push({ table, ops });
      let profileIds: string[] = [];
      // The fake honours the queue_entries filters so a regression that
      // narrows the own-row read to e.g. status='waiting' is observable here:
      // it would return null instead of the playing row.
      const eqs: Array<[string, unknown]> = [];
      const ins: Array<[string, string[]]> = [];
      const chain: Record<string, unknown> = {
        select: (cols: string) => {
          ops.push(`select:${cols}`);
          return chain;
        },
        eq: (col: string, val: unknown) => {
          ops.push(`eq:${col}=${String(val)}`);
          eqs.push([col, val]);
          return chain;
        },
        in: (col: string, vals: string[]) => {
          ops.push(`in:${col}`);
          ins.push([col, vals]);
          profileIds = vals;
          return chain;
        },
        order: (col: string) => {
          ops.push(`order:${col}`);
          return chain;
        },
        maybeSingle: () => {
          ops.push("maybeSingle");
          if (table === "queue_entries") {
            const row = db.ownRow;
            const matchesEq = eqs.every(([col, val]) => {
              if (col === "status") return row?.status === val;
              if (col === "session_id") return val === SESSION_ID;
              if (col === "player_id") return val === ORG;
              return true;
            });
            const matchesIn = ins.every(
              ([col, vals]) => col !== "status" || (row !== null && vals.includes(row.status))
            );
            return Promise.resolve({
              data: row !== null && matchesEq && matchesIn ? row : null,
              error: db.ownError,
            });
          }
          return Promise.resolve({ data: null, error: null });
        },
        then: (onFulfilled: (v: unknown) => unknown) => {
          let out: { data: unknown; error: unknown } = { data: [], error: null };
          if (table === "v_queue_full_with_wait_time") {
            out = { data: db.viewRows, error: db.viewError };
          } else if (table === "profiles") {
            out = { data: profileIds.map((id) => ({ id })), error: null };
          }
          return Promise.resolve(out).then(onFulfilled);
        },
      };
      return chain;
    },
    auth: {
      getSession: () => Promise.resolve({ data: { session: { access_token: "t" } } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: vi.fn() } } }),
    },
  };
}

const supabase = makeSupabase() as never;

function Harness({ organizerId = ORG }: { organizerId?: string | null }) {
  const { queue, organizerQueueStatus } = useOrganizerQueue(
    SESSION_ID,
    supabase,
    undefined,
    undefined,
    undefined,
    organizerId ?? undefined
  );
  return (
    <QueueControl
      sessionId={SESSION_ID}
      queue={queue}
      profiles={new Map()}
      onCreateManualMatch={vi.fn().mockResolvedValue({})}
      onRemoveFromQueue={vi.fn().mockResolvedValue({})}
      onPausePlayer={vi.fn().mockResolvedValue({})}
      organizerPlayerId={ORG}
      onJoinQueue={vi.fn().mockResolvedValue(undefined)}
      organizerOnRoster={false}
      organizerHasQueueEntry={organizerQueueStatus !== null}
      matchesRevision={0}
    />
  );
}

const joinButton = () => screen.queryByRole("button", { name: /join queue/i });

beforeEach(() => {
  db.viewRows = [];
  db.ownRow = null;
  db.ownError = null;
  db.viewError = null;
  db.queries = [];
  db.queueHandlers = [];
  vi.mocked(getSessionPairCounts).mockResolvedValue({
    success: true,
    data: { partnerships: [], opponents: [] },
  });
});

describe("useOrganizerQueue — organizerQueueStatus (own queue_entries row)", () => {
  it("OJM-1: a waiting organizer is read from the view and the own row; no banner", async () => {
    db.viewRows = [makeRow(ORG, "Miggy"), makeRow(P2, "Ben")];
    db.ownRow = { status: "waiting" };

    render(<Harness />);

    await waitFor(() => expect(screen.getByText("Miggy")).toBeInTheDocument());
    expect(joinButton()).toBeNull();

    const own = db.queries.find((q) => q.table === "queue_entries");
    expect(own).toBeDefined();
    expect(own!.ops).toContain("select:status");
    expect(own!.ops).toContain(`eq:session_id=${SESSION_ID}`);
    expect(own!.ops).toContain(`eq:player_id=${ORG}`);
    expect(own!.ops).toContain("maybeSingle");
    // ALL statuses must be read — a status filter would drop a playing
    // organizer from the own-row read and reopen the transition flash.
    expect(own!.ops.some((op) => op.startsWith("eq:status=") || op.startsWith("in:status"))).toBe(
      false
    );
  });

  it("OJM-2: live-swap-in — the view drops the playing organizer before the roster refetch, yet no banner shows", async () => {
    // Initial: organizer is waiting in the visible queue.
    db.viewRows = [makeRow(ORG, "Miggy"), makeRow(P2, "Ben")];
    db.ownRow = { status: "waiting" };
    render(<Harness />);
    await waitFor(() => expect(screen.getByText("Miggy")).toBeInTheDocument());
    expect(joinButton()).toBeNull();

    // swap_player_in_active_match commits: status → playing. The view omits
    // them; the match roster refetch is still 200 ms debounce + 4 queries away.
    db.viewRows = [makeRow(P2, "Ben")];
    db.ownRow = { status: "playing" };
    await act(async () => {
      db.queueHandlers.forEach((h) => h());
      await Promise.resolve();
      await Promise.resolve();
    });

    await waitFor(() => expect(screen.queryByText("Miggy")).not.toBeInTheDocument());
    // The own-row read fires in the SAME fetchQueue as the view, so the gap
    // where queue=[] AND roster=[] can never paint the false banner.
    expect(joinButton()).toBeNull();
  });

  it("OJM-3: after checkout (left) with no roster, the Join Queue banner returns", async () => {
    db.viewRows = [makeRow(ORG, "Miggy"), makeRow(P2, "Ben")];
    db.ownRow = { status: "waiting" };
    render(<Harness />);
    await waitFor(() => expect(screen.getByText("Miggy")).toBeInTheDocument());
    expect(joinButton()).toBeNull();

    db.viewRows = [makeRow(P2, "Ben")];
    db.ownRow = { status: "left" };
    await act(async () => {
      db.queueHandlers.forEach((h) => h());
      await Promise.resolve();
      await Promise.resolve();
    });

    await waitFor(() => expect(joinButton()).toBeInTheDocument());
  });

  it("OJM-4: without an organizer id the hook does not read queue_entries", async () => {
    db.viewRows = [makeRow(P2, "Ben")];
    db.ownRow = { status: "playing" };

    render(<Harness organizerId={null} />);

    await waitFor(() => expect(screen.getByText("Ben")).toBeInTheDocument());
    expect(db.queries.some((q) => q.table === "queue_entries")).toBe(false);
    // No own-row read means no claim about participation: the banner shows.
    expect(joinButton()).toBeInTheDocument();
  });
});
