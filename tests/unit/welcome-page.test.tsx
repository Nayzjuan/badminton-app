// ============================================================
// WelcomePage — clubless landing exposes the recovery form + sign out
// ============================================================
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

class NavError extends Error {}

vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new NavError(url);
  }),
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("@/utils/supabase/server", () => ({ createServerSupabaseClient: vi.fn() }));
vi.mock("@/lib/clubs", () => ({ getPrimaryClubSlug: vi.fn() }));
vi.mock("@/lib/rename-gate", () => ({ enforceRenameGate: vi.fn() }));
vi.mock("@/components/sign-out-button", () => ({
  SignOutButton: () => <div data-testid="sign-out" />,
}));
vi.mock("@/components/analytics/identity-ready-beacon", () => ({
  IdentityReadyBeacon: () => null,
}));

import { createServerSupabaseClient } from "@/utils/supabase/server";
import { getPrimaryClubSlug } from "@/lib/clubs";
import WelcomePage from "@/app/welcome/page";

const UID = "00000000-0000-4000-8000-00000000d0e5";

function supabaseMock(name: string | null) {
  vi.mocked(createServerSupabaseClient).mockResolvedValue({
    auth: { getUser: vi.fn().mockResolvedValue({ data: { user: { id: UID } } }) },
    from: vi.fn(() => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: name
              ? { id: UID, display_name: name, needs_rename: false, needs_name_confirm: false }
              : null,
          }),
        }),
      }),
    })),
  } as never);
}

describe("WelcomePage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getPrimaryClubSlug).mockResolvedValue(null);
  });

  it("WP-1: clubless player sees the join-link recovery form, sign out, and no Home loop", async () => {
    supabaseMock("Miggy");
    const html = renderToStaticMarkup(await WelcomePage());
    expect(html).toContain("You&#x27;re registered, Miggy");
    expect(html).toContain("Have a join link?");
    expect(html).toContain("Open link");
    expect(html).toContain("sign-out");
  });

  it("WP-3: profileless stale-cookie state offers the profile recovery link", async () => {
    supabaseMock(null);
    const html = renderToStaticMarkup(await WelcomePage());
    expect(html).toContain("Finish setting up your profile");
    expect(html).toContain('href="/"');
    expect(html).toContain("Have a join link?");
  });

  it("WP-2: a player with a primary club is bounced to /play", async () => {
    supabaseMock("Miggy");
    vi.mocked(getPrimaryClubSlug).mockResolvedValue("chillax");
    await expect(WelcomePage()).rejects.toThrow("/play");
  });
});
