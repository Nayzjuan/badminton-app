// @vitest-environment happy-dom
// ============================================================
// useOrganizerSession — session_notice broadcast forwarding
// ============================================================

import { describe, it, expect, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Session } from "@/types/database";
import type { OrganizerBroadcastHandlers } from "@/lib/realtime";
import type { SessionNoticeBroadcastPayload } from "@/lib/session-notice";

const SESSION_ID = "11111111-2222-3333-4444-555555555555";
const CURRENT_USER_ID = "user-viewing-organizer";
const SESSION: Session = {
  id: SESSION_ID,
  name: "Tuesday Social",
  created_by: CURRENT_USER_ID,
  club_id: "club-chillax",
  organizer_passcode: null,
  co_organizer_invite_token: null,
  scoring: "single",
  is_active: true,
  is_auto_matchmaking_on: false,
  court_time_limit_minutes: null,
  max_auto_drafts_override: null,
  auto_publish: false,
  is_hidden: false,
  created_at: "2026-08-04T00:00:00.000Z",
  ended_at: null,
};

const captured = vi.hoisted(() => ({ handlers: null as OrganizerBroadcastHandlers | null }));

vi.mock("@/lib/realtime", () => ({
  subscribeToOrganizerBroadcast: (
    _client: unknown,
    _sessionId: string,
    handlers: OrganizerBroadcastHandlers
  ) => {
    captured.handlers = handlers;
    return vi.fn();
  },
  subscribeToSessionSettings: () => vi.fn(),
}));

vi.mock("@/app/actions/sessions", () => ({
  getSessionForOrganizer: vi.fn().mockResolvedValue({ success: false }),
}));

vi.mock("sonner", () => ({
  toast: { info: vi.fn(), success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));

import { useOrganizerSession } from "@/hooks/use-organizer-session";

function makeSupabase(): SupabaseClient<Database> {
  const channel = { on: () => channel, subscribe: () => channel };
  const client = { channel: () => channel, removeChannel: () => {} };
  return client as unknown as SupabaseClient<Database>;
}

describe("useOrganizerSession — live notice callbacks", () => {
  it("forwards session notices and reconnect status to the dashboard handlers", () => {
    const onSessionNotice = vi.fn();
    const onRealtimeStatus = vi.fn();
    const supabase = makeSupabase();
    renderHook(() =>
      useOrganizerSession(SESSION_ID, SESSION, supabase, CURRENT_USER_ID, {
        onSessionNotice,
        onRealtimeStatus,
      })
    );

    expect(captured.handlers?.onSessionNotice).toBeTypeOf("function");
    const payload: SessionNoticeBroadcastPayload = { action: "removed", id: "n1" };
    act(() => {
      captured.handlers?.onSessionNotice?.(payload);
    });
    expect(onSessionNotice).toHaveBeenCalledWith(payload);

    act(() => {
      captured.handlers?.onStatus?.("session-events:sess", true);
    });
    expect(onRealtimeStatus).toHaveBeenCalledWith(true);
  });
});
