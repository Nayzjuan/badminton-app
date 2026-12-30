import { vi, describe, it, expect, beforeEach } from "vitest";

class NavError extends Error {}

vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new NavError(url);
  }),
}));
vi.mock("@/utils/supabase/server", () => ({ createServerSupabaseClient: vi.fn() }));
vi.mock("@/lib/clubs", () => ({
  getClubBySlug: vi.fn(),
  getPrimaryClubSlug: vi.fn(),
  resolveSessionClubSlug: vi.fn(),
}));
vi.mock("@/lib/rename-gate", () => ({ enforceRenameGate: vi.fn() }));
vi.mock("@/lib/year-wrapped-gate", () => ({ maybeYearWrappedLaunch: vi.fn() }));

import { createServerSupabaseClient } from "@/utils/supabase/server";
import { getClubBySlug, getPrimaryClubSlug, resolveSessionClubSlug } from "@/lib/clubs";
import { enforceRenameGate } from "@/lib/rename-gate";
import { maybeYearWrappedLaunch } from "@/lib/year-wrapped-gate";
import StartPage from "@/app/start/page";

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

function install(opts: { user?: boolean; profile?: boolean; hiddenSession?: boolean } = {}) {
  const profileMaybeSingle = vi.fn().mockResolvedValue({
    data:
      opts.profile === false ? null : { id: UID, needs_rename: false, needs_name_confirm: false },
  });
  const sessionMaybeSingle = vi.fn().mockResolvedValue({
    data: opts.hiddenSession ? { is_hidden: true } : null,
    error: null,
  });
  vi.mocked(createServerSupabaseClient).mockResolvedValue({
    auth: {
      getUser: vi.fn().mockResolvedValue({
        data: { user: opts.user === false ? null : { id: UID } },
      }),
    },
    from: vi.fn((table: string) => ({
      select: vi.fn(() => ({
        eq: vi.fn(() => ({
          maybeSingle: table === "sessions" ? sessionMaybeSingle : profileMaybeSingle,
        })),
      })),
    })),
  } as never);
  vi.mocked(getClubBySlug).mockResolvedValue(CLUB as never);
  vi.mocked(getPrimaryClubSlug).mockResolvedValue("chillax");
  vi.mocked(resolveSessionClubSlug).mockResolvedValue("chillax");
  vi.mocked(enforceRenameGate).mockResolvedValue(undefined);
  vi.mocked(maybeYearWrappedLaunch).mockResolvedValue(null);
}

async function call(next?: string) {
  try {
    await StartPage({ searchParams: Promise.resolve(next ? { next } : {}) });
    return { result: "rendered" };
  } catch (error) {
    if (error instanceof NavError) return { redirect: error.message };
    throw error;
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  install();
});

describe("/start post-auth handoff", () => {
  it("sends an unauthenticated direct visit to login with the real next target", async () => {
    install({ user: false });
    expect(await call("/play")).toEqual({ redirect: "/?next=%2Fplay" });
    expect(getClubBySlug).not.toHaveBeenCalled();
  });

  it("sends a profileless stale session back to home recovery", async () => {
    install({ profile: false });
    expect(await call("/play")).toEqual({ redirect: "/" });
  });

  it("delegates rename first and preserves /start as the return handoff", async () => {
    await call("/play");
    expect(enforceRenameGate).toHaveBeenCalledWith(
      { id: UID, needs_rename: false, needs_name_confirm: false },
      "/start?next=%2Fplay"
    );
  });

  it("does not gate an unfinished QR join, leaving JoinFinalizer to finish the write", async () => {
    expect(await call(`/j/${SID}`)).toEqual({ redirect: `/j/${SID}` });
    expect(maybeYearWrappedLaunch).not.toHaveBeenCalled();
  });

  it("does not gate any other unfinished join, invite, token, or rename path", async () => {
    expect(await call("/clubs/join?invite=abc")).toEqual({
      redirect: "/clubs/join?invite=abc",
    });
    expect(await call("/o/token-1")).toEqual({ redirect: "/o/token-1" });
    expect(await call("/c/chillax/join")).toEqual({ redirect: "/c/chillax/join" });
    expect(maybeYearWrappedLaunch).not.toHaveBeenCalled();
  });

  it("gates /play through the primary club and redirects to the launch route", async () => {
    const gate = "/c/chillax/wrapped/year/2026?launch=1&next=%2Fplay";
    vi.mocked(maybeYearWrappedLaunch).mockResolvedValue(gate);
    expect(await call("/play")).toEqual({ redirect: gate });
    expect(getPrimaryClubSlug).toHaveBeenCalledWith(UID);
    expect(maybeYearWrappedLaunch).toHaveBeenCalledWith({
      clubId: "club-1",
      clubSlug: "chillax",
      nextPath: "/play",
    });
  });

  it("keeps normal destinations unchanged when no launch is eligible", async () => {
    expect(await call("/play")).toEqual({ redirect: "/play" });
  });

  it("does not exempt a hidden target session from the gate", async () => {
    install({ hiddenSession: true });
    const gate =
      "/c/chillax/wrapped/year/2026?launch=1&next=%2Fc%2Fchillax%2Fplay%2F00000000-0000-4000-8000-000000000001";
    vi.mocked(maybeYearWrappedLaunch).mockResolvedValue(gate);
    expect(await call(`/c/chillax/play/${SID}`)).toEqual({ redirect: gate });
    expect(maybeYearWrappedLaunch).toHaveBeenCalledWith({
      clubId: "club-1",
      clubSlug: "chillax",
      nextPath: `/c/chillax/play/${SID}`,
    });
  });

  it("uses the club carried by a canonical /c/<slug> destination", async () => {
    await call(`/c/chillax/play/${SID}`);
    expect(getClubBySlug).toHaveBeenCalledWith("chillax");
    expect(getPrimaryClubSlug).not.toHaveBeenCalled();
    expect(maybeYearWrappedLaunch).toHaveBeenCalledWith({
      clubId: "club-1",
      clubSlug: "chillax",
      nextPath: `/c/chillax/play/${SID}`,
    });
  });

  it("resolves the club of a legacy /play/<sessionId> destination before gating", async () => {
    await call(`/play/${SID}`);
    expect(resolveSessionClubSlug).toHaveBeenCalledWith(SID);
    expect(getPrimaryClubSlug).not.toHaveBeenCalled();
    expect(maybeYearWrappedLaunch).toHaveBeenCalledWith({
      clubId: "club-1",
      clubSlug: "chillax",
      nextPath: `/play/${SID}`,
    });
  });

  it("does not loop when next points at /start or a Year Wrapped route", async () => {
    expect(await call("/start?next=%2Fplay")).toEqual({ redirect: "/play" });
    expect(await call("/c/chillax/wrapped/year/2026")).toEqual({ redirect: "/play" });
    expect(maybeYearWrappedLaunch).toHaveBeenCalledWith({
      clubId: "club-1",
      clubSlug: "chillax",
      nextPath: "/play",
    });
  });

  it("skips the gate and preserves next when no club can be resolved", async () => {
    vi.mocked(getPrimaryClubSlug).mockResolvedValue(null);
    expect(await call("/play")).toEqual({ redirect: "/play" });
    expect(maybeYearWrappedLaunch).not.toHaveBeenCalled();
  });
});
