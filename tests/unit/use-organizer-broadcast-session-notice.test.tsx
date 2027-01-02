// @vitest-environment happy-dom
// ============================================================
// useOrganizerBroadcast — optional session_notice handler via ref
// ============================================================

import { describe, it, expect, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";

type NoticePayload =
  | { action: "removed"; id: string }
  | {
      action: "sent";
      notice: { id: string; body: string; createdAt: string; expiresAt: string };
    };

type CapturedHandlers = {
  onSessionNotice?: (payload: NoticePayload) => void;
};

const captured = vi.hoisted(() => ({ handlers: null as CapturedHandlers | null }));

vi.mock("@/lib/realtime", () => ({
  subscribeToOrganizerBroadcast: (
    _client: unknown,
    _sessionId: string,
    handlers: { onIntervention: () => void; onSessionNotice?: (payload: NoticePayload) => void }
  ) => {
    captured.handlers = handlers;
    return () => {
      captured.handlers = null;
    };
  },
}));

vi.mock("@/hooks/use-session-closed-watcher", () => ({
  useSessionClosedWatcher: () => ({
    handleSessionClosed: vi.fn(),
    handleChannelStatus: vi.fn(),
  }),
}));

vi.mock("@/utils/supabase/client", () => ({
  createBrowserSupabaseClient: () => ({}),
}));

import { useOrganizerBroadcast } from "@/hooks/use-organizer-broadcast";

describe("useOrganizerBroadcast — session notices", () => {
  it("forwards through the latest callback without re-registering the channel", () => {
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = renderHook(
      ({ callback }) => useOrganizerBroadcast("sess-1", "player-1", { onSessionNotice: callback }),
      { initialProps: { callback: first } }
    );

    expect(captured.handlers?.onSessionNotice).toBeTypeOf("function");
    act(() => {
      captured.handlers?.onSessionNotice?.({ action: "removed", id: "n1" });
    });
    expect(first).toHaveBeenCalledWith({ action: "removed", id: "n1" });

    rerender({ callback: second });
    const sent = {
      action: "sent" as const,
      notice: {
        id: "n2",
        body: "Court 2 closing early",
        createdAt: "2027-01-03T12:00:00.000Z",
        expiresAt: "2027-01-03T12:15:00.000Z",
      },
    };
    act(() => {
      captured.handlers?.onSessionNotice?.(sent);
    });
    expect(second).toHaveBeenCalledWith(sent);
    expect(first).toHaveBeenCalledTimes(1);
  });
});
