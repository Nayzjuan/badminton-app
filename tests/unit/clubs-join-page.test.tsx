// ============================================================
// /clubs/join — invite preserved through login; profileless stale cookie
// ============================================================
import { describe, it, expect, vi, beforeEach } from "vitest";

class NavError extends Error {}

vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new NavError(url);
  }),
}));
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children?: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock("@/utils/supabase/server", () => ({ createServerSupabaseClient: vi.fn() }));
vi.mock("@/components/clubs/join-club-panel", () => ({
  JoinClubPanel: ({ token }: { token: string }) => <div data-token={token}>panel</div>,
}));
vi.mock("@/components/sign-out-button", () => ({
  SignOutButton: () => <div data-testid="sign-out" />,
}));

import { createServerSupabaseClient } from "@/utils/supabase/server";
import JoinClubPage from "@/app/clubs/join/page";
import { renderToStaticMarkup } from "react-dom/server";

const INVITE = "0123456789abcdef0123456789abcdef";
const UID = "00000000-0000-4000-8000-00000000d0e5";

function supabaseMock(opts: { user: boolean; profile?: boolean }) {
  vi.mocked(createServerSupabaseClient).mockResolvedValue({
    auth: {
      getUser: vi.fn().mockResolvedValue({
        data: { user: opts.user ? { id: UID } : null },
      }),
    },
    from: vi.fn(() => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: opts.profile === false ? null : { id: UID } }),
        }),
      }),
    })),
  } as never);
}

async function call(invite?: string | string[]) {
  try {
    const el = await JoinClubPage({ searchParams: Promise.resolve({ invite }) });
    return { html: renderToStaticMarkup(el) };
  } catch (e) {
    if (e instanceof NavError) return { redirect: e.message };
    throw e;
  }
}

describe("/clubs/join", () => {
  beforeEach(() => vi.clearAllMocks());

  it("CJ-1: signed-out invite visitor is sent to / with the invite preserved", async () => {
    supabaseMock({ user: false });
    expect(await call(INVITE)).toEqual({
      redirect: "/?next=" + encodeURIComponent("/clubs/join?invite=" + INVITE),
    });
  });

  it("CJ-2: signed-in with profile renders the invite panel plus account switch", async () => {
    supabaseMock({ user: true, profile: true });
    const { html } = await call(INVITE);
    expect(html).toContain(`data-token="${INVITE}"`);
    expect(html).toContain("sign-out");
  });

  it("CJ-3: signed-in profileless stale cookie is sent to root recovery with the invite", async () => {
    supabaseMock({ user: true, profile: false });
    expect(await call(INVITE)).toEqual({
      redirect: "/?next=" + encodeURIComponent("/clubs/join?invite=" + INVITE),
    });
  });

  it("CJ-5: duplicate invite params take the first string without crashing", async () => {
    supabaseMock({ user: true, profile: true });
    const { html } = await call([INVITE, "second-token"]);
    expect(html).toContain(`data-token="${INVITE}"`);
  });

  it("CJ-4: signed-in with no token shows the no-token state", async () => {
    supabaseMock({ user: true, profile: true });
    const { html } = await call(undefined);
    expect(html).toContain("No invite token");
    expect(html).toContain("Go to your clubs");
  });
});
