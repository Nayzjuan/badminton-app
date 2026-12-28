// ============================================================
// ensureClubMembership — unit suite (mocked service client, no DB)
// ============================================================
// Read-first additive enroll. The common already-active path is ONE SELECT;
// fresh joins stay SELECT + INSERT; reactivation is SELECT + conditional UPDATE.
// Race paths re-read after a lost conditional update or a unique conflict.
//
//   EC-1  unknown club → club_not_found, no writes
//   EC-2  first-time join inserts and reports created
//   EC-2b initial membership read fails → read_failed (shims forward)
//   EC-3  insert fails (non-unique) → write_failed
//   EC-4  inactive row reactivates without touching role
//   EC-5  reactivation update fails → write_failed
//   EC-6  already active → ONE select, unchanged, no writes
//   EC-7  conflict re-read fails → read_failed
//   EC-8  conflict re-read finds active → unchanged
//   EC-9  conflict re-read finds inactive → write_failed
//   EC-10 lost conditional update re-reads active → unchanged
//   EC-11 lost conditional update re-read fails → read_failed
//   EC-12 lost conditional update re-read finds inactive → write_failed
//   EC-13 by-id helper never reads clubs
// ============================================================

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return { ...actual, cache: (fn: unknown) => fn };
});

const { createServiceClient } = vi.hoisted(() => ({ createServiceClient: vi.fn() }));
vi.mock("@/utils/supabase/service", () => ({ createServiceClient }));
vi.mock("@/utils/supabase/server", () => ({ createServerSupabaseClient: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn(), notFound: vi.fn() }));

import { ensureClubMembership, ensureClubMembershipById } from "@/lib/clubs";

type Resp = { data: unknown; error: { message: string; code?: string } | null };
type Cfg = {
  club?: { id: string; slug: string } | null;
  /** Responses for club_members SELECT calls, consumed in order. */
  selects?: Resp[];
  update?: Resp;
  insert?: Resp;
};

const insertSpy = vi.fn();
const updateSpy = vi.fn();
let ops: string[] = [];
let eqLog: string[] = [];
let fromTables: string[] = [];

const NONE: Resp = { data: null, error: null };

function memberChain(result: Resp) {
  const b: Record<string, unknown> = {};
  const self = () => b;
  b["select"] = self;
  b["eq"] = (col: string, val: unknown) => {
    eqLog.push(`${col}=${String(val)}`);
    return b;
  };
  b["maybeSingle"] = async () => result;
  b["then"] = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
    Promise.resolve(result).then(res, rej);
  return b;
}

function makeClient(cfg: Cfg) {
  let selectIndex = 0;
  const clubs = {
    select: () => ({
      eq: () => ({
        maybeSingle: async () => ({
          data: cfg.club === undefined ? { id: "club-1", slug: "chillax" } : cfg.club,
          error: null,
        }),
      }),
    }),
  };
  const members = {
    select: () => {
      ops.push("select");
      const result = cfg.selects?.[selectIndex++] ?? NONE;
      return memberChain(result);
    },
    update: (patch: unknown) => {
      ops.push("update");
      updateSpy(patch);
      return memberChain(cfg.update ?? NONE);
    },
    insert: (row: unknown) => {
      ops.push("insert");
      insertSpy(row);
      return memberChain(cfg.insert ?? NONE);
    },
  };
  const from = vi.fn((table: string) => {
    fromTables.push(table);
    return table === "clubs" ? clubs : members;
  });
  return { from };
}

const CLUB = { id: "club-1", slug: "chillax" };

function withCfg(cfg: Cfg) {
  ops = [];
  eqLog = [];
  fromTables = [];
  vi.clearAllMocks();
  createServiceClient.mockReturnValue(makeClient(cfg) as never);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("ensureClubMembership", () => {
  it("EC-1 (negative): unknown club slug → club_not_found, no writes", async () => {
    withCfg({ club: null });
    const res = await ensureClubMembership("no-such-club", "user-1");
    expect(res).toEqual({ ok: false, joined: false, reason: "club_not_found" });
    expect(insertSpy).not.toHaveBeenCalled();
    expect(updateSpy).not.toHaveBeenCalled();
    expect(ops).toEqual([]);
  });

  it("EC-2: first-time join inserts and reports created (SELECT + INSERT)", async () => {
    withCfg({ club: CLUB, selects: [NONE], insert: { data: { id: "m-new" }, error: null } });
    const res = await ensureClubMembership("chillax", "user-1");
    expect(res).toEqual({ ok: true, joined: true, action: "created" });
    expect(insertSpy).toHaveBeenCalledWith({
      club_id: "club-1",
      player_id: "user-1",
      role: "member",
    });
    expect(updateSpy).not.toHaveBeenCalled();
    expect(ops).toEqual(["select", "insert"]);
  });

  it("EC-2b (negative): initial membership read error → read_failed, no writes", async () => {
    withCfg({
      club: CLUB,
      selects: [{ data: null, error: { message: "could not connect" } }],
    });
    const res = await ensureClubMembership("chillax", "user-1");
    expect(res).toEqual({ ok: false, joined: false, reason: "read_failed" });
    expect(insertSpy).not.toHaveBeenCalled();
    expect(updateSpy).not.toHaveBeenCalled();
    expect(ops).toEqual(["select"]);
  });

  it("EC-3 (negative): insert fails → write_failed", async () => {
    withCfg({
      club: CLUB,
      selects: [NONE],
      insert: { data: null, error: { message: "insert denied" } },
    });
    const res = await ensureClubMembership("chillax", "user-1");
    expect(res).toEqual({ ok: false, joined: false, reason: "write_failed" });
    expect(ops).toEqual(["select", "insert"]);
  });

  it("EC-4: soft-removed member is reactivated without touching role", async () => {
    withCfg({
      club: CLUB,
      selects: [{ data: { id: "m-1", is_active: false }, error: null }],
      update: { data: { id: "m-1" }, error: null },
    });
    const res = await ensureClubMembership("chillax", "user-1");
    expect(res).toEqual({ ok: true, joined: true, action: "reactivated" });
    expect(updateSpy).toHaveBeenCalledWith({ is_active: true });
    expect(updateSpy.mock.calls[0]?.[0]).not.toHaveProperty("role");
    expect(insertSpy).not.toHaveBeenCalled();
    expect(ops).toEqual(["select", "update"]);
    expect(eqLog).toContain("id=m-1");
    expect(eqLog).toContain("is_active=false");
  });

  it("EC-5 (negative): reactivation update fails → write_failed", async () => {
    withCfg({
      club: CLUB,
      selects: [{ data: { id: "m-1", is_active: false }, error: null }],
      update: { data: null, error: { message: "update denied" } },
    });
    const res = await ensureClubMembership("chillax", "user-1");
    expect(res).toEqual({ ok: false, joined: false, reason: "write_failed" });
    expect(ops).toEqual(["select", "update"]);
    expect(insertSpy).not.toHaveBeenCalled();
  });

  it("EC-6: already active → ONE select, unchanged, no writes", async () => {
    withCfg({
      club: CLUB,
      selects: [{ data: { id: "m-1", is_active: true }, error: null }],
    });
    const res = await ensureClubMembership("chillax", "user-1");
    expect(res).toEqual({ ok: true, joined: false, action: "unchanged" });
    expect(ops).toEqual(["select"]);
    expect(insertSpy).not.toHaveBeenCalled();
    expect(updateSpy).not.toHaveBeenCalled();
  });

  it("EC-7 (negative): conflict re-read fails → read_failed", async () => {
    withCfg({
      club: CLUB,
      selects: [NONE, { data: null, error: { message: "could not connect" } }],
      insert: { data: null, error: { message: "duplicate", code: "23505" } },
    });
    const res = await ensureClubMembership("chillax", "user-1");
    expect(res).toEqual({ ok: false, joined: false, reason: "read_failed" });
    expect(ops).toEqual(["select", "insert", "select"]);
  });

  it("EC-8: conflict re-read finds active → unchanged", async () => {
    withCfg({
      club: CLUB,
      selects: [NONE, { data: { id: "m-1", is_active: true }, error: null }],
      insert: { data: null, error: { message: "duplicate", code: "23505" } },
    });
    const res = await ensureClubMembership("chillax", "user-1");
    expect(res).toEqual({ ok: true, joined: false, action: "unchanged" });
    expect(ops).toEqual(["select", "insert", "select"]);
  });

  it("EC-9: conflict re-read finds inactive → write_failed", async () => {
    withCfg({
      club: CLUB,
      selects: [NONE, { data: { id: "m-1", is_active: false }, error: null }],
      insert: { data: null, error: { message: "duplicate", code: "23505" } },
    });
    const res = await ensureClubMembership("chillax", "user-1");
    expect(res).toEqual({ ok: false, joined: false, reason: "write_failed" });
  });

  it("EC-10: lost conditional update re-reads active → unchanged", async () => {
    withCfg({
      club: CLUB,
      selects: [
        { data: { id: "m-1", is_active: false }, error: null },
        { data: { id: "m-1", is_active: true }, error: null },
      ],
      update: NONE,
    });
    const res = await ensureClubMembership("chillax", "user-1");
    expect(res).toEqual({ ok: true, joined: false, action: "unchanged" });
    expect(ops).toEqual(["select", "update", "select"]);
    expect(insertSpy).not.toHaveBeenCalled();
  });

  it("EC-11: lost conditional update re-read fails → read_failed", async () => {
    withCfg({
      club: CLUB,
      selects: [
        { data: { id: "m-1", is_active: false }, error: null },
        { data: null, error: { message: "could not connect" } },
      ],
      update: NONE,
    });
    const res = await ensureClubMembership("chillax", "user-1");
    expect(res).toEqual({ ok: false, joined: false, reason: "read_failed" });
  });

  it("EC-12: lost conditional update re-read inactive → write_failed", async () => {
    withCfg({
      club: CLUB,
      selects: [
        { data: { id: "m-1", is_active: false }, error: null },
        { data: { id: "m-1", is_active: false }, error: null },
      ],
      update: NONE,
    });
    const res = await ensureClubMembership("chillax", "user-1");
    expect(res).toEqual({ ok: false, joined: false, reason: "write_failed" });
  });

  it("EC-13: ensureClubMembershipById never reads clubs (already resolved)", async () => {
    withCfg({ selects: [{ data: { id: "m-1", is_active: true }, error: null }] });
    const res = await ensureClubMembershipById("club-1", "user-1");
    expect(res).toEqual({ ok: true, joined: false, action: "unchanged" });
    expect(fromTables).toEqual(["club_members"]);
    expect(ops).toEqual(["select"]);
  });
});
