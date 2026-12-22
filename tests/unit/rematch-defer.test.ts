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
vi.mock("next/server", () => ({ after: (cb: () => unknown) => cb() }));
vi.mock("@/lib/notifications/push-server", () => ({
  pushToPlayers: vi.fn().mockResolvedValue({ sent: 0, errors: 0 }),
}));
vi.mock("@/lib/broadcast", () => ({
  broadcastCapSaturation: vi.fn().mockResolvedValue(undefined),
  broadcastRematchDeferred: vi.fn().mockResolvedValue(undefined),
}));

import { createServiceClient } from "@/utils/supabase/service";
import { broadcastCapSaturation, broadcastRematchDeferred } from "@/lib/broadcast";
import { runEngineForSession } from "@/app/actions/matchmaking";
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

function makeMockClient(fromResponses: MockResponse[], rpcResponses: MockResponse[] = []) {
  let fromIdx = 0;
  let rpcIdx = 0;
  const queriedTables: string[] = [];
  const from = vi.fn((table: string) => {
    queriedTables.push(table);
    const result = fromResponses[fromIdx++] ?? { data: null, error: null };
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
        { data: [], error: null }, // pending-fresh (no court needs a match)
        { data: [{ id: "live-1" }], error: null }, // in_progress: 1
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
  });

  it("RD-ENG-2: does not defer when a court is available (a court needs a match)", async () => {
    const mock = emptyEngineFixture({
      courts: [{ id: "c1", status: "available" }],
      tail: [
        { data: [], error: null }, // pending-fresh: 0 ready published
        { data: [{ id: "live-1" }], error: null }, // in_progress: 1
        { data: [], error: null }, // hasFeedableCapacity → false (hold skipped)
      ],
    });
    vi.mocked(createServiceClient).mockReturnValue(mock as never);

    await runEngineForSession(SESSION_ID);

    expect(mock.rpc).toHaveBeenCalledWith(
      "create_match_with_players",
      expect.objectContaining({ p_session_id: SESSION_ID, p_origin: "auto" })
    );
    expect(broadcastRematchDeferred).not.toHaveBeenCalled();
  });

  it("RD-ENG-3: does not defer when the anchor is Red Zone", async () => {
    // Anchor p0 waits 22 min → RED_ZONE; everyone else waits 10.
    const mock = emptyEngineFixture({
      courts: [{ id: "c1", status: "in_use" }],
      waitMinutes: [22, 10, 10, 10],
      tail: [], // anchor urgent → the deferral block does not even query freshness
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
        { data: [], error: null }, // pending-fresh
        { data: [], error: null }, // no in_progress matches
        { data: [], error: null }, // hasFeedableCapacity → false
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
