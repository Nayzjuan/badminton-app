// ============================================================
// Task 3a — the inline late-seat engine is best effort
// ============================================================
// Round-2 review finding: with MATCHMAKING_REMATCH_DEFER=on + auto-publish,
// end/cancel await `refillFreedCourtAfterPromotion` inline. The score / cancel
// is ALREADY committed at that point, so an engine exception must not turn the
// action into a failure (the old `after(() => runEngineForSession(...).catch)`
// path had exactly that contract).
//
//   LS-END    endMatchAction: refill throws → still { success: true }
//   LS-CANCEL cancelMatchAction: refill throws → still { success: true }
//
// The matchmaking module is mocked at the boundary; the point is the
// lifecycle action's try/catch, not the engine again.
// ============================================================

import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

const mm = vi.hoisted(() => ({
  promoteOnDeckMatchInternal: vi.fn(),
  refillFreedCourtAfterPromotion: vi.fn(),
  scheduleEngineForSession: vi.fn(),
  recomputeHeldReadiness: vi.fn(),
}));

vi.mock("@/utils/supabase/service", () => ({ createServiceClient: vi.fn() }));
vi.mock("next/server", () => ({ after: (cb: () => unknown) => cb() }));
vi.mock("@/app/actions/matchmaking", () => ({
  promoteOnDeckMatchInternal: mm.promoteOnDeckMatchInternal,
  refillFreedCourtAfterPromotion: mm.refillFreedCourtAfterPromotion,
  scheduleEngineForSession: mm.scheduleEngineForSession,
  recomputeHeldReadiness: mm.recomputeHeldReadiness,
}));
vi.mock("@/app/actions/_shared", () => ({
  getAuthenticatedUser: vi.fn(async () => ({ id: "00000000-0000-4000-8000-000000000020" })),
  isSessionOrganizer: vi.fn(async () => true),
  isSessionActive: vi.fn(async () => true),
  getActorContext: vi.fn(async () => ({
    id: "00000000-0000-4000-8000-000000000020",
    name: "Test Organizer",
  })),
}));
vi.mock("@/lib/broadcast", () => ({
  broadcastOrganizerIntervention: vi.fn().mockResolvedValue(undefined),
  broadcastCapSaturation: vi.fn().mockResolvedValue(undefined),
  broadcastRematchDeferred: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/notifications/push-server", () => ({
  pushToPlayers: vi.fn().mockResolvedValue({ sent: 0, errors: 0 }),
}));

import { createServiceClient } from "@/utils/supabase/service";
import { endMatchAction, cancelMatchAction } from "@/app/actions/match-lifecycle";

const USER_ID = "00000000-0000-4000-8000-000000000020";
const SESSION_ID = "00000000-0000-4000-8000-000000000010";
const MATCH_ID = "00000000-0000-4000-8000-000000000040";
const COURT_ID = "00000000-0000-4000-8000-0000000000c1";

type MockResponse = {
  data?: unknown;
  error?: { message: string; code?: string } | null;
  count?: number | null;
};

function makeBuilder(response: MockResponse) {
  const b: Record<string, unknown> = {};
  b["then"] = (onFulfilled: (v: MockResponse) => unknown, onRejected: (e: unknown) => unknown) =>
    Promise.resolve(response).then(onFulfilled, onRejected);
  b["catch"] = (onRejected: (e: unknown) => unknown) => Promise.resolve(response).catch(onRejected);
  b["single"] = () => Promise.resolve(response);
  b["maybeSingle"] = () => Promise.resolve(response);
  for (const method of [
    "select",
    "eq",
    "neq",
    "in",
    "or",
    "order",
    "limit",
    "gte",
    "overlaps",
    "update",
    "insert",
    "delete",
  ]) {
    b[method] = () => b;
  }
  return b;
}

function makeDb(fromResponses: MockResponse[], rpc: (name: string) => Promise<MockResponse>) {
  let i = 0;
  const queriedTables: string[] = [];
  const from = vi.fn((table: string) => {
    queriedTables.push(table);
    const round = fromResponses[i++] ?? { data: null, error: null };
    return makeBuilder(round);
  });
  return { from, rpc: vi.fn(rpc), queriedTables };
}

const ROSTER = ["p0", "p1", "p2", "p3"].map((player_id) => ({ player_id }));

beforeEach(() => {
  vi.clearAllMocks();
  mm.promoteOnDeckMatchInternal.mockResolvedValue({
    success: false,
    message: "No on-deck match available.",
  });
  mm.scheduleEngineForSession.mockResolvedValue(undefined);
  mm.recomputeHeldReadiness.mockResolvedValue(undefined);
  mm.refillFreedCourtAfterPromotion.mockRejectedValue(new Error("engine exploded"));
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("LS: a late-seat engine failure cannot fail an already-committed score/cancel", () => {
  it("LS-END: endMatchAction still returns success when refillFreedCourtAfterPromotion throws", async () => {
    const db = makeDb(
      [
        {
          data: { id: MATCH_ID, session_id: SESSION_ID, court_id: COURT_ID, status: "in_progress" },
          error: null,
        }, // 0 match fetch
        { data: null, error: null }, // 1 match_players (organizer gate slot lookup)
        { data: ROSTER, error: null }, // 2 match_players (step 3)
        { data: [], error: null }, // 3 held-draft reservation read
        { data: null, error: null }, // 4 courts → available
        { data: { status: "available" }, error: null }, // 5 court release read-back
      ],
      async (name) => {
        if (name === "complete_match_with_score") {
          return { data: { success: true, status: "completed" }, error: null };
        }
        return { data: null, error: null };
      }
    );
    vi.mocked(createServiceClient).mockReturnValue(db as never);
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await endMatchAction(MATCH_ID, 21, 15);

    expect(result.success).toBe(true);
    expect(mm.refillFreedCourtAfterPromotion).toHaveBeenCalledTimes(1);
    expect(errSpy).toHaveBeenCalledWith(
      expect.stringContaining("late-draft refill failed"),
      expect.any(Error)
    );
  });

  it("LS-CANCEL: cancelMatchAction still returns success when refillFreedCourtAfterPromotion throws", async () => {
    const db = makeDb(
      [
        {
          data: { id: MATCH_ID, session_id: SESSION_ID, court_id: COURT_ID, status: "in_progress" },
          error: null,
        }, // 0 match fetch
        { data: [{ id: MATCH_ID }], error: null }, // 1 matches CAS → cancelled
        { data: ROSTER, error: null }, // 2 match_players roster
        { data: [], error: null }, // 3 live in_progress matches
        { data: [], error: null }, // 4 held-draft reservation read
        { data: null, error: null }, // 5 queue_entries → waiting
        { data: null, error: null }, // 6 courts → available
        { data: { status: "available" }, error: null }, // 7 court release read-back
      ],
      async () => ({ data: null, error: null })
    );
    vi.mocked(createServiceClient).mockReturnValue(db as never);
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await cancelMatchAction(MATCH_ID);

    expect(result.success).toBe(true);
    expect(mm.refillFreedCourtAfterPromotion).toHaveBeenCalledTimes(1);
    expect(mm.refillFreedCourtAfterPromotion).toHaveBeenCalledWith(
      expect.anything(),
      SESSION_ID,
      COURT_ID,
      expect.objectContaining({ trigger: "after_cancel", triggerMatchId: MATCH_ID })
    );
    expect(errSpy).toHaveBeenCalledWith(
      expect.stringContaining("late-draft refill failed"),
      expect.any(Error)
    );
  });
});

void USER_ID;
