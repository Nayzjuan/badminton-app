// ============================================================
// Club PIN lookup — unit suite (mocked service client, no DB)
// ============================================================
// PL-* : the club-scoped PIN actions' gate order, denials, Google handling,
// limiter outcomes, reset retry and the list payload.
// ============================================================

import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";

vi.mock("@/app/actions/_shared", () => ({ getAuthenticatedUser: vi.fn() }));
vi.mock("@/lib/clubs", () => ({ getClubRole: vi.fn() }));
vi.mock("@/utils/supabase/service", () => ({ createServiceClient: vi.fn() }));
vi.mock("@/lib/pin", () => ({ generatePin: vi.fn() }));

import { getAuthenticatedUser } from "@/app/actions/_shared";
import { getClubRole } from "@/lib/clubs";
import { createServiceClient } from "@/utils/supabase/service";
import { generatePin } from "@/lib/pin";
import { canManageClubTarget } from "@/lib/club-permissions";
import {
  getClubMemberPin,
  listClubMembersForPinLookup,
  resetClubMemberPin,
} from "@/app/actions/club-pin-lookup";

const CLUB_A = "11111111-1111-4111-8111-111111111111";
const CLUB_B = "22222222-2222-4222-8222-222222222222";
const CALLER = "33333333-3333-4333-8333-333333333333";
const TARGET = "44444444-4444-4444-8444-444444444444";

type Resp = { data?: unknown; error?: unknown };
type Rec = { table: string; ops: string[]; call: number };
type RpcCall = { name: string; args: Record<string, unknown> };

function builder(resp: Resp, rec: Rec) {
  const b: Record<string, unknown> = {};
  for (const m of ["order", "limit", "range", "insert", "update", "upsert"]) {
    b[m] = (...args: unknown[]) => {
      rec.ops.push(`${m}:${args.map((a) => JSON.stringify(a)).join(",")}`);
      return b;
    };
  }
  for (const m of ["eq", "neq", "is", "in", "gte", "lte"]) {
    b[m] = (col: string, val: unknown) => {
      rec.ops.push(`${m}:${col}=${String(val)}`);
      return b;
    };
  }
  b.select = (...args: unknown[]) => {
    rec.ops.push(`select:${args.map((a) => String(a)).join(",")}`);
    return b;
  };
  b.maybeSingle = () => Promise.resolve(resp);
  b.single = () => Promise.resolve(resp);
  b.then = (res: (v: Resp) => unknown, rej?: (e: unknown) => unknown) =>
    Promise.resolve(resp).then(res, rej);
  return b;
}

type SvcCfg = {
  tables?: Record<string, Resp[]>;
  rpc?: Record<string, Resp | Resp[]>;
  users?: Record<string, { data?: unknown; user?: unknown; error?: unknown }>;
};

function makeSvc(cfg: SvcCfg = {}) {
  let seq = 0;
  const recorded: Rec[] = [];
  const rpcCalls: RpcCall[] = [];
  const order: string[] = [];
  const tableCursor: Record<string, number> = {};
  const rpcCursor: Record<string, number> = {};
  const from = vi.fn((table: string) => {
    const rec: Rec = { table, ops: [], call: seq++ };
    recorded.push(rec);
    order.push(`from:${table}`);
    const queue = cfg.tables?.[table] ?? [{ data: null, error: null }];
    const i = tableCursor[table] ?? 0;
    tableCursor[table] = i + 1;
    return builder(queue[Math.min(i, queue.length - 1)], rec);
  });
  const rpc = vi.fn(async (name: string, args: Record<string, unknown>) => {
    seq++;
    rpcCalls.push({ name, args });
    order.push(`rpc:${name}`);
    const q = cfg.rpc?.[name];
    if (!q) return { data: null, error: null };
    if (Array.isArray(q)) {
      const i = rpcCursor[name] ?? 0;
      rpcCursor[name] = i + 1;
      return q[Math.min(i, q.length - 1)];
    }
    return q;
  });
  const getUserById = vi.fn(async (id: string) => {
    order.push(`auth:${id}`);
    return cfg.users?.[id] ?? { data: { user: { id, identities: [] } }, error: null };
  });
  const svc = { from, rpc, auth: { admin: { getUserById } } };
  return { svc, from, rpc, getUserById, recorded, rpcCalls, order };
}

function withSvc(cfg: SvcCfg = {}) {
  const h = makeSvc(cfg);
  vi.mocked(createServiceClient).mockReturnValue(h.svc as never);
  return h;
}

const targetRow = (role = "member") => ({ data: { role }, error: null });
const admitted = { data: [{ admitted: true, lookup_id: "lookup-1" }], error: null };
const readPin = (pin: string | null) => ({ data: [{ allowed: true, pin }], error: null });
const resetPin = (pin: string | null) => ({ data: [{ allowed: true, pin }], error: null });

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getAuthenticatedUser).mockResolvedValue({ id: CALLER } as never);
  vi.mocked(getClubRole).mockResolvedValue("owner");
  vi.mocked(generatePin).mockReturnValue("5555");
});

function pinCalls(calls: RpcCall[]): RpcCall[] {
  return calls.filter(
    (c) => c.name === "club_pin_lookup_read" || c.name === "club_pin_lookup_reset"
  );
}

describe("PL-AUTH / UUID / role gates", () => {
  it("PL-AUTH: unauthenticated -> Not allowed., no DB", async () => {
    vi.mocked(getAuthenticatedUser).mockResolvedValue(null);
    const h = withSvc();
    const r = await getClubMemberPin(CLUB_A, TARGET);
    expect(r).toEqual({ success: false, message: "Not allowed." });
    expect(h.from).not.toHaveBeenCalled();
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it("PL-UUID: malformed clubId or playerId -> Not allowed., no DB (both actions)", async () => {
    const h = withSvc();
    for (const [club, player] of [
      ["not-a-uuid", TARGET],
      [CLUB_A, "nope"],
    ]) {
      expect(await getClubMemberPin(club, player)).toEqual({
        success: false,
        message: "Not allowed.",
      });
      expect(await resetClubMemberPin(club, player)).toEqual({
        success: false,
        message: "Not allowed.",
      });
    }
    expect(await listClubMembersForPinLookup("not-a-uuid")).toEqual({
      success: false,
      message: "Not allowed.",
      members: [],
    });
    expect(h.from).not.toHaveBeenCalled();
    expect(vi.mocked(getAuthenticatedUser)).not.toHaveBeenCalled();
  });

  it("PL-ADMIN: an authenticated plain member -> Not allowed.", async () => {
    vi.mocked(getClubRole).mockResolvedValue("member");
    const h = withSvc();
    expect(await getClubMemberPin(CLUB_A, TARGET)).toEqual({
      success: false,
      message: "Not allowed.",
    });
    expect(h.from).not.toHaveBeenCalled();
  });

  it("PL-INACTIVE-ACTOR: getClubRole returns null (active-only) -> Not allowed.", async () => {
    vi.mocked(getClubRole).mockResolvedValue(null);
    const h = withSvc();
    expect(await getClubMemberPin(CLUB_A, TARGET)).toEqual({
      success: false,
      message: "Not allowed.",
    });
    expect(h.from).not.toHaveBeenCalled();
  });

  it("PL-ROLE-THROW: getClubRole rejects -> Not allowed., never throws", async () => {
    vi.mocked(getClubRole).mockRejectedValue(new Error("db down"));
    withSvc();
    await expect(getClubMemberPin(CLUB_A, TARGET)).resolves.toEqual({
      success: false,
      message: "Not allowed.",
    });
  });

  it("PL-AUTH-THROW: getAuthenticatedUser rejects -> a result, never a rejected action", async () => {
    vi.mocked(getAuthenticatedUser).mockRejectedValue(new Error("auth down"));
    withSvc();
    await expect(getClubMemberPin(CLUB_A, TARGET)).resolves.toEqual({
      success: false,
      message: "Not allowed.",
    });
    await expect(listClubMembersForPinLookup(CLUB_A)).resolves.toEqual({
      success: false,
      message: "Not allowed.",
      members: [],
    });
  });
});

describe("PL-SCOPE / hierarchy / eligibility", () => {
  it("PL-SCOPE-TARGET: target is bound to the supplied club + active + deactivation_kind IS NULL", async () => {
    const h = withSvc({ tables: { club_members: [{ data: null, error: null }] } });
    expect(await getClubMemberPin(CLUB_A, TARGET)).toEqual({
      success: false,
      message: "Not allowed.",
    });
    const read = h.recorded.find((r) => r.table === "club_members")!;
    expect(read.ops).toContain(`eq:club_id=${CLUB_A}`);
    expect(read.ops).toContain(`eq:player_id=${TARGET}`);
    expect(read.ops).toContain(`eq:is_active=true`);
    expect(read.ops).toContain(`is:deactivation_kind=null`);
    expect(h.rpcCalls).toHaveLength(0);
  });

  it("PL-SCOPE-ACTOR: the admin check uses the caller-supplied club id, not 'admin somewhere'", async () => {
    vi.mocked(getClubRole).mockResolvedValue(null);
    withSvc();
    await getClubMemberPin(CLUB_B, TARGET);
    expect(getClubRole).toHaveBeenCalledWith(CALLER, CLUB_B);
  });

  it("PL-HIERARCHY: admin cannot reveal an owner; no Google/Auth lookup runs", async () => {
    vi.mocked(getClubRole).mockResolvedValue("admin");
    const h = withSvc({ tables: { club_members: [targetRow("owner")] } });
    expect(await getClubMemberPin(CLUB_A, TARGET)).toEqual({
      success: false,
      message: "Not allowed.",
    });
    expect(h.getUserById).not.toHaveBeenCalled();
    expect(h.rpcCalls).toHaveLength(0);
  });

  it("PL-HIERARCHY: owner can reveal an admin; admin self-reveal passes", async () => {
    {
      const h = withSvc({
        tables: { club_members: [targetRow("admin")] },
        rpc: { club_pin_lookup_record_and_check: admitted, club_pin_lookup_read: readPin("4821") },
      });
      expect(await getClubMemberPin(CLUB_A, TARGET)).toEqual({
        success: true,
        message: "OK",
        pin: "4821",
      });
      expect(pinCalls(h.rpcCalls)).toHaveLength(1);
    }
    {
      vi.mocked(getClubRole).mockResolvedValue("admin");
      const h = withSvc({
        tables: { club_members: [targetRow("admin")] },
        rpc: { club_pin_lookup_record_and_check: admitted, club_pin_lookup_read: readPin("4821") },
      });
      expect(await getClubMemberPin(CLUB_A, CALLER)).toEqual({
        success: true,
        message: "OK",
        pin: "4821",
      });
      expect(pinCalls(h.rpcCalls)).toHaveLength(1);
    }
  });

  it("PL-OK: owner + active in-club member calls club_pin_lookup_read with actor/target/club", async () => {
    const h = withSvc({
      tables: { club_members: [targetRow("member")] },
      rpc: { club_pin_lookup_record_and_check: admitted, club_pin_lookup_read: readPin("4821") },
    });
    expect(await getClubMemberPin(CLUB_A, TARGET)).toEqual({
      success: true,
      message: "OK",
      pin: "4821",
    });
    const read = h.rpcCalls.find((c) => c.name === "club_pin_lookup_read")!;
    expect(read.args).toEqual({
      p_club_id: CLUB_A,
      p_actor_user_id: CALLER,
      p_player_id: TARGET,
    });
    expect(h.rpcCalls.some((c) => c.name === "club_pin_lookup_reset")).toBe(false);
  });

  it("PL-NULL: allowed=true + pin=null -> success with no pin (no write)", async () => {
    const h = withSvc({
      tables: { club_members: [targetRow("member")] },
      rpc: { club_pin_lookup_record_and_check: admitted, club_pin_lookup_read: readPin(null) },
    });
    const r = await getClubMemberPin(CLUB_A, TARGET);
    expect(r.success).toBe(true);
    expect(r.pin).toBeUndefined();
    expect(r.message).toMatch(/no PIN/i);
    expect(h.rpcCalls.some((c) => c.name === "club_pin_lookup_reset")).toBe(false);
  });
});

describe("Google identity (fail closed)", () => {
  it("PL-GOOGLE: google identity -> google outcome, limiter kind=google, no read", async () => {
    const h = withSvc({
      tables: { club_members: [targetRow("member")] },
      users: {
        [TARGET]: {
          data: { user: { id: TARGET, identities: [{ provider: "google" }] } },
          error: null,
        },
      },
      rpc: { club_pin_lookup_record_and_check: admitted },
    });
    const r = await getClubMemberPin(CLUB_A, TARGET);
    expect(r.success).toBe(true);
    expect(r.googleSignIn).toBe(true);
    expect(r.pin).toBeUndefined();
    expect(r.message).toMatch(/Google/);
    const limiter = h.rpcCalls.find((c) => c.name === "club_pin_lookup_record_and_check")!;
    expect(limiter.args.p_kind).toBe("google");
    expect(pinCalls(h.rpcCalls)).toHaveLength(0);
    // Google check runs before the limiter.
    expect(h.order.indexOf(`auth:${TARGET}`)).toBeLessThan(
      h.order.indexOf("rpc:club_pin_lookup_record_and_check")
    );
  });

  it("PL-GOOGLE-FAIL: getUserById error -> retry message, no limiter, no pin access", async () => {
    const h = withSvc({
      tables: { club_members: [targetRow("member")] },
      users: { [TARGET]: { data: { user: null }, error: { message: "auth api down" } } },
    });
    const r = await getClubMemberPin(CLUB_A, TARGET);
    expect(r.success).toBe(false);
    expect(r.message).toBe("Could not verify this account. Try again.");
    expect(h.rpcCalls).toHaveLength(0);
  });

  it("PL-GOOGLE-FAIL: reset also fails closed on missing identity data", async () => {
    const h = withSvc({
      tables: { club_members: [targetRow("member")] },
      users: { [TARGET]: { data: {}, error: null } },
    });
    const r = await resetClubMemberPin(CLUB_A, TARGET);
    expect(r).toEqual({ success: false, message: "Could not verify this account. Try again." });
    expect(h.rpcCalls).toHaveLength(0);
  });
});

describe("Limiter / missing migration", () => {
  it("PL-AUDIT-FAIL: admitted=false -> deny, no pin access", async () => {
    const h = withSvc({
      tables: { club_members: [targetRow("member")] },
      rpc: { club_pin_lookup_record_and_check: { data: [{ admitted: false }], error: null } },
    });
    const r = await getClubMemberPin(CLUB_A, TARGET);
    expect(r.success).toBe(false);
    expect(pinCalls(h.rpcCalls)).toHaveLength(0);
  });

  it("PL-MISSING-TABLE: limiter PGRST202 -> not available yet", async () => {
    const h = withSvc({
      tables: { club_members: [targetRow("member")] },
      rpc: {
        club_pin_lookup_record_and_check: { data: null, error: { code: "PGRST202" } },
      },
    });
    expect(await getClubMemberPin(CLUB_A, TARGET)).toEqual({
      success: false,
      message: "PIN lookup is not available yet.",
    });
    expect(pinCalls(h.rpcCalls)).toHaveLength(0);
  });

  it("PL-MISSING-TABLE: read 42P01 and PGRST205 both -> not available yet", async () => {
    for (const code of ["42P01", "PGRST205"]) {
      const h = withSvc({
        tables: { club_members: [targetRow("member")] },
        rpc: {
          club_pin_lookup_record_and_check: admitted,
          club_pin_lookup_read: { data: null, error: { code } },
        },
      });
      expect(await getClubMemberPin(CLUB_A, TARGET)).toEqual({
        success: false,
        message: "PIN lookup is not available yet.",
      });
      expect(h.rpcCalls.some((c) => c.name === "club_pin_lookup_reset")).toBe(false);
    }
  });

  it("PL-MISSING-TABLE: an unapplied migration's missing column (42703) on the first read -> not available yet", async () => {
    const missingColumn = {
      code: "42703",
      message: "column club_members.deactivation_kind does not exist",
    };
    {
      const h = withSvc({ tables: { club_members: [{ data: null, error: missingColumn }] } });
      expect(await getClubMemberPin(CLUB_A, TARGET)).toEqual({
        success: false,
        message: "PIN lookup is not available yet.",
      });
      expect(h.rpcCalls).toHaveLength(0);
    }
    {
      const h = withSvc({ tables: { club_members: [{ data: null, error: missingColumn }] } });
      expect(await listClubMembersForPinLookup(CLUB_A)).toEqual({
        success: false,
        message: "PIN lookup is not available yet.",
        members: [],
      });
      expect(h.rpcCalls).toHaveLength(0);
    }
    {
      // Message-only forms (no code) get the same classification.
      const h = withSvc({
        tables: {
          club_members: [
            {
              data: null,
              error: { message: "column club_members.deactivation_kind does not exist" },
            },
          ],
        },
      });
      expect(await resetClubMemberPin(CLUB_A, TARGET)).toEqual({
        success: false,
        message: "PIN lookup is not available yet.",
      });
      expect(h.rpcCalls).toHaveLength(0);
    }
  });
});

describe("Reset", () => {
  it("PL-RESET: generatePin equal to current retries; kind=reset; returns the stored pin", async () => {
    vi.mocked(generatePin).mockReturnValueOnce("1111").mockReturnValueOnce("2222");
    vi.mocked(getClubRole).mockResolvedValue("owner");
    const h = withSvc({
      tables: { club_members: [targetRow("member")] },
      rpc: {
        club_pin_lookup_record_and_check: admitted,
        club_pin_lookup_reset: [
          { data: [{ allowed: true, pin: null }], error: null },
          resetPin("2222"),
        ],
      },
    });
    const r = await resetClubMemberPin(CLUB_A, TARGET);
    expect(r).toEqual({ success: true, message: "PIN reset", pin: "2222" });
    const resets = h.rpcCalls.filter((c) => c.name === "club_pin_lookup_reset");
    expect(resets).toHaveLength(2);
    expect(resets[0].args.p_new_pin).toBe("1111");
    expect(resets[1].args.p_new_pin).toBe("2222");
    const limiter = h.rpcCalls.find((c) => c.name === "club_pin_lookup_record_and_check")!;
    expect(limiter.args.p_kind).toBe("reset");
    expect(vi.mocked(generatePin)).toHaveBeenCalledTimes(2);
  });

  it("PL-RESET: 8 same-PIN collisions -> failure, not a fake success", async () => {
    vi.mocked(generatePin).mockReturnValue("1111");
    const h = withSvc({
      tables: { club_members: [targetRow("member")] },
      rpc: {
        club_pin_lookup_record_and_check: admitted,
        club_pin_lookup_reset: { data: [{ allowed: true, pin: null }], error: null },
      },
    });
    const r = await resetClubMemberPin(CLUB_A, TARGET);
    expect(r.success).toBe(false);
    expect(r.pin).toBeUndefined();
    expect(h.rpcCalls.filter((c) => c.name === "club_pin_lookup_reset")).toHaveLength(8);
  });

  it("PL-RESET: allowed=false -> Not allowed.", async () => {
    const h = withSvc({
      tables: { club_members: [targetRow("member")] },
      rpc: {
        club_pin_lookup_record_and_check: admitted,
        club_pin_lookup_reset: { data: [{ allowed: false, pin: null }], error: null },
      },
    });
    expect(await resetClubMemberPin(CLUB_A, TARGET)).toEqual({
      success: false,
      message: "Not allowed.",
    });
    expect(h.rpcCalls.filter((c) => c.name === "club_pin_lookup_reset")).toHaveLength(1);
  });
});

describe("List", () => {
  it("PL-LIST: non-admin gets members: [] and Not allowed.", async () => {
    vi.mocked(getClubRole).mockResolvedValue("member");
    const h = withSvc();
    expect(await listClubMembersForPinLookup(CLUB_A)).toEqual({
      success: false,
      message: "Not allowed.",
      members: [],
    });
    expect(h.from).not.toHaveBeenCalled();
  });

  it("PL-LIST: eligible-only, pin-free payload with server-computed manageable", async () => {
    vi.mocked(getClubRole).mockResolvedValue("admin");
    const h = withSvc({
      tables: {
        club_members: [
          {
            data: [
              { player_id: "p1", role: "member" },
              { player_id: "p2", role: "admin" },
              { player_id: "p3", role: "owner" },
              { player_id: CALLER, role: "admin" },
            ],
            error: null,
          },
        ],
        profiles: [
          {
            data: [
              { id: "p1", display_name: "Ann", skill_level: "beginner", needs_rename: false },
              { id: "p2", display_name: "Ben", skill_level: "intermediate", needs_rename: true },
              { id: "p3", display_name: "Cy", skill_level: "advanced", needs_rename: false },
              { id: CALLER, display_name: "Me", skill_level: "advanced", needs_rename: false },
            ],
            error: null,
          },
        ],
      },
    });
    const r = await listClubMembersForPinLookup(CLUB_A);
    expect(r.success).toBe(true);
    const byId = new Map(r.members.map((m) => [m.player_id, m]));
    expect(byId.get("p1")?.manageable).toBe(true);
    expect(byId.get("p2")?.manageable).toBe(false);
    expect(byId.get("p3")?.manageable).toBe(false);
    expect(byId.get(CALLER)?.manageable).toBe(true);
    expect(byId.get("p1")?.skill_level).toBe("beginner");
    expect(byId.get("p2")?.needs_rename).toBe(true);
    for (const m of r.members) expect("pin" in m).toBe(false);
    const profileRead = h.recorded.find((rec) => rec.table === "profiles")!;
    expect(profileRead.ops.some((op) => op.startsWith("select:") && op.includes("pin"))).toBe(
      false
    );
    const memberRead = h.recorded.find((rec) => rec.table === "club_members")!;
    expect(memberRead.ops).toContain("eq:is_active=true");
    expect(memberRead.ops).toContain("is:deactivation_kind=null");
  });

  it("PL-PAGING: pages past 1000 with a deterministic ORDER BY before range", async () => {
    const firstPage = Array.from({ length: 1000 }, (_, i) => ({
      player_id: `p-${i}`,
      role: "member",
    }));
    const secondPage = [{ player_id: "p-1000", role: "member" }];
    const h = withSvc({
      tables: {
        club_members: [
          { data: firstPage, error: null },
          { data: secondPage, error: null },
        ],
        profiles: [{ data: [], error: null }],
      },
    });
    const r = await listClubMembersForPinLookup(CLUB_A);
    expect(r.success).toBe(true);
    expect(r.members.length).toBe(1001);
    const memberCalls = h.recorded.filter((rec) => rec.table === "club_members");
    expect(memberCalls).toHaveLength(2);
    for (const rec of memberCalls) {
      const orderIdx = rec.ops.findIndex((op) => op.startsWith("order:") && op.includes("id"));
      const rangeIdx = rec.ops.findIndex((op) => op.startsWith("range:"));
      expect(orderIdx, "ORDER BY id must precede range").toBeGreaterThanOrEqual(0);
      expect(orderIdx).toBeLessThan(rangeIdx);
    }
    expect(memberCalls[0].ops).toContain("range:0,999");
    expect(memberCalls[1].ops).toContain("range:1000,1999");
  });
});

describe("PL-SESSION / PL-PERMS / migration SQL", () => {
  it("PL-SESSION: the new module does not import the session-scoped guards", () => {
    const src = fs
      .readFileSync(path.join(process.cwd(), "src/app/actions/club-pin-lookup.ts"), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:])\/\/[^\n]*/g, "$1");
    expect(src).not.toMatch(/from "@\/app\/actions\/profile"/);
    expect(src).not.toMatch(/\b(isPlayerInSessionScope|isSessionOrganizer)\s*\(/);
    expect(src).not.toMatch(/\b(getPlayerPin|resetPlayerPin|updatePlayerPin)\s*\(/);
  });

  it("PL-PERMS: canManageClubTarget hierarchy + clubs.ts imports the shared helper", () => {
    expect(canManageClubTarget("owner", "owner")).toBe(true);
    expect(canManageClubTarget("owner", "admin")).toBe(true);
    expect(canManageClubTarget("owner", "member")).toBe(true);
    expect(canManageClubTarget("admin", "owner")).toBe(false);
    expect(canManageClubTarget("admin", "admin")).toBe(false);
    expect(canManageClubTarget("admin", "member")).toBe(true);
    expect(canManageClubTarget("member", "member")).toBe(false);
    const src = fs.readFileSync(path.join(process.cwd(), "src/app/actions/clubs.ts"), "utf8");
    expect(src).toMatch(/from "@\/lib\/club-permissions"/);
    expect(src).not.toMatch(/function canManageTarget/);
  });

  it("PL-PIN-EXISTS: the migration's PIN RPCs re-assert the actor role, target, hierarchy and distinct-pin in one statement", () => {
    const base = fs.readFileSync(
      path.join(process.cwd(), "supabase/migrations/20261221000000_club_pin_lookup.sql"),
      "utf8"
    );
    const aligned = fs.readFileSync(
      path.join(
        process.cwd(),
        "supabase/migrations/20261221000001_club_pin_lookup_actor_admin.sql"
      ),
      "utf8"
    );
    for (const name of ["club_pin_lookup_read", "club_pin_lookup_reset"]) {
      expect(base).toMatch(new RegExp(`function public\\.${name}`));
      expect(aligned).toMatch(new RegExp(`function public\\.${name}`));
    }
    // The final (aligned) bodies: actor is an active owner/admin; the actor's
    // deactivation_kind is NOT filtered (getClubRole is the app-layer
    // authority and is active-only — the first migration over-filtered it).
    expect(aligned).toMatch(/a\.role in \('owner', 'admin'\)/);
    expect(aligned).toMatch(/t\.deactivation_kind is null/);
    expect(aligned).not.toMatch(/a\.deactivation_kind is null/);
    expect(aligned).toMatch(/p_actor_user_id = p\.id/);
    expect(aligned).toMatch(/a\.role = 'owner'/);
    expect(aligned).toMatch(/a\.role = 'admin' and t\.role = 'member'/);
    expect(aligned).toMatch(/p\.pin is distinct from p_new_pin/);
    expect(base).toMatch(/club_member_deactivate[\s\S]*p_deactivation_kind/);
    expect(base).toMatch(/grant execute on function public\.club_pin_lookup_read/);
    expect(base).toMatch(
      /revoke all on function public\.club_pin_lookup_read[\s\S]*from public, anon, authenticated/
    );
  });

  it("PL-LIMIT-SQL: advisory locks (actor then club), both counts, insert only when admitted", () => {
    const sql = fs.readFileSync(
      path.join(process.cwd(), "supabase/migrations/20261221000000_club_pin_lookup.sql"),
      "utf8"
    );
    const bodyStart = sql.indexOf("function public.club_pin_lookup_record_and_check");
    const body = sql.slice(bodyStart);
    const actorLock = body.indexOf("hashtextextended(p_actor_user_id::text, 0)");
    const clubLock = body.indexOf("hashtextextended(p_club_id::text, 0)");
    expect(actorLock).toBeGreaterThan(-1);
    expect(clubLock).toBeGreaterThan(actorLock);
    expect(body).toMatch(/v_club_count >= 60/);
    expect(body).toMatch(/v_actor_count >= 30/);
    const gate = body.indexOf("if v_club_count >= 60 or v_actor_count >= 30");
    const insert = body.indexOf("insert into public.club_pin_lookups");
    expect(gate).toBeGreaterThan(-1);
    expect(insert).toBeGreaterThan(gate);
    expect(body).toMatch(/return query select false, null::uuid/);
  });
});
