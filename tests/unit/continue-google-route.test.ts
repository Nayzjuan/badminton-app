// ============================================================
// /auth/continue-google — second hop after identity_already_exists
// ============================================================
// This route is the ONLY bridge between "link Google" colliding with an
// identity that already belongs to another player, and the fresh Google
// sign-in that lands the caller as that keeper account. Before this suite the
// file measured 0% and every branch below was unverified:
//
//   CG-1  (negative) no merge cookie refuses and points back at the next page
//   CG-2  (negative) a tampered/expired merge cookie is refused like a missing one
//   CG-3  (negative) the OAuth flag is dark → oauth error, no client constructed
//   CG-4  (edge)     a query-bearing next keeps its query and gains error=oauth
//   CG-5            success starts a FRESH Google sign-in with merge=1
//   CG-6            redirectTo uses NEXT_PUBLIC_SITE_URL and strips a trailing slash
//   CG-7  (edge)     an unset NEXT_PUBLIC_SITE_URL falls back to the request origin
//   CG-8  (negative) a provider error redirects with error=oauth
//   CG-9  (negative) a provider response without a url redirects with error=oauth
//   CG-10 (negative) a hostile next is sanitized to /clubs everywhere
// ============================================================

import { vi, describe, it, expect, beforeEach, afterEach } from "vitest";

const { cookiesMock, createServerSupabaseClient, signInWithOAuth } = vi.hoisted(() => ({
  cookiesMock: vi.fn(),
  createServerSupabaseClient: vi.fn(),
  signInWithOAuth: vi.fn(),
}));

vi.mock("next/headers", () => ({ cookies: cookiesMock }));
vi.mock("@/utils/supabase/server", () => ({ createServerSupabaseClient }));

import { GET } from "@/app/auth/continue-google/route";
import { OAUTH_MERGE_COOKIE, createMergeToken } from "@/lib/oauth-merge";

const ORIGIN = "https://app.example";
const GUEST = "00000000-0000-4000-8000-0000000000a1";
const PROVIDER_URL = "https://accounts.google.com/o/oauth2/v2/auth?client_id=stub&state=xyz";
const FLAG = "NEXT_PUBLIC_GOOGLE_OAUTH_ENABLED";
const SITE_ENV = "NEXT_PUBLIC_SITE_URL";

const ORIGINAL: Record<string, string | undefined> = {};

async function call(query: string, cookie?: string) {
  cookiesMock.mockResolvedValue({
    get: (name: string) => (name === OAUTH_MERGE_COOKIE && cookie ? { value: cookie } : undefined),
  });
  const res = await GET(new Request(`${ORIGIN}/auth/continue-google${query}`));
  const location = res.headers.get("location");
  return { res, location, url: location ? new URL(location) : null };
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const key of [FLAG, SITE_ENV, "SUPABASE_SERVICE_ROLE_KEY"]) {
    ORIGINAL[key] = process.env[key];
  }
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-merge-secret";
  process.env[FLAG] = "true";
  process.env[SITE_ENV] = "https://app.example";
  signInWithOAuth.mockResolvedValue({ data: { url: PROVIDER_URL }, error: null });
  createServerSupabaseClient.mockResolvedValue({ auth: { signInWithOAuth } });
});

afterEach(() => {
  for (const [key, value] of Object.entries(ORIGINAL)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe("/auth/continue-google", () => {
  it("CG-1 (negative): a missing merge cookie is refused before any client call", async () => {
    const { res, url } = await call("?next=" + encodeURIComponent("/play"));
    expect(res.status).toBe(307);
    expect(url?.pathname).toBe("/play");
    expect(url?.searchParams.get("error")).toBe("already_linked");
    expect(createServerSupabaseClient).not.toHaveBeenCalled();
    expect(signInWithOAuth).not.toHaveBeenCalled();
  });

  it("CG-2 (negative): a tampered or expired merge cookie is refused", async () => {
    const valid = createMergeToken(GUEST);
    // Replacing the last two hex digits with "00" is a no-op when the signature
    // already ends in "00", and the route then accepts the cookie. Flip the
    // final digit so the tampered token always differs from the valid one.
    const tampered = valid.slice(0, -1) + (valid.endsWith("0") ? "1" : "0");
    expect(tampered).not.toBe(valid);
    for (const token of [
      tampered,
      createMergeToken(GUEST, Date.now() - 11 * 60 * 1000),
      "not-a-token",
    ]) {
      const { url } = await call("?next=" + encodeURIComponent("/play"), token);
      expect(url?.searchParams.get("error")).toBe("already_linked");
      expect(signInWithOAuth).not.toHaveBeenCalled();
    }
    expect(createServerSupabaseClient).not.toHaveBeenCalled();
  });

  it("CG-3 (negative): the dark flag returns oauth error without constructing a client", async () => {
    delete process.env[FLAG];
    const { url } = await call("?next=" + encodeURIComponent("/play"), createMergeToken(GUEST));
    expect(url?.pathname).toBe("/play");
    expect(url?.searchParams.get("error")).toBe("oauth");
    expect(createServerSupabaseClient).not.toHaveBeenCalled();
  });

  it("CG-4 (edge): a query-bearing next keeps its query and gains error=oauth on failure", async () => {
    signInWithOAuth.mockResolvedValue({ data: { url: null }, error: { message: "boom" } });
    const { url } = await call(
      "?next=" + encodeURIComponent("/clubs/join?invite=abc"),
      createMergeToken(GUEST)
    );
    expect(url?.pathname).toBe("/clubs/join");
    expect(url?.searchParams.get("invite")).toBe("abc");
    expect(url?.searchParams.get("error")).toBe("oauth");
  });

  it("CG-5: success starts a fresh Google sign-in marked merge=1", async () => {
    const { url } = await call("?next=" + encodeURIComponent("/play"), createMergeToken(GUEST));
    expect(url?.toString()).toBe(PROVIDER_URL);
    expect(signInWithOAuth).toHaveBeenCalledTimes(1);
    const arg = signInWithOAuth.mock.calls[0]?.[0] as {
      provider?: unknown;
      options?: { redirectTo?: unknown };
    };
    expect(arg?.provider).toBe("google");
    expect(arg?.options?.redirectTo).toBe(
      `${ORIGIN}/auth/callback?next=${encodeURIComponent("/play")}&merge=1`
    );
  });

  it("CG-6: redirectTo uses NEXT_PUBLIC_SITE_URL and strips a trailing slash", async () => {
    process.env[SITE_ENV] = "https://badminton.example.com/";
    const { url } = await call("?next=" + encodeURIComponent("/play"), createMergeToken(GUEST));
    expect(url?.toString()).toBe(PROVIDER_URL);
    const arg = signInWithOAuth.mock.calls[0]?.[0] as { options?: { redirectTo?: unknown } };
    expect(arg?.options?.redirectTo).toBe(
      `https://badminton.example.com/auth/callback?next=${encodeURIComponent("/play")}&merge=1`
    );
  });

  it("CG-7 (edge): an unset NEXT_PUBLIC_SITE_URL falls back to the request origin", async () => {
    delete process.env[SITE_ENV];
    await call("?next=" + encodeURIComponent("/play"), createMergeToken(GUEST));
    const arg = signInWithOAuth.mock.calls[0]?.[0] as { options?: { redirectTo?: unknown } };
    expect(arg?.options?.redirectTo).toBe(
      `${ORIGIN}/auth/callback?next=${encodeURIComponent("/play")}&merge=1`
    );
  });

  it("CG-8 (negative): a provider error redirects with error=oauth", async () => {
    signInWithOAuth.mockResolvedValue({ data: null, error: { message: "provider down" } });
    const { url } = await call("?next=" + encodeURIComponent("/play"), createMergeToken(GUEST));
    expect(url?.pathname).toBe("/play");
    expect(url?.searchParams.get("error")).toBe("oauth");
  });

  it("CG-9 (negative): a provider response without a url redirects with error=oauth", async () => {
    signInWithOAuth.mockResolvedValue({ data: { url: "" }, error: null });
    const { url } = await call("?next=" + encodeURIComponent("/play"), createMergeToken(GUEST));
    expect(url?.pathname).toBe("/play");
    expect(url?.searchParams.get("error")).toBe("oauth");
  });

  it("CG-10 (negative): a hostile next is sanitized to /clubs on both success and failure", async () => {
    const hostile = encodeURIComponent("https://evil.example/steal");
    await call("?next=" + hostile, createMergeToken(GUEST));
    const arg = signInWithOAuth.mock.calls[0]?.[0] as { options?: { redirectTo?: unknown } };
    expect(arg?.options?.redirectTo).toBe(
      `${ORIGIN}/auth/callback?next=${encodeURIComponent("/clubs")}&merge=1`
    );

    signInWithOAuth.mockClear();
    signInWithOAuth.mockResolvedValue({ data: null, error: { message: "boom" } });
    const { url } = await call("?next=" + hostile, createMergeToken(GUEST));
    expect(url?.origin).toBe(ORIGIN);
    expect(url?.pathname).toBe("/clubs");
    expect(url?.searchParams.get("error")).toBe("oauth");
  });
});
