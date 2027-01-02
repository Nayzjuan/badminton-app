// ============================================================
// wrapped-social — public board/comparison action gates
// ============================================================
// Public by session id like Wrapped, so the checks live in the actions:
// valid UUIDs, session/club boundary, both comparison players stored,
// and profiles read as only (id, display_name). Any read error is null.
// ============================================================

import { vi, describe, it, expect, beforeEach } from "vitest";

vi.mock("@/utils/supabase/service", () => ({ createServiceClient: vi.fn() }));

import { createServiceClient } from "@/utils/supabase/service";
import { getNightBoard, getWrappedComparison } from "@/app/actions/wrapped-social";

const SESSION_ID = "00000000-0000-4000-8000-000000000101";
const CLUB_ID = "00000000-0000-4000-8000-0000000000c1";
const OTHER_CLUB_ID = "00000000-0000-4000-8000-0000000000c2";
const P1 = "00000000-0000-4000-8000-0000000000a1";
const P2 = "00000000-0000-4000-8000-0000000000a2";
const P3 = "00000000-0000-4000-8000-0000000000a3";
const P9 = "00000000-0000-4000-8000-0000000000a9";

type Resp = { data?: unknown; error?: unknown };

type Stub = { ops: string[]; tables: string[] };

function builder(resp: Resp, table: string, ops: string[]) {
  const b: Record<string, unknown> = {};
  b["select"] = (cols: string) => {
    ops.push(`select:${table}:${cols}`);
    return b;
  };
  b["eq"] = (col: string, val: unknown) => {
    ops.push(`eq:${table}:${col}=${String(val)}`);
    return b;
  };
  b["in"] = (col: string, vals: unknown[]) => {
    ops.push(`in:${table}:${col}=${vals.join(",")}`);
    return b;
  };
  b["maybeSingle"] = () => Promise.resolve(resp);
  b["then"] = (resolve: (value: Resp) => unknown, reject?: (reason: unknown) => unknown) =>
    Promise.resolve(resp).then(resolve, reject);
  return b;
}

function stubService(map: Record<string, Resp>): Stub {
  const ops: string[] = [];
  const tables: string[] = [];
  const svc = {
    from: vi.fn((table: string) => {
      tables.push(table);
      return builder(map[table] ?? { data: null, error: null }, table, ops);
    }),
  };
  vi.mocked(createServiceClient).mockReturnValue(
    svc as unknown as ReturnType<typeof createServiceClient>
  );
  return { ops, tables };
}

function statsRow(overrides: Record<string, unknown> = {}) {
  return {
    player_id: P1,
    games_played: 8,
    wins: 5,
    losses: 3,
    points_for: 168,
    points_against: 140,
    win_pct: "62.5",
    win_streak: 4,
    point_diff: 28,
    session_rank: 3,
    earned_awards: ["session_mvp"],
    ...overrides,
  };
}

const STATS_ROWS = [
  statsRow(),
  statsRow({
    player_id: P2,
    games_played: 5,
    wins: 3,
    losses: 2,
    points_for: 140,
    points_against: 130,
    win_pct: "60",
    win_streak: 2,
    point_diff: 10,
    session_rank: 1,
    earned_awards: ["dominant_night"],
  }),
  statsRow({
    player_id: P3,
    games_played: 1,
    wins: 0,
    losses: 1,
    points_for: 12,
    points_against: 21,
    win_pct: "0",
    win_streak: 0,
    point_diff: -9,
    session_rank: null,
    earned_awards: [],
  }),
];

const PROFILES = [
  { id: P1, display_name: "Ana" },
  { id: P2, display_name: "Ben" },
  { id: P3, display_name: "Cid" },
];

beforeEach(() => {
  vi.clearAllMocks();
});

describe("getNightBoard", () => {
  it("returns sorted participants and the four night's-best lines, reading profiles by id+name only", async () => {
    const stub = stubService({
      sessions: { data: { id: SESSION_ID, club_id: CLUB_ID }, error: null },
      session_wrapped_stats: { data: STATS_ROWS, error: null },
      profiles: { data: PROFILES, error: null },
    });

    const board = await getNightBoard(SESSION_ID);
    expect(board?.participants).toEqual([
      { playerId: P1, displayName: "Ana" },
      { playerId: P2, displayName: "Ben" },
      { playerId: P3, displayName: "Cid" },
    ]);
    expect(board?.nightBest.map((entry) => entry.metric)).toEqual([
      "most_games",
      "win_pct",
      "win_streak",
      "point_diff",
    ]);
    expect(board?.nightBest[0]).toMatchObject({ value: "8", names: ["Ana"] });

    expect(stub.ops).toContain("select:profiles:id, display_name");
    expect(stub.ops).toContain(
      "select:session_wrapped_stats:player_id, games_played, win_pct, win_streak, point_diff"
    );
    expect(stub.ops).toContain(`eq:session_wrapped_stats:session_id=${SESSION_ID}`);
    expect(stub.ops).toContain(`in:profiles:id=${P1},${P2},${P3}`);
  });

  it("cross-checks the optional club slug before reading any stats", async () => {
    const stub = stubService({
      sessions: { data: { id: SESSION_ID, club_id: CLUB_ID }, error: null },
      clubs: { data: { id: OTHER_CLUB_ID }, error: null },
      session_wrapped_stats: { data: STATS_ROWS, error: null },
      profiles: { data: PROFILES, error: null },
    });

    expect(await getNightBoard(SESSION_ID, "other-club")).toBeNull();
    expect(stub.tables).toEqual(["sessions", "clubs"]);

    stubService({
      sessions: { data: { id: SESSION_ID, club_id: CLUB_ID }, error: null },
      clubs: { data: { id: CLUB_ID }, error: null },
      session_wrapped_stats: { data: STATS_ROWS, error: null },
      profiles: { data: PROFILES, error: null },
    });
    expect(await getNightBoard(SESSION_ID, "chillax")).not.toBeNull();
  });

  it("returns an empty board (not null) when the session has no stored rows, and skips profiles", async () => {
    const stub = stubService({
      sessions: { data: { id: SESSION_ID, club_id: CLUB_ID }, error: null },
      session_wrapped_stats: { data: [], error: null },
    });

    expect(await getNightBoard(SESSION_ID)).toEqual({ participants: [], nightBest: [] });
    expect(stub.tables).not.toContain("profiles");
  });

  it("refuses an unknown session, a read error, and an invalid UUID", async () => {
    stubService({ sessions: { data: null, error: null } });
    expect(await getNightBoard(SESSION_ID)).toBeNull();

    stubService({
      sessions: { data: { id: SESSION_ID, club_id: CLUB_ID }, error: null },
      session_wrapped_stats: { data: null, error: { message: "boom" } },
    });
    expect(await getNightBoard(SESSION_ID)).toBeNull();

    vi.mocked(createServiceClient).mockClear();
    expect(await getNightBoard("not-a-uuid")).toBeNull();
    expect(createServiceClient).not.toHaveBeenCalled();
  });

  it("normalizes an uppercase session UUID before the lookup", async () => {
    const stub = stubService({
      sessions: { data: { id: SESSION_ID, club_id: CLUB_ID }, error: null },
      session_wrapped_stats: { data: [STATS_ROWS[0]], error: null },
      profiles: { data: [PROFILES[0]], error: null },
    });
    expect(await getNightBoard(SESSION_ID.toUpperCase())).not.toBeNull();
    expect(stub.ops).toContain(`eq:sessions:id=${SESSION_ID}`);
    expect(stub.ops).toContain(`eq:session_wrapped_stats:session_id=${SESSION_ID}`);
  });

  it("does not let a missing profile name drop a participant", async () => {
    stubService({
      sessions: { data: { id: SESSION_ID, club_id: CLUB_ID }, error: null },
      session_wrapped_stats: { data: [STATS_ROWS[0]], error: null },
      profiles: { data: [], error: null },
    });
    const board = await getNightBoard(SESSION_ID);
    expect(board?.participants).toEqual([{ playerId: P1, displayName: "Player" }]);
  });
});

describe("getWrappedComparison", () => {
  it("builds both sides from stored rows and the session's total participant count", async () => {
    const stub = stubService({
      session_wrapped_stats: { data: STATS_ROWS, error: null },
      profiles: {
        data: [
          { id: P1, display_name: "Ana" },
          { id: P2, display_name: "Ben" },
        ],
        error: null,
      },
    });

    const comparison = await getWrappedComparison(SESSION_ID, P1, P2);
    expect(comparison?.playerA).toEqual({ playerId: P1, displayName: "Ana" });
    expect(comparison?.playerB).toEqual({ playerId: P2, displayName: "Ben" });
    expect(comparison?.rows.find((row) => row.key === "rank")).toMatchObject({
      a: "3rd of 3",
      b: "1st of 3",
      better: "b",
    });
    expect(comparison?.rows[comparison.rows.length - 1].key).toBe("rarest_award");

    expect(stub.ops).toContain("select:profiles:id, display_name");
    expect(stub.ops).toContain(`in:profiles:id=${P1},${P2}`);
    expect(stub.ops).toContain(
      "select:session_wrapped_stats:player_id, games_played, wins, losses, points_for, points_against, win_pct, win_streak, point_diff, session_rank, earned_awards"
    );
  });

  it("refuses an outsider id before reading any profile", async () => {
    const stub = stubService({
      session_wrapped_stats: { data: STATS_ROWS, error: null },
      profiles: { data: PROFILES, error: null },
    });

    expect(await getWrappedComparison(SESSION_ID, P1, P9)).toBeNull();
    expect(stub.tables).toEqual(["session_wrapped_stats"]);
  });

  it("normalizes uppercase UUIDs before matching stored rows", async () => {
    const stub = stubService({
      session_wrapped_stats: { data: STATS_ROWS, error: null },
      profiles: {
        data: [
          { id: P1, display_name: "Ana" },
          { id: P2, display_name: "Ben" },
        ],
        error: null,
      },
    });

    const comparison = await getWrappedComparison(
      SESSION_ID.toUpperCase(),
      P1.toUpperCase(),
      P2.toUpperCase()
    );
    expect(comparison).not.toBeNull();
    expect(comparison?.playerA.playerId).toBe(P1);
    expect(comparison?.playerB.playerId).toBe(P2);
    expect(stub.ops).toContain(`eq:session_wrapped_stats:session_id=${SESSION_ID}`);
    expect(stub.ops).toContain(`in:profiles:id=${P1},${P2}`);
  });

  it("refuses missing stored rows, a read error and malformed ids", async () => {
    stubService({ session_wrapped_stats: { data: [], error: null } });
    expect(await getWrappedComparison(SESSION_ID, P1, P2)).toBeNull();

    stubService({
      session_wrapped_stats: { data: null, error: { message: "boom" } },
    });
    expect(await getWrappedComparison(SESSION_ID, P1, P2)).toBeNull();

    vi.mocked(createServiceClient).mockClear();
    expect(await getWrappedComparison("bad", P1, P2)).toBeNull();
    expect(await getWrappedComparison(SESSION_ID, "bad", P2)).toBeNull();
    expect(createServiceClient).not.toHaveBeenCalled();
  });
});
