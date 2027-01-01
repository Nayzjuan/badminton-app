// ============================================================
// reconnectPlayer — post-migration reconciliation, Wrapped redirect, rename gate
// ============================================================
// These are the branches AFTER migrate_player_identity succeeds. They decide
// what an EXISTING player actually sees when they sign back in:
//
//   RP-1  queue entry left → restored to waiting, paused flags cleared, fresh joined_at
//   RP-2  stale playing/drafted/on_deck with no live match → reset to waiting
//   RP-3  playing with a live match → queue entry is left alone
//   RP-4  no active session but a closed session within 48h has Wrapped → wrappedUrl
//   RP-5  a flagged name (needs_name_confirm) → requiresRename true
//   RP-6  configurable: no Wrapped stats in the closed session → no wrappedUrl
//
// Reconnect creates a NEW anonymous auth id and migrates the profile, so the
// queue lookups must use the NEW id, and the updates must be bound to the
// queue entry id — both are asserted from the recorded query operations.
// ============================================================

import { vi, describe, it, expect, beforeEach } from "vitest";

vi.mock("@/utils/supabase/server", () => ({ createServerSupabaseClient: vi.fn() }));
vi.mock("@/utils/supabase/service", () => ({ createServiceClient: vi.fn() }));
vi.mock("@/lib/clubs", () => ({
  getClubBySlug: vi.fn(),
  resolveSessionClubSlug: vi.fn(),
  ensureClubMembership: vi.fn(),
}));
vi.mock("@/lib/reconnect-target", () => ({ pickReconnectTarget: vi.fn() }));
vi.mock("@/lib/leaderboard-refresh", () => ({ shouldRefreshLeaderboard: () => false }));
vi.mock("next/headers", () => ({ headers: vi.fn().mockResolvedValue({ get: () => null }) }));

import { createServerSupabaseClient } from "@/utils/supabase/server";
import { createServiceClient } from "@/utils/supabase/service";
import { resolveSessionClubSlug } from "@/lib/clubs";
import { pickReconnectTarget } from "@/lib/reconnect-target";
import { reconnectPlayer } from "@/app/actions/auth";

type Resp = { data?: unknown; error?: unknown };
type Op = { table: string; op: string; args: unknown[] };

const OLD_ID = "00000000-0000-0000-0000-0000000000aa";
const NEW_ID = "00000000-0000-0000-0000-0000000000bb";
const SESSION = "00000000-0000-0000-0000-0000000000cc";

const OPEN = {
  data: {
    attempt_id: "attempt-1",
    over_subject_limit: false,
    over_ip_limit: false,
    spray_suspected: false,
  },
  error: null,
};

function makeBuilder(resp: Resp, table: string, ops?: Op[]) {
  const b: Record<string, unknown> = {};
  for (const m of ["select", "ilike", "eq", "in", "order", "limit", "insert"]) {
    b[m] = (...args: unknown[]) => {
      ops?.push({ table, op: m, args });
      return b;
    };
  }
  b.update = (...args: unknown[]) => {
    ops?.push({ table, op: "update", args });
    return b;
  };
  b.maybeSingle = () => Promise.resolve(resp);
  b.single = () => Promise.resolve(resp);
  b.then = (res: (v: Resp) => unknown, rej?: (e: unknown) => unknown) =>
    Promise.resolve(resp).then(res, rej);
  return b;
}

function install(options: {
  queueEntries?: Resp[];
  matches?: Resp[];
  wrappedStats?: Resp[];
  finalFlags?: { needs_rename: boolean; needs_name_confirm: boolean };
  targetSessionId?: string | null;
  authLookupError?: { message?: string } | null;
}) {
  const ops: Op[] = [];
  const state = {
    queueEntries: [...(options.queueEntries ?? [])],
    matches: [...(options.matches ?? [])],
    wrappedStats: [...(options.wrappedStats ?? [])],
  };
  const next = (queue: Resp[]) => queue.shift() ?? { data: null, error: null };

  const svc = {
    rpc: vi.fn((name: string) => {
      if (name === "reconnect_record_and_check") return makeBuilder(OPEN, name);
      if (name === "migrate_player_identity") {
        return Promise.resolve({ data: false, error: null });
      }
      return Promise.resolve({ data: null, error: null });
    }),
    from: vi.fn((table: string) => {
      if (table === "profiles") {
        // First call = the name+PIN lookup; second = the final flags read.
        ops.push({ table, op: "__from__", args: [] });
        const count = ops.filter((o) => o.table === table && o.op === "__from__").length;
        return makeBuilder(
          count === 1
            ? { data: [{ id: OLD_ID }], error: null }
            : {
                data: options.finalFlags ?? { needs_rename: false, needs_name_confirm: false },
                error: null,
              },
          table,
          ops
        );
      }
      if (table === "queue_entries") return makeBuilder(next(state.queueEntries), table, ops);
      if (table === "matches") return makeBuilder(next(state.matches), table, ops);
      if (table === "session_wrapped_stats") {
        return makeBuilder(next(state.wrappedStats), table, ops);
      }
      return makeBuilder({ data: null, error: null }, table, ops);
    }),
    auth: {
      admin: {
        getUserById: vi.fn(async () =>
          options.authLookupError
            ? { data: null, error: options.authLookupError }
            : { data: { user: { identities: [{ provider: "anonymous" }] } }, error: null }
        ),
        deleteUser: vi.fn(async () => ({ error: null })),
      },
    },
  };

  vi.mocked(createServiceClient).mockReturnValue(
    svc as unknown as ReturnType<typeof createServiceClient>
  );
  vi.mocked(pickReconnectTarget).mockResolvedValue({
    profileId: OLD_ID,
    sessionId: options.targetSessionId === undefined ? SESSION : options.targetSessionId,
  });
  vi.mocked(resolveSessionClubSlug).mockResolvedValue("chillax");
  return { svc, ops };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(createServerSupabaseClient).mockResolvedValue({
    auth: {
      signOut: vi.fn(async () => ({ error: null })),
      signInAnonymously: vi.fn(async () => ({
        data: { user: { id: NEW_ID } },
        error: null,
      })),
    },
  } as unknown as Awaited<ReturnType<typeof createServerSupabaseClient>>);
});

describe("reconnectPlayer post-migration reconciliation", () => {
  it("RP-1: restores a 'left' queue entry to waiting, unpaused, with a fresh joined_at", async () => {
    const { ops } = install({
      queueEntries: [
        { data: { id: "qe-left", status: "left" }, error: null }, // select
        { data: null, error: null }, // update
      ],
    });

    const result = await reconnectPlayer("Alice", "4821");

    expect(result.success).toBe(true);
    expect(result.sessionId).toBe(SESSION);
    const update = ops.find((o) => o.table === "queue_entries" && o.op === "update");
    expect(update).toBeTruthy();
    const payload = update?.args[0] as Record<string, unknown>;
    expect(payload.status).toBe("waiting");
    expect(payload.is_paused).toBe(false);
    expect(payload.paused_at).toBeNull();
    expect(typeof payload.joined_at).toBe("string");
    expect(Number.isNaN(Date.parse(String(payload.joined_at)))).toBe(false);
    expect(ops).toContainEqual({ table: "queue_entries", op: "eq", args: ["id", "qe-left"] });
  });

  it("RP-2: resets a stale 'playing' entry to waiting when no live match exists", async () => {
    const { ops } = install({
      queueEntries: [
        { data: { id: "qe-stale", status: "playing" }, error: null },
        { data: null, error: null },
      ],
      matches: [{ data: null, error: null }],
    });

    const result = await reconnectPlayer("Alice", "4821");

    expect(result.success).toBe(true);
    const updates = ops.filter((o) => o.table === "queue_entries" && o.op === "update");
    expect(updates).toHaveLength(1);
    expect(updates[0]?.args[0]).toEqual({ status: "waiting" });
    expect(ops).toContainEqual({ table: "queue_entries", op: "eq", args: ["id", "qe-stale"] });
    // The stale-match probe is scoped to the active session and live statuses.
    expect(ops).toContainEqual({ table: "matches", op: "eq", args: ["session_id", SESSION] });
    expect(ops).toContainEqual({
      table: "matches",
      op: "in",
      args: ["status", ["pending", "in_progress"]],
    });
  });

  it("RP-3: leaves a 'playing' entry alone when the player still has a live match", async () => {
    const { ops } = install({
      queueEntries: [{ data: { id: "qe-live", status: "playing" }, error: null }],
      matches: [{ data: { id: "match-1" }, error: null }],
    });

    const result = await reconnectPlayer("Alice", "4821");

    expect(result.success).toBe(true);
    expect(ops.filter((o) => o.table === "queue_entries" && o.op === "update")).toHaveLength(0);
  });

  it("RP-4: returns a Wrapped URL for a closed session within 48h that has stats", async () => {
    const recent = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    const { ops } = install({
      targetSessionId: null,
      queueEntries: [
        {
          data: [
            {
              session_id: SESSION,
              sessions: { is_active: false, ended_at: recent },
            },
          ],
          error: null,
        },
      ],
      wrappedStats: [{ data: [{ session_id: SESSION }], error: null }],
    });

    const result = await reconnectPlayer("Alice", "4821");

    expect(result.success).toBe(true);
    expect(result.sessionId).toBeUndefined();
    expect(result.wrappedUrl).toBe(`/c/chillax/wrapped/${SESSION}/${NEW_ID}`);
    expect(resolveSessionClubSlug).toHaveBeenCalledWith(SESSION);
    // Wrapped lookup must be scoped to the post-migration id, not the old one.
    expect(ops).toContainEqual({
      table: "session_wrapped_stats",
      op: "eq",
      args: ["player_id", NEW_ID],
    });
  });

  it("RP-5: propagates requiresRename from needs_name_confirm", async () => {
    install({
      targetSessionId: null,
      finalFlags: { needs_rename: false, needs_name_confirm: true },
    });

    const result = await reconnectPlayer("Alice", "4821");

    expect(result.success).toBe(true);
    expect(result.wrappedUrl).toBeUndefined();
    expect(result.requiresRename).toBe(true);
  });

  it("RP-6: a closed session with no Wrapped stats yields no wrappedUrl", async () => {
    const recent = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    install({
      targetSessionId: null,
      queueEntries: [
        {
          data: [{ session_id: SESSION, sessions: { is_active: false, ended_at: recent } }],
          error: null,
        },
      ],
      wrappedStats: [{ data: [], error: null }],
    });

    const result = await reconnectPlayer("Alice", "4821");

    expect(result.success).toBe(true);
    expect(result.wrappedUrl).toBeUndefined();
  });

  it("RP-7: a failed Google-link lookup fails closed and never migrates the identity", async () => {
    const { svc } = install({
      authLookupError: { message: "Database error loading user identities" },
    });

    const result = await reconnectPlayer("Alice", "4821");

    expect(result).toMatchObject({
      success: false,
      error: expect.stringMatching(/Could not check your account/i),
    });
    expect(svc.rpc).not.toHaveBeenCalledWith("migrate_player_identity", expect.anything());
    // The Google guard runs before the fresh anonymous session is minted.
    expect(createServerSupabaseClient).not.toHaveBeenCalled();
  });
});
