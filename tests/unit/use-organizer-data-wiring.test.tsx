// @vitest-environment happy-dom
// ============================================================
// useOrganizerData — Join Queue membership plumbing
// ============================================================
// The dashboard/QueueControl wiring is pinned in
// organizer-dashboard-join-queue.test.tsx. This file pins the composer that
// feeds it:
//   OJW-1  currentUserId is forwarded to useOrganizerQueue (the own-row read)
//   OJW-2  organizerQueueStatus is exposed on the result
//   OJW-3  useOrganizerMatches receives a fetchQueue that calls the queue fetcher
// ============================================================

import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook } from "@testing-library/react";
import type { Session } from "@/types/database";

vi.mock("@/utils/supabase/client", () => ({
  createBrowserSupabaseClient: vi.fn(() => ({})),
}));

vi.mock("@/hooks/use-visibility-refresh", () => ({
  useVisibilityRefresh: vi.fn(),
}));

vi.mock("@/hooks/use-organizer-session", () => ({
  useOrganizerSession: vi.fn(() => ({
    liveSession: { id: "sess", is_active: true },
    setSession: vi.fn(),
    realtimeConnected: true,
    capSaturation: null,
    dismissCapSaturation: vi.fn(),
    handleChannelStatus: vi.fn(),
    capSignal: { phase: null, opId: null, actorName: null },
  })),
}));

vi.mock("@/hooks/use-organizer-courts", () => ({
  useOrganizerCourts: vi.fn(() => ({
    courts: [],
    courtsRef: { current: [] },
    fetchCourts: vi.fn().mockResolvedValue(undefined),
    loading: false,
    addCourt: vi.fn(),
    updateCourtStatus: vi.fn(),
    removeCourt: vi.fn(),
    updateTimeLimit: vi.fn(),
  })),
}));

const queueFetch = vi.fn().mockResolvedValue(undefined);

vi.mock("@/hooks/use-organizer-queue", () => ({
  useOrganizerQueue: vi.fn(() => ({
    queue: [],
    organizerQueueStatus: "playing",
    profiles: new Map(),
    setProfiles: vi.fn(),
    fetchQueue: queueFetch,
    loading: false,
    removeFromQueue: vi.fn(),
    pausePlayer: vi.fn(),
  })),
}));

vi.mock("@/hooks/use-organizer-matches", () => ({
  useOrganizerMatches: vi.fn(() => ({
    activeMatches: [],
    setActiveMatches: vi.fn(),
    fetchActiveMatches: vi.fn().mockResolvedValue(undefined),
    onDeckMatches: [],
    draftMatches: [],
    publishedOnDeckMatches: [],
    inProgressMatches: [],
    loading: false,
    matchesRevision: 0,
    callNextMatch: vi.fn(),
    createManualMatch: vi.fn(),
    endMatch: vi.fn(),
    cancelMatch: vi.fn(),
    clearOnDeckMatch: vi.fn(),
    reorderOnDeckMatches: vi.fn(),
    publishMatch: vi.fn(),
    publishAllDrafts: vi.fn(),
    swapPlayer: vi.fn(),
    swapMatchPlayers: vi.fn(),
    sourceCompletedAtById: new Map(),
    unlockHold: vi.fn(),
    refreshHeld: vi.fn(),
  })),
}));

import { useOrganizerQueue } from "@/hooks/use-organizer-queue";
import { useOrganizerMatches } from "@/hooks/use-organizer-matches";
import { useOrganizerSession } from "@/hooks/use-organizer-session";
import { useOrganizerData } from "@/hooks/use-organizer-data";

const SESSION_ID = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const ORG = "11111111-1111-4111-8111-111111111111";
const session = { id: SESSION_ID } as unknown as Session;

beforeEach(() => {
  vi.clearAllMocks();
});

describe("useOrganizerData — organizer membership plumbing", () => {
  it("OJW-1/OJW-2: forwards currentUserId to useOrganizerQueue and exposes organizerQueueStatus", () => {
    const { result } = renderHook(() => useOrganizerData(SESSION_ID, session, ORG));

    expect(useOrganizerQueue).toHaveBeenCalledWith(
      SESSION_ID,
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      ORG
    );
    expect(result.current.organizerQueueStatus).toBe("playing");
  });

  it("OJW-3: useOrganizerMatches receives a fetchQueue wrapper bound to the queue fetcher", async () => {
    renderHook(() => useOrganizerData(SESSION_ID, session, ORG));

    const args = vi.mocked(useOrganizerMatches).mock.calls[0];
    // (sessionId, supabase, courtsRef, onProfilesLoaded, fetchCourts, fetchQueue, ...)
    const fetchQueueArg = args[5] as () => Promise<void>;
    expect(typeof fetchQueueArg).toBe("function");
    await fetchQueueArg();
    expect(queueFetch).toHaveBeenCalled();
  });

  it("OJW-4: forwards session notice and reconnect callbacks to useOrganizerSession", () => {
    const onSessionNotice = vi.fn();
    const onRealtimeStatus = vi.fn();
    renderHook(() =>
      useOrganizerData(SESSION_ID, session, ORG, {
        onSessionNotice,
        onRealtimeStatus,
      })
    );

    expect(useOrganizerSession).toHaveBeenCalledWith(
      SESSION_ID,
      session,
      expect.anything(),
      ORG,
      expect.objectContaining({ onSessionNotice, onRealtimeStatus })
    );
  });
});
