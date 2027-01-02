// @vitest-environment happy-dom
// ============================================================
// Unit Tests — useLeaderboard Hook
// ============================================================
// Tests the core data-fetching, derived state, and handler
// logic of useLeaderboard without a real Supabase connection.
//
//   LB-1  initial scopeTab="session" when initialSessionId provided
//   LB-2  session leaderboard fetched on mount, rows set
//   LB-3  myRow is the current user's row from sessionRows
//   LB-4  myRow is null when currentUserId not in rows
//   LB-5  handleSessionPick → activeSessionId and activeSessionName updated
//   LB-6  handleClearSession → activeSessionId reset to null
//   LB-7  handleRefresh re-fetches session leaderboard (call count increases)
//   LB-8  error state set when getSessionLeaderboard returns error
//
// Strategy: mock @/app/actions/leaderboard, @/utils/supabase/client,
// and @/lib/realtime so the hook runs entirely in-memory.
// ============================================================

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, waitFor, act } from "@testing-library/react";
import { useLeaderboard, MIN_SESSION_GP, MIN_MONTH_GP } from "@/hooks/use-leaderboard";
import { getCurrentManilaYear } from "@/lib/month";
import type { LeaderboardRow } from "@/types/leaderboard";
import type { LeaderboardSessionOption } from "@/hooks/use-leaderboard";

// ── Fixtures ──────────────────────────────────────────────────

const SESSION_ID = "sess-abc";
const SESSION_NAME = "Tuesday Night Session";
const USER_ID = "player-me";

function makeRow(overrides: Partial<LeaderboardRow> = {}): LeaderboardRow {
  return {
    player_id: "player-other",
    display_name: "Other Player",
    rank: 2,
    wins: 3,
    losses: 2,
    games_played: 5,
    win_pct: 60.0,
    win_streak: 1,
    points_for: 80,
    points_against: 70,
    point_diff: 10,
    rank_movement: null,
    vip_tag: null,
    vip_theme: null,
    ...overrides,
  };
}

const myRow = makeRow({ player_id: USER_ID, display_name: "Me", rank: 1 });
const otherRow = makeRow({ player_id: "player-other", display_name: "Other", rank: 2 });

// ── Mock: leaderboard server actions ─────────────────────────

import {
  getSessionLeaderboard,
  getYearLeaderboard,
  getLeaderboardYears,
  getMonthlyLeaderboard,
  getLeaderboardMonths,
  getPlayerStats,
  getPlayerMonthlyStats,
} from "@/app/actions/leaderboard";

vi.mock("@/app/actions/leaderboard", () => ({
  getSessionLeaderboard: vi.fn(),
  getYearLeaderboard: vi.fn(),
  getLeaderboardYears: vi.fn(),
  getMonthlyLeaderboard: vi.fn().mockResolvedValue({ success: true, rows: [] }),
  getLeaderboardMonths: vi.fn().mockResolvedValue({ success: true, months: [] }),
  getPlayerStats: vi.fn(),
  getPlayerMonthlyStats: vi.fn().mockResolvedValue({ success: true, row: null }),
}));

// ── Mock: Supabase browser client ─────────────────────────────
// The hook passes the client to subscribeToMatches (mocked below) and to
// useAuthRecoveryRefetch, which registers on auth.onAuthStateChange — so the
// mock needs a minimal auth stub.

const mockSupabase = {
  auth: {
    getSession: vi.fn().mockResolvedValue({ data: { session: { access_token: "test-jwt" } } }),
    onAuthStateChange: vi
      .fn()
      .mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } }),
  },
};

vi.mock("@/utils/supabase/client", () => ({
  createBrowserSupabaseClient: () => mockSupabase,
}));

// ── Mock: realtime subscription ───────────────────────────────

let realtimeCallback: (() => void) | null = null;

vi.mock("@/lib/realtime", () => ({
  subscribeToMatches: (_c: unknown, _s: string, cb: () => void) => {
    realtimeCallback = cb;
    return () => {
      realtimeCallback = null;
    };
  },
}));

// ── Mock: next/navigation ─────────────────────────────────────
// useLeaderboard now calls useVisibilityRefresh (→ useRouter) for the
// foreground re-sync, and useClubSlug (→ usePathname). Same mock shape as
// use-queue.test.ts.

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  usePathname: () => "/leaderboard",
}));

// ── Helpers ───────────────────────────────────────────────────

const mockGetSessionLeaderboard = getSessionLeaderboard as ReturnType<typeof vi.fn>;
const mockGetYearLeaderboard = getYearLeaderboard as ReturnType<typeof vi.fn>;
const mockGetLeaderboardYears = getLeaderboardYears as ReturnType<typeof vi.fn>;
const mockGetMonthlyLeaderboard = getMonthlyLeaderboard as ReturnType<typeof vi.fn>;
const mockGetLeaderboardMonths = getLeaderboardMonths as ReturnType<typeof vi.fn>;
const mockGetPlayerStats = getPlayerStats as ReturnType<typeof vi.fn>;
const mockGetPlayerMonthlyStats = getPlayerMonthlyStats as ReturnType<typeof vi.fn>;

function setupDefaultMocks(rows: LeaderboardRow[] = [myRow, otherRow]) {
  mockGetSessionLeaderboard.mockResolvedValue({ success: true, rows });
  mockGetYearLeaderboard.mockResolvedValue({ success: true, rows: [], emptyReason: null });
  mockGetLeaderboardYears.mockResolvedValue({ success: true, years: [] });
  mockGetMonthlyLeaderboard.mockResolvedValue({ success: true, rows: [] });
  mockGetLeaderboardMonths.mockResolvedValue({ success: true, months: [] });
  mockGetPlayerStats.mockResolvedValue({ success: true, row: null });
  mockGetPlayerMonthlyStats.mockResolvedValue({ success: true, row: null });
}

type DeferredResult<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
};

function deferred<T>(): DeferredResult<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function setVisibilityState(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => state,
  });
}

async function flush() {
  await act(async () => {});
}

// ── Tests ─────────────────────────────────────────────────────

describe("useLeaderboard — Unit Suite", () => {
  beforeEach(() => {
    realtimeCallback = null;
    vi.clearAllMocks();
    setupDefaultMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
    delete (document as unknown as Record<string, unknown>).visibilityState;
    vi.clearAllMocks();
  });

  // ── LB-1 ──────────────────────────────────────────────────
  it("LB-1: scopeTab defaults to 'session' when initialSessionId is provided", () => {
    const { result } = renderHook(() =>
      useLeaderboard({
        initialSessionId: SESSION_ID,
        initialSessionName: SESSION_NAME,
        currentUserId: USER_ID,
      })
    );

    expect(result.current.scopeTab).toBe("session");
    expect(result.current.activeSessionId).toBe(SESSION_ID);
    expect(result.current.activeSessionName).toBe(SESSION_NAME);
  });

  // ── LB-2 ──────────────────────────────────────────────────
  it("LB-2: session leaderboard is fetched on mount and rows are populated", async () => {
    const rows = [myRow, otherRow];
    mockGetSessionLeaderboard.mockResolvedValue({ success: true, rows });

    const { result } = renderHook(() =>
      useLeaderboard({
        initialSessionId: SESSION_ID,
        initialSessionName: SESSION_NAME,
        currentUserId: USER_ID,
      })
    );

    // Initially loading
    expect(result.current.sessionLoading).toBe(true);

    await waitFor(() => expect(result.current.sessionLoading).toBe(false));

    expect(result.current.sessionRows).toHaveLength(2);
    expect(result.current.sessionRows[0].player_id).toBe(USER_ID);
    expect(mockGetSessionLeaderboard).toHaveBeenCalledWith(SESSION_ID);
  });

  // ── LB-3 ──────────────────────────────────────────────────
  it("LB-3: myRow is the current user's row from sessionRows", async () => {
    mockGetSessionLeaderboard.mockResolvedValue({
      success: true,
      rows: [myRow, otherRow],
    });

    const { result } = renderHook(() =>
      useLeaderboard({
        initialSessionId: SESSION_ID,
        initialSessionName: SESSION_NAME,
        currentUserId: USER_ID,
      })
    );

    await waitFor(() => expect(result.current.sessionLoading).toBe(false));

    expect(result.current.myRow).toBeDefined();
    expect(result.current.myRow?.player_id).toBe(USER_ID);
  });

  // ── LB-4 ──────────────────────────────────────────────────
  it("LB-4: myRow is null/undefined when currentUserId is not in rows", async () => {
    // Return only rows that don't include the current user
    mockGetSessionLeaderboard.mockResolvedValue({
      success: true,
      rows: [otherRow],
    });

    const { result } = renderHook(() =>
      useLeaderboard({
        initialSessionId: SESSION_ID,
        initialSessionName: SESSION_NAME,
        currentUserId: USER_ID,
      })
    );

    await waitFor(() => expect(result.current.sessionLoading).toBe(false));

    // Array.find returns undefined when no match — the hook returns that as myRow
    expect(result.current.myRow).toBeFalsy();
  });

  // ── LB-5 ──────────────────────────────────────────────────
  it("LB-5: handleSessionPick sets activeSessionId and activeSessionName", async () => {
    // Start with no session selected (monthly scope by default)
    // The mock will resolve after pick so rows only arrive after the effect fires
    let resolveSession!: (v: unknown) => void;
    mockGetSessionLeaderboard.mockReturnValue(
      new Promise((res) => {
        resolveSession = res;
      })
    );

    const { result } = renderHook(() =>
      useLeaderboard({
        initialSessionId: null,
        initialSessionName: undefined,
        currentUserId: USER_ID,
      })
    );

    expect(result.current.activeSessionId).toBeNull();

    const session: LeaderboardSessionOption = {
      id: "sess-new",
      name: "New Session",
      created_at: "2026-05-01T00:00:00Z",
      is_active: true,
    };

    await act(async () => {
      result.current.handleSessionPick(session);
    });

    // State updates that happen synchronously in the handler are applied by act
    expect(result.current.activeSessionId).toBe("sess-new");
    expect(result.current.activeSessionName).toBe("New Session");
    // Rows were cleared synchronously in handleSessionPick
    expect(result.current.sessionRows).toHaveLength(0);

    // Unblock the pending fetch to avoid unhandled promise warnings
    resolveSession({ success: true, rows: [] });
  });

  // ── LB-6 ──────────────────────────────────────────────────
  it("LB-6: handleClearSession resets activeSessionId to null", async () => {
    const { result } = renderHook(() =>
      useLeaderboard({
        initialSessionId: SESSION_ID,
        initialSessionName: SESSION_NAME,
        currentUserId: USER_ID,
      })
    );

    await waitFor(() => expect(result.current.sessionLoading).toBe(false));
    expect(result.current.activeSessionId).toBe(SESSION_ID);

    await act(async () => {
      result.current.handleClearSession();
    });

    expect(result.current.activeSessionId).toBeNull();
    expect(result.current.activeSessionName).toBeUndefined();
    expect(result.current.sessionRows).toHaveLength(0);
  });

  // ── LB-7 ──────────────────────────────────────────────────
  it("LB-7: handleRefresh re-fetches the session leaderboard (call count increases)", async () => {
    mockGetSessionLeaderboard.mockResolvedValue({ success: true, rows: [myRow] });

    const { result } = renderHook(() =>
      useLeaderboard({
        initialSessionId: SESSION_ID,
        initialSessionName: SESSION_NAME,
        currentUserId: USER_ID,
      })
    );

    await waitFor(() => expect(result.current.sessionLoading).toBe(false));

    const callCountAfterMount = mockGetSessionLeaderboard.mock.calls.length;
    expect(callCountAfterMount).toBeGreaterThanOrEqual(1);

    await act(async () => {
      result.current.handleRefresh();
    });

    await waitFor(() =>
      expect(mockGetSessionLeaderboard.mock.calls.length).toBeGreaterThan(callCountAfterMount)
    );
  });

  // ── LB-8 ──────────────────────────────────────────────────
  it("LB-8: error state is set when getSessionLeaderboard returns an error", async () => {
    mockGetSessionLeaderboard.mockResolvedValue({
      success: false,
      error: "Failed to fetch leaderboard",
    });

    const { result } = renderHook(() =>
      useLeaderboard({
        initialSessionId: SESSION_ID,
        initialSessionName: SESSION_NAME,
        currentUserId: USER_ID,
      })
    );

    await waitFor(() => expect(result.current.sessionLoading).toBe(false));

    expect(result.current.error).toBe("Failed to fetch leaderboard");
    expect(result.current.sessionRows).toHaveLength(0);
  });

  // ── LB-new-1 ──────────────────────────────────────────────
  it("LB-new-1: error state set when getYearLeaderboard returns an error", async () => {
    // Switch to the annual tab and trigger an error from getYearLeaderboard.
    mockGetYearLeaderboard.mockResolvedValue({
      success: false,
      error: "Annual fetch failed",
    });

    const { result } = renderHook(() =>
      useLeaderboard({
        initialSessionId: null,
        initialSessionName: undefined,
        currentUserId: USER_ID,
      })
    );

    // Switch to annual tab to trigger the year-keyed fetch
    await act(async () => {
      result.current.setScopeTab("annual");
    });

    await waitFor(() => expect(result.current.annualLoading).toBe(false));

    expect(result.current.error).toBe("Annual fetch failed");
    expect(result.current.annualRows).toHaveLength(0);
  });

  // ── LB-new-2 ──────────────────────────────────────────────
  it("LB-new-2: handleRefresh on annual scope tab calls fetchAnnual", async () => {
    mockGetYearLeaderboard.mockResolvedValue({
      success: true,
      rows: [otherRow],
      emptyReason: null,
    });

    const { result } = renderHook(() =>
      useLeaderboard({
        initialSessionId: null,
        initialSessionName: undefined,
        currentUserId: USER_ID,
      })
    );

    // Switch to annual tab
    await act(async () => {
      result.current.setScopeTab("annual");
    });
    await waitFor(() => expect(result.current.annualLoading).toBe(false));

    const callCountBefore = mockGetYearLeaderboard.mock.calls.length;

    await act(async () => {
      result.current.handleRefresh();
    });

    await waitFor(() =>
      expect(mockGetYearLeaderboard.mock.calls.length).toBeGreaterThan(callCountBefore)
    );
  });

  // ── LB-new-3 ──────────────────────────────────────────────
  it("LB-new-3: realtime subscription cleanup fires on unmount (lines 218-219)", async () => {
    // subscribeToMatches returns an unsubscribe fn; realtimeCallback is captured.
    // When the hook unmounts, the cleanup function in the useEffect should call
    // unsubscribe (setting realtimeCallback = null) and clear any pending debounce.

    const { result, unmount } = renderHook(() =>
      useLeaderboard({
        initialSessionId: SESSION_ID,
        initialSessionName: SESSION_NAME,
        currentUserId: USER_ID,
      })
    );

    await waitFor(() => expect(result.current.sessionLoading).toBe(false));

    // Subscription is active
    expect(realtimeCallback).not.toBeNull();

    // Unmount → cleanup runs → unsubscribe called → realtimeCallback = null
    unmount();

    expect(realtimeCallback).toBeNull();
  });

  // ── LB-bonus: minGP constants ──────────────────────────────
  it("minGP is MIN_SESSION_GP on session, MIN_MONTH_GP on monthly, and no threshold on annual", async () => {
    const { result } = renderHook(() =>
      useLeaderboard({
        initialSessionId: SESSION_ID,
        initialSessionName: SESSION_NAME,
        currentUserId: USER_ID,
      })
    );

    expect(result.current.minGP).toBe(MIN_SESSION_GP);
    expect(MIN_SESSION_GP).toBe(1);

    await act(async () => {
      result.current.setScopeTab("monthly");
    });

    expect(result.current.minGP).toBe(MIN_MONTH_GP);
    expect(MIN_MONTH_GP).toBe(8);

    await act(async () => {
      result.current.setScopeTab("annual");
    });

    expect(result.current.minGP).toBeNull();
  });

  // ── LB-BG-1 ───────────────────────────────────────────────
  it("LB-BG-1: initial/switch loads still show the loading skeleton (foreground)", async () => {
    vi.useFakeTimers();
    const sessionDeferred = deferred<{ success: true; rows: LeaderboardRow[] }>();
    mockGetSessionLeaderboard.mockReturnValueOnce(sessionDeferred.promise);

    const { result, unmount } = renderHook(() =>
      useLeaderboard({
        initialSessionId: SESSION_ID,
        initialSessionName: SESSION_NAME,
        currentUserId: USER_ID,
      })
    );

    // Initial session load is foreground: loading is shown while in flight.
    expect(result.current.sessionLoading).toBe(true);
    sessionDeferred.resolve({ success: true, rows: [myRow, otherRow] });
    await flush();
    expect(result.current.sessionLoading).toBe(false);

    // Switching to monthly shows the monthly loading state.
    const monthlyDeferred = deferred<{ success: true; rows: LeaderboardRow[] }>();
    mockGetMonthlyLeaderboard.mockReturnValueOnce(monthlyDeferred.promise);
    await act(async () => {
      result.current.setScopeTab("monthly");
    });
    expect(result.current.monthlyLoading).toBe(true);
    monthlyDeferred.resolve({ success: true, rows: [myRow] });
    await flush();
    expect(result.current.monthlyLoading).toBe(false);

    // Switching to annual shows its year-keyed loading state.
    const annualDeferred = deferred<{
      success: true;
      rows: LeaderboardRow[];
      emptyReason: null;
    }>();
    mockGetYearLeaderboard.mockReturnValueOnce(annualDeferred.promise);
    await act(async () => {
      result.current.setScopeTab("annual");
    });
    expect(result.current.annualLoading).toBe(true);
    annualDeferred.resolve({ success: true, rows: [myRow], emptyReason: null });
    await flush();
    expect(result.current.annualLoading).toBe(false);

    unmount();
  });

  // ── LB-BG-2 ───────────────────────────────────────────────
  it("LB-BG-2: a background refetch superseding an in-flight foreground load resolves loading false", async () => {
    vi.useFakeTimers();
    const foreground = deferred<{ success: true; rows: LeaderboardRow[] }>();
    const background = deferred<{ success: true; rows: LeaderboardRow[] }>();
    mockGetSessionLeaderboard
      .mockReturnValueOnce(foreground.promise)
      .mockReturnValueOnce(background.promise);

    const { result, unmount } = renderHook(() =>
      useLeaderboard({
        initialSessionId: SESSION_ID,
        initialSessionName: SESSION_NAME,
        currentUserId: USER_ID,
      })
    );
    expect(result.current.sessionLoading).toBe(true);
    expect(realtimeCallback).not.toBeNull();

    // Realtime event → debounced background refetch starts while the
    // foreground load is still in flight.
    act(() => {
      realtimeCallback?.();
    });
    await act(async () => {
      vi.advanceTimersByTime(500);
    });
    expect(mockGetSessionLeaderboard).toHaveBeenCalledTimes(2);

    // The background fetch wins; its terminal setSessionLoading(false) stays
    // unconditional even though it skipped setSessionLoading(true).
    background.resolve({ success: true, rows: [otherRow] });
    await flush();
    expect(result.current.sessionLoading).toBe(false);
    expect(result.current.sessionRows).toEqual([otherRow]);

    // The superseded foreground response arrives late and must be discarded.
    foreground.resolve({ success: true, rows: [myRow] });
    await flush();
    expect(result.current.sessionRows).toEqual([otherRow]);
    expect(result.current.sessionLoading).toBe(false);

    unmount();
  });

  // ── LB-BG-3a ──────────────────────────────────────────────
  it("LB-BG-3a: realtime refetch does not flip sessionLoading", async () => {
    vi.useFakeTimers();
    const initial = deferred<{ success: true; rows: LeaderboardRow[] }>();
    const refetch = deferred<{ success: true; rows: LeaderboardRow[] }>();
    mockGetSessionLeaderboard
      .mockReturnValueOnce(initial.promise)
      .mockReturnValueOnce(refetch.promise);

    const { result, unmount } = renderHook(() =>
      useLeaderboard({
        initialSessionId: SESSION_ID,
        initialSessionName: SESSION_NAME,
        currentUserId: USER_ID,
      })
    );
    initial.resolve({ success: true, rows: [myRow] });
    await flush();
    expect(result.current.sessionLoading).toBe(false);

    act(() => {
      realtimeCallback?.();
    });
    await act(async () => {
      vi.advanceTimersByTime(500);
    });
    expect(mockGetSessionLeaderboard).toHaveBeenCalledTimes(2);
    expect(result.current.sessionLoading).toBe(false);

    refetch.resolve({ success: true, rows: [myRow, otherRow] });
    await flush();
    expect(result.current.sessionLoading).toBe(false);
    expect(result.current.sessionRows).toHaveLength(2);

    unmount();
  });

  // ── LB-BG-3b ──────────────────────────────────────────────
  it("LB-BG-3b: realtime refetch does not flip monthlyLoading", async () => {
    vi.useFakeTimers();
    mockGetSessionLeaderboard.mockResolvedValue({ success: true, rows: [myRow] });
    mockGetMonthlyLeaderboard.mockResolvedValue({ success: true, rows: [myRow] });

    const { result, unmount } = renderHook(() =>
      useLeaderboard({
        initialSessionId: SESSION_ID,
        initialSessionName: SESSION_NAME,
        currentUserId: USER_ID,
      })
    );
    await flush();
    await act(async () => {
      result.current.setScopeTab("monthly");
    });
    await flush();
    expect(result.current.monthlyLoading).toBe(false);

    const refetch = deferred<{ success: true; rows: LeaderboardRow[] }>();
    mockGetMonthlyLeaderboard.mockReturnValueOnce(refetch.promise);
    act(() => {
      realtimeCallback?.();
    });
    await act(async () => {
      vi.advanceTimersByTime(500);
    });
    expect(mockGetMonthlyLeaderboard).toHaveBeenCalledTimes(2);
    expect(result.current.monthlyLoading).toBe(false);

    refetch.resolve({ success: true, rows: [myRow, otherRow] });
    await flush();
    expect(result.current.monthlyLoading).toBe(false);
    expect(result.current.monthlyRows).toHaveLength(2);

    unmount();
  });

  // ── LB-BG-4 ───────────────────────────────────────────────
  it("LB-BG-4: the 15s poll is skipped while hidden and refetches once visible", async () => {
    vi.useFakeTimers();
    mockGetSessionLeaderboard.mockResolvedValue({ success: true, rows: [myRow] });

    const { result, unmount } = renderHook(() =>
      useLeaderboard({
        initialSessionId: SESSION_ID,
        initialSessionName: SESSION_NAME,
        currentUserId: USER_ID,
      })
    );
    await flush();
    expect(result.current.sessionLoading).toBe(false);
    const callsAfterMount = mockGetSessionLeaderboard.mock.calls.length;

    // Hidden tab: a 15 s poll tick must not trigger a refetch.
    setVisibilityState("hidden");
    await act(async () => {
      vi.advanceTimersByTime(15_000);
    });
    await act(async () => {
      vi.advanceTimersByTime(500);
    });
    expect(mockGetSessionLeaderboard.mock.calls.length).toBe(callsAfterMount);

    // Visible tab: the next poll tick refetches after the 500ms debounce.
    setVisibilityState("visible");
    await act(async () => {
      vi.advanceTimersByTime(15_000);
    });
    await act(async () => {
      vi.advanceTimersByTime(500);
    });
    expect(mockGetSessionLeaderboard.mock.calls.length).toBe(callsAfterMount + 1);
    expect(result.current.sessionLoading).toBe(false);

    unmount();
  });

  // ── LB-BG-5 ───────────────────────────────────────────────
  it("LB-BG-5: below-threshold myStatsLoading stays false during a background refetch", async () => {
    vi.useFakeTimers();
    mockGetSessionLeaderboard.mockResolvedValue({ success: true, rows: [otherRow] });
    const initialStats = deferred<{ success: true; row: LeaderboardRow | null }>();
    mockGetPlayerStats.mockReturnValueOnce(initialStats.promise);

    const { result, unmount } = renderHook(() =>
      useLeaderboard({
        initialSessionId: SESSION_ID,
        initialSessionName: SESSION_NAME,
        currentUserId: USER_ID,
      })
    );
    await flush();
    expect(result.current.sessionLoading).toBe(false);
    // Foreground hero-stats load in flight still shows loading.
    expect(result.current.myStatsLoading).toBe(true);
    initialStats.resolve({ success: true, row: null });
    await flush();
    expect(result.current.myStatsLoading).toBe(false);

    // Background refetch: user still absent from the board; the fallback RPC
    // is awaited while myStatsLoading must remain false.
    const backgroundStats = deferred<{ success: true; row: LeaderboardRow | null }>();
    mockGetPlayerStats.mockReturnValueOnce(backgroundStats.promise);
    act(() => {
      realtimeCallback?.();
    });
    await act(async () => {
      vi.advanceTimersByTime(500);
    });
    expect(mockGetPlayerStats).toHaveBeenCalledTimes(2);
    expect(result.current.myStatsLoading).toBe(false);

    backgroundStats.resolve({ success: true, row: otherRow });
    await flush();
    expect(result.current.myStatsLoading).toBe(false);
    expect(result.current.myStats).toEqual(otherRow);

    unmount();
  });

  // ── LB-BG-6a ──────────────────────────────────────────────
  it("LB-BG-6a: a stale fetchMyStats response after a scope switch is ignored", async () => {
    vi.useFakeTimers();
    mockGetSessionLeaderboard.mockResolvedValue({ success: true, rows: [otherRow] });
    const staleSessionStats = deferred<{ success: true; row: LeaderboardRow }>();
    mockGetPlayerStats.mockReturnValueOnce(staleSessionStats.promise);

    const { result, unmount } = renderHook(() =>
      useLeaderboard({
        initialSessionId: SESSION_ID,
        initialSessionName: SESSION_NAME,
        currentUserId: USER_ID,
      })
    );
    await flush();
    expect(result.current.sessionLoading).toBe(false);
    expect(result.current.myStatsLoading).toBe(true);

    // Switch to monthly: its fetchMyStats resolves with a fresh row.
    const monthlyRow = makeRow({ player_id: USER_ID, display_name: "Me Monthly", rank: 1 });
    mockGetMonthlyLeaderboard.mockResolvedValue({ success: true, rows: [otherRow] });
    mockGetPlayerMonthlyStats.mockResolvedValue({ success: true, row: monthlyRow });
    await act(async () => {
      result.current.setScopeTab("monthly");
    });
    await flush();
    expect(result.current.myStats).toEqual(monthlyRow);
    expect(result.current.myStatsLoading).toBe(false);

    // The stale session-scope response arrives late and must not overwrite.
    staleSessionStats.resolve({
      success: true,
      row: makeRow({ player_id: USER_ID, display_name: "Stale", rank: 9 }),
    });
    await flush();
    expect(result.current.myStats).toEqual(monthlyRow);

    unmount();
  });

  // ── LB-ANNUAL-1 ────────────────────────────────────────────
  it("LB-ANNUAL-1: annual never uses getPlayerStats and drops a stale session hero lookup", async () => {
    vi.useFakeTimers();
    mockGetSessionLeaderboard.mockResolvedValue({ success: true, rows: [otherRow] });
    mockGetYearLeaderboard.mockResolvedValue({
      success: true,
      rows: [{ ...myRow, score: 3, score_mode: "wins", raw_win_pct: 60 }],
      emptyReason: null,
    });

    const staleStats = deferred<{ success: true; row: LeaderboardRow }>();
    mockGetPlayerStats.mockReturnValueOnce(staleStats.promise);

    const { result, unmount } = renderHook(() =>
      useLeaderboard({
        initialSessionId: SESSION_ID,
        initialSessionName: SESSION_NAME,
        currentUserId: USER_ID,
      })
    );
    await flush();
    expect(result.current.sessionLoading).toBe(false);
    expect(result.current.myStatsLoading).toBe(true);

    // Visit annual: the board includes the current user with score metadata,
    // but the hook must not call the session-only getPlayerStats fallback.
    await act(async () => {
      result.current.setScopeTab("annual");
    });
    await flush();
    expect(result.current.annualRows[0]).toMatchObject({
      player_id: USER_ID,
      score: 3,
      score_mode: "wins",
    });
    expect(mockGetPlayerStats).toHaveBeenCalledTimes(1);
    expect(result.current.myStats).toBeNull();
    expect(result.current.myStatsLoading).toBe(false);

    // The late session lookup cannot repopulate the annual hero card.
    staleStats.resolve({
      success: true,
      row: makeRow({ player_id: USER_ID, display_name: "Stale", rank: 9 }),
    });
    await flush();
    expect(result.current.myStats).toBeNull();
    expect(result.current.myStatsLoading).toBe(false);

    unmount();
  });

  // ── LB-BG-7 ───────────────────────────────────────────────
  it("LB-BG-7: visibility refresh silently refetches the active board and hero stats", async () => {
    vi.useFakeTimers();
    mockGetSessionLeaderboard.mockResolvedValue({ success: true, rows: [otherRow] });

    const { result, unmount } = renderHook(() =>
      useLeaderboard({
        initialSessionId: SESSION_ID,
        initialSessionName: SESSION_NAME,
        currentUserId: USER_ID,
      })
    );
    await flush();
    expect(result.current.sessionLoading).toBe(false);
    expect(result.current.myStatsLoading).toBe(false);
    const sessionCalls = mockGetSessionLeaderboard.mock.calls.length;
    const statsCalls = mockGetPlayerStats.mock.calls.length;

    const boardRefetch = deferred<{ success: true; rows: LeaderboardRow[] }>();
    const statsRefetch = deferred<{ success: true; row: LeaderboardRow | null }>();
    mockGetSessionLeaderboard.mockReturnValueOnce(boardRefetch.promise);
    mockGetPlayerStats.mockReturnValueOnce(statsRefetch.promise);

    setVisibilityState("visible");
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(mockGetSessionLeaderboard).toHaveBeenCalledTimes(sessionCalls + 1);
    expect(mockGetPlayerStats).toHaveBeenCalledTimes(statsCalls + 1);
    // Background: loading flags stay false while both fetches are in flight.
    expect(result.current.sessionLoading).toBe(false);
    expect(result.current.myStatsLoading).toBe(false);

    boardRefetch.resolve({ success: true, rows: [otherRow] });
    statsRefetch.resolve({ success: true, row: null });
    await flush();
    expect(result.current.sessionLoading).toBe(false);
    expect(result.current.myStatsLoading).toBe(false);

    unmount();
  });

  // ── LB-BG-8 ───────────────────────────────────────────────
  it("LB-BG-8: auth recovery silently refetches the active board and hero stats", async () => {
    vi.useFakeTimers();
    mockGetSessionLeaderboard.mockResolvedValue({ success: true, rows: [otherRow] });

    const { result, unmount } = renderHook(() =>
      useLeaderboard({
        initialSessionId: SESSION_ID,
        initialSessionName: SESSION_NAME,
        currentUserId: USER_ID,
      })
    );
    await flush();
    expect(result.current.sessionLoading).toBe(false);
    expect(result.current.myStatsLoading).toBe(false);
    const sessionCalls = mockGetSessionLeaderboard.mock.calls.length;
    const statsCalls = mockGetPlayerStats.mock.calls.length;

    const authCallback = mockSupabase.auth.onAuthStateChange.mock.calls[0][0] as (
      event: string
    ) => void;
    const boardRefetch = deferred<{ success: true; rows: LeaderboardRow[] }>();
    const statsRefetch = deferred<{ success: true; row: LeaderboardRow | null }>();
    mockGetSessionLeaderboard.mockReturnValueOnce(boardRefetch.promise);
    mockGetPlayerStats.mockReturnValueOnce(statsRefetch.promise);

    await act(async () => {
      authCallback("TOKEN_REFRESHED");
    });
    expect(mockGetSessionLeaderboard).toHaveBeenCalledTimes(sessionCalls + 1);
    expect(mockGetPlayerStats).toHaveBeenCalledTimes(statsCalls + 1);
    expect(result.current.sessionLoading).toBe(false);
    expect(result.current.myStatsLoading).toBe(false);

    boardRefetch.resolve({ success: true, rows: [otherRow] });
    statsRefetch.resolve({ success: true, row: null });
    await flush();
    expect(result.current.sessionLoading).toBe(false);
    expect(result.current.myStatsLoading).toBe(false);

    unmount();
  });

  // ── LB-BG-9 ───────────────────────────────────────────────
  it("LB-BG-9: clearing the session while stats load settles myStatsLoading and drops the stale row", async () => {
    vi.useFakeTimers();
    mockGetSessionLeaderboard.mockResolvedValue({ success: true, rows: [otherRow] });
    const staleStats = deferred<{ success: true; row: LeaderboardRow }>();
    mockGetPlayerStats.mockReturnValueOnce(staleStats.promise);

    const { result, unmount } = renderHook(() =>
      useLeaderboard({
        initialSessionId: SESSION_ID,
        initialSessionName: SESSION_NAME,
        currentUserId: USER_ID,
      })
    );
    await flush();
    expect(result.current.sessionLoading).toBe(false);
    expect(result.current.myStatsLoading).toBe(true);

    await act(async () => {
      result.current.handleClearSession();
    });
    await flush();
    expect(result.current.activeSessionId).toBeNull();
    expect(result.current.myStatsLoading).toBe(false);

    // A visibility-triggered background hero fetch while no session is
    // selected must not re-latch the loading flag.
    setVisibilityState("visible");
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await flush();
    expect(result.current.myStatsLoading).toBe(false);

    staleStats.resolve({ success: true, row: myRow });
    await flush();
    expect(result.current.myStatsLoading).toBe(false);
    expect(result.current.myStats).toBeNull();

    unmount();
  });

  it("LB-ANNUAL-2: fetches the selected year, exposes the year list, and can pin a past year", async () => {
    const currentYear = getCurrentManilaYear();
    const pastYear = currentYear - 1;
    const annualRow = { ...otherRow, score: 2, score_mode: "wins", raw_win_pct: 66.7 };
    mockGetLeaderboardYears.mockResolvedValue({ success: true, years: [currentYear, pastYear] });
    mockGetYearLeaderboard.mockImplementation(async (year: number) =>
      year === pastYear
        ? { success: true, rows: [annualRow], emptyReason: null }
        : { success: true, rows: [], emptyReason: "no_data" }
    );

    const { result, unmount } = renderHook(() =>
      useLeaderboard({
        initialSessionId: null,
        initialSessionName: undefined,
        currentUserId: USER_ID,
      })
    );

    const initialYear = result.current.annualYear;
    await act(async () => {
      result.current.setScopeTab("annual");
    });
    await waitFor(() => expect(result.current.annualLoading).toBe(false));

    expect(mockGetYearLeaderboard).toHaveBeenLastCalledWith(initialYear, null);
    expect(result.current.availableYears).toEqual([currentYear, pastYear]);

    await act(async () => {
      result.current.handleYearPick(pastYear);
    });
    await waitFor(() => expect(result.current.annualLoading).toBe(false));

    expect(result.current.annualYear).toBe(pastYear);
    expect(result.current.followsCurrentYear).toBe(false);
    expect(result.current.annualRows).toEqual([annualRow]);
    expect(mockGetYearLeaderboard).toHaveBeenLastCalledWith(pastYear, null);

    await act(async () => {
      result.current.handleYearPick(1999);
    });
    expect(result.current.annualYear).toBe(pastYear);

    unmount();
  });

  it("LB-ANNUAL-3: rolls from 2026 to 2027 across the Manila New Year and clears old rows", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-31T15:59:59Z")); // 23:59:59 in Manila

    const row2026 = {
      ...myRow,
      player_id: "player-2026",
      score: 10,
      score_mode: "wins",
      raw_win_pct: 66.7,
    };
    const row2027 = {
      ...myRow,
      player_id: "player-2027",
      score: 1,
      score_mode: "wins",
      raw_win_pct: 100,
    };
    mockGetLeaderboardYears.mockImplementation(async () => ({
      success: true,
      years: [getCurrentManilaYear(), 2026],
    }));
    mockGetYearLeaderboard.mockImplementation(async (year: number) =>
      year === 2027
        ? { success: true, rows: [row2027], emptyReason: null }
        : { success: true, rows: [row2026], emptyReason: null }
    );

    const { result, unmount } = renderHook(() =>
      useLeaderboard({
        initialSessionId: null,
        initialSessionName: undefined,
        currentUserId: USER_ID,
      })
    );
    await act(async () => {
      result.current.setScopeTab("annual");
    });
    await flush();
    expect(result.current.annualYear).toBe(2026);
    expect(result.current.annualRows[0]?.player_id).toBe("player-2026");

    vi.setSystemTime(new Date("2026-12-31T16:00:00Z")); // 2027-01-01 00:00 Manila
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    await flush();

    expect(result.current.annualYear).toBe(2027);
    expect(result.current.annualRows[0]?.player_id).toBe("player-2027");
    expect(mockGetYearLeaderboard).toHaveBeenCalledWith(2027, null);

    unmount();
  });

  it("LB-ANNUAL-4: does not move a pinned past-year selection at the New Year", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-31T15:59:59Z"));
    mockGetLeaderboardYears.mockResolvedValue({ success: true, years: [2026, 2025] });
    mockGetYearLeaderboard.mockResolvedValue({ success: true, rows: [], emptyReason: "no_data" });

    const { result, unmount } = renderHook(() =>
      useLeaderboard({
        initialSessionId: null,
        initialSessionName: undefined,
        currentUserId: USER_ID,
      })
    );
    await act(async () => {
      result.current.setScopeTab("annual");
    });
    await flush();
    await act(async () => {
      result.current.handleYearPick(2025);
    });
    await flush();
    expect(result.current.annualYear).toBe(2025);
    expect(result.current.followsCurrentYear).toBe(false);

    vi.setSystemTime(new Date("2026-12-31T16:00:00Z"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    await flush();

    expect(result.current.annualYear).toBe(2025);
    expect(mockGetYearLeaderboard).not.toHaveBeenCalledWith(2027, null);

    unmount();
  });

  it("LB-ANNUAL-5: annual manual and visibility refreshes refresh the year list", async () => {
    const currentYear = getCurrentManilaYear();
    const pastYear = currentYear - 1;
    const olderYear = currentYear - 2;
    mockGetLeaderboardYears
      .mockResolvedValueOnce({ success: true, years: [currentYear] })
      .mockResolvedValueOnce({ success: true, years: [currentYear, pastYear] })
      .mockResolvedValueOnce({ success: true, years: [currentYear, pastYear, olderYear] });
    mockGetYearLeaderboard.mockResolvedValue({
      success: true,
      rows: [],
      emptyReason: "no_data",
    });

    const { result, unmount } = renderHook(() =>
      useLeaderboard({
        initialSessionId: null,
        initialSessionName: undefined,
        currentUserId: USER_ID,
      })
    );
    await act(async () => {
      result.current.setScopeTab("annual");
    });
    await waitFor(() => expect(result.current.availableYears).toEqual([currentYear]));

    await act(async () => {
      result.current.handleRefresh();
    });
    await waitFor(() => expect(result.current.availableYears).toEqual([currentYear, pastYear]));

    setVisibilityState("visible");
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await waitFor(() =>
      expect(result.current.availableYears).toEqual([currentYear, pastYear, olderYear])
    );

    unmount();
  });

  it("LB-ANNUAL-6: retries an annual board that failed during the New Year rollover", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-31T15:59:59Z"));

    const row2026 = {
      ...myRow,
      player_id: "player-2026",
      score: 10,
      score_mode: "wins",
      raw_win_pct: 66.7,
    };
    const row2027 = {
      ...myRow,
      player_id: "player-2027",
      score: 1,
      score_mode: "wins",
      raw_win_pct: 100,
    };
    let calls2027 = 0;
    mockGetYearLeaderboard.mockImplementation(async (year: number) => {
      if (year === 2026) return { success: true, rows: [row2026], emptyReason: null };
      if (year === 2027) {
        calls2027 += 1;
        return calls2027 === 1
          ? { success: false, error: "Invalid leaderboard year." }
          : { success: true, rows: [row2027], emptyReason: null };
      }
      return { success: true, rows: [], emptyReason: "no_data" };
    });
    mockGetLeaderboardYears.mockResolvedValue({ success: true, years: [2026] });

    const { result, unmount } = renderHook(() =>
      useLeaderboard({
        initialSessionId: null,
        initialSessionName: undefined,
        currentUserId: USER_ID,
      })
    );
    await act(async () => {
      result.current.setScopeTab("annual");
    });
    await flush();
    expect(result.current.annualYear).toBe(2026);

    vi.setSystemTime(new Date("2026-12-31T16:00:00Z"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    await flush();
    expect(result.current.annualYear).toBe(2027);
    expect(result.current.annualRows).toHaveLength(0);
    expect(result.current.error).toBe("Invalid leaderboard year.");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    await flush();
    expect(calls2027).toBe(2);
    expect(result.current.error).toBeNull();
    expect(result.current.annualRows[0]?.player_id).toBe("player-2027");

    unmount();
  });

  it("LB-ANNUAL-7: retries when the rollover fetch rejects instead of returning an error", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-31T15:59:59Z"));

    const row2026 = {
      ...myRow,
      player_id: "player-2026",
      score: 10,
      score_mode: "wins",
      raw_win_pct: 66.7,
    };
    const row2027 = {
      ...myRow,
      player_id: "player-2027",
      score: 1,
      score_mode: "wins",
      raw_win_pct: 100,
    };
    let calls2027 = 0;
    mockGetYearLeaderboard.mockImplementation(async (year: number) => {
      if (year === 2026) return { success: true, rows: [row2026], emptyReason: null };
      if (year === 2027) {
        calls2027 += 1;
        if (calls2027 === 1) throw new Error("network");
        return { success: true, rows: [row2027], emptyReason: null };
      }
      return { success: true, rows: [], emptyReason: "no_data" };
    });
    mockGetLeaderboardYears.mockResolvedValue({ success: true, years: [2026] });

    const { result, unmount } = renderHook(() =>
      useLeaderboard({
        initialSessionId: null,
        initialSessionName: undefined,
        currentUserId: USER_ID,
      })
    );
    await act(async () => {
      result.current.setScopeTab("annual");
    });
    await flush();
    expect(result.current.annualYear).toBe(2026);

    vi.setSystemTime(new Date("2026-12-31T16:00:00Z"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    await flush();
    expect(result.current.annualYear).toBe(2027);
    expect(result.current.error).toBe("network");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    await flush();
    expect(calls2027).toBe(2);
    expect(result.current.error).toBeNull();
    expect(result.current.annualRows[0]?.player_id).toBe("player-2027");

    unmount();
  });
});

describe("useLeaderboard — lens", () => {
  beforeEach(() => {
    realtimeCallback = null;
    vi.clearAllMocks();
    setupDefaultMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
    delete (document as unknown as Record<string, unknown>).visibilityState;
    vi.clearAllMocks();
  });

  it("defaults to standings and exposes Momentum only on the session scope", async () => {
    const { result } = renderHook(() =>
      useLeaderboard({
        initialSessionId: SESSION_ID,
        initialSessionName: SESSION_NAME,
        currentUserId: USER_ID,
      })
    );
    await waitFor(() => expect(result.current.sessionLoading).toBe(false));

    expect(result.current.lens).toBe("standings");
    expect(result.current.lenses).toEqual(["standings", "momentum"]);
    expect(result.current.activeRows).toEqual(result.current.sessionRows);
  });

  it("derives Momentum from the loaded session rows without another request", async () => {
    const standings = [
      makeRow({ player_id: "low", display_name: "Low", win_streak: 1, wins: 99, rank: 1 }),
      makeRow({ player_id: "c", display_name: "Charlie", win_streak: 4, wins: 2, rank: 2 }),
      makeRow({ player_id: "a", display_name: "Alice", win_streak: 4, wins: 5, rank: 3 }),
      makeRow({ player_id: "b", display_name: "Zed", win_streak: 4, wins: 5, rank: 4 }),
      makeRow({ player_id: "d", display_name: "Dana", win_streak: 2, wins: 9, rank: 5 }),
    ];
    mockGetSessionLeaderboard.mockResolvedValue({ success: true, rows: standings });
    const { result } = renderHook(() =>
      useLeaderboard({
        initialSessionId: SESSION_ID,
        initialSessionName: SESSION_NAME,
        currentUserId: USER_ID,
      })
    );
    await waitFor(() => expect(result.current.sessionRows).toHaveLength(5));
    const callsBefore = mockGetSessionLeaderboard.mock.calls.length;

    act(() => result.current.setLens("momentum"));

    expect(mockGetSessionLeaderboard.mock.calls.length).toBe(callsBefore);
    expect(result.current.lens).toBe("momentum");
    expect(result.current.sessionRows.map((r) => r.player_id)).toEqual(["low", "c", "a", "b", "d"]);
    expect(result.current.activeRows.map((r) => r.player_id)).toEqual(["a", "b", "c", "d"]);
  });

  it("resets to standings on a scope change and ignores unsupported lenses", async () => {
    const { result } = renderHook(() =>
      useLeaderboard({
        initialSessionId: SESSION_ID,
        initialSessionName: SESSION_NAME,
        currentUserId: USER_ID,
      })
    );
    await waitFor(() => expect(result.current.sessionLoading).toBe(false));
    act(() => result.current.setLens("momentum"));
    expect(result.current.lens).toBe("momentum");

    act(() => result.current.setScopeTab("monthly"));
    await waitFor(() => expect(result.current.scopeTab).toBe("monthly"));
    expect(result.current.lens).toBe("standings");
    expect(result.current.lenses).toEqual(["standings"]);

    act(() => result.current.setLens("momentum"));
    expect(result.current.lens).toBe("standings");
  });

  it("keeps the player's standings row for the hero while Momentum is active", async () => {
    const me = makeRow({ player_id: USER_ID, display_name: "Me", rank: 2, win_streak: 1 });
    const other = makeRow({ player_id: "other", display_name: "Other", rank: 1, win_streak: 3 });
    mockGetSessionLeaderboard.mockResolvedValue({ success: true, rows: [other, me] });
    mockGetPlayerStats.mockResolvedValue({
      success: true,
      row: { ...me, rank: 0, win_streak: 0 },
    });

    const { result } = renderHook(() =>
      useLeaderboard({
        initialSessionId: SESSION_ID,
        initialSessionName: SESSION_NAME,
        currentUserId: USER_ID,
      })
    );
    await waitFor(() => expect(result.current.sessionRows).toHaveLength(2));

    act(() => result.current.setLens("momentum"));

    expect(result.current.activeRows.map((r) => r.player_id)).toEqual(["other"]);
    expect(result.current.myRow?.rank).toBe(2);
    expect(result.current.myRow?.win_streak).toBe(1);
  });
});
