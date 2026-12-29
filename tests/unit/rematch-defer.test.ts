// ============================================================
// Task 3 — "Wait for a better mix while every court is busy"
// ============================================================
// Unit half of the coverage:
//   RD-P*  pure helpers: the explicit-`on` flag, "a court needs a match",
//          anchor urgency and the after-compose deferral decision
//   RD-ENG-*  the real runEngineForSession path, mocked at the DB boundary:
//          a rematch fallback is NOT committed when all courts are busy and
//          a match is in progress; it IS committed when a court is free, the
//          anchor is Red Zone, or nothing is in progress.
//   RD-CALLNEXT  Call Next (bypassGate) never defers.
//
// The real-database half (auto-publish late seat, competing start, draft-mode
// full lifecycle, cancel) lives in tests/integration/rematch-defer-realdb.test.ts.
// ============================================================

import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/utils/supabase/service", () => ({ createServiceClient: vi.fn() }));
vi.mock("@/utils/supabase/server", () => ({ createServerSupabaseClient: vi.fn() }));
const afterState = vi.hoisted(() => ({
  returns: [] as unknown[],
  callCount: 0,
  throwOnCall: -1,
}));
vi.mock("next/server", () => ({
  after: (cb: () => unknown) => {
    afterState.callCount += 1;
    if (afterState.callCount === afterState.throwOnCall) {
      throw new Error("after context unavailable");
    }
    const result = cb();
    afterState.returns.push(result);
    return result;
  },
}));
vi.mock("@/app/actions/_shared", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/app/actions/_shared")>()),
  isSessionActive: vi.fn(async () => true),
  getActorContext: vi.fn(async (userId: string) => ({ id: userId, name: "Test Organizer" })),
}));
vi.mock("@/lib/notifications/push-server", () => ({
  pushToPlayers: vi.fn().mockResolvedValue({ sent: 0, errors: 0 }),
}));
vi.mock("@/lib/broadcast", () => ({
  broadcastCapSaturation: vi.fn().mockResolvedValue(undefined),
  broadcastRematchDeferred: vi.fn().mockResolvedValue(undefined),
}));
const engineEvents = vi.hoisted(() => ({
  recordEngineEvent: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/engine-events", () => engineEvents);

import { createServiceClient } from "@/utils/supabase/service";
import { createServerSupabaseClient } from "@/utils/supabase/server";
import { broadcastCapSaturation, broadcastRematchDeferred } from "@/lib/broadcast";
import {
  callNextMatch,
  promoteOnDeckMatchInternal,
  refillFreedCourtAfterPromotion,
  runEngineForSession,
} from "@/app/actions/matchmaking";
import {
  aCourtNeedsMatch,
  anchorBlocksRematchDefer,
  isReadyPublishedPending,
  isRematchDeferEnabled,
  shouldDeferRematchFallback,
  type PendingCapRow,
} from "@/lib/matchmaking-slots";

// ── Env: the Task 3 flag is OFF unless explicitly `on`; R1 must be ON so the
//    fallback path exists at all. Restore everything after each test.
const ORIGINAL_DEFER = process.env.MATCHMAKING_REMATCH_DEFER;
const ORIGINAL_NO_REMATCH = process.env.MATCHMAKING_NO_IMMEDIATE_REMATCH;
const ORIGINAL_LEAST = process.env.MATCHMAKING_LEAST_REMATCH_FALLBACK;
const ORIGINAL_SHARED = process.env.MATCHMAKING_SHARED_GAMES_PREFERENCE;

beforeEach(() => {
  vi.clearAllMocks();
  afterState.returns.length = 0;
  afterState.callCount = 0;
  afterState.throwOnCall = -1;
  process.env.MATCHMAKING_REMATCH_DEFER = "on";
  process.env.MATCHMAKING_NO_IMMEDIATE_REMATCH = "on";
  delete process.env.MATCHMAKING_LEAST_REMATCH_FALLBACK;
  delete process.env.MATCHMAKING_SHARED_GAMES_PREFERENCE;
});
afterEach(() => {
  if (ORIGINAL_DEFER === undefined) delete process.env.MATCHMAKING_REMATCH_DEFER;
  else process.env.MATCHMAKING_REMATCH_DEFER = ORIGINAL_DEFER;
  if (ORIGINAL_NO_REMATCH === undefined) delete process.env.MATCHMAKING_NO_IMMEDIATE_REMATCH;
  else process.env.MATCHMAKING_NO_IMMEDIATE_REMATCH = ORIGINAL_NO_REMATCH;
  if (ORIGINAL_LEAST === undefined) delete process.env.MATCHMAKING_LEAST_REMATCH_FALLBACK;
  else process.env.MATCHMAKING_LEAST_REMATCH_FALLBACK = ORIGINAL_LEAST;
  if (ORIGINAL_SHARED === undefined) delete process.env.MATCHMAKING_SHARED_GAMES_PREFERENCE;
  else process.env.MATCHMAKING_SHARED_GAMES_PREFERENCE = ORIGINAL_SHARED;
});

// ── Pure helpers ─────────────────────────────────────────────

describe("RD-P: MATCHMAKING_REMATCH_DEFER is explicitly `on` only", () => {
  it("RD-P1: unset, empty, false, off, 0 and even true are OFF; only on/ON is ON", () => {
    // `undefined` is the default-parameter placeholder — test the unset env
    // variable itself, then the explicit strings.
    delete process.env.MATCHMAKING_REMATCH_DEFER;
    expect(isRematchDeferEnabled()).toBe(false);
    expect(isRematchDeferEnabled("")).toBe(false);
    expect(isRematchDeferEnabled("   ")).toBe(false);
    expect(isRematchDeferEnabled("off")).toBe(false);
    expect(isRematchDeferEnabled("false")).toBe(false);
    expect(isRematchDeferEnabled("0")).toBe(false);
    expect(isRematchDeferEnabled("true")).toBe(false);
    expect(isRematchDeferEnabled("on")).toBe(true);
    expect(isRematchDeferEnabled(" ON ")).toBe(true);
    expect(isRematchDeferEnabled("On")).toBe(true);
    process.env.MATCHMAKING_REMATCH_DEFER = "on";
  });
});

describe("RD-P2: isReadyPublishedPending / aCourtNeedsMatch", () => {
  const pending = (over: Partial<PendingCapRow>): PendingCapRow => ({
    is_published: true,
    is_held: false,
    held_ready_at: null,
    ...over,
  });
  const now = 1_000_000;

  it("an unpublished draft and an unready held draft are not promotable", () => {
    expect(isReadyPublishedPending(pending({ is_published: false }), now)).toBe(false);
    expect(isReadyPublishedPending(pending({ is_held: true, held_ready_at: null }), now)).toBe(
      false
    );
    expect(
      isReadyPublishedPending(
        pending({ is_held: true, held_ready_at: new Date(now + 60_000).toISOString() }),
        now
      )
    ).toBe(false);
    expect(
      isReadyPublishedPending(
        pending({ is_held: true, held_ready_at: new Date(now - 1).toISOString() }),
        now
      )
    ).toBe(true);
    expect(isReadyPublishedPending(pending({}), now)).toBe(true);
  });

  it("a court needs a match only when available courts outnumber ready published pending", () => {
    expect(aCourtNeedsMatch({ courts: [{ status: "available" }], pending: [], nowMs: now })).toBe(
      true
    );
    expect(
      aCourtNeedsMatch({
        courts: [{ status: "available" }],
        pending: [pending({})],
        nowMs: now,
      })
    ).toBe(false);
    // Two free courts, one ready on-deck match → the second court still needs one.
    expect(
      aCourtNeedsMatch({
        courts: [{ status: "available" }, { status: "available" }],
        pending: [pending({})],
        nowMs: now,
      })
    ).toBe(true);
    // Busy / closed courts don't count; drafts and unready holds don't fill.
    expect(
      aCourtNeedsMatch({
        courts: [{ status: "in_use" }, { status: "closed" }],
        pending: [],
        nowMs: now,
      })
    ).toBe(false);
    expect(
      aCourtNeedsMatch({
        courts: [{ status: "available" }],
        pending: [
          pending({ is_published: false }),
          pending({ is_held: true, held_ready_at: null }),
        ],
        nowMs: now,
      })
    ).toBe(true);
    // A ready held draft does fill an available court.
    expect(
      aCourtNeedsMatch({
        courts: [{ status: "available" }],
        pending: [pending({ is_held: true, held_ready_at: new Date(now - 1).toISOString() })],
        nowMs: now,
      })
    ).toBe(false);
  });
});

describe("RD-P3: anchor urgency and the after-compose deferral decision", () => {
  it("Red Zone (wait >= 20) and Hard Cap anchors block deferral", () => {
    expect(
      anchorBlocksRematchDefer({
        wait_minutes: 20,
        priorityScore: 1000,
        games_played: 0,
        isPulled: false,
      })
    ).toBe(true);
    expect(
      anchorBlocksRematchDefer({
        wait_minutes: 25,
        priorityScore: 2000,
        games_played: 2,
        isPulled: false,
      })
    ).toBe(true);
    expect(
      anchorBlocksRematchDefer({
        wait_minutes: 14,
        priorityScore: 14,
        games_played: 0,
        isPulled: false,
      })
    ).toBe(false);
    // A pulled body is never a Red Zone anchor (isRedZonePlayer returns false).
    expect(
      anchorBlocksRematchDefer({
        wait_minutes: 30,
        priorityScore: 10,
        games_played: 0,
        isPulled: true,
      })
    ).toBe(false);
  });

  it("RD-P3: defers only when ALL six conditions hold", () => {
    const all = {
      enabled: true,
      bypassGate: false,
      rematchFallback: true,
      anchorIsUrgent: false,
      courtNeedsMatch: false,
      inProgressCount: 1,
    };
    expect(shouldDeferRematchFallback(all)).toBe(true);
    expect(shouldDeferRematchFallback({ ...all, enabled: false })).toBe(false);
    expect(shouldDeferRematchFallback({ ...all, bypassGate: true })).toBe(false);
    expect(shouldDeferRematchFallback({ ...all, rematchFallback: false })).toBe(false);
    expect(shouldDeferRematchFallback({ ...all, anchorIsUrgent: true })).toBe(false);
    expect(shouldDeferRematchFallback({ ...all, courtNeedsMatch: true })).toBe(false);
    expect(shouldDeferRematchFallback({ ...all, inProgressCount: 0 })).toBe(false);
  });
});

// ── Mocked Supabase queue (mirrors matchmaking-engine.test.ts) ──

type MockResponse = {
  data?: unknown;
  error?: { message: string; code?: string } | null;
  count?: number | null;
};

function makeBuilder(response: MockResponse) {
  const b: Record<string, unknown> = {};
  b.update = () => b;
  b.insert = () => b;
  b.then = (onFulfilled: (v: MockResponse) => unknown, onRejected: (e: unknown) => unknown) =>
    Promise.resolve(response).then(onFulfilled, onRejected);
  b.catch = (onRejected: (e: unknown) => unknown) => Promise.resolve(response).catch(onRejected);
  b.single = () => Promise.resolve(response);
  b.maybeSingle = () => Promise.resolve(response);
  for (const method of [
    "select",
    "eq",
    "neq",
    "in",
    "order",
    "limit",
    "range",
    "or",
    "is",
    "not",
    "gt",
    "gte",
    "lt",
    "lte",
    "contains",
    "filter",
    "upsert",
  ]) {
    b[method] = () => b;
  }
  return b;
}

/** A builder whose every await rejects — simulates a thrown network/query error. */
function makeRejectingBuilder(message: string) {
  const b: Record<string, unknown> = {};
  b.then = (onFulfilled: (v: unknown) => unknown, onRejected: (e: unknown) => unknown) =>
    Promise.reject(new Error(message)).then(onFulfilled, onRejected);
  b.catch = (onRejected: (e: unknown) => unknown) =>
    Promise.reject(new Error(message)).catch(onRejected);
  b.single = () => Promise.reject(new Error(message));
  b.maybeSingle = () => Promise.reject(new Error(message));
  for (const method of [
    "select",
    "eq",
    "neq",
    "in",
    "order",
    "limit",
    "range",
    "or",
    "is",
    "not",
    "gt",
    "gte",
    "lt",
    "lte",
    "contains",
    "filter",
    "upsert",
    "update",
    "insert",
  ]) {
    b[method] = () => b;
  }
  return b;
}

function makeMockClient(
  fromResponses: MockResponse[],
  rpcResponses: MockResponse[] = [],
  rejectFromIndices: number[] = []
) {
  let fromIdx = 0;
  let rpcIdx = 0;
  const queriedTables: string[] = [];
  const from = vi.fn((table: string) => {
    if (table === "engine_events") {
      return makeBuilder({ data: null, error: null });
    }
    queriedTables.push(table);
    const idx = fromIdx++;
    if (rejectFromIndices.includes(idx)) return makeRejectingBuilder("simulated query failure");
    const result = fromResponses[idx] ?? { data: null, error: null };
    return makeBuilder(result);
  });
  const rpc = vi.fn(() => {
    const result = rpcResponses[rpcIdx++] ?? { data: null, error: null };
    return Promise.resolve(result);
  });
  return { from, rpc, queriedTables };
}

const SESSION_ID = "00000000-0000-4000-8000-000000000011";

// A stale four: all four waiters come from the same last game, so no clean
// four exists and the engine's only route is the rematch fallback.
const WAITERS = ["p0", "p1", "p2", "p3"];
function stalePool(waitMinutes = [14, 12, 12, 12]) {
  return WAITERS.map((player_id, i) => ({
    id: `entry-${player_id}`,
    session_id: SESSION_ID,
    player_id,
    joined_at: new Date(Date.now() - waitMinutes[i] * 60_000).toISOString(),
    games_played: 2,
    status: "waiting" as const,
    position: null,
    is_paused: false,
    paused_at: null,
    created_at: new Date().toISOString(),
    display_name: `Player ${i}`,
    skill_level: "intermediate" as const,
    skill_level_int: 4,
    wait_minutes: waitMinutes[i],
    is_bottleneck: false,
  }));
}
const STALE_ROSTER = WAITERS.map((player_id, i) => ({
  match_id: "m-old",
  player_id,
  team: i < 2 ? "a" : "b",
}));

/** The from() responses for one runEngineForSession that composes the stale four. */
function emptyEngineFixture(args: {
  courts: Array<{ id: string; status: string }>;
  waitMinutes?: number[];
  tail: MockResponse[];
  rpc?: MockResponse[];
}) {
  return makeMockClient(
    [
      { data: { is_auto_matchmaking_on: true }, error: null }, // [0] toggle
      { data: args.courts, error: null }, // [1] courts (id, status)
      { data: stalePool(args.waitMinutes), error: null }, // [2] v_queue (waiting)
      { data: [], error: null }, // [3] pending rows: none
      { data: { max_auto_drafts_override: null, auto_publish: false }, error: null }, // [4] session
      { data: [], error: null }, // [5] match_events (rejection memory)
      { data: [{ id: "m-old" }], error: null }, // [6] snapshot: committed match ids
      { data: stalePool(args.waitMinutes), error: null }, // [7] fetchActivePool
      { data: STALE_ROSTER, error: null }, // [8] snapshot: match_players roster
      ...args.tail,
    ],
    args.rpc ?? [{ data: null, error: { message: "stop after one slot" } }]
  );
}

describe("RD-ENG: runEngineForSession deferral decision", () => {
  it("RD-ENG-1: defers the rematch fallback when all courts are busy and a match is in progress", async () => {
    const mock = emptyEngineFixture({
      courts: [{ id: "c1", status: "in_use" }],
      tail: [
        // Task 4 escape hold first reads the FRESH deferral state: pending-fresh
        // (no ready published → no court needs a match) then in_progress: 1.
        { data: [], error: null },
        { data: [{ id: "live-1" }], error: null },
        // hasFeedableCapacity → false (no spare; escape hold skipped), then defer.
        { data: [], error: null },
      ],
    });
    vi.mocked(createServiceClient).mockReturnValue(mock as never);

    await runEngineForSession(SESSION_ID);

    // Nothing was committed: the only rpc (create_match_with_players) is not called.
    expect(mock.rpc).not.toHaveBeenCalled();
    expect(broadcastRematchDeferred).toHaveBeenCalledTimes(1);
    expect(broadcastRematchDeferred).toHaveBeenCalledWith(SESSION_ID, {
      at: expect.any(String),
    });
    // A deferral is NOT cap saturation: that alert must not fire.
    expect(broadcastCapSaturation).not.toHaveBeenCalled();
    expect(engineEvents.recordEngineEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: SESSION_ID,
        kind: "rematch_deferred",
        payload: expect.objectContaining({
          inProgressCount: 1,
          holdSkipReason: "no_capacity",
        }),
      })
    );
    // logEngineEvent must return the insert promise to after() — `void` inside
    // the callback drops the row when Vercel freezes the isolate.
    expect(afterState.returns.length).toBeGreaterThan(0);
    expect(afterState.returns.every((r) => r instanceof Promise)).toBe(true);
  });

  it("RD-ENG-1b: D4 (an unready hold already exists on a 2-court session) stamps holdSkipReason=d4", async () => {
    const mock = emptyEngineFixture({
      courts: [{ id: "c1", status: "in_use" }],
      tail: [
        { data: [], error: null }, // pending-fresh: no court needs a match
        { data: [{ id: "live-1" }], error: null }, // in_progress: 1
        // ONE capacity/D4 read: 2 feedable > 1 held (ratio passes), unreadyHeld=1
        // (< global cap of 2) so capacity passes and D4 sees the existing hold.
        {
          data: [
            { is_held: false, held_ready_at: null },
            { is_held: false, held_ready_at: null },
            { is_held: true, held_ready_at: null },
          ],
          error: null,
        },
      ],
    });
    vi.mocked(createServiceClient).mockReturnValue(mock as never);

    await runEngineForSession(SESSION_ID);

    expect(mock.rpc).not.toHaveBeenCalled();
    expect(engineEvents.recordEngineEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "rematch_deferred",
        payload: expect.objectContaining({ holdSkipReason: "d4" }),
      })
    );
    // Preamble (2) + pendingFresh + in_progress + capacity/D4 = 5 matches reads
    // (was 6 with the separate countUnreadyHeldDrafts read).
    expect(mock.queriedTables.filter((t) => t === "matches")).toHaveLength(5);
  });

  it("RD-ENG-1e: the feedable>held ratio wins over D4 — feedable=1, held=1 → no_capacity", async () => {
    const mock = emptyEngineFixture({
      courts: [{ id: "c1", status: "in_use" }],
      tail: [
        { data: [], error: null }, // pending-fresh
        { data: [{ id: "live-1" }], error: null }, // in_progress: 1
        // Capacity fails the global ratio even though an unready hold exists;
        // capacity is checked before D4, so the skip reason is no_capacity.
        {
          data: [
            { is_held: false, held_ready_at: null },
            { is_held: true, held_ready_at: null },
          ],
          error: null,
        },
      ],
    });
    vi.mocked(createServiceClient).mockReturnValue(mock as never);

    await runEngineForSession(SESSION_ID);

    expect(mock.rpc).not.toHaveBeenCalled();
    expect(engineEvents.recordEngineEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "rematch_deferred",
        payload: expect.objectContaining({ holdSkipReason: "no_capacity" }),
      })
    );
  });

  it("RD-ENG-1c: no eligible playing body stamps holdSkipReason=no_body", async () => {
    const mock = emptyEngineFixture({
      courts: [{ id: "c1", status: "in_use" }],
      tail: [
        { data: [], error: null }, // pending-fresh
        { data: [{ id: "live-1" }], error: null }, // in_progress: 1
        { data: [{ is_held: false, held_ready_at: null }], error: null }, // capacity → true, unreadyHeld=0
        { data: [], error: null }, // fetchPullablePlayers: no in_progress rows
      ],
    });
    vi.mocked(createServiceClient).mockReturnValue(mock as never);

    await runEngineForSession(SESSION_ID);

    expect(mock.rpc).not.toHaveBeenCalled();
    expect(engineEvents.recordEngineEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "rematch_deferred",
        payload: expect.objectContaining({ holdSkipReason: "no_body" }),
      })
    );
  });

  it("RD-ENG-1d: an eligible body that cannot form a clean 3+1 stamps holdSkipReason=no_clean_four", async () => {
    const mock = emptyEngineFixture({
      courts: [{ id: "c1", status: "in_use" }],
      tail: [
        { data: [], error: null }, // pending-fresh
        { data: [{ id: "live-1" }], error: null }, // in_progress: 1
        { data: [{ is_held: false, held_ready_at: null }], error: null }, // capacity → true, unreadyHeld=0
        { data: [{ id: "mip", started_at: "2026-08-12T11:50:00.000Z" }], error: null },
        { data: [{ match_id: "mip", player_id: "p4" }], error: null },
        {
          data: [
            {
              id: "qe4",
              player_id: "p4",
              games_played: 1,
              joined_at: "2026-08-12T11:00:00.000Z",
              created_at: "2026-08-12T11:00:00.000Z",
              is_paused: false,
            },
          ],
          error: null,
        },
        {
          data: [{ id: "p4", display_name: "Player 4", skill_level: "intermediate" }],
          error: null,
        },
        { data: [], error: null }, // held drafts
        {
          data: [{ id: "mip", started_at: "2026-08-12T11:50:00.000Z", completed_at: null }],
          error: null,
        },
        { data: [{ match_id: "mip", player_id: "p4" }], error: null },
      ],
    });
    vi.mocked(createServiceClient).mockReturnValue(mock as never);

    await runEngineForSession(SESSION_ID);

    expect(mock.rpc).not.toHaveBeenCalled();
    expect(engineEvents.recordEngineEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "rematch_deferred",
        payload: expect.objectContaining({ holdSkipReason: "no_clean_four" }),
      })
    );
  });

  it("RD-ENG-2: does not defer when a court is available (a court needs a match)", async () => {
    const mock = emptyEngineFixture({
      courts: [{ id: "c1", status: "available" }],
      tail: [
        { data: [], error: null }, // pending-fresh: 0 ready published (court available → needs a match)
        { data: [{ id: "live-1" }], error: null }, // in_progress: 1
        { data: [], error: null }, // hasFeedableCapacity → false (no spare; ordinary hold skipped)
      ],
    });
    vi.mocked(createServiceClient).mockReturnValue(mock as never);

    await runEngineForSession(SESSION_ID);

    expect(mock.rpc).toHaveBeenCalledWith(
      "create_match_with_players",
      expect.objectContaining({ p_session_id: SESSION_ID, p_origin: "auto" })
    );
    expect(broadcastRematchDeferred).not.toHaveBeenCalled();
    // This fixture's commit RPC is the "stop after one slot" error, so the
    // match is not created — the durable signal that we did NOT defer is
    // engine_run with rematchDefer on, and no rematch_deferred row.
    expect(engineEvents.recordEngineEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: SESSION_ID,
        kind: "engine_run",
        payload: expect.objectContaining({ rematchDefer: true }),
      })
    );
    expect(
      engineEvents.recordEngineEvent.mock.calls.map((c) => (c[0] as { kind: string }).kind)
    ).not.toContain("rematch_deferred");
  });

  it("RD-ENG-3: does not defer when the anchor is Red Zone", async () => {
    // Anchor p0 waits 22 min → RED_ZONE; everyone else waits 10.
    // The tail provides the two fresh reads that WOULD make deferral fire if
    // the anchor-urgency guard were removed: no ready pending + 1 in_progress
    // on a court with no free slot. The guard must skip those reads and serve.
    const mock = emptyEngineFixture({
      courts: [{ id: "c1", status: "in_use" }],
      waitMinutes: [22, 10, 10, 10],
      tail: [
        { data: [], error: null }, // pending-fresh (if the guard did not skip)
        { data: [{ id: "live-1" }], error: null }, // in_progress: 1
      ],
    });
    vi.mocked(createServiceClient).mockReturnValue(mock as never);

    await runEngineForSession(SESSION_ID);

    expect(mock.rpc).toHaveBeenCalledWith("create_match_with_players", expect.anything());
    expect(broadcastRematchDeferred).not.toHaveBeenCalled();
  });

  it("RD-ENG-4: does not defer when nothing is in progress (no wake-up would come)", async () => {
    const mock = emptyEngineFixture({
      courts: [{ id: "c1", status: "in_use" }],
      tail: [
        { data: [], error: null }, // pending-fresh (no ready published)
        { data: [], error: null }, // no in_progress matches → not the deferral state
        { data: [], error: null }, // hasFeedableCapacity → false (no spare; ordinary hold skipped)
      ],
    });
    vi.mocked(createServiceClient).mockReturnValue(mock as never);

    await runEngineForSession(SESSION_ID);

    expect(mock.rpc).toHaveBeenCalledWith("create_match_with_players", expect.anything());
    expect(broadcastRematchDeferred).not.toHaveBeenCalled();
  });

  it("RD-ENG-5: flag OFF → the fallback is served exactly as before (no deferral, no freshness reads)", async () => {
    process.env.MATCHMAKING_REMATCH_DEFER = "off";
    const mock = emptyEngineFixture({
      courts: [{ id: "c1", status: "in_use" }],
      tail: [
        // No deferral block reads: only the hold probe.
        { data: [], error: null },
      ],
    });
    vi.mocked(createServiceClient).mockReturnValue(mock as never);

    await runEngineForSession(SESSION_ID);

    expect(mock.rpc).toHaveBeenCalledWith("create_match_with_players", expect.anything());
    expect(broadcastRematchDeferred).not.toHaveBeenCalled();
  });
});

// ── RD-CALLNEXT: Call Next (bypassGate) never defers ─────────

const COURT_A = "00000000-0000-4000-8000-0000000000a1";
const COURT_B = "00000000-0000-4000-8000-0000000000b2";
const CALL_NEXT_STARTED_BY = {
  trigger: "call_next" as const,
  actorId: "test-user",
  actorName: "Test Organizer",
};

describe("RD-CALLNEXT: Call Next never defers (bypassGate wiring)", () => {
  it("RD-CALLNEXT-1: engine run under bypassGate commits the rematch fallback instead of deferring", async () => {
    // Two courts, both busy after the claim: A is the court Call Next claimed
    // (available → in_use), B holds the one in_progress match. With pending=0
    // and available=0, the only thing stopping the Task 3b deferral is
    // bypassGate. If that guard were removed the engine would defer and the
    // commit RPC would never run.
    const mock = makeMockClient(
      [
        { data: { created_by: "test-user", club_id: "club-1" }, error: null }, // 0 isSessionOrganizer: sessions
        { data: null, error: null }, // 1 isSessionOrganizer: session_organizers
        { data: { id: COURT_A }, error: null }, // 2 court ownership gate
        { data: [{ id: COURT_A }], error: null }, // 3 claim available → in_use
        { data: { id: COURT_A }, error: null }, // 4 promote #1: court ownership
        { data: [], error: null }, // 5 promote #1: published pending
        { data: [], error: null }, // 6 promote #1: draft-blocking read
        { data: { is_auto_matchmaking_on: true }, error: null }, // 7 toggle
        {
          data: [
            { id: COURT_B, status: "in_use" },
            { id: COURT_A, status: "in_use" },
          ],
          error: null,
        }, // 8 engine courts
        { data: stalePool(), error: null }, // 9 engine waiting rows
        { data: [], error: null }, // 10 engine pending rows
        { data: { max_auto_drafts_override: null, auto_publish: true }, error: null }, // 11 engine session
        { data: [], error: null }, // 12 engine match_events
        { data: [{ id: "m-old" }], error: null }, // 13 slot snapshot: match ids
        { data: stalePool(), error: null }, // 14 slot pool
        { data: STALE_ROSTER, error: null }, // 15 slot match_players
        { data: { id: COURT_A }, error: null }, // 16 promote #2: court ownership
        { data: [], error: null }, // 17 promote #2: published pending
        { data: [], error: null }, // 18 promote #2: draft-blocking read
        { data: [], error: null }, // 19 release guard: in_progress on court A
        { data: null, error: null }, // 20 release claim → available
      ],
      [{ data: null, error: { message: "stop after one slot" } }] // commit RPC error stops the slot
    );
    vi.mocked(createServiceClient).mockReturnValue(mock as never);
    vi.mocked(createServerSupabaseClient).mockResolvedValue({
      auth: {
        getUser: vi.fn().mockResolvedValue({ data: { user: { id: "test-user" } }, error: null }),
      },
    } as never);

    const result = await callNextMatch(SESSION_ID, COURT_A);

    // The engine committed instead of deferring: create_match_with_players ran.
    expect(mock.rpc).toHaveBeenCalledWith(
      "create_match_with_players",
      expect.objectContaining({ p_session_id: SESSION_ID, p_origin: "auto" })
    );
    expect(broadcastRematchDeferred).not.toHaveBeenCalled();
    expect(broadcastCapSaturation).not.toHaveBeenCalled();
    // Retry promotion found nothing in this fixture → the call fails as before.
    expect(result.success).toBe(false);
  });
});

// ── RD-CLAIM-KEEP: a successful Call Next keeps its court claim ──

describe("RD-CLAIM-KEEP: a successful Call Next keeps its court claim", () => {
  it("does not release the claimed court when scheduling the refill throws", async () => {
    // Call 1 is promote's post-start COURT_CALL push; call 2 is the refill
    // schedule awaited after a successful promotion.
    afterState.throwOnCall = 2;
    const mock = makeMockClient(
      [
        { data: { created_by: "test-user", club_id: "club-1" }, error: null }, // 0 organizer
        { data: null, error: null }, // 1 organizer session_organizers
        { data: { id: COURT_A }, error: null }, // 2 court ownership gate
        { data: [{ id: COURT_A }], error: null }, // 3 claim available → in_use
        { data: { id: COURT_A }, error: null }, // 4 promote ownership gate
        {
          data: [
            {
              id: "m-ready",
              is_held: false,
              held_ready_at: null,
              is_mixed_level: false,
            },
          ],
          error: null,
        }, // 5 pending published
        {
          data: [
            { player_id: "p0", team: "a" },
            { player_id: "p1", team: "a" },
            { player_id: "p2", team: "b" },
            { player_id: "p3", team: "b" },
          ],
          error: null,
        }, // 6 roster
        { count: 0, data: null, error: null }, // 7 left count
        { data: [], error: null }, // 8 profiles
      ],
      [
        {
          data: { success: true, match_id: "m-ready", event_id: "evt-start-1" },
          error: null,
        }, // start_match_on_court
      ]
    );
    vi.mocked(createServiceClient).mockReturnValue(mock as never);
    vi.mocked(createServerSupabaseClient).mockResolvedValue({
      auth: {
        getUser: vi.fn().mockResolvedValue({ data: { user: { id: "test-user" } }, error: null }),
      },
    } as never);

    await expect(callNextMatch(SESSION_ID, COURT_A)).rejects.toThrow("after context unavailable");

    // The start RPC committed. The claim flag was cleared before the schedule
    // call, so `finally` does not probe for / release the court: the query list
    // stops at promote's profiles read.
    expect(mock.rpc).toHaveBeenCalledWith(
      "start_match_on_court",
      expect.objectContaining({ p_match_id: "m-ready", p_court_id: COURT_A })
    );
    expect(mock.queriedTables).toEqual([
      "sessions",
      "session_organizers",
      "courts",
      "courts",
      "courts",
      "matches",
      "match_players",
      "queue_entries",
      "profiles",
    ]);
  });
});

// ── RD-CLAIM: release is fail-closed and never throws out of a finally ──

describe("RD-CLAIM: releaseCourtClaim protects an occupied court and never throws", () => {
  // callNextMatch with flag on, court A available, no on-deck match, toggle OFF:
  // claim succeeds, promotion #1 fails, then the failure path returns through
  // the finally that releases the claim. The release guard's in-progress read
  // decides whether the court may be freed.
  function releaseFixture(tail: MockResponse[], rejectIdx: number[] = []) {
    return makeMockClient(
      [
        { data: { created_by: "test-user", club_id: "club-1" }, error: null }, // 0 organizer: sessions
        { data: null, error: null }, // 1 organizer: session_organizers
        { data: { id: COURT_A }, error: null }, // 2 court ownership gate
        { data: [{ id: COURT_A }], error: null }, // 3 claim available → in_use
        { data: { id: COURT_A }, error: null }, // 4 promote #1: court ownership
        { data: [], error: null }, // 5 promote #1: published pending
        { data: [], error: null }, // 6 promote #1: draft-blocking read
        { data: { is_auto_matchmaking_on: false }, error: null }, // 7 toggle OFF → return failure
        ...tail,
      ],
      [],
      rejectIdx
    );
  }

  it("RD-CLAIM-1: an in_progress match on the court blocks the release (court stays in_use)", async () => {
    const mock = releaseFixture([{ data: [{ id: "live-on-court" }], error: null }]);
    vi.mocked(createServiceClient).mockReturnValue(mock as never);
    vi.mocked(createServerSupabaseClient).mockResolvedValue({
      auth: {
        getUser: vi.fn().mockResolvedValue({ data: { user: { id: "test-user" } }, error: null }),
      },
    } as never);

    const result = await callNextMatch(SESSION_ID, COURT_A);

    expect(result).toMatchObject({ success: false });
    // The in-progress read consumed call #8; no `courts` UPDATE followed —
    // the claim was held, not released.
    expect(mock.queriedTables).toEqual([
      "sessions",
      "session_organizers",
      "courts",
      "courts",
      "courts",
      "matches",
      "matches",
      "sessions",
      "matches",
    ]);
  });

  it("RD-CLAIM-2: a rejected release read does not reject the action and leaves the court as-is", async () => {
    // Call #8 (the release guard's matches read) throws instead of returning.
    const mock = releaseFixture([], [8]);
    vi.mocked(createServiceClient).mockReturnValue(mock as never);
    vi.mocked(createServerSupabaseClient).mockResolvedValue({
      auth: {
        getUser: vi.fn().mockResolvedValue({ data: { user: { id: "test-user" } }, error: null }),
      },
    } as never);

    // Must resolve, not reject: the throw happens inside the finally release.
    const result = await callNextMatch(SESSION_ID, COURT_A);
    expect(result).toMatchObject({ success: false });
    // No `courts` update call followed the failed in-progress read (fail closed).
    expect(mock.queriedTables.filter((t) => t === "courts")).toHaveLength(3);
  });
});

// ── RD-PROM: a post-RPC failure must not fail a committed promotion ──

describe("RD-PROM: post-start side-effect failures cannot fail the promotion", () => {
  it("RD-PROM-1: the start RPC commits, then the profile lookup throws → still success", async () => {
    const mock = makeMockClient(
      [
        { data: { id: COURT_A }, error: null }, // courts ownership
        {
          data: [
            {
              id: "m1",
              is_published: true,
              is_held: false,
              held_ready_at: null,
              is_mixed_level: false,
            },
          ],
          error: null,
        }, // pending published
        {
          data: [
            { player_id: "p0", team: "a" },
            { player_id: "p1", team: "a" },
            { player_id: "p2", team: "b" },
            { player_id: "p3", team: "b" },
          ],
          error: null,
        }, // match_players
        { count: 0, data: null, error: null }, // queue_entries left count
      ],
      [{ data: { success: true, match_id: "m1", event_id: "e1" }, error: null }], // start_match_on_court
      [4] // index 4 = the profiles lookup after the committed start
    );

    const result = await promoteOnDeckMatchInternal(
      mock as never,
      SESSION_ID,
      COURT_A,
      CALL_NEXT_STARTED_BY
    );

    expect(mock.rpc).toHaveBeenCalledWith("start_match_on_court", expect.anything());
    expect(result.success).toBe(true);
    expect(result.matchId).toBe("m1");
  });
});

describe("LS-LOG: late_seat reasons", () => {
  it("LS-LOG-1: a failed auto_publish read is session_unreadable, not draft_mode", async () => {
    const mock = makeMockClient([
      { data: null, error: { message: "boom" } }, // sessions auto_publish
      { data: { is_auto_matchmaking_on: false }, error: null }, // scheduled engine toggle
    ]);
    await refillFreedCourtAfterPromotion(mock as never, SESSION_ID, COURT_A, CALL_NEXT_STARTED_BY);
    expect(engineEvents.recordEngineEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "late_seat",
        payload: expect.objectContaining({ reason: "session_unreadable", promoted: false }),
      })
    );
    const lateSeatReasons = engineEvents.recordEngineEvent.mock.calls
      .filter((c) => (c[0] as { kind: string }).kind === "late_seat")
      .map((c) => (c[0] as { payload: { reason: string } }).payload.reason);
    expect(lateSeatReasons).not.toContain("draft_mode");
  });

  it("LS-LOG-2: auto_publish off is draft_mode", async () => {
    const mock = makeMockClient([
      { data: { auto_publish: false }, error: null },
      { data: { is_auto_matchmaking_on: false }, error: null },
    ]);
    await refillFreedCourtAfterPromotion(mock as never, SESSION_ID, COURT_A, CALL_NEXT_STARTED_BY);
    expect(engineEvents.recordEngineEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "late_seat",
        payload: expect.objectContaining({ reason: "draft_mode", promoted: false }),
      })
    );
  });
});
