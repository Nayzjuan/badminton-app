// ============================================================
// EE-* — recordEngineEvent is fail-open
// ============================================================
// The trial log must never stall matchmaking. A missing table, a
// PostgREST schema-cache miss, a grant error, or a thrown client
// all resolve; they do not throw.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/utils/supabase/service", () => ({ createServiceClient: vi.fn() }));

import { createServiceClient } from "@/utils/supabase/service";
import { ENGINE_EVENTS_INSERT_TIMEOUT_MS, recordEngineEvent } from "@/lib/engine-events";

const SESSION_ID = "00000000-0000-4000-8000-000000000011";

function mockInsert(result: { error: { message: string; code?: string } | null }) {
  const insert = vi.fn().mockResolvedValue({ data: null, error: result.error });
  vi.mocked(createServiceClient).mockReturnValue({
    from: vi.fn(() => ({ insert })),
  } as never);
  return insert;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
});

describe("EE: recordEngineEvent never throws", () => {
  it("EE-1: writes session_id, kind, match_id and payload", async () => {
    const insert = mockInsert({ error: null });
    await expect(
      recordEngineEvent({
        sessionId: SESSION_ID,
        kind: "rematch_deferred",
        payload: { inProgressCount: 2 },
      })
    ).resolves.toBeUndefined();
    expect(createServiceClient).toHaveBeenCalledOnce();
    expect(insert).toHaveBeenCalledWith({
      session_id: SESSION_ID,
      kind: "rematch_deferred",
      match_id: null,
      payload: { inProgressCount: 2 },
    });
  });

  it("EE-2: a PostgREST error does not throw", async () => {
    mockInsert({ error: { message: "permission denied for table engine_events" } });
    await expect(
      recordEngineEvent({ sessionId: SESSION_ID, kind: "engine_run" })
    ).resolves.toBeUndefined();
  });

  it("EE-3: a missing table (PGRST205) does not throw", async () => {
    mockInsert({
      error: {
        message: "Could not find the table 'public.engine_events' in the schema cache",
        code: "PGRST205",
      },
    });
    await expect(
      recordEngineEvent({ sessionId: SESSION_ID, kind: "late_seat" })
    ).resolves.toBeUndefined();
  });

  it("EE-4: createServiceClient throwing does not throw", async () => {
    vi.mocked(createServiceClient).mockImplementation(() => {
      throw new Error("Missing Supabase service role key.");
    });
    await expect(
      recordEngineEvent({ sessionId: SESSION_ID, kind: "escape_hold" })
    ).resolves.toBeUndefined();
  });

  it("EE-5: insert throwing does not throw", async () => {
    vi.mocked(createServiceClient).mockReturnValue({
      from: vi.fn(() => ({
        insert: vi.fn().mockRejectedValue(new Error("network down")),
      })),
    } as never);
    await expect(
      recordEngineEvent({ sessionId: SESSION_ID, kind: "least_rematch_refresh" })
    ).resolves.toBeUndefined();
  });

  it("EE-6: a hung insert fails open at the timeout", async () => {
    vi.useFakeTimers();
    vi.mocked(createServiceClient).mockReturnValue({
      from: vi.fn(() => ({
        insert: vi.fn(() => new Promise(() => {})),
      })),
    } as never);
    const pending = recordEngineEvent({ sessionId: SESSION_ID, kind: "engine_run" });
    await vi.advanceTimersByTimeAsync(ENGINE_EVENTS_INSERT_TIMEOUT_MS + 1);
    await expect(pending).resolves.toBeUndefined();
  });
});
