import { beforeEach, describe, expect, it, vi } from "vitest";

const { getClubBySlug, getRequestUser, isClubMember, createServiceClient } = vi.hoisted(() => ({
  getClubBySlug: vi.fn(),
  getRequestUser: vi.fn(),
  isClubMember: vi.fn(),
  createServiceClient: vi.fn(),
}));

vi.mock("@/lib/clubs", () => ({ getClubBySlug, getRequestUser, isClubMember }));
vi.mock("@/utils/supabase/service", () => ({ createServiceClient }));

import {
  getPublicYearWrappedData,
  mapYearWrappedStatsRow,
  yearWrappedPublicExit,
} from "@/lib/year-wrapped-data";
import type { YearWrappedStats } from "@/types/database";

const UID = "00000000-0000-4000-8000-00000000a001";

const row = {
  player_id: UID,
  club_id: "club-1",
  year: 2026,
  computed_at: "2027-01-01T00:00:00Z",
  games_played: 302,
  wins: 207,
  losses: 95,
  points_for: 8791,
  points_against: 7914,
  point_diff: 877,
  win_pct: "68.50",
  sessions_played: 51,
  active_months: 9,
  club_active_months: 9,
  club_players: 327,
  club_matches: 1919,
  longest_win_streak: 13,
  streak_start: "2026-07-23",
  streak_end: "2026-08-06",
  monthly: [
    {
      month: 7,
      games: 41,
      wins: 33,
      losses: 8,
      points_for: 1000,
      points_against: 900,
      win_pct: 80.5,
    },
  ],
  top_partners: [
    {
      player_id: "p1",
      name: "Frank",
      games: 26,
      wins: 18,
      losses: 8,
      win_pct: "69.23",
      sessions: 19,
    },
  ],
  top_rivals: [],
  earned_honors: ["biggest_blowout", "volume", "unknown_honor"],
  honor_data: {
    volume: { tier: "iron_court", games: 302 },
    biggest_blowout: { points_for: 31, points_against: 12, margin: 19 },
  },
} as unknown as YearWrappedStats;

describe("mapYearWrappedStatsRow", () => {
  it("maps DB numerics, arrays, honors and identity into the UI model", () => {
    const data = mapYearWrappedStatsRow(row, {
      clubSlug: "chillax",
      clubName: "Chillax",
      playerId: UID,
      playerName: "Stelle",
    });

    expect(data).toMatchObject({
      year: 2026,
      clubSlug: "chillax",
      clubName: "Chillax",
      playerId: UID,
      playerName: "Stelle",
      sharePath: `/c/chillax/wrapped/year/2026/${UID}`,
      stats: {
        games: 302,
        wins: 207,
        losses: 95,
        pointsFor: 8791,
        pointsAgainst: 7914,
        pointDiff: 877,
        winPct: 68.5,
        sessions: 51,
        activeMonths: 9,
        clubActiveMonths: 9,
        clubPlayers: 327,
        clubMatches: 1919,
        longestWinStreak: 13,
        streakStart: "2026-07-23",
        streakEnd: "2026-08-06",
      },
    });
    expect(data.topPartners).toEqual([
      {
        player_id: "p1",
        name: "Frank",
        games: 26,
        wins: 18,
        losses: 8,
        win_pct: 69.23,
        sessions: 19,
      },
    ]);
    expect(data.topRivals).toEqual([]);
    expect(data.honors).toEqual([
      { slug: "biggest_blowout", data: { points_for: 31, points_against: 12, margin: 19 } },
      { slug: "volume", data: { tier: "iron_court", games: 302 } },
    ]);
  });

  it("normalises missing or malformed arrays to empty lists", () => {
    const empty = mapYearWrappedStatsRow(
      {
        ...row,
        monthly: null,
        top_partners: null,
        top_rivals: "not-json",
        earned_honors: null,
        honor_data: null,
        win_pct: null,
      } as unknown as YearWrappedStats,
      {
        clubSlug: "chillax",
        clubName: "Chillax",
        playerId: UID,
        playerName: "Stelle",
      }
    );
    expect(empty.monthly).toEqual([]);
    expect(empty.topPartners).toEqual([]);
    expect(empty.topRivals).toEqual([]);
    expect(empty.honors).toEqual([]);
    expect(empty.stats.winPct).toBe(0);
  });
});

let lastChains = new Map<string, Record<string, unknown>>();

function mockService(tables: Record<string, { data: unknown; error: null }>) {
  const chains = new Map<string, Record<string, unknown>>();
  const makeChain = (result: { data: unknown; error: null }) => {
    const chain: Record<string, unknown> = {};
    chain.select = vi.fn(() => chain);
    chain.eq = vi.fn(() => chain);
    chain.lte = vi.fn(() => chain);
    chain.maybeSingle = vi.fn(async () => result);
    return chain;
  };
  createServiceClient.mockReturnValue({
    from: vi.fn((table: string) => {
      if (!chains.has(table))
        chains.set(table, makeChain(tables[table] ?? { data: null, error: null }));
      return chains.get(table);
    }),
  } as never);
  lastChains = chains;
}

function mockPublicTables(overrides: Partial<Record<string, { data: unknown; error: null }>> = {}) {
  mockService({
    year_wrapped_publications: { data: { year: 2026 }, error: null },
    year_wrapped_stats: { data: row, error: null },
    profiles: { data: { display_name: "Stelle" }, error: null },
    ...overrides,
  });
}

describe("getPublicYearWrappedData", () => {
  beforeEach(() => {
    getClubBySlug.mockReset();
    createServiceClient.mockReset();
    getClubBySlug.mockResolvedValue({
      id: "club-1",
      slug: "chillax",
      name: "Chillax",
      is_active: true,
    });
  });

  it("returns the published share without requiring a requester or membership", async () => {
    mockPublicTables();
    const data = await getPublicYearWrappedData("chillax", 2026, UID);
    expect(data).toMatchObject({
      year: 2026,
      clubSlug: "chillax",
      clubName: "Chillax",
      playerId: UID,
      playerName: "Stelle",
      sharePath: `/c/chillax/wrapped/year/2026/${UID}`,
      stats: { games: 302, wins: 207 },
    });
    const lte = lastChains.get("year_wrapped_publications")?.lte as ReturnType<typeof vi.fn>;
    expect(lte).toHaveBeenCalledWith("published_at", expect.any(String));
  });

  it("hides the share when the publication row is missing or not released", async () => {
    mockPublicTables({
      year_wrapped_publications: { data: null, error: null },
    });
    expect(await getPublicYearWrappedData("chillax", 2026, UID)).toBeNull();
  });

  it("rejects an invalid player id before reading any data", async () => {
    expect(await getPublicYearWrappedData("chillax", 2026, "not-a-uuid")).toBeNull();
    expect(getClubBySlug).not.toHaveBeenCalled();
    expect(createServiceClient).not.toHaveBeenCalled();
  });

  it("hides the share when the club is deactivated", async () => {
    mockPublicTables();
    getClubBySlug.mockResolvedValue({
      id: "club-1",
      slug: "chillax",
      name: "Chillax",
      is_active: false,
    });
    expect(await getPublicYearWrappedData("chillax", 2026, UID)).toBeNull();
    expect(createServiceClient).not.toHaveBeenCalled();
  });
});

describe("yearWrappedPublicExit", () => {
  const club = {
    id: "club-1",
    slug: "chillax",
    name: "Chillax",
    is_active: true,
  };

  beforeEach(() => {
    getClubBySlug.mockReset();
    getRequestUser.mockReset();
    isClubMember.mockReset();
    getClubBySlug.mockResolvedValue(club);
  });

  it("hides the leave control for a guest", async () => {
    getRequestUser.mockResolvedValue(null);
    expect(await yearWrappedPublicExit("chillax")).toBeNull();
    expect(getClubBySlug).not.toHaveBeenCalled();
    expect(isClubMember).not.toHaveBeenCalled();
  });

  it("hides the leave control for a signed-in non-member", async () => {
    getRequestUser.mockResolvedValue({ id: UID });
    isClubMember.mockResolvedValue(false);
    expect(await yearWrappedPublicExit("chillax")).toBeNull();
    expect(isClubMember).toHaveBeenCalledWith(UID, "club-1");
  });

  it("hides the leave control when the club is missing or inactive", async () => {
    getRequestUser.mockResolvedValue({ id: UID });
    getClubBySlug.mockResolvedValue(null);
    expect(await yearWrappedPublicExit("chillax")).toBeNull();
    expect(isClubMember).not.toHaveBeenCalled();

    getClubBySlug.mockResolvedValue({ ...club, is_active: false });
    expect(await yearWrappedPublicExit("chillax")).toBeNull();
    expect(isClubMember).not.toHaveBeenCalled();
  });

  it("sends an active club member to the club lobby", async () => {
    getRequestUser.mockResolvedValue({ id: UID });
    isClubMember.mockResolvedValue(true);
    expect(await yearWrappedPublicExit("chillax")).toEqual({
      href: "/c/chillax",
      label: "Back to club",
    });
  });
});
