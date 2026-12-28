// ============================================================
// pickReconnectTarget — parallel reconnect profile/session selection
// ============================================================
// Same phase rules as the old reconnectPlayer loops, now with each phase's
// per-candidate `.limit(1)` reads started concurrently. This keeps every
// candidate's newest row present (a batched `.in` read can be truncated by
// PostgREST's max_rows cap) while collapsing sequential per-profile waits.
// Tests pin the odd-but-current semantics too: no session-activity filter;
// latest entry before activity check; cross-profile targetSessionId carry-over.
// ============================================================

import { describe, it, expect, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import { pickReconnectTarget } from "@/lib/reconnect-target";

type Resp = { data: unknown; error?: unknown };
type Rejected = { reject: Error };
type Outcome = Resp | Rejected;
type Recorded = { table: string; ops: string[] };

function isRejected(result: Outcome): result is Rejected {
  return "reject" in result;
}

function makeBuilder(result: Outcome, rec: Recorded) {
  const b: Record<string, unknown> = {};
  const settle = () =>
    isRejected(result) ? Promise.reject(result.reject) : Promise.resolve(result);
  b["select"] = (cols: unknown) => {
    rec.ops.push(`select:${String(cols)}`);
    return b;
  };
  b["eq"] = (col: string, val: unknown) => {
    rec.ops.push(`eq:${col}=${String(val)}`);
    return b;
  };
  b["in"] = (col: string, val: unknown) => {
    rec.ops.push(`in:${col}=${JSON.stringify(val)}`);
    return b;
  };
  b["order"] = (col: string, opts: unknown) => {
    rec.ops.push(`order:${col}=${JSON.stringify(opts)}`);
    return b;
  };
  b["limit"] = (n: unknown) => {
    rec.ops.push(`limit:${String(n)}`);
    return b;
  };
  b["single"] = settle;
  b["maybeSingle"] = settle;
  b["then"] = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
    settle().then(res, rej);
  return b;
}

function setup(queue: Outcome[], matches: Outcome[] = []) {
  const calls: Recorded[] = [];
  const queueResponses = [...queue];
  const matchResponses = [...matches];

  const from = vi.fn((table: string) => {
    const rec: Recorded = { table, ops: [] };
    calls.push(rec);
    const resp =
      table === "queue_entries"
        ? (queueResponses.shift() ?? { data: null, error: null })
        : (matchResponses.shift() ?? { data: null, error: null });
    return makeBuilder(resp, rec);
  });

  return { svc: { from } as unknown as SupabaseClient<Database>, calls, from };
}

const A = { id: "profile-a" };
const B = { id: "profile-b" };
const C = { id: "profile-c" };
const none: Resp = { data: null, error: null };

function entry(
  profileId: string,
  sessionId: string,
  joinedAt: string,
  isActive: boolean
): Resp {
  return {
    data: {
      player_id: profileId,
      session_id: sessionId,
      joined_at: joinedAt,
      sessions: { is_active: isActive },
    },
    error: null,
  };
}

describe("pickReconnectTarget — query counts and concurrency", () => {
  it("m=1 phase-1 hit: ONE query", async () => {
    const { svc, calls } = setup([{ data: { session_id: "S-A" }, error: null }]);
    const target = await pickReconnectTarget(svc, [A]);
    expect(target).toEqual({ profileId: "profile-a", sessionId: "S-A" });
    expect(calls.map((c) => c.table)).toEqual(["queue_entries"]);
  });

  it("m=1 phase-2 hit: TWO sequential queries", async () => {
    const { svc, calls } = setup(
      [none],
      [{ data: { matches: { session_id: "S-A", status: "pending" } }, error: null }]
    );
    const target = await pickReconnectTarget(svc, [A]);
    expect(target).toEqual({ profileId: "profile-a", sessionId: "S-A" });
    expect(calls.map((c) => c.table)).toEqual(["queue_entries", "match_players"]);
  });

  it("m=1 phase-3 hit: THREE sequential queries", async () => {
    const { svc, calls } = setup(
      [none, entry("profile-a", "S-A", "2026-01-01T00:00:00Z", true)],
      [none]
    );
    const target = await pickReconnectTarget(svc, [A]);
    expect(target).toEqual({ profileId: "profile-a", sessionId: "S-A" });
    expect(calls.map((c) => c.table)).toEqual([
      "queue_entries",
      "match_players",
      "queue_entries",
    ]);
  });

  it("m=3 phase-1 hit: 3 per-candidate queries, first candidate in order wins", async () => {
    const { svc, calls } = setup([
      none,
      { data: { session_id: "S-B" }, error: null },
      { data: { session_id: "S-C" }, error: null },
    ]);

    const target = await pickReconnectTarget(svc, [A, B, C]);

    expect(target).toEqual({ profileId: "profile-b", sessionId: "S-B" });
    expect(calls.map((c) => c.table)).toEqual([
      "queue_entries",
      "queue_entries",
      "queue_entries",
    ]);
    expect(calls.map((c) => c.ops.find((o) => o.startsWith("eq:player_id=")))).toEqual([
      "eq:player_id=profile-a",
      "eq:player_id=profile-b",
      "eq:player_id=profile-c",
    ]);
    expect(calls[0].ops).toContain('in:status=["waiting","drafted","on_deck","playing"]');
    expect(calls[0].ops).toContain("limit:1");
    expect(calls[0].ops.some((op) => op.startsWith("eq:sessions"))).toBe(false);
  });

  it("starts all candidates' phase-1 reads before any of them resolves", async () => {
    const resolvers: ((resp: Resp) => void)[] = [];
    const from = vi.fn(() => {
      const pending = new Promise<Resp>((resolve) => resolvers.push(resolve));
      const b: Record<string, unknown> = {};
      const self = () => b;
      for (const m of ["select", "eq", "in"]) b[m] = self;
      b["limit"] = self;
      b["single"] = () => pending;
      return b;
    });
    const svc = { from } as unknown as SupabaseClient<Database>;

    const pending = pickReconnectTarget(svc, [A, B, C]);
    // All three queries have started before a single response is released.
    expect(from).toHaveBeenCalledTimes(3);

    resolvers[0]({ data: null });
    resolvers[1]({ data: { session_id: "S-B" } });
    resolvers[2]({ data: null });
    await expect(pending).resolves.toEqual({ profileId: "profile-b", sessionId: "S-B" });
  });

  it("m=3 phase-2 hit: 3 queue + 3 match reads; first candidate with a match wins", async () => {
    const { svc, calls } = setup(
      [none, none, none],
      [
        none,
        { data: { matches: { session_id: "S-B", status: "in_progress" } }, error: null },
        { data: { matches: { session_id: "S-C", status: "pending" } }, error: null },
      ]
    );

    const target = await pickReconnectTarget(svc, [A, B, C]);

    expect(target).toEqual({ profileId: "profile-b", sessionId: "S-B" });
    expect(calls.map((c) => c.table)).toEqual([
      "queue_entries",
      "queue_entries",
      "queue_entries",
      "match_players",
      "match_players",
      "match_players",
    ]);
    expect(calls[3].ops).toContain('in:matches.status=["pending","in_progress"]');
    expect(calls[3].ops).toContain("limit:1");
  });

  it("m=3 phase-3/fallback: 3 queue + 3 match + 3 history reads; latest joined_at wins", async () => {
    const { svc, calls } = setup(
      [
        none,
        none,
        none,
        // phase 3, consumed in profiles order
        entry("profile-a", "S-A", "2026-01-01T00:00:00Z", true),
        entry("profile-b", "S-B", "2026-02-02T00:00:00Z", true),
        none,
      ],
      [none, none, none]
    );

    const target = await pickReconnectTarget(svc, [A, B, C]);

    expect(target).toEqual({ profileId: "profile-b", sessionId: "S-B" });
    expect(calls.map((c) => c.table)).toEqual([
      "queue_entries",
      "queue_entries",
      "queue_entries",
      "match_players",
      "match_players",
      "match_players",
      "queue_entries",
      "queue_entries",
      "queue_entries",
    ]);
    expect(calls[6].ops).toContain('order:joined_at={"ascending":false}');
    expect(calls[6].ops).toContain("limit:1");
  });

  it("fallback after no matches: first candidate, null session", async () => {
    const { svc, calls } = setup(
      [none, none],
      [none, none]
    );
    // Phase 3 has no history responses queued → all default to { data: null }.
    const target = await pickReconnectTarget(svc, [A, B]);
    expect(target).toEqual({ profileId: "profile-a", sessionId: null });
    expect(calls).toHaveLength(6);
  });
});

describe("pickReconnectTarget — preserved phase-3 semantics", () => {
  it("keeps the older active session when the newer best has an inactive session", async () => {
    const harness = setup(
      [
        none,
        none,
        // phase 3 (profiles order A, B): A older active, B newer inactive
        entry("profile-a", "S-A", "2026-02-01T00:00:00Z", true),
        entry("profile-b", "S-B", "2026-03-01T00:00:00Z", false),
      ],
      [none, none]
    );

    const target = await pickReconnectTarget(harness.svc, [A, B]);
    expect(target).toEqual({ profileId: "profile-b", sessionId: "S-A" });
  });

  it("does not fall back to an older active entry for the same profile", async () => {
    const harness = setup(
      [none, entry("profile-a", "S-NEW-INACTIVE", "2026-03-01T00:00:00Z", false)],
      [none]
    );

    const target = await pickReconnectTarget(harness.svc, [A]);
    expect(target).toEqual({ profileId: "profile-a", sessionId: null });
  });

  it("equal joined_at timestamps keep the earlier candidate (strict > comparison)", async () => {
    const { svc } = setup(
      [
        none,
        none,
        entry("profile-a", "S-A", "2026-03-01T00:00:00Z", true),
        entry("profile-b", "S-B", "2026-03-01T00:00:00Z", true),
      ],
      [none, none]
    );

    const target = await pickReconnectTarget(svc, [A, B]);
    expect(target).toEqual({ profileId: "profile-a", sessionId: "S-A" });
  });
});

describe("pickReconnectTarget — rejected-query semantics preserved", () => {
  const boom = (): Rejected => ({ reject: new Error("transport down") });

  it("phase 1: ignores a later candidate's rejection when an earlier candidate matches", async () => {
    const { svc } = setup([{ data: { session_id: "S-A" }, error: null }, boom()]);
    await expect(pickReconnectTarget(svc, [A, B])).resolves.toEqual({
      profileId: "profile-a",
      sessionId: "S-A",
    });
  });

  it("phase 1: rejects when a candidate's query rejects before any match", async () => {
    const { svc } = setup([none, boom()]);
    await expect(pickReconnectTarget(svc, [A, B])).rejects.toThrow("transport down");
  });

  it("phase 2: ignores a later candidate's rejection when an earlier candidate matches", async () => {
    const { svc } = setup(
      [none, none],
      [{ data: { matches: { session_id: "S-A", status: "pending" } }, error: null }, boom()]
    );
    await expect(pickReconnectTarget(svc, [A, B])).resolves.toEqual({
      profileId: "profile-a",
      sessionId: "S-A",
    });
  });

  it("phase 2: rejects when a candidate's query rejects before any match", async () => {
    const { svc } = setup([none, none], [none, boom()]);
    await expect(pickReconnectTarget(svc, [A, B])).rejects.toThrow("transport down");
  });

  it("phase 3: any candidate rejection rejects the reconnect (old loop never returns early)", async () => {
    const { svc } = setup(
      [none, none, entry("profile-a", "S-A", "2026-01-01T00:00:00Z", true), boom()],
      [none, none]
    );
    await expect(pickReconnectTarget(svc, [A, B])).rejects.toThrow("transport down");
  });
});
