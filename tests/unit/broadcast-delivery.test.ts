// @vitest-environment node
// ============================================================
// Unit Tests — broadcast timeout wiring
// ============================================================
// BD-1 draft_cap_phase clearing/generating use 1.5s, done keeps 3s
// BD-2 other broadcasts keep the 3s default
// ============================================================

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

import { broadcastDraftCapPhase, broadcastSessionClosed } from "@/lib/broadcast";

const SESSION_ID = "11111111-2222-3333-4444-555555555555";

beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-key";
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: true, status: 202, text: async () => "" }))
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("broadcast timeout wiring", () => {
  it("BD-1: draft_cap_phase uses 1500ms for clearing/generating and 3000ms for done", async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout");
    const meta = {
      opId: "op-1",
      actorId: "org-1",
      actorName: "Org",
      ttlMs: 45_000,
    };

    await broadcastDraftCapPhase(SESSION_ID, "clearing", 3, meta);
    await broadcastDraftCapPhase(SESSION_ID, "generating", 3, meta);
    await broadcastDraftCapPhase(SESSION_ID, "done", 3, meta);

    expect(timeoutSpy.mock.calls.map(([ms]) => ms)).toEqual([1500, 1500, 3000]);
  });

  it("BD-2: non-phase broadcasts keep the 3000ms default", async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout");

    await broadcastSessionClosed(SESSION_ID, true);

    expect(timeoutSpy.mock.calls.map(([ms]) => ms)).toEqual([3000]);
  });
});
