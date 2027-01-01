// ============================================================
// /auth/callback — error branches preserve safe context
// ============================================================
import { describe, it, expect, vi, beforeEach } from "vitest";

const { getUser, exchange, ensureOAuthProfile, ensureClubMembership } = vi.hoisted(() => ({
  getUser: vi.fn(),
  exchange: vi.fn(),
  ensureOAuthProfile: vi.fn(),
  ensureClubMembership: vi.fn(),
}));

vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({ get: () => undefined })),
}));
vi.mock("@/utils/supabase/server", () => ({
  createServerSupabaseClient: vi.fn(async () => ({
    auth: { getUser, exchangeCodeForSession: exchange },
  })),
}));
vi.mock("@/lib/oauth-provision", () => ({
  ensureOAuthProfile,
  oauthPostLoginPath: (next: string, requiresRename: boolean) =>
    requiresRename ? `/rename?next=${encodeURIComponent(next)}` : next,
}));
vi.mock("@/lib/clubs", () => ({ ensureClubMembership }));
vi.mock("@/lib/oauth-guest-merge", () => ({ mergeGuestPlayIntoKeeper: vi.fn() }));

import { GET } from "@/app/auth/callback/route";
import { cookies } from "next/headers";
import { mergeGuestPlayIntoKeeper } from "@/lib/oauth-guest-merge";
import { createMergeToken, OAUTH_MERGE_COOKIE } from "@/lib/oauth-merge";

const ORIGIN = "https://app.example";
const SID = "00000000-0000-4000-8000-000000000001";
const UID = "00000000-0000-4000-8000-00000000d0e5";

async function call(query: string) {
  const res = await GET(new Request(ORIGIN + "/auth/callback" + query));
  const loc = res.headers.get("location");
  return { res, loc, url: loc ? new URL(loc) : null };
}

describe("/auth/callback errors", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(cookies).mockResolvedValue({ get: () => undefined } as never);
    getUser.mockResolvedValue({ data: { user: null } });
    exchange.mockResolvedValue({ error: null });
    ensureOAuthProfile.mockResolvedValue({ requiresRename: false });
  });

  it("AC-1: provider error redirects to / with error=oauth and keeps a safe next", async () => {
    const { res, url } = await call("?error=access_denied&next=" + encodeURIComponent("/j/" + SID));
    expect(res.status).toBe(307);
    expect(url?.pathname).toBe("/");
    expect(url?.searchParams.get("error")).toBe("oauth");
    expect(url?.searchParams.get("next")).toBe("/j/" + SID);
  });

  it("AC-2: an unsafe next is not forwarded on error", async () => {
    const { url } = await call(
      "?error=access_denied&next=" + encodeURIComponent("https://evil.example/x")
    );
    expect(url?.searchParams.get("error")).toBe("oauth");
    expect(url?.searchParams.get("next")).toBeNull();
  });

  it("AC-3: identity_already_exists preserves the invite context", async () => {
    const next = "/clubs/join?invite=0123456789abcdef0123456789abcdef";
    const { url } = await call(
      "?error_code=identity_already_exists&next=" + encodeURIComponent(next)
    );
    expect(url?.searchParams.get("error")).toBe("already_linked");
    expect(url?.searchParams.get("next")).toBe(next);
  });

  it("AC-4: code-exchange failure preserves next", async () => {
    exchange.mockResolvedValue({ error: { message: "bad code" } });
    const { url } = await call("?code=abc&next=" + encodeURIComponent("/j/" + SID));
    expect(url?.searchParams.get("error")).toBe("oauth");
    expect(url?.searchParams.get("next")).toBe("/j/" + SID);
  });

  it("AC-8: an in-session Google link returns straight to the session, not /start", async () => {
    exchange.mockResolvedValue({ error: null });
    const next = `/c/chillax/play/${SID}`;
    const { url } = await call("?code=abc&intent=link&next=" + encodeURIComponent(next));
    expect(url?.pathname).toBe(`/c/chillax/play/${SID}`);
    expect(url?.pathname).not.toBe("/start");
  });

  it("AC-9: the post-continue-google merge hop returns directly to next", async () => {
    exchange.mockResolvedValue({ error: null });
    getUser.mockResolvedValue({
      data: {
        user: { id: UID, email: "a@b.c", user_metadata: { full_name: "Alice" } },
      },
    });
    const next = `/c/chillax/play/${SID}`;
    const { url } = await call("?code=abc&merge=1&next=" + encodeURIComponent(next));
    expect(url?.pathname).toBe(`/c/chillax/play/${SID}`);
    expect(url?.pathname).not.toBe("/start");
  });

  it("AC-5: link identity collision with a signed-in guest goes to continue-google", async () => {
    getUser.mockResolvedValue({ data: { user: { id: UID } } });
    const token = "abcdefghijklmnopqrstuvwxyz012345";
    const { url } = await call(
      "?error_code=identity_already_exists&intent=link&next=" + encodeURIComponent("/o/" + token)
    );
    expect(url?.pathname).toBe("/auth/continue-google");
    expect(url?.searchParams.get("next")).toBe("/o/" + token);
  });

  it("AC-6: successful Google sign-in returns through /start and enrolls the club", async () => {
    exchange.mockResolvedValue({ error: null });
    getUser.mockResolvedValue({
      data: {
        user: {
          id: UID,
          email: "a@b.c",
          user_metadata: { full_name: "Alice" },
        },
      },
    });
    const { url } = await call(
      "?code=abc&next=" + encodeURIComponent("/j/" + SID) + "&club=chillax"
    );
    expect(url?.pathname).toBe("/start");
    expect(url?.searchParams.get("next")).toBe("/j/" + SID);
    expect(ensureClubMembership).toHaveBeenCalledWith("chillax", UID);
  });

  it("AC-7: a first Google sign-in goes through rename back through /start", async () => {
    exchange.mockResolvedValue({ error: null });
    getUser.mockResolvedValue({
      data: { user: { id: UID, email: "a@b.c", user_metadata: {} } },
    });
    ensureOAuthProfile.mockResolvedValue({ requiresRename: true });
    const { url } = await call("?code=abc&next=" + encodeURIComponent("/j/" + SID));
    expect(url?.pathname).toBe("/rename");
    expect(url?.searchParams.get("next")).toBe(`/start?next=${encodeURIComponent(`/j/${SID}`)}`);
  });

  it("AC-10: a link collision with no signed-in guest goes back to next with already_linked", async () => {
    getUser.mockResolvedValue({ data: { user: null } });
    const next = `/j/${SID}?joined=1`;
    const { url } = await call(
      "?error_code=identity_already_exists&intent=link&next=" + encodeURIComponent(next)
    );
    expect(url?.pathname).toBe(`/j/${SID}`);
    expect(url?.searchParams.get("joined")).toBe("1");
    expect(url?.searchParams.get("error")).toBe("already_linked");
  });

  it("AC-11: the merge hop moves the guest play onto the keeper and clears the cookie", async () => {
    const guestId = "00000000-0000-4000-8000-0000000000e5";
    const prevKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    process.env.SUPABASE_SERVICE_ROLE_KEY = "test-merge-secret";
    try {
      const token = createMergeToken(guestId);
      vi.mocked(cookies).mockResolvedValue({
        get: (name: string) => (name === OAUTH_MERGE_COOKIE ? { value: token } : undefined),
      } as never);
      exchange.mockResolvedValue({ error: null });
      getUser.mockResolvedValue({
        data: { user: { id: UID, email: "a@b.c", user_metadata: { full_name: "Alice" } } },
      });
      const { res, url } = await call("?code=abc&merge=1&next=" + encodeURIComponent("/play"));
      expect(url?.pathname).toBe("/play");
      expect(mergeGuestPlayIntoKeeper).toHaveBeenCalledWith(guestId, UID);
      const setCookie = res.headers.get("set-cookie") ?? "";
      expect(setCookie).toContain(`${OAUTH_MERGE_COOKIE}=`);
      expect(setCookie).toMatch(/Max-Age=0/i);
    } finally {
      if (prevKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
      else process.env.SUPABASE_SERVICE_ROLE_KEY = prevKey;
    }
  });
});
