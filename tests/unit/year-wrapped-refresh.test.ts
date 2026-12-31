import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createServerSupabaseClient: vi.fn(),
  getClubBySlug: vi.fn(),
  getPrimaryClubSlug: vi.fn(),
  resolveSessionClubSlug: vi.fn(),
  maybeYearWrappedLaunch: vi.fn(),
  getUser: vi.fn(),
  profileMaybeSingle: vi.fn(),
}));

vi.mock("@/utils/supabase/server", () => ({
  createServerSupabaseClient: mocks.createServerSupabaseClient,
}));
vi.mock("@/utils/supabase/service", () => ({ createServiceClient: vi.fn() }));
vi.mock("@/lib/year-wrapped-data", () => ({ ensureYearWrappedData: vi.fn() }));
vi.mock("@/lib/clubs", () => ({
  getClubBySlug: mocks.getClubBySlug,
  getPrimaryClubSlug: mocks.getPrimaryClubSlug,
  resolveSessionClubSlug: mocks.resolveSessionClubSlug,
}));
vi.mock("@/lib/year-wrapped-gate", () => ({
  YEAR_WRAPPED_BYPASS_COOKIE: "yw_bypass",
  YEAR_WRAPPED_BYPASS_MAX_AGE_SEC: 900,
  maybeYearWrappedLaunch: mocks.maybeYearWrappedLaunch,
}));
vi.mock("next/headers", () => ({ cookies: vi.fn() }));

import { getYearWrappedRefreshRedirect } from "@/app/actions/year-wrapped";

const UID = "00000000-0000-4000-8000-00000000a001";
const SID = "00000000-0000-4000-8000-000000000001";
const CLUB = {
  id: "club-1",
  name: "Chillax",
  slug: "chillax",
  created_by: "owner-1",
  is_active: true,
  created_at: "2026-01-01T00:00:00Z",
};
const GATE = `/c/chillax/wrapped/year/2026?launch=1&next=${encodeURIComponent(
  `/c/chillax/play/${SID}`
)}`;

function install(
  opts: {
    user?: boolean;
    profile?: boolean;
    rename?: boolean;
    nameConfirm?: boolean;
    gate?: string | null;
    club?: boolean;
  } = {}
) {
  mocks.getUser.mockResolvedValue({
    data: { user: opts.user === false ? null : { id: UID } },
  });
  mocks.profileMaybeSingle.mockResolvedValue({
    data:
      opts.profile === false
        ? null
        : {
            id: UID,
            needs_rename: opts.rename === true,
            needs_name_confirm: opts.nameConfirm === true,
          },
    error: null,
  });
  mocks.createServerSupabaseClient.mockResolvedValue({
    auth: { getUser: mocks.getUser },
    from: vi.fn((table: string) => {
      if (table !== "profiles") throw new Error(`unexpected table ${table}`);
      return {
        select: vi.fn(() => ({
          eq: vi.fn(() => ({ maybeSingle: mocks.profileMaybeSingle })),
        })),
      };
    }),
  });
  mocks.getClubBySlug.mockResolvedValue(opts.club === false ? null : CLUB);
  mocks.getPrimaryClubSlug.mockResolvedValue("chillax");
  mocks.resolveSessionClubSlug.mockResolvedValue("chillax");
  mocks.maybeYearWrappedLaunch.mockResolvedValue(opts.gate === undefined ? GATE : opts.gate);
}

beforeEach(() => {
  vi.clearAllMocks();
  install();
});

describe("getYearWrappedRefreshRedirect", () => {
  it("returns the launch URL and preserves a live-session destination", async () => {
    const next = `/c/chillax/play/${SID}?joined=1`;
    expect(await getYearWrappedRefreshRedirect({ next })).toBe(GATE);
    expect(mocks.maybeYearWrappedLaunch).toHaveBeenCalledWith({
      clubId: "club-1",
      clubSlug: "chillax",
      nextPath: next,
    });
    expect(mocks.getClubBySlug).toHaveBeenCalledWith("chillax");
    expect(mocks.resolveSessionClubSlug).not.toHaveBeenCalled();
    expect(mocks.getPrimaryClubSlug).not.toHaveBeenCalled();
  });

  it("uses session resolution for legacy /play/<id> and primary club for root pages", async () => {
    await getYearWrappedRefreshRedirect({ next: `/play/${SID}` });
    expect(mocks.resolveSessionClubSlug).toHaveBeenCalledWith(SID);
    expect(mocks.getPrimaryClubSlug).not.toHaveBeenCalled();

    vi.clearAllMocks();
    install();
    await getYearWrappedRefreshRedirect({ next: "/organizer" });
    expect(mocks.getPrimaryClubSlug).toHaveBeenCalledWith(UID);
  });

  it("skips auth, join, rename, Wrapped, offline, login, TV, sandbox, and club-create paths before touching auth", async () => {
    const skipped = [
      "/start",
      `/j/${SID}`,
      "/c/chillax/join",
      "/play/join",
      "/clubs/join?invite=abc",
      "/o/token-1",
      "/rename?next=%2Fplay",
      "/auth/callback",
      "/wrapped/year/2026",
      "/c/chillax/wrapped/year/2026",
      "/c/chillax/wrapped/session-1/player-1",
      "/offline",
      "/",
      "/?next=%2Fplay",
      `/tv/${SID}`,
      `/c/chillax/tv/${SID}`,
      "/sandbox/player-alert",
      "/vip-preview",
      "/clubs/new",
    ];
    for (const next of skipped) {
      expect(await getYearWrappedRefreshRedirect({ next })).toBeNull();
    }
    expect(mocks.createServerSupabaseClient).not.toHaveBeenCalled();
    expect(mocks.maybeYearWrappedLaunch).not.toHaveBeenCalled();
  });

  it("fails open for guests, missing or flagged profiles, missing clubs, and no gate", async () => {
    install({ user: false });
    expect(await getYearWrappedRefreshRedirect({ next: "/play" })).toBeNull();

    install({ profile: false });
    expect(await getYearWrappedRefreshRedirect({ next: "/play" })).toBeNull();

    install({ rename: true });
    expect(await getYearWrappedRefreshRedirect({ next: "/play" })).toBeNull();

    install({ nameConfirm: true });
    expect(await getYearWrappedRefreshRedirect({ next: "/play" })).toBeNull();

    install({ club: false });
    expect(await getYearWrappedRefreshRedirect({ next: "/play" })).toBeNull();

    install({ gate: null });
    expect(await getYearWrappedRefreshRedirect({ next: "/play" })).toBeNull();
  });

  it("fails open when a lookup throws", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    install();
    mocks.getClubBySlug.mockRejectedValue(new Error("db down"));
    expect(await getYearWrappedRefreshRedirect({ next: "/play" })).toBeNull();
    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
  });
});
