// ============================================================
// setMyReady — caller-bound "I'm ready" server action
// ============================================================
// Auth first, then one service-client UPDATE bound to the caller's id,
// the session, status='on_deck' and not paused. Zero rows re-reads only
// to choose the message (paused vs no longer on deck).
// ============================================================

import { vi, describe, it, expect, beforeEach, afterEach } from "vitest";

vi.mock("@/utils/supabase/server", () => ({ createServerSupabaseClient: vi.fn() }));
vi.mock("@/utils/supabase/service", () => ({ createServiceClient: vi.fn() }));
vi.mock("@/app/actions/matchmaking", () => ({
  runEngineForSession: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/app/actions/_shared", () => ({
  isSessionOrganizer: vi.fn(),
  isSessionActive: vi.fn(),
  getActorContext: vi.fn(),
}));
vi.mock("next/server", () => ({ after: vi.fn((cb: () => unknown) => cb()) }));

import { createServerSupabaseClient } from "@/utils/supabase/server";
import { createServiceClient } from "@/utils/supabase/service";
import { setMyReady } from "@/app/actions/queue";

const SESSION_ID = "00000000-0000-4000-8000-000000000010";
const USER_ID = "00000000-0000-4000-8000-0000000000a1";

type Resp = { data?: unknown; error?: { message: string } | null };
type OpRecord = {
  table: string;
  action: "update" | "select" | "";
  payload?: unknown;
  select?: string;
  filters: [string, unknown][];
};

function arrange(
  opts: {
    user?: { id: string } | null;
    update?: Resp;
    reread?: Resp;
  } = {}
) {
  const ops: OpRecord[] = [];
  const from = vi.fn((table: string) => {
    const record: OpRecord = { table, action: "", filters: [] };
    ops.push(record);
    const builder: Record<string, unknown> = {};
    builder["update"] = (payload: unknown) => {
      record.action = "update";
      record.payload = payload;
      return builder;
    };
    builder["select"] = (cols: string) => {
      if (!record.action) record.action = "select";
      record.select = cols;
      return builder;
    };
    builder["eq"] = (col: string, val: unknown) => {
      record.filters.push([col, val]);
      return builder;
    };
    builder["maybeSingle"] = () =>
      Promise.resolve(
        record.action === "update"
          ? (opts.update ?? { data: null, error: null })
          : (opts.reread ?? { data: null, error: null })
      );
    builder["then"] = (
      onFulfilled: (value: Resp) => unknown,
      onRejected?: (reason: unknown) => unknown
    ) =>
      Promise.resolve(
        record.action === "update"
          ? (opts.update ?? { data: null, error: null })
          : (opts.reread ?? { data: null, error: null })
      ).then(onFulfilled, onRejected);
    return builder;
  });
  const getUser = vi.fn().mockResolvedValue({
    data: {
      user: Object.prototype.hasOwnProperty.call(opts, "user") ? opts.user : { id: USER_ID },
    },
    error: null,
  });
  vi.mocked(createServerSupabaseClient).mockResolvedValue({
    auth: { getUser },
  } as never);
  vi.mocked(createServiceClient).mockReturnValue({ from } as never);
  return { ops, getUser };
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("setMyReady", () => {
  it("rejects a malformed session before touching auth or the database", async () => {
    expect(await setMyReady("not-a-uuid", true)).toEqual({
      success: false,
      error: "Invalid session ID.",
    });
    expect(createServerSupabaseClient).not.toHaveBeenCalled();
    expect(createServiceClient).not.toHaveBeenCalled();
  });

  it("rejects an unauthenticated caller before creating a service client", async () => {
    const { ops } = arrange({ user: null });
    expect(await setMyReady(SESSION_ID, true)).toEqual({
      success: false,
      error: "Not authenticated.",
    });
    expect(ops).toHaveLength(0);
    expect(createServiceClient).not.toHaveBeenCalled();
  });

  it("sets ready_at for the caller's own on-deck, unpaused row only", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2027-01-03T00:30:00.000Z"));
    const { ops } = arrange({
      update: {
        data: [{ id: "qe-1", ready_at: "2027-01-03T00:30:00.000Z" }],
        error: null,
      },
    });

    expect(await setMyReady(SESSION_ID, true)).toEqual({
      success: true,
      readyAt: "2027-01-03T00:30:00.000Z",
    });
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({
      table: "queue_entries",
      action: "update",
      payload: { ready_at: "2027-01-03T00:30:00.000Z" },
      select: "id, ready_at",
    });
    expect(ops[0].filters).toEqual([
      ["player_id", USER_ID],
      ["session_id", SESSION_ID],
      ["status", "on_deck"],
      ["is_paused", false],
    ]);
  });

  it("clears ready_at when the caller taps again", async () => {
    const { ops } = arrange({
      update: { data: [{ id: "qe-1", ready_at: null }], error: null },
    });
    expect(await setMyReady(SESSION_ID, false)).toEqual({ success: true, readyAt: null });
    expect(ops[0].payload).toEqual({ ready_at: null });
  });

  it("zero rows + paused row says the player is paused", async () => {
    const { ops } = arrange({
      update: { data: [], error: null },
      reread: { data: { is_paused: true }, error: null },
    });
    expect(await setMyReady(SESSION_ID, true)).toEqual({
      success: false,
      error: "You're paused. Ask the organizer.",
    });
    expect(ops).toHaveLength(2);
    expect(ops[1]).toMatchObject({ table: "queue_entries", action: "select", select: "is_paused" });
    expect(ops[1].filters).toEqual([
      ["player_id", USER_ID],
      ["session_id", SESSION_ID],
    ]);
  });

  it("zero rows + unpaused row says the player is no longer on deck", async () => {
    arrange({
      update: { data: [], error: null },
      reread: { data: { is_paused: false }, error: null },
    });
    expect(await setMyReady(SESSION_ID, true)).toEqual({
      success: false,
      error: "You're not on deck any more.",
    });
  });

  it("zero rows + missing row uses the no-longer-on-deck message", async () => {
    arrange({
      update: { data: [], error: null },
      reread: { data: null, error: null },
    });
    expect(await setMyReady(SESSION_ID, false)).toEqual({
      success: false,
      error: "You're not on deck any more.",
    });
  });

  it("returns a save failure without pretending the update succeeded", async () => {
    const { ops } = arrange({
      update: { data: null, error: { message: "boom" } },
    });
    expect(await setMyReady(SESSION_ID, true)).toEqual({
      success: false,
      error: "Couldn't update your ready status. Try again.",
    });
    expect(ops).toHaveLength(1);
  });
});
