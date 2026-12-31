// ============================================================
// Annual leaderboard — server-action authorization and scoping
// ============================================================
// The annual RPCs are service-role only, so TypeScript owns the tenancy gate:
// a caller must be authenticated and may read only their active clubs, or one
// club they actively belong to. These tests pin the denials, the exact RPC
// arguments, the 100-game scoring path, and the caller-client VIP lookup.

import { vi, describe, it, expect, beforeEach } from "vitest";

vi.mock("@/utils/supabase/server", () => ({ createServerSupabaseClient: vi.fn() }));
vi.mock("@/utils/supabase/service", () => ({ createServiceClient: vi.fn() }));
vi.mock("@/lib/clubs", () => ({ getClubBySlug: vi.fn(), getMyActiveClubIds: vi.fn() }));

import { createServerSupabaseClient } from "@/utils/supabase/server";
import { createServiceClient } from "@/utils/supabase/service";
import { getClubBySlug, getMyActiveClubIds } from "@/lib/clubs";
import { getLeaderboardYears, getYearLeaderboard } from "@/app/actions/leaderboard";
import type {
  AnnualLeaderboardEntry,
  GetLeaderboardYearsResult,
  GetYearLeaderboardResult,
} from "@/types/leaderboard";

const CALLER = { id: "00000000-0000-4000-8000-0000000ca11e" };
const PLAYER = "00000000-0000-4000-8000-000000000a99";
const PLAYER_B = "00000000-0000-4000-8000-000000000a98";
const CLUB_A = "00000000-0000-4000-8000-0000000000a1";
const CLUB_B = "00000000-0000-4000-8000-0000000000b2";
const CLUB_FOREIGN = "00000000-0000-4000-8000-0000000000f3";
const YEAR = 2026;

function entry(
  playerId: string,
  games: number,
  wins: number,
  overrides: Partial<Pick<AnnualLeaderboardEntry, "points_for" | "points_against">> = {}
): AnnualLeaderboardEntry {
  const pointsFor = overrides.points_for ?? games * 21;
  const pointsAgainst = overrides.points_against ?? games * 18;
  return {
    player_id: playerId,
    display_name: `Player ${playerId.slice(-4)}`,
    games_played: games,
    wins,
    losses: games - wins,
    points_for: pointsFor,
    points_against: pointsAgainst,
    point_diff: pointsFor - pointsAgainst,
  };
}

interface MockOptions {
  user?: { id: string } | null;
  board?: AnnualLeaderboardEntry[];
  years?: number[];
  profiles?: { id: string; vip_tag: string | null; vip_theme: string | null }[];
  boardError?: string;
  yearsError?: string;
}

function mockClients(options: MockOptions = {}) {
  const user = options.user === undefined ? CALLER : options.user;
  const board = options.board ?? [];
  const years = options.years ?? [];
  const profiles = options.profiles ?? [];

  const rpc = vi.fn(async (name: string) => {
    if (name === "get_year_leaderboard") {
      return options.boardError
        ? { data: null, error: { message: options.boardError } }
        : { data: board, error: null };
    }
    if (name === "get_leaderboard_years") {
      return options.yearsError
        ? { data: null, error: { message: options.yearsError } }
        : { data: years.map((year) => ({ year })), error: null };
    }
    throw new Error(`unexpected RPC: ${name}`);
  });
  const svc = { rpc };

  const vipBatches: string[][] = [];
  const callerBuilder: Record<string, unknown> = {};
  callerBuilder.select = vi.fn(() => callerBuilder);
  callerBuilder.in = vi.fn((_column: string, ids: string[]) => {
    vipBatches.push(ids);
    return callerBuilder;
  });
  callerBuilder.then = (
    resolve: (value: unknown) => unknown,
    reject?: (reason: unknown) => unknown
  ) => Promise.resolve({ data: profiles, error: null }).then(resolve, reject);

  const caller = {
    auth: { getUser: vi.fn().mockResolvedValue({ data: { user }, error: null }) },
    from: vi.fn(() => callerBuilder),
  };

  vi.mocked(createServerSupabaseClient).mockResolvedValue(
    caller as unknown as Awaited<ReturnType<typeof createServerSupabaseClient>>
  );
  vi.mocked(createServiceClient).mockReturnValue(
    svc as unknown as ReturnType<typeof createServiceClient>
  );

  return { svc, caller, vipBatches };
}

function rowsOf(result: GetYearLeaderboardResult) {
  if (!result.success) throw new Error(`expected board, got error: ${result.error}`);
  return result.rows;
}

function yearsOf(result: GetLeaderboardYearsResult) {
  if (!result.success) throw new Error(`expected years, got error: ${result.error}`);
  return result.years;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getMyActiveClubIds).mockResolvedValue([]);
  vi.mocked(getClubBySlug).mockResolvedValue(null);
});

describe("annual leaderboard authorization", () => {
  it("returns unauthenticated instead of reading the board for a logged-out caller", async () => {
    const { svc, caller } = mockClients({ user: null, board: [entry(PLAYER, 2, 2)] });

    const result = await getYearLeaderboard(YEAR);

    expect(result).toEqual({ success: true, rows: [], emptyReason: "unauthenticated" });
    expect(svc.rpc).not.toHaveBeenCalled();
    expect(caller.from).not.toHaveBeenCalled();
  });

  it("returns no_clubs without a service read when the caller has no active membership", async () => {
    const { svc } = mockClients({ board: [entry(PLAYER, 2, 2)] });
    vi.mocked(getMyActiveClubIds).mockResolvedValue([]);

    const result = await getYearLeaderboard(YEAR);

    expect(result).toEqual({ success: true, rows: [], emptyReason: "no_clubs" });
    expect(svc.rpc).not.toHaveBeenCalled();
  });

  it.each([null, { id: CLUB_FOREIGN, slug: "rival-club" }])(
    "rejects an unknown or foreign slug instead of falling back to all clubs (%s)",
    async (club) => {
      const { svc } = mockClients({ board: [entry(PLAYER, 2, 2)] });
      vi.mocked(getMyActiveClubIds).mockResolvedValue([CLUB_A]);
      vi.mocked(getClubBySlug).mockResolvedValue(
        club as unknown as Awaited<ReturnType<typeof getClubBySlug>>
      );

      const result = await getYearLeaderboard(YEAR, club?.slug ?? "missing");

      expect(result).toEqual({ success: true, rows: [], emptyReason: "unauthorized_club" });
      expect(svc.rpc).not.toHaveBeenCalled();
    }
  );

  it("rejects invalid, non-integer, and future years before authenticating", async () => {
    const { caller, svc } = mockClients();

    for (const year of [1999, 2026.5, 9999, Number.NaN]) {
      const result = await getYearLeaderboard(year);
      expect(result).toEqual({ success: false, error: "Invalid leaderboard year." });
    }

    expect(caller.auth.getUser).not.toHaveBeenCalled();
    expect(svc.rpc).not.toHaveBeenCalled();
  });
});

describe("annual leaderboard scope and read", () => {
  it("passes every active club to one year-scoped RPC call", async () => {
    const { svc } = mockClients({ board: [entry(PLAYER, 2, 2)] });
    vi.mocked(getMyActiveClubIds).mockResolvedValue([CLUB_A, CLUB_B]);

    await getYearLeaderboard(YEAR);

    expect(svc.rpc).toHaveBeenCalledTimes(1);
    expect(svc.rpc).toHaveBeenCalledWith("get_year_leaderboard", {
      p_year: YEAR,
      p_club_ids: [CLUB_A, CLUB_B],
    });
  });

  it("narrows a valid slug to exactly one club", async () => {
    const { svc } = mockClients({ board: [entry(PLAYER, 2, 2)] });
    vi.mocked(getMyActiveClubIds).mockResolvedValue([CLUB_A, CLUB_B]);
    vi.mocked(getClubBySlug).mockResolvedValue({
      id: CLUB_B,
      slug: "club-b",
    } as unknown as Awaited<ReturnType<typeof getClubBySlug>>);

    await getYearLeaderboard(YEAR, "club-b");

    expect(svc.rpc).toHaveBeenCalledWith("get_year_leaderboard", {
      p_year: YEAR,
      p_club_ids: [CLUB_B],
    });
  });

  it("returns no_data for an empty authorized board", async () => {
    mockClients({ board: [] });
    vi.mocked(getMyActiveClubIds).mockResolvedValue([CLUB_A]);

    const result = await getYearLeaderboard(YEAR);

    expect(result).toEqual({ success: true, rows: [], emptyReason: "no_data" });
  });

  it("surfaces an RPC error as a failed action result", async () => {
    mockClients({ boardError: "year read failed" });
    vi.mocked(getMyActiveClubIds).mockResolvedValue([CLUB_A]);

    const result = await getYearLeaderboard(YEAR);

    expect(result).toEqual({ success: false, error: "year read failed" });
  });

  it("includes one-game and zero-win players and applies the exact score rule", async () => {
    const zeroWin = entry(PLAYER_B, 1, 0, { points_for: 10, points_against: 21 });
    const oneWin = entry(PLAYER, 1, 1, { points_for: 21, points_against: 10 });
    mockClients({ board: [zeroWin, oneWin] });
    vi.mocked(getMyActiveClubIds).mockResolvedValue([CLUB_A]);

    const rows = rowsOf(await getYearLeaderboard(YEAR));

    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      player_id: PLAYER,
      games_played: 1,
      wins: 1,
      score: 1,
      score_mode: "wins",
      rank: 1,
    });
    expect(rows[1]).toMatchObject({
      player_id: PLAYER_B,
      games_played: 1,
      wins: 0,
      score: 0,
      score_mode: "wins",
      rank: 2,
    });
  });

  it("attaches VIP fields from the caller client after ranking", async () => {
    const { caller } = mockClients({
      board: [entry(PLAYER, 2, 2)],
      profiles: [{ id: PLAYER, vip_tag: "MVP", vip_theme: "neon" }],
    });
    vi.mocked(getMyActiveClubIds).mockResolvedValue([CLUB_A]);

    const rows = rowsOf(await getYearLeaderboard(YEAR));

    expect(caller.from).toHaveBeenCalledWith("profiles");
    expect(rows[0]).toMatchObject({ vip_tag: "MVP", vip_theme: "neon" });
  });

  it("batches the VIP lookup when all 101+ players must be checked", async () => {
    const board = Array.from({ length: 101 }, (_, index) => {
      const id = `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`;
      return entry(id, 2, 2);
    });
    const { vipBatches } = mockClients({ board });
    vi.mocked(getMyActiveClubIds).mockResolvedValue([CLUB_A]);

    const rows = rowsOf(await getYearLeaderboard(YEAR));

    expect(rows).toHaveLength(101);
    expect(vipBatches).toHaveLength(2);
    expect(vipBatches[0]).toHaveLength(100);
    expect(vipBatches[1]).toHaveLength(1);
  });
});

describe("annual leaderboard years", () => {
  it("returns the service-provided years for the caller's club scope", async () => {
    const { svc } = mockClients({ years: [2027, 2026] });
    vi.mocked(getMyActiveClubIds).mockResolvedValue([CLUB_A, CLUB_B]);

    const result = await getLeaderboardYears();

    expect(yearsOf(result)).toEqual([2027, 2026]);
    expect(svc.rpc).toHaveBeenCalledWith("get_leaderboard_years", {
      p_club_ids: [CLUB_A, CLUB_B],
    });
    expect(svc.rpc).not.toHaveBeenCalledWith("get_alltime_snapshot_before", expect.anything());
  });

  it("returns no years without a service call for a logged-out caller", async () => {
    const { svc } = mockClients({ user: null, years: [2026] });

    expect(yearsOf(await getLeaderboardYears())).toEqual([]);
    expect(svc.rpc).not.toHaveBeenCalled();
  });

  it("surfaces a years RPC error", async () => {
    mockClients({ yearsError: "years failed" });
    vi.mocked(getMyActiveClubIds).mockResolvedValue([CLUB_A]);

    expect(await getLeaderboardYears()).toEqual({ success: false, error: "years failed" });
  });
});
