// ============================================================
// night-recap-data — closed-session/club loader gates and reads
// ============================================================
// loadNightRecap is public by link (no auth): the gate is the club
// slug + session pair and the session being closed. It must never
// read club_milestones (milestones come from award_data), only reads
// profiles as (id, display_name), and returns null on any refusal/error.
// ============================================================

import { vi, describe, it, expect, beforeEach } from "vitest";

vi.mock("@/utils/supabase/service", () => ({ createServiceClient: vi.fn() }));

import { createServiceClient } from "@/utils/supabase/service";
import { loadNightRecap } from "@/lib/night-recap-data";

const SESSION_ID = "00000000-0000-4000-8000-000000000201";
const CLUB_ID = "00000000-0000-4000-8000-0000000000c1";
const P1 = "00000000-0000-4000-8000-0000000000a1";
const P2 = "00000000-0000-4000-8000-0000000000a2";
const P3 = "00000000-0000-4000-8000-0000000000a3";
const P4 = "00000000-0000-4000-8000-0000000000a4";
const M1 = "00000000-0000-4000-8000-0000000000b1";

type Resp = { data?: unknown; error?: unknown };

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

function stubService(map: Record<string, Resp>) {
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

const CLUB = { id: CLUB_ID, name: "Chillax", slug: "chillax" };
const SESSION = {
  id: SESSION_ID,
  name: "Friday Night",
  club_id: CLUB_ID,
  created_at: "2027-01-02T12:00:00Z",
  ended_at: "2027-01-02T15:00:00Z",
  is_active: false,
};
const STATS = [
  {
    player_id: P1,
    games_played: 8,
    wins: 5,
    losses: 3,
    points_for: 168,
    points_against: 140,
    win_pct: "62.5",
    win_streak: 4,
    point_diff: 28,
    session_rank: 1,
    earned_awards: ["session_mvp"],
    award_data: { first_to_100: { alltime_games: 120 } },
  },
  {
    player_id: P2,
    games_played: 4,
    wins: 2,
    losses: 2,
    points_for: 80,
    points_against: 80,
    win_pct: "50",
    win_streak: 1,
    point_diff: 0,
    session_rank: 2,
    earned_awards: [],
    award_data: {},
  },
];
const MATCHES = [{ id: M1, team_a_score: 21, team_b_score: 15, status: "completed" }];
const MATCH_PLAYERS = [
  { match_id: M1, player_id: P1, team: "a" },
  { match_id: M1, player_id: P2, team: "a" },
  { match_id: M1, player_id: P3, team: "b" },
  { match_id: M1, player_id: P4, team: "b" },
];
const PROFILES = [
  { id: P1, display_name: "Ana" },
  { id: P2, display_name: "Ben" },
  { id: P3, display_name: "Cid" },
  { id: P4, display_name: "Dee" },
];

function happyResponses(overrides: Record<string, Resp> = {}) {
  return {
    clubs: { data: CLUB, error: null },
    sessions: { data: SESSION, error: null },
    session_wrapped_stats: { data: STATS, error: null },
    matches: { data: MATCHES, error: null },
    match_players: { data: MATCH_PLAYERS, error: null },
    profiles: { data: PROFILES, error: null },
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("loadNightRecap — happy path", () => {
  it("loads a closed session with its club, stats, completed matches and award_data milestones", async () => {
    const stub = stubService(happyResponses());

    const data = await loadNightRecap(SESSION_ID, "chillax");
    expect(data).not.toBeNull();
    expect(data).toMatchObject({
      sessionId: SESSION_ID,
      sessionName: "Friday Night",
      clubSlug: "chillax",
      clubName: "Chillax",
      sessionDate: "2027-01-02T12:00:00Z",
      endedAt: "2027-01-02T15:00:00Z",
    });
    expect(data!.recap).toMatchObject({
      isEmpty: false,
      playerCount: 2,
      matchCount: 1,
      totalPoints: 36,
    });
    expect(data!.recap.widestWin).toMatchObject({
      matchId: M1,
      margin: 6,
      winnerNames: ["Ana", "Ben"],
      loserNames: ["Cid", "Dee"],
    });
    expect(data!.recap.players.map((player) => player.displayName)).toEqual(["Ana", "Ben"]);
    expect(data!.recap.milestones).toEqual([
      {
        slug: "first_to_100",
        title: "First to 100",
        playerId: P1,
        playerName: "Ana",
        alltimeGames: 120,
      },
    ]);
    expect(data!.recap.rareAwards[0]).toMatchObject({ slug: "session_mvp", playerName: "Ana" });

    // profiles: only the two columns needed to print a name.
    expect(stub.ops).toContain("select:profiles:id, display_name");
    // No club_milestones read; milestones come from stored award_data.
    expect(stub.tables).not.toContain("club_milestones");
    // Only completed matches are fetched.
    expect(stub.ops).toContain("eq:matches:status=completed");
    expect(stub.ops).toContain(`eq:sessions:club_id=${CLUB_ID}`);
  });

  it("still returns data for a hidden session (unlisted by link, not access-controlled)", async () => {
    stubService(
      happyResponses({ sessions: { data: { ...SESSION, is_hidden: true }, error: null } })
    );
    expect(await loadNightRecap(SESSION_ID, "chillax")).not.toBeNull();
  });

  it("keeps two distinct teammates who share a display name (and dedupes by player id)", async () => {
    stubService(
      happyResponses({
        match_players: {
          data: [
            ...MATCH_PLAYERS,
            // Duplicate roster row for the same player id: still one slot.
            { match_id: M1, player_id: P1, team: "a" },
          ],
          error: null,
        },
        profiles: {
          data: [
            { id: P1, display_name: "Ben" },
            { id: P2, display_name: "Ben" },
            { id: P3, display_name: "Cid" },
            { id: P4, display_name: "Dee" },
          ],
          error: null,
        },
      })
    );

    const data = await loadNightRecap(SESSION_ID, "chillax");
    expect(data!.recap.widestWin?.winnerNames).toEqual(["Ben", "Ben"]);
    expect(data!.recap.widestWin?.loserNames).toEqual(["Cid", "Dee"]);
  });

  it("an empty night returns an empty recap, not null, and skips match/player reads", async () => {
    const stub = stubService(
      happyResponses({
        session_wrapped_stats: { data: [], error: null },
        matches: { data: [], error: null },
      })
    );
    const data = await loadNightRecap(SESSION_ID, "chillax");
    expect(data?.recap.isEmpty).toBe(true);
    expect(data?.recap.playerCount).toBe(0);
    expect(stub.tables).toEqual(["clubs", "sessions", "session_wrapped_stats", "matches"]);
  });
});

describe("loadNightRecap — refusals", () => {
  it("refuses an open session before reading stats/matches", async () => {
    const stub = stubService(
      happyResponses({ sessions: { data: { ...SESSION, is_active: true }, error: null } })
    );
    expect(await loadNightRecap(SESSION_ID, "chillax")).toBeNull();
    expect(stub.tables).toEqual(["clubs", "sessions"]);
  });

  it("refuses a wrong club / unknown slug before reading stats", async () => {
    const wrongClub = stubService(happyResponses({ sessions: { data: null, error: null } }));
    expect(await loadNightRecap(SESSION_ID, "chillax")).toBeNull();
    expect(wrongClub.tables).toEqual(["clubs", "sessions"]);

    vi.mocked(createServiceClient).mockClear();
    const noClub = stubService({ clubs: { data: null, error: null } });
    expect(await loadNightRecap(SESSION_ID, "nope")).toBeNull();
    expect(noClub.tables).toEqual(["clubs"]);
  });

  it("refuses a malformed session id or club slug without building a client", async () => {
    vi.mocked(createServiceClient).mockClear();
    expect(await loadNightRecap("not-a-uuid", "chillax")).toBeNull();
    expect(await loadNightRecap(SESSION_ID, "Not A Slug!")).toBeNull();
    expect(createServiceClient).not.toHaveBeenCalled();
  });

  it("returns null on any read error (stats, matches, match_players, profiles)", async () => {
    for (const table of ["session_wrapped_stats", "matches", "match_players", "profiles"]) {
      stubService(happyResponses({ [table]: { data: null, error: { message: "boom" } } }));
      expect(await loadNightRecap(SESSION_ID, "chillax")).toBeNull();
    }
  });
});
