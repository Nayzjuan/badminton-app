// @vitest-environment happy-dom
// ============================================================
// JoinLinkInvalid — explicit dead-link screen with safe exits
// ============================================================
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("@/utils/supabase/server", () => ({ createServerSupabaseClient: vi.fn() }));
vi.mock("@/components/sign-out-button", () => ({
  SignOutButton: () => <div data-testid="sign-out" />,
}));

import { createServerSupabaseClient } from "@/utils/supabase/server";
import { JoinLinkInvalid } from "@/components/join/join-link-invalid";

const UID = "00000000-0000-4000-8000-00000000d0e5";

function supabaseMock(user: boolean) {
  vi.mocked(createServerSupabaseClient).mockResolvedValue({
    auth: { getUser: vi.fn().mockResolvedValue({ data: { user: user ? { id: UID } : null } }) },
  } as never);
}

describe("JoinLinkInvalid", () => {
  beforeEach(() => vi.clearAllMocks());

  it("JLI-1: anonymous visitor is told to sign in and gets a home link", async () => {
    supabaseMock(false);
    const html = renderToStaticMarkup(await JoinLinkInvalid());
    expect(html).toContain("This join link is no longer active");
    expect(html).toContain("Go to sign in");
    expect(html).toContain('href="/"');
    expect(html).not.toContain("sign-out");
  });

  it("JLI-3: transient lookups get a Try again action, not a dead-link claim", async () => {
    supabaseMock(false);
    const html = renderToStaticMarkup(await JoinLinkInvalid({ transient: true }));
    expect(html).toContain("We couldn&#x27;t check this join link right now");
    expect(html).toContain("Try again");
    expect(html).not.toContain("no longer active");
  });

  it("JLI-2: signed-in visitor gets Go home + sign out", async () => {
    supabaseMock(true);
    const html = renderToStaticMarkup(await JoinLinkInvalid());
    expect(html).toContain("Go home");
    expect(html).toContain("sign-out");
  });
});
