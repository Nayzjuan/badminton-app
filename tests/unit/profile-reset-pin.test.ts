// ============================================================
// resetPlayerPin — uses the shared generated PIN
// ============================================================
// The old inline crypto formula duplicated src/lib/pin.ts. Assert the action
// calls generatePin and writes exactly the value it returned.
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
vi.mock("@/lib/pin", () => ({ generatePin: vi.fn(() => "4321") }));

import { createServiceClient } from "@/utils/supabase/service";
import {
  getAuthenticatedUser,
  isSessionOrganizer,
  isPlayerInSessionScope,
} from "@/app/actions/_shared";
import { generatePin } from "@/lib/pin";
import { resetPlayerPin } from "@/app/actions/profile";

const CALLER = { id: "caller-1" };
const SESSION_ID = "session-1";
const TARGET_ID = "target-1";
const updateSpy = vi.fn();
let eqCalls: [string, unknown][];

beforeEach(() => {
  vi.clearAllMocks();
  eqCalls = [];
  vi.mocked(getAuthenticatedUser).mockResolvedValue(
    CALLER as unknown as Awaited<ReturnType<typeof getAuthenticatedUser>>
  );
  vi.mocked(isSessionOrganizer).mockResolvedValue(true);
  vi.mocked(isPlayerInSessionScope).mockResolvedValue(true);
  vi.mocked(generatePin).mockReturnValue("4321");

  const b: Record<string, unknown> = {};
  b["eq"] = (col: string, val: unknown) => {
    eqCalls.push([col, val]);
    return b;
  };
  b["then"] = (res: (v: unknown) => unknown) => Promise.resolve({ error: null }).then(res);
  vi.mocked(createServiceClient).mockReturnValue({
    from: vi.fn(() => ({
      update: (patch: unknown) => {
        updateSpy(patch);
        return b;
      },
    })),
  } as never);
});

describe("resetPlayerPin", () => {
  it("writes the value returned by generatePin to the target profile", async () => {
    const result = await resetPlayerPin(SESSION_ID, TARGET_ID);

    expect(result).toEqual({ success: true, message: "PIN reset", pin: "4321" });
    expect(generatePin).toHaveBeenCalledTimes(1);
    expect(updateSpy).toHaveBeenCalledWith({ pin: "4321" });
    expect(eqCalls).toContainEqual(["id", TARGET_ID]);
  });
});
