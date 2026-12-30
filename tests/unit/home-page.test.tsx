// @vitest-environment happy-dom
// ============================================================
// Home page — validated ?next / ?error context, active-session redirect
// ============================================================
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

class NavError extends Error {}

vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new NavError(url);
  }),
}));

vi.mock("@/utils/supabase/server", () => ({ createServerSupabaseClient: vi.fn() }));

vi.mock("@/components/login-form", () => ({
  LoginForm: (props: { next?: string }) => (
    <div data-testid="login-form" data-next={props.next ?? ""} />
  ),
}));

import { createServerSupabaseClient } from "@/utils/supabase/server";
import HomePage from "@/app/page";

const UID = "00000000-0000-4000-8000-00000000d0e5";
const SID = "00000000-0000-4000-8000-000000000001";

function supabaseMock(opts: {
  user?: boolean;
  profile?: boolean;
  activeEntry?: { session_id: string } | null;
}) {
  const eqCalls: [string, unknown][] = [];
  const chain = {
    select: () => chain,
    eq: (col: string, val: unknown) => {
      eqCalls.push([col, val]);
      return chain;
    },
    in: () => chain,
    limit: () => chain,
    single: async () => ({ data: opts.activeEntry ?? null }),
  };
  vi.mocked(createServerSupabaseClient).mockResolvedValue({
    auth: {
      getUser: vi.fn().mockResolvedValue({
        data: { user: opts.user === false ? null : { id: UID } },
      }),
    },
    from: vi.fn((table: string) => {
      if (table === "profiles") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: opts.profile === false ? null : { id: UID },
              }),
            }),
          }),
        };
      }
      if (table === "queue_entries") return chain;
      throw new Error("unexpected table " + table);
    }),
  } as never);
  return { eqCalls };
}

async function renderPage(sp: { next?: string | string[]; error?: string | string[] }) {
  try {
    const el = await HomePage({ searchParams: Promise.resolve(sp) });
    return { html: renderToStaticMarkup(el) };
  } catch (e) {
    if (e instanceof NavError) return { redirect: e.message };
    throw e;
  }
}

describe("HomePage", () => {
  beforeEach(() => vi.clearAllMocks());

  it("HP-1: forwards a validated next (club invite) to LoginForm", async () => {
    supabaseMock({ user: false });
    const next = "/clubs/join?invite=0123456789abcdef0123456789abcdef";
    const { html } = await renderPage({ next });
    expect(html).toContain(`data-next="${next}"`);
  });

  it("HP-2: shows OAuth errors and keeps the next context", async () => {
    supabaseMock({ user: false });
    const { html } = await renderPage({ error: "oauth", next: "/j/" + SID });
    expect(html).toContain('role="alert"');
    expect(html).toContain("Google sign-in");
    expect(html).toContain(`data-next="/j/${SID}"`);
  });

  it("HP-3: already_linked has its own explanation", async () => {
    supabaseMock({ user: false });
    const { html } = await renderPage({ error: "already_linked" });
    expect(html).toContain("already linked");
  });

  it("HP-4: drops unsafe next values and unknown error codes", async () => {
    supabaseMock({ user: false });
    const a = await renderPage({ next: "//evil.example/j/" + SID });
    expect(a.html).toContain('data-next=""');
    const b = await renderPage({ next: "https://evil.example/x" });
    expect(b.html).toContain('data-next=""');
    const c = await renderPage({ error: "some_unknown_code" });
    expect(c.html).not.toContain('role="alert"');
  });

  it("HP-5: an authenticated player with a validated next is sent there", async () => {
    supabaseMock({ user: true, profile: true });
    const next = "/clubs/join?invite=0123456789abcdef0123456789abcdef";
    expect(await renderPage({ next })).toEqual({
      redirect: `/start?next=${encodeURIComponent(next)}`,
    });
  });

  it("HP-6: authenticated player with an active-session entry goes to that session (ended sessions filtered)", async () => {
    const { eqCalls } = supabaseMock({
      user: true,
      profile: true,
      activeEntry: { session_id: SID },
    });
    expect(await renderPage({})).toEqual({
      redirect: `/start?next=${encodeURIComponent("/play/" + SID)}`,
    });
    expect(eqCalls).toContainEqual(["sessions.is_active", true]);
  });

  it("HP-7: authenticated player with no active entry goes to /play", async () => {
    supabaseMock({ user: true, profile: true, activeEntry: null });
    expect(await renderPage({})).toEqual({
      redirect: `/start?next=${encodeURIComponent("/play")}`,
    });
  });

  it("HP-8b: duplicate next/error params take the first string without crashing", async () => {
    supabaseMock({ user: false });
    const { html } = await renderPage({
      next: ["/clubs/join?invite=0123456789abcdef0123456789abcdef", "//evil.example"],
      error: ["oauth", "other"],
    });
    expect(html).toContain('data-next="/clubs/join?invite=0123456789abcdef0123456789abcdef"');
    expect(html).toContain("Google sign-in");
  });

  it("HP-9: next=/ is dropped so an authenticated player cannot loop back to /", async () => {
    supabaseMock({ user: false });
    const unauth = await renderPage({ next: "/" });
    expect(unauth.html).toContain('data-next=""');
    supabaseMock({ user: true, profile: true, activeEntry: null });
    expect(await renderPage({ next: "/" })).toEqual({
      redirect: `/start?next=${encodeURIComponent("/play")}`,
    });
  });

  it("HP-8: authed-but-profileless still sees the form (recovery), with next intact", async () => {
    supabaseMock({ user: true, profile: false });
    const { html } = await renderPage({ next: "/j/" + SID });
    expect(html).toContain("login-form");
    expect(html).toContain(`data-next="/j/${SID}"`);
  });
});
