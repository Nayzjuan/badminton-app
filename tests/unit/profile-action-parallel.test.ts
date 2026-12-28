// ============================================================
// profile actions — organizer + target-scope guards run together
// ============================================================
// Both guards depend only on the request args, so they start together. The
// original precedence still holds: organizer denial/message wins, and a scope
// rejection only surfaces after the organizer check passes.
// ============================================================

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/utils/supabase/service", () => ({ createServiceClient: vi.fn() }));
vi.mock("@/utils/supabase/server", () => ({ createServerSupabaseClient: vi.fn() }));
vi.mock("@/app/actions/_shared", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/app/actions/_shared")>();
  return {
    ...actual,
    getAuthenticatedUser: vi.fn(),
    isSessionOrganizer: vi.fn(),
    isPlayerInSessionScope: vi.fn(),
  };
});

import {
  getAuthenticatedUser,
  isSessionOrganizer,
  isPlayerInSessionScope,
} from "@/app/actions/_shared";
import { getPlayerPin } from "@/app/actions/profile";

const CALLER = { id: "caller-1" };
const SESSION_ID = "session-1";
const TARGET_ID = "target-1";
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getAuthenticatedUser).mockResolvedValue(
    CALLER as unknown as Awaited<ReturnType<typeof getAuthenticatedUser>>
  );
});

describe("profile action guards — parallel start, ordered results", () => {
  it("starts the scope lookup before the organizer promise resolves", async () => {
    let resolveOrganizer!: (value: boolean) => void;
    vi.mocked(isSessionOrganizer).mockReturnValue(
      new Promise<boolean>((resolve) => {
        resolveOrganizer = resolve;
      })
    );
    vi.mocked(isPlayerInSessionScope).mockResolvedValue(false);

    const pending = getPlayerPin(SESSION_ID, TARGET_ID);
    await flush();

    expect(isPlayerInSessionScope).toHaveBeenCalledWith(TARGET_ID, SESSION_ID);
    resolveOrganizer(false);

    const result = await pending;
    expect(result.success).toBe(false);
    expect(result.message).toBe("Organizer access required.");
  });

  it("organizer-false still wins when the scope lookup rejects", async () => {
    vi.mocked(isSessionOrganizer).mockResolvedValue(false);
    vi.mocked(isPlayerInSessionScope).mockRejectedValue(new Error("scope lookup exploded"));

    const result = await getPlayerPin(SESSION_ID, TARGET_ID);
    expect(result.success).toBe(false);
    expect(result.message).toBe("Organizer access required.");
  });

  it("scope rejection is rethrown after the organizer check passes", async () => {
    vi.mocked(isSessionOrganizer).mockResolvedValue(true);
    vi.mocked(isPlayerInSessionScope).mockRejectedValue(new Error("scope lookup exploded"));

    await expect(getPlayerPin(SESSION_ID, TARGET_ID)).rejects.toThrow("scope lookup exploded");
  });

  it("organizer rejection is rethrown even when the scope lookup is false", async () => {
    vi.mocked(isSessionOrganizer).mockRejectedValue(new Error("organizer lookup exploded"));
    vi.mocked(isPlayerInSessionScope).mockResolvedValue(false);

    await expect(getPlayerPin(SESSION_ID, TARGET_ID)).rejects.toThrow("organizer lookup exploded");
  });
});
