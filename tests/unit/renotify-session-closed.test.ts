// ============================================================
// Unit tests: renotifySessionClosed service-key ordering
// ============================================================
// renotifySessionClosed must construct its service client before the
// organizer gate. isSessionOrganizer builds its own service client unguarded,
// so gating first makes the action throw on a missing key instead of returning
// the documented { success: false, message } result.
// ============================================================

import { vi, describe, it, expect, beforeEach } from "vitest";

vi.mock("@/utils/supabase/server", () => ({ createServerSupabaseClient: vi.fn() }));
vi.mock("@/utils/supabase/service", () => ({ createServiceClient: vi.fn() }));
vi.mock("@/lib/clubs", () => ({
  isClubAdmin: vi.fn(),
  ensureClubMembership: vi.fn(),
  resolveSessionClubSlug: vi.fn(),
}));
vi.mock("@/app/actions/matchmaking", () => ({
  runEngineForSession: vi.fn(),
  scheduleEngineForSession: vi.fn(),
}));
vi.mock("@/app/actions/match-drafts", () => ({ clearAllUnpublishedDrafts: vi.fn() }));
vi.mock("@/lib/broadcast", () => ({
  broadcastSessionClosed: vi.fn(),
  broadcastAutoMatchmakingToggled: vi.fn(),
  broadcastAutoPublishToggled: vi.fn(),
  broadcastDraftCapPhase: vi.fn(),
}));
vi.mock("next/headers", () => ({
  headers: vi.fn().mockResolvedValue({ get: () => null }),
}));
vi.mock("next/server", () => ({ after: (fn: () => unknown) => fn() }));

import { createServerSupabaseClient } from "@/utils/supabase/server";
import { createServiceClient } from "@/utils/supabase/service";
import { renotifySessionClosed } from "@/app/actions/sessions";

const SESSION_ID = "00000000-0000-4000-8000-000000000001";
const USER_ID = "00000000-0000-4000-8000-00000000000a";

describe("renotifySessionClosed — service-key ordering", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(createServerSupabaseClient).mockResolvedValue({
      auth: {
        getUser: vi
          .fn()
          .mockResolvedValue({ data: { user: { id: USER_ID } }, error: null }),
      },
    } as never);
  });

  it("RSC-1: missing service key returns a failure instead of throwing", async () => {
    vi.mocked(createServiceClient).mockImplementationOnce(() => {
      throw new Error("SUPABASE_SERVICE_ROLE_KEY is not set");
    });

    const result = await renotifySessionClosed(SESSION_ID);

    expect(result).toEqual({
      success: false,
      message: "SUPABASE_SERVICE_ROLE_KEY is not set",
    });
    // The guarded construction runs before the organizer gate, so the gate's
    // own unguarded createServiceClient is never reached.
    expect(createServiceClient).toHaveBeenCalledTimes(1);
  });
});
