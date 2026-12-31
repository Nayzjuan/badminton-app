import { vi, describe, it, expect, beforeEach } from "vitest";

vi.mock("@/utils/supabase/server", () => ({ createServerSupabaseClient: vi.fn() }));
vi.mock("@/utils/supabase/service", () => ({ createServiceClient: vi.fn() }));
vi.mock("@/lib/clubs", () => ({
  getClubBySlug: vi.fn(),
  getPrimaryClubSlug: vi.fn(),
  resolveSessionClubSlug: vi.fn(),
}));
vi.mock("@/lib/year-wrapped-data", () => ({ ensureYearWrappedData: vi.fn() }));
vi.mock("@/lib/year-wrapped-gate", () => ({
  YEAR_WRAPPED_BYPASS_COOKIE: "yw_bypass",
  YEAR_WRAPPED_BYPASS_MAX_AGE_SEC: 900,
  maybeYearWrappedLaunch: vi.fn(),
}));
vi.mock("next/headers", () => ({ cookies: vi.fn() }));

import { cookies } from "next/headers";
import { createServerSupabaseClient } from "@/utils/supabase/server";
import { createServiceClient } from "@/utils/supabase/service";
import { getClubBySlug } from "@/lib/clubs";
import { ensureYearWrappedData } from "@/lib/year-wrapped-data";
import { prepareYearWrappedLaunch, setYearWrappedBypass } from "@/app/actions/year-wrapped";
import type { YearWrappedData } from "@/lib/year-wrapped-types";

const UID = "00000000-0000-4000-8000-00000000a001";

const CLUB = {
  id: "club-1",
  name: "Chillax",
  slug: "chillax",
  created_by: "owner-1",
  is_active: true,
  created_at: "2026-01-01T00:00:00Z",
};

const DATA: YearWrappedData = {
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
  monthly: [],
  topPartners: [],
  topRivals: [],
  honors: [],
};

function installClient(
  opts: { user?: boolean; profile?: boolean; claim?: { data: unknown; error: unknown } } = {}
) {
  const claim = vi.fn().mockResolvedValue(opts.claim ?? { data: true, error: null });
  const profileMaybeSingle = vi.fn().mockResolvedValue({
    data: opts.profile === false ? null : { display_name: "Stelle" },
  });
  const supabase = {
    auth: {
      getUser: vi.fn().mockResolvedValue({
        data: { user: opts.user === false ? null : { id: UID } },
      }),
    },
    from: vi.fn((table: string) => {
      if (table !== "profiles") throw new Error(`unexpected table ${table}`);
      return {
        select: vi.fn(() => ({
          eq: vi.fn(() => ({ maybeSingle: profileMaybeSingle })),
        })),
      };
    }),
  };
  vi.mocked(createServerSupabaseClient).mockResolvedValue(supabase as never);
  vi.mocked(createServiceClient).mockReturnValue({ rpc: claim } as never);
  return { claim };
}

function installCookieStore() {
  const store = { set: vi.fn() };
  vi.mocked(cookies).mockResolvedValue(store as never);
  return store;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getClubBySlug).mockResolvedValue(CLUB as never);
  vi.mocked(ensureYearWrappedData).mockResolvedValue({ success: true, data: DATA });
  installCookieStore();
});

describe("prepareYearWrappedLaunch", () => {
  it("ensures the snapshot, then claims the launch and returns the Wrapped data", async () => {
    const { claim } = installClient({ claim: { data: true, error: null } });
    const store = installCookieStore();

    const result = await prepareYearWrappedLaunch({ clubSlug: "chillax", year: 2026 });

    expect(ensureYearWrappedData).toHaveBeenCalledWith(CLUB, 2026, UID, "Stelle");
    expect(claim).toHaveBeenCalledWith("claim_year_wrapped_launch", {
      p_club_id: "club-1",
      p_year: 2026,
      p_player_id: UID,
    });
    expect(createServiceClient).toHaveBeenCalled();
    expect(result).toEqual({ success: true, data: DATA, alreadyClaimed: false });
    expect(store.set).not.toHaveBeenCalled();
  });

  it("treats an already-claimed launch as success, not as another-tab redirect", async () => {
    installClient({ claim: { data: false, error: null } });
    const result = await prepareYearWrappedLaunch({ clubSlug: "chillax", year: 2026 });
    expect(result).toEqual({ success: true, data: DATA, alreadyClaimed: true });
  });

  it("does not claim when ensure fails, and sets the short-lived bypass cookie", async () => {
    const { claim } = installClient();
    const store = installCookieStore();
    vi.mocked(ensureYearWrappedData).mockResolvedValue({ success: false, error: "not ready" });

    const result = await prepareYearWrappedLaunch({ clubSlug: "chillax", year: 2026 });

    expect(claim).not.toHaveBeenCalled();
    expect(result).toEqual({ success: false, error: "not ready" });
    expect(store.set).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "yw_bypass",
        value: "chillax:2026",
        httpOnly: true,
        maxAge: 900,
      })
    );
  });

  it("sets the bypass cookie when the claim write errors", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    installClient({ claim: { data: null, error: { message: "boom" } } });
    const store = installCookieStore();

    const result = await prepareYearWrappedLaunch({ clubSlug: "chillax", year: 2026 });

    expect(result.success).toBe(false);
    expect(store.set).toHaveBeenCalledWith(
      expect.objectContaining({ name: "yw_bypass", value: "chillax:2026" })
    );
    errorSpy.mockRestore();
  });

  it("refuses without auth or a profile and still exposes the bypass exit", async () => {
    installClient({ user: false });
    const store = installCookieStore();
    expect((await prepareYearWrappedLaunch({ clubSlug: "chillax", year: 2026 })).success).toBe(
      false
    );
    expect(store.set).toHaveBeenCalledWith(
      expect.objectContaining({ name: "yw_bypass", value: "chillax:2026" })
    );

    installClient({ profile: false });
    const store2 = installCookieStore();
    expect((await prepareYearWrappedLaunch({ clubSlug: "chillax", year: 2026 })).success).toBe(
      false
    );
    expect(store2.set).toHaveBeenCalled();
    expect(ensureYearWrappedData).not.toHaveBeenCalled();
  });

  it("catches a thrown club lookup and still sets the bypass", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const store = installCookieStore();
    vi.mocked(getClubBySlug).mockRejectedValue(new Error("db down"));

    const result = await prepareYearWrappedLaunch({ clubSlug: "chillax", year: 2026 });

    expect(result.success).toBe(false);
    expect(store.set).toHaveBeenCalledWith(
      expect.objectContaining({ name: "yw_bypass", value: "chillax:2026" })
    );
    errorSpy.mockRestore();
  });

  it("can set the bypass separately for a transport failure", async () => {
    installClient();
    const store = installCookieStore();
    expect(await setYearWrappedBypass({ clubSlug: "chillax", year: 2026 })).toEqual({
      success: true,
    });
    expect(store.set).toHaveBeenCalledWith(
      expect.objectContaining({ name: "yw_bypass", value: "chillax:2026" })
    );
  });

  it("rejects invalid years before touching auth or clubs", async () => {
    const { claim } = installClient();
    const result = await prepareYearWrappedLaunch({ clubSlug: "chillax", year: 9 });
    expect(result).toEqual({ success: false, error: "Invalid Year Wrapped launch." });
    expect(claim).not.toHaveBeenCalled();
    expect(getClubBySlug).not.toHaveBeenCalled();
  });
});
