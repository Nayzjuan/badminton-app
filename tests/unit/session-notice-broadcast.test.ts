// @vitest-environment node
// ============================================================
// broadcastSessionNotice — existing private channel, session_notice event
// ============================================================

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { broadcastSessionNotice } from "@/lib/broadcast";
import type { SessionNoticeBroadcastPayload } from "@/lib/session-notice";

const SESSION_ID = "11111111-2222-3333-4444-555555555555";
const payload: SessionNoticeBroadcastPayload = {
  action: "sent",
  notice: {
    id: "n1",
    body: "Court 2 closing early",
    createdAt: "2027-01-03T12:00:00.000Z",
    expiresAt: "2027-01-03T12:15:00.000Z",
  },
};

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

describe("broadcastSessionNotice", () => {
  it("emits session_notice on the existing private session-events topic", async () => {
    await broadcastSessionNotice(SESSION_ID, payload);

    const call = vi.mocked(fetch).mock.calls[0];
    expect(call[0]).toBe("https://example.supabase.co/realtime/v1/api/broadcast");
    const body = JSON.parse(String(call[1]?.body)) as {
      messages: Array<Record<string, unknown>>;
    };
    expect(body.messages[0]).toMatchObject({
      topic: `session-events:${SESSION_ID}`,
      event: "session_notice",
      private: true,
      payload,
    });
  });
});
