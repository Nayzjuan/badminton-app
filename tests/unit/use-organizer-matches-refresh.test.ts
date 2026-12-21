// @vitest-environment happy-dom
// ============================================================
// useOrganizerMatches — end/cancel must refetch the queue
// ============================================================
// After a live match settles, the roster returns to waiting. Match
// Control's Join Queue banner keys off that list. endMatch used to
// refresh courts + matches only, so a playing organizer stayed
// invisible (and the false CTA stayed up) until realtime or the 45s
// poll. OJQ-END-UI pins fetchQueue on both success and the lost-race
// failure, and on cancel.
// ============================================================

import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { useRef } from "react";
import type { Court } from "@/types/database";

const mocks = vi.hoisted(() => ({
  fetchActiveMatches: vi.fn().mockResolvedValue(undefined),
  endMatchAction: vi.fn(),
  cancelMatchAction: vi.fn(),
}));

vi.mock("@/hooks/use-enriched-matches", () => ({
  useEnrichedMatches: () => ({
    activeMatches: [],
    setActiveMatches: vi.fn(),
    fetchActiveMatches: mocks.fetchActiveMatches,
  }),
}));

vi.mock("@/lib/realtime", () => ({
  subscribeToMatches: vi.fn(() => vi.fn()),
  subscribeToMatchPlayers: vi.fn(() => vi.fn()),
}));

vi.mock("@/app/actions/match-lifecycle", () => ({
  endMatchAction: (...args: unknown[]) => mocks.endMatchAction(...args),
  cancelMatchAction: (...args: unknown[]) => mocks.cancelMatchAction(...args),
  createManualMatchAction: vi.fn(),
}));

vi.mock("@/app/actions/matchmaking", () => ({
  callNextMatch: vi.fn(),
}));

vi.mock("@/app/actions/match-drafts", () => ({
  clearOnDeckMatch: vi.fn(),
  reorderOnDeckMatches: vi.fn(),
  publishMatchAction: vi.fn(),
  publishAllDraftMatchesAction: vi.fn(),
  refreshHeldReadiness: vi.fn(),
  unlockHeldDraftReadiness: vi.fn(),
}));

vi.mock("@/app/actions/swap-player", () => ({
  swapPlayerInMatch: vi.fn(),
  swapMatchPlayers: vi.fn(),
}));

import { useOrganizerMatches } from "@/hooks/use-organizer-matches";

const SESSION_ID = "sess-refresh";
const supabase = {
  from: () => ({
    select: () => ({
      in: () => Promise.resolve({ data: [], error: null }),
    }),
  }),
} as never;

function renderMatches() {
  const fetchCourts = vi.fn().mockResolvedValue(undefined);
  const fetchQueue = vi.fn().mockResolvedValue(undefined);
  const hook = renderHook(() => {
    const courtsRef = useRef<Court[]>([]);
    return {
      ...useOrganizerMatches(
        SESSION_ID,
        supabase,
        courtsRef,
        vi.fn(),
        fetchCourts,
        fetchQueue
      ),
      fetchCourts,
      fetchQueue,
    };
  });
  return hook;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.fetchActiveMatches.mockResolvedValue(undefined);
});

describe("OJQ-END-UI: live-match mutations refetch the queue", () => {
  it("endMatch success calls fetchQueue", async () => {
    mocks.endMatchAction.mockResolvedValue({ success: true });
    const { result } = renderMatches();

    await act(async () => {
      await result.current.endMatch("match-1", 21, 15);
    });

    expect(result.current.fetchQueue).toHaveBeenCalled();
    expect(result.current.fetchCourts).toHaveBeenCalled();
    expect(mocks.fetchActiveMatches).toHaveBeenCalled();
  });

  it("endMatch lost-race failure still calls fetchQueue", async () => {
    mocks.endMatchAction.mockResolvedValue({
      success: false,
      message: "already scored",
      code: "already_scored",
    });
    const { result } = renderMatches();

    await act(async () => {
      await result.current.endMatch("match-1", 21, 15);
    });

    expect(result.current.fetchQueue).toHaveBeenCalled();
  });

  it("cancelMatch success calls fetchQueue", async () => {
    mocks.cancelMatchAction.mockResolvedValue({ success: true });
    const { result } = renderMatches();

    await act(async () => {
      await result.current.cancelMatch("match-1");
    });

    expect(result.current.fetchQueue).toHaveBeenCalled();
  });
});
