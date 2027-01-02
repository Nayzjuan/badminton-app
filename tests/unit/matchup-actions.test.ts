// ============================================================
// getMyMatchup — server action gate order and failure contract
// ============================================================
// The action has to prove three things before any history is read:
//   1. the caller is authenticated,
//   2. the match is published,
//   3. the caller has a seat on that match.
// The player id sent to the RPC is always the authenticated user's
// own id. Every refusal and failure is the same { status:
// "unavailable" }; a failed read never becomes zeros / "first time".
// ============================================================

import { vi, describe, it, expect, beforeEach } from "vitest";

vi.mock("@/utils/supabase/service", () => ({ createServiceClient: vi.fn() }));
vi.mock("@/app/actions/_shared", () => ({ getAuthenticatedUser: vi.fn() }));

import { createServiceClient } from "@/utils/supabase/service";
import { getAuthenticatedUser } from "@/app/actions/_shared";
import { getMyMatchup } from "@/app/actions/matchup";
import type { MatchupData } from "@/lib/matchup-story";

const MATCH_ID = "00000000-0000-4000-8000-00000000a001";
const OTHER_MATCH_ID = "00000000-0000-4000-8000-00000000a002";
const USER_ID = "00000000-0000-4000-8000-0000000ca11e";

const DATA: MatchupData = {
  exact: { games: 2, wins: 1, lastResult: "loss" },
  people: [
    {
      playerId: "00000000-0000-4000-8000-0000000000b1",
      role: "partner",
      games: 1,
      wins: 0,
      lastResult: "loss",
      lastPlayedAt: "2027-01-01T10:00:00Z",
    },
  ],
};

type Resp = { data?: unknown; error?: unknown };

type ServiceStub = {
  from: ReturnType<typeof vi.fn>;
  rpc: ReturnType<typeof vi.fn>;
  ops: string[];
};

function stubService(opts: {
  seat?: Resp;
  rpc?: Resp;
  seatThrows?: boolean;
  rpcThrows?: boolean;
}): ServiceStub {
  const ops: string[] = [];
  const builder: Record<string, unknown> = {};
  builder["select"] = (cols: string) => {
    ops.push(`select:${cols}`);
    return builder;
  };
  builder["eq"] = (col: string, val: unknown) => {
    ops.push(`eq:${col}=${String(val)}`);
    return builder;
  };
  builder["maybeSingle"] = () => {
    if (opts.seatThrows) return Promise.reject(new Error("seat read failed"));
    return Promise.resolve(opts.seat ?? { data: null, error: null });
  };

  const stub: ServiceStub = {
    ops,
    from: vi.fn((table: string) => {
      ops.push(`from:${table}`);
      return builder;
    }),
    rpc: vi.fn((name: string, args: Record<string, unknown>) => {
      ops.push(`rpc:${name}:${JSON.stringify(args)}`);
      if (opts.rpcThrows) return Promise.reject(new Error("rpc failed"));
      return Promise.resolve(opts.rpc ?? { data: null, error: null });
    }),
  };

  vi.mocked(createServiceClient).mockReturnValue(
    stub as unknown as ReturnType<typeof createServiceClient>
  );
  return stub;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getAuthenticatedUser).mockResolvedValue({ id: USER_ID } as never);
});

describe("getMyMatchup — authorization order", () => {
  it("authenticates before constructing the service client", async () => {
    const order: string[] = [];
    vi.mocked(getAuthenticatedUser).mockImplementation(async () => {
      order.push("auth");
      return { id: USER_ID } as never;
    });
    stubService({ seat: { data: null, error: null } });
    vi.mocked(createServiceClient).mockImplementation(() => {
      order.push("service");
      return {} as never;
    });

    await getMyMatchup(MATCH_ID);
    expect(order).toEqual(["auth", "service"]);
  });

  it("refuses an unauthenticated caller before any client or read", async () => {
    vi.mocked(getAuthenticatedUser).mockResolvedValue(null as never);
    const result = await getMyMatchup(MATCH_ID);
    expect(result).toEqual({ status: "unavailable" });
    expect(createServiceClient).not.toHaveBeenCalled();
  });

  it("refuses a malformed match id before authenticating", async () => {
    const result = await getMyMatchup("not-a-uuid");
    expect(result).toEqual({ status: "unavailable" });
    expect(getAuthenticatedUser).not.toHaveBeenCalled();
    expect(createServiceClient).not.toHaveBeenCalled();
  });

  it("binds the published seat check to the match, caller and published flag", async () => {
    const service = stubService({
      seat: { data: { match_id: MATCH_ID }, error: null },
      rpc: { data: DATA, error: null },
    });
    const result = await getMyMatchup(MATCH_ID);

    expect(result).toEqual({ status: "ready", data: DATA });
    expect(service.ops).toEqual([
      "from:match_players",
      `select:match_id, matches!inner(is_published)`,
      `eq:match_id=${MATCH_ID}`,
      `eq:player_id=${USER_ID}`,
      "eq:matches.is_published=true",
      `rpc:get_player_matchup:{"p_match_id":"${MATCH_ID}","p_player_id":"${USER_ID}"}`,
    ]);
  });

  it("refuses a non-roster caller without calling the RPC", async () => {
    const service = stubService({ seat: { data: null, error: null } });
    const result = await getMyMatchup(MATCH_ID);
    expect(result).toEqual({ status: "unavailable" });
    expect(service.rpc).not.toHaveBeenCalled();
  });

  it("refuses an unpublished match (no seat row) without calling the RPC", async () => {
    const service = stubService({ seat: { data: null, error: null } });
    const result = await getMyMatchup(OTHER_MATCH_ID);
    expect(result).toEqual({ status: "unavailable" });
    expect(service.ops).toContain("eq:matches.is_published=true");
    expect(service.rpc).not.toHaveBeenCalled();
  });

  it("refuses on a seat read error without calling the RPC", async () => {
    const service = stubService({
      seat: { data: { match_id: MATCH_ID }, error: { message: "boom" } },
    });
    const result = await getMyMatchup(MATCH_ID);
    expect(result).toEqual({ status: "unavailable" });
    expect(service.rpc).not.toHaveBeenCalled();
  });

  it("never accepts a player id from the client", () => {
    // The action's only input is the match id; the RPC is given the
    // authenticated user's id, proven by the test above and by arity here.
    expect(getMyMatchup.length).toBe(1);
  });
});

describe("getMyMatchup — failure is not an empty history", () => {
  it("returns unavailable on an RPC error even when data came back", async () => {
    stubService({
      seat: { data: { match_id: MATCH_ID }, error: null },
      rpc: { data: DATA, error: { message: "rpc failed" } },
    });
    const result = await getMyMatchup(MATCH_ID);
    expect(result).toEqual({ status: "unavailable" });
    expect("data" in result).toBe(false);
  });

  it("returns unavailable on a null RPC payload", async () => {
    stubService({
      seat: { data: { match_id: MATCH_ID }, error: null },
      rpc: { data: null, error: null },
    });
    expect(await getMyMatchup(MATCH_ID)).toEqual({ status: "unavailable" });
  });

  it("returns unavailable on a malformed RPC payload", async () => {
    stubService({
      seat: { data: { match_id: MATCH_ID }, error: null },
      rpc: { data: { exact: { games: 0, wins: 0 } }, error: null },
    });
    expect(await getMyMatchup(MATCH_ID)).toEqual({ status: "unavailable" });
  });

  it("returns unavailable when the seat read throws", async () => {
    stubService({ seatThrows: true });
    expect(await getMyMatchup(MATCH_ID)).toEqual({ status: "unavailable" });
  });

  it("returns unavailable when the RPC throws", async () => {
    stubService({
      seat: { data: { match_id: MATCH_ID }, error: null },
      rpcThrows: true,
    });
    expect(await getMyMatchup(MATCH_ID)).toEqual({ status: "unavailable" });
  });

  it("returns unavailable when authentication throws", async () => {
    vi.mocked(getAuthenticatedUser).mockRejectedValue(new Error("cookies missing"));
    expect(await getMyMatchup(MATCH_ID)).toEqual({ status: "unavailable" });
    expect(createServiceClient).not.toHaveBeenCalled();
  });
});
