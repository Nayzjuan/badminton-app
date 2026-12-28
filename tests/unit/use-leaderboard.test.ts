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
import { useLeaderboard, MIN_SESSION_GP, MIN_ALLTIME_GP } from "@/hooks/use-leaderboard";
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
  getAllTimeLeaderboard,
  getMonthlyLeaderboard,
  getLeaderboardMonths,
  getPlayerStats,
  getPlayerMonthlyStats,
} from "@/app/actions/leaderboard";

vi.mock("@/app/actions/leaderboard", () => ({
  getSessionLeaderboard: vi.fn(),
  getAllTimeLeaderboard: vi.fn(),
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
const mockGetAllTimeLeaderboard = getAllTimeLeaderboard as ReturnType<typeof vi.fn>;
const mockGetMonthlyLeaderboard = getMonthlyLeaderboard as ReturnType<typeof vi.fn>;
const mockGetLeaderboardMonths = getLeaderboardMonths as ReturnType<typeof vi.fn>;
const mockGetPlayerStats = getPlayerStats as ReturnType<typeof vi.fn>;
const mockGetPlayerMonthlyStats = getPlayerMonthlyStats as ReturnType<typeof vi.fn>;

function setupDefaultMocks(rows: LeaderboardRow[] = [myRow, otherRow]) {
  mockGetSessionLeaderboard.mockResolvedValue({ success: true, rows });
  mockGetAllTimeLeaderboard.mockResolvedValue({ success: true, rows: [] });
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
    // Start with no session selected (alltime scope by default)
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
  it("LB-new-1: error state set when getAllTimeLeaderboard returns an error (line 180)", async () => {
    // Switch to alltime tab and trigger an error from getAllTimeLeaderboard.
    mockGetAllTimeLeaderboard.mockResolvedValue({
      success: false,
      error: "All-time fetch failed",
    });

    const { result } = renderHook(() =>
      useLeaderboard({
        initialSessionId: null,
        initialSessionName: undefined,
        currentUserId: USER_ID,
      })
    );

    // Switch to all-time tab to trigger the lazy fetch
    await act(async () => {
      result.current.setScopeTab("alltime");
    });

    await waitFor(() => expect(result.current.alltimeLoading).toBe(false));

    expect(result.current.error).toBe("All-time fetch failed");
    expect(result.current.alltimeRows).toHaveLength(0);
  });

  // ── LB-new-2 ──────────────────────────────────────────────
  it("LB-new-2: handleRefresh on alltime scope tab calls fetchAllTime (line 276)", async () => {
    mockGetAllTimeLeaderboard.mockResolvedValue({ success: true, rows: [otherRow] });

    const { result } = renderHook(() =>
      useLeaderboard({
        initialSessionId: null,
        initialSessionName: undefined,
        currentUserId: USER_ID,
      })
    );

    // Switch to all-time tab
    await act(async () => {
      result.current.setScopeTab("alltime");
    });
    await waitFor(() => expect(result.current.alltimeLoading).toBe(false));

    const callCountBefore = mockGetAllTimeLeaderboard.mock.calls.length;

    await act(async () => {
      result.current.handleRefresh();
    });

    await waitFor(() =>
      expect(mockGetAllTimeLeaderboard.mock.calls.length).toBeGreaterThan(callCountBefore)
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
  it("minGP is MIN_SESSION_GP on session tab and MIN_ALLTIME_GP on alltime tab", async () => {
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
      result.current.setScopeTab("alltime");
    });

    expect(result.current.minGP).toBe(MIN_ALLTIME_GP);
    expect(MIN_ALLTIME_GP).toBe(10);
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

    // Switching to all-time shows its lazy-loading state.
    const alltimeDeferred = deferred<{ success: true; rows: LeaderboardRow[] }>();
    mockGetAllTimeLeaderboard.mockReturnValueOnce(alltimeDeferred.promise);
    await act(async () => {
      result.current.setScopeTab("alltime");
    });
    expect(result.current.alltimeLoading).toBe(true);
    alltimeDeferred.resolve({ success: true, rows: [myRow] });
    await flush();
    expect(result.current.alltimeLoading).toBe(false);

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

  // ── LB-BG-6b ──────────────────────────────────────────────
  it("LB-BG-6b: a stale fetchMyStats response is ignored when switching back to an on-board scope", async () => {
    vi.useFakeTimers();
    mockGetSessionLeaderboard.mockResolvedValue({ success: true, rows: [otherRow] });
    mockGetAllTimeLeaderboard.mockResolvedValue({ success: true, rows: [myRow] });

    const stale1 = deferred<{ success: true; row: LeaderboardRow }>();
    const stale2 = deferred<{ success: true; row: LeaderboardRow }>();
    const stale3 = deferred<{ success: true; row: LeaderboardRow }>();
    mockGetPlayerStats
      .mockReturnValueOnce(stale1.promise)
      .mockReturnValueOnce(stale2.promise)
      .mockReturnValueOnce(stale3.promise);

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

    // First visit to all-time: board includes the current user.
    await act(async () => {
      result.current.setScopeTab("alltime");
    });
    await flush();
    expect(result.current.alltimeRows).toEqual([myRow]);
    expect(mockGetPlayerStats).toHaveBeenCalledTimes(2);

    // Back to session, then to all-time again — the cached all-time board
    // contains the user, so fetchMyStats takes the onBoard fast path.
    await act(async () => {
      result.current.setScopeTab("session");
    });
    await flush();
    expect(mockGetPlayerStats).toHaveBeenCalledTimes(3);

    await act(async () => {
      result.current.setScopeTab("alltime");
    });
    await flush();
    expect(result.current.myStats).toEqual(myRow);
    expect(result.current.myStatsLoading).toBe(false);

    // All three in-flight fallback responses arrive late and must be ignored.
    stale1.resolve({
      success: true,
      row: makeRow({ player_id: USER_ID, display_name: "Stale 1", rank: 7 }),
    });
    stale2.resolve({
      success: true,
      row: makeRow({ player_id: USER_ID, display_name: "Stale 2", rank: 8 }),
    });
    stale3.resolve({
      success: true,
      row: makeRow({ player_id: USER_ID, display_name: "Stale 3", rank: 9 }),
    });
    await flush();
    expect(result.current.myStats).toEqual(myRow);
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
});
