// @vitest-environment happy-dom
// ============================================================
// Unit Tests — useQueue Hook
// ============================================================
// Tests queue fetching, position computation, and action wiring
// without a real Supabase connection or server.
//
//   Q-1   starts in loading=true state
//   Q-2   empty queue after fetch → queue=[], myEntry=null, loading=false
//   Q-3   player in queue → myEntry populated
//   Q-4   myPosition = 1-based rank among "waiting" entries only
//   Q-5   myPosition is null when player status is "on_deck"
//   Q-6   myPosition is null when player status is "drafted"
//   Q-7   realtime event triggers re-fetch and updates queue
//   Q-8   joinQueue calls joinQueueAction with sessionId
//   Q-9   leaveQueue succeeds and returns {}
//   Q-10  leaveQueue propagates error when update returns an error
//
// Strategy: mock @/utils/supabase/client, @/lib/realtime, and
// @/app/actions/queue so the hook runs against fully in-memory stubs.
// ============================================================

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, waitFor, act } from "@testing-library/react";
import { useQueue } from "@/hooks/use-queue";
import type { QueueEntry } from "@/types/database";

// ── Constants ─────────────────────────────────────────────────

const SESSION_ID = "sess-queue-111";
const PLAYER_ID = "player-me";

// ── Fixture factory ───────────────────────────────────────────

function makeEntry(
  playerId: string,
  status: QueueEntry["status"] = "waiting",
  gamesPlayed = 0
): QueueEntry {
  return {
    id: `qe-${playerId}`,
    session_id: SESSION_ID,
    player_id: playerId,
    status,
    games_played: gamesPlayed,
    joined_at: new Date(Date.now() - 5 * 60_000).toISOString(),
    position: 1,
    is_paused: false,
    paused_at: null,
    ready_at: null,
    created_at: new Date().toISOString(),
  };
}

// ── Mock Supabase client ──────────────────────────────────────

let mockQueueRows: QueueEntry[] = [];
let queueFetchCount = 0;
let mockAuthSession: { access_token: string } | null = { access_token: "test-jwt" };
let authChangeCallback: ((event: string) => void) | null = null;

function buildMockClient() {
  return {
    from: (_table: string) => ({
      select: (_cols: string) => {
        const chain: Record<string, unknown> = {
          eq: () => chain,
          in: () => chain,
          or: () => chain,
          order: () => chain,
          limit: () => chain,
          then: (onFulfilled: (v: unknown) => unknown) => {
            queueFetchCount += 1;
            return Promise.resolve({ data: mockQueueRows, error: null }).then(onFulfilled);
          },
        };
        return chain;
      },
    }),
    // useAuthRecoveryRefetch registers on auth.onAuthStateChange, and the
    // auth-loss guard (real hasAuthSession, kept via importOriginal below)
    // probes auth.getSession. mockAuthSession defaults to a live session so
    // the guard falls through and empty results commit normally — the
    // behaviour the pre-guard tests assert; the Q-AUTH tests flip it to null.
    auth: {
      getSession: () => Promise.resolve({ data: { session: mockAuthSession } }),
      onAuthStateChange: (cb: (event: string) => void) => {
        authChangeCallback = cb;
        return {
          data: {
            subscription: {
              unsubscribe: () => {
                authChangeCallback = null;
              },
            },
          },
        };
      },
    },
  };
}

// importOriginal keeps the real hasAuthSession (the hook imports it from this
// module) running against the mock client's auth stub; only the client factory
// is replaced.
vi.mock("@/utils/supabase/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/supabase/client")>()),
  createBrowserSupabaseClient: () => buildMockClient(),
}));

// ── Mock realtime ─────────────────────────────────────────────

let queueCallback: (() => void) | null = null;

vi.mock("@/lib/realtime", () => ({
  subscribeToQueue: (_client: unknown, _sessionId: string, cb: () => void) => {
    queueCallback = cb;
    return () => {
      queueCallback = null;
    };
  },
}));

// ── Mock queue actions ────────────────────────────────────────
// leaveQueue delegates to checkoutPlayer (server action) for the atomic
// checkout_player_cleanup_drafts RPC — it does NOT call supabase directly.

const mockJoinQueueAction = vi.fn().mockResolvedValue({});
const mockCheckoutPlayer = vi.fn().mockResolvedValue({});
const mockSetMyReady = vi.fn().mockResolvedValue({ success: true, readyAt: null });

vi.mock("@/app/actions/queue", () => ({
  joinQueueAction: (...args: unknown[]) => mockJoinQueueAction(...args),
  checkoutPlayer: (...args: unknown[]) => mockCheckoutPlayer(...args),
  setMyReady: (...args: unknown[]) => mockSetMyReady(...args),
}));

// useQueue now calls useRouter() (to route flagged duplicates to /rename) and
// usePathname() (to build the /rename ?next= from the current path, not a
// hardcoded /play/[id]).
const mockRouterPush = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockRouterPush, refresh: vi.fn() }),
  usePathname: () => `/play/test-session`,
}));

// ── Tests ─────────────────────────────────────────────────────

describe("useQueue — Unit Suite", () => {
  beforeEach(() => {
    mockQueueRows = [];
    queueFetchCount = 0;
    mockAuthSession = { access_token: "test-jwt" };
    authChangeCallback = null;
    queueCallback = null;
    mockJoinQueueAction.mockResolvedValue({});
    mockCheckoutPlayer.mockResolvedValue({});
    mockSetMyReady.mockResolvedValue({ success: true, readyAt: null });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  // ── Q-1 ────────────────────────────────────────────────────
  it("Q-1: starts in loading=true state", () => {
    const { result } = renderHook(() => useQueue(SESSION_ID, PLAYER_ID));

    expect(result.current.loading).toBe(true);
    expect(result.current.queue).toEqual([]);
    expect(result.current.myEntry).toBeNull();
  });

  // ── Q-2 ────────────────────────────────────────────────────
  it("Q-2: empty queue after fetch → queue=[], myEntry=null, loading=false", async () => {
    mockQueueRows = [];

    const { result } = renderHook(() => useQueue(SESSION_ID, PLAYER_ID));

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.queue).toEqual([]);
    expect(result.current.myEntry).toBeNull();
  });

  // ── Q-3 ────────────────────────────────────────────────────
  it("Q-3: player in queue → myEntry populated", async () => {
    const entry = makeEntry(PLAYER_ID, "waiting");
    mockQueueRows = [entry];

    const { result } = renderHook(() => useQueue(SESSION_ID, PLAYER_ID));

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.myEntry).not.toBeNull();
    expect(result.current.myEntry?.player_id).toBe(PLAYER_ID);
  });

  // ── Q-4 ────────────────────────────────────────────────────
  it("Q-4: myPosition = 1-based rank among 'waiting' entries only", async () => {
    // Three waiting entries; PLAYER_ID is the second waiting player (after p1).
    const p1 = makeEntry("player-p1", "waiting", 0);
    const me = makeEntry(PLAYER_ID, "waiting", 0);
    const p2 = makeEntry("player-p2", "waiting", 0);
    // One on_deck entry — must NOT count toward position.
    const ondeck = makeEntry("player-od", "on_deck", 1);

    // The hook preserves array order for position calc; put me at index 1.
    mockQueueRows = [p1, me, p2, ondeck];

    const { result } = renderHook(() => useQueue(SESSION_ID, PLAYER_ID));

    await waitFor(() => expect(result.current.loading).toBe(false));
    // p1 is #1 waiting, me is #2 waiting.
    expect(result.current.myPosition).toBe(2);
  });

  // ── Q-5 ────────────────────────────────────────────────────
  it("Q-5: myPosition is null when player status is 'on_deck'", async () => {
    const entry = makeEntry(PLAYER_ID, "on_deck");
    mockQueueRows = [entry];

    const { result } = renderHook(() => useQueue(SESSION_ID, PLAYER_ID));

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.myPosition).toBeNull();
  });

  // ── Q-6 ────────────────────────────────────────────────────
  it("Q-6: myPosition is null when player status is 'drafted'", async () => {
    const entry = makeEntry(PLAYER_ID, "drafted");
    mockQueueRows = [entry];

    const { result } = renderHook(() => useQueue(SESSION_ID, PLAYER_ID));

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.myPosition).toBeNull();
  });

  // ── Q-7 ────────────────────────────────────────────────────
  it("Q-7: realtime event triggers re-fetch and updates queue", async () => {
    // Initial state: player is in queue.
    const entry = makeEntry(PLAYER_ID, "waiting");
    mockQueueRows = [entry];

    const { result } = renderHook(() => useQueue(SESSION_ID, PLAYER_ID));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.myEntry).not.toBeNull();

    // Simulate queue being cleared server-side then a realtime event arrives.
    mockQueueRows = [];
    act(() => {
      queueCallback?.();
    });

    await waitFor(() => expect(result.current.myEntry).toBeNull());
    expect(result.current.queue).toEqual([]);
  });

  // ── Q-8 ────────────────────────────────────────────────────
  it("Q-8: joinQueue calls joinQueueAction with sessionId", async () => {
    mockQueueRows = [];
    const { result } = renderHook(() => useQueue(SESSION_ID, PLAYER_ID));
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => {
      await result.current.joinQueue();
    });

    expect(mockJoinQueueAction).toHaveBeenCalledWith(SESSION_ID);
  });

  // ── Q-9 ────────────────────────────────────────────────────
  // leaveQueue delegates to checkoutPlayer (server action) which runs the
  // atomic checkout_player_cleanup_drafts RPC — no direct supabase call.
  it("Q-9: leaveQueue calls checkoutPlayer and returns {} on success", async () => {
    mockQueueRows = [makeEntry(PLAYER_ID, "waiting")];
    mockCheckoutPlayer.mockResolvedValue({});

    const { result } = renderHook(() => useQueue(SESSION_ID, PLAYER_ID));
    await waitFor(() => expect(result.current.loading).toBe(false));

    let leaveResult!: { error?: string };
    await act(async () => {
      leaveResult = await result.current.leaveQueue();
    });

    expect(mockCheckoutPlayer).toHaveBeenCalledWith(SESSION_ID);
    expect(leaveResult).toEqual({});
  });

  // ── Q-new-1 ────────────────────────────────────────────────
  it("Q-new-1: fetchQueue with null data (DB error) → queue stays empty, loading false (line 51 false-branch)", async () => {
    // When Supabase returns { data: null } (e.g. RLS block or network error),
    // `if (data) setQueue(data)` is false → queue stays [] → loading set to false.
    mockQueueRows = null as unknown as typeof mockQueueRows;

    const { result } = renderHook(() => useQueue(SESSION_ID, PLAYER_ID));

    await waitFor(() => expect(result.current.loading).toBe(false));
    // setQueue was never called — queue stays at the initial empty array
    expect(result.current.queue).toEqual([]);
    expect(result.current.myEntry).toBeNull();
  });

  // ── Q-new-2 ────────────────────────────────────────────────
  it("Q-new-2: realtime subscription is cleaned up on unmount", async () => {
    // Verifies the return cleanup of the useEffect wires and unwires the
    // realtime subscription correctly — queueCallback = null after unmount.
    mockQueueRows = [];

    const { unmount } = renderHook(() => useQueue(SESSION_ID, PLAYER_ID));
    await waitFor(() => expect(queueCallback).not.toBeNull());

    unmount();

    expect(queueCallback).toBeNull();
  });

  // ── Q-10 ───────────────────────────────────────────────────
  it("Q-10: leaveQueue propagates error when checkoutPlayer returns error", async () => {
    mockQueueRows = [makeEntry(PLAYER_ID, "waiting")];
    mockCheckoutPlayer.mockResolvedValue({ error: "RLS policy violation" });

    const { result } = renderHook(() => useQueue(SESSION_ID, PLAYER_ID));
    await waitFor(() => expect(result.current.loading).toBe(false));

    let leaveResult!: { error?: string };
    await act(async () => {
      leaveResult = await result.current.leaveQueue();
    });

    expect(leaveResult.error).toBe("RLS policy violation");
  });

  // ── Q-AUTH: auth-loss guard + recovery (07/25 incident) ────
  // An anon-fallback fetch returns success-with-0-rows under club-scoped RLS.
  // Wiping on it nulls myEntry — the "not in queue" (= kicked-out) screen.

  it("Q-AUTH-1: empty fetch WITHOUT an auth session preserves the stale queue", async () => {
    mockQueueRows = [makeEntry(PLAYER_ID, "waiting"), makeEntry("player-p2", "waiting")];

    const { result } = renderHook(() => useQueue(SESSION_ID, PLAYER_ID));
    await waitFor(() => expect(result.current.queue).toHaveLength(2));

    // Auth dies; the next fetch comes back empty (RLS filtered everything).
    mockAuthSession = null;
    mockQueueRows = [];
    await act(async () => {
      await result.current.refresh();
    });

    // Stale queue held — the player still sees themselves in the queue.
    expect(result.current.queue).toHaveLength(2);
    expect(result.current.myEntry?.player_id).toBe(PLAYER_ID);
  });

  it("Q-AUTH-2: empty fetch WITH a live auth session commits the empty queue", async () => {
    mockQueueRows = [makeEntry(PLAYER_ID, "waiting")];

    const { result } = renderHook(() => useQueue(SESSION_ID, PLAYER_ID));
    await waitFor(() => expect(result.current.queue).toHaveLength(1));

    // Auth is alive and the queue genuinely emptied — this must commit,
    // otherwise a real "everyone checked out" state could never render.
    mockQueueRows = [];
    await act(async () => {
      await result.current.refresh();
    });

    expect(result.current.queue).toEqual([]);
    expect(result.current.myEntry).toBeNull();
  });

  it("Q-AUTH-4: cold start — empty fetch without auth keeps loading (no join-card flash)", async () => {
    // The player unlocks their phone because the on-deck push fired; the PWA
    // reloads and the first fetch races auth hydration. Committing that anon
    // emptiness nulls myEntry and shows "Ready to play?" to an on-deck
    // player — instead the hook must keep loading (skeleton) until auth lands.
    mockQueueRows = [];
    mockAuthSession = null;

    const { result } = renderHook(() => useQueue(SESSION_ID, PLAYER_ID));
    await act(async () => {
      await result.current.refresh();
    });

    expect(result.current.loading).toBe(true);
    expect(result.current.queue).toEqual([]);
  });

  it("Q-AUTH-3: TOKEN_REFRESHED triggers a corrective refetch", async () => {
    mockQueueRows = [makeEntry(PLAYER_ID, "waiting")];

    const { result } = renderHook(() => useQueue(SESSION_ID, PLAYER_ID));
    await waitFor(() => expect(result.current.queue).toHaveLength(1));
    expect(authChangeCallback).not.toBeNull();

    // While this client was degraded, another player joined. The auth
    // recovery event alone must pull the fresh queue in.
    mockQueueRows = [makeEntry(PLAYER_ID, "waiting"), makeEntry("player-p2", "waiting")];
    act(() => {
      authChangeCallback?.("TOKEN_REFRESHED");
    });

    await waitFor(() => expect(result.current.queue).toHaveLength(2));
  });

  // ── Q-DEB ───────────────────────────────────────────────────
  it("Q-DEB-1: a queue burst collapses to one trailing refetch", async () => {
    mockQueueRows = [makeEntry(PLAYER_ID, "waiting")];
    const { result } = renderHook(() => useQueue(SESSION_ID, PLAYER_ID));
    await waitFor(() => expect(result.current.loading).toBe(false));
    const before = queueFetchCount;

    act(() => {
      queueCallback?.();
      queueCallback?.();
      queueCallback?.();
    });

    // No leading edge: the burst must not fire a fetch immediately.
    expect(queueFetchCount).toBe(before);
    await waitFor(() => expect(queueFetchCount).toBe(before + 1));
    await new Promise((r) => setTimeout(r, 300));
    expect(queueFetchCount).toBe(before + 1);
  });

  it("Q-DEB-2: unmount cancels a pending debounced refetch", async () => {
    mockQueueRows = [makeEntry(PLAYER_ID, "waiting")];
    const { result, unmount } = renderHook(() => useQueue(SESSION_ID, PLAYER_ID));
    await waitFor(() => expect(result.current.loading).toBe(false));
    const before = queueFetchCount;

    act(() => {
      queueCallback?.();
    });
    unmount();
    await new Promise((r) => setTimeout(r, 300));
    expect(queueFetchCount).toBe(before);
  });

  // ── Ready acknowledgement ───────────────────────────────────
  it("Q-READY-1: setMyReady applies optimistically before the server answers", async () => {
    mockQueueRows = [makeEntry(PLAYER_ID, "on_deck")];
    const { result } = renderHook(() => useQueue(SESSION_ID, PLAYER_ID));
    await waitFor(() => expect(result.current.loading).toBe(false));

    let resolveAction!: (value: { success: boolean; readyAt?: string | null }) => void;
    mockSetMyReady.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveAction = resolve;
      })
    );
    let pending!: Promise<{ error?: string }>;
    act(() => {
      pending = result.current.setMyReady(true);
    });

    expect(mockSetMyReady).toHaveBeenCalledWith(SESSION_ID, true);
    expect(result.current.myEntry?.ready_at).not.toBeNull();
    const optimistic = result.current.myEntry!.ready_at;
    await act(async () => {
      resolveAction({ success: true, readyAt: optimistic });
      await pending;
    });
    expect(result.current.myEntry?.ready_at).toBe(optimistic);
  });

  it("Q-READY-2: rolls the optimistic value back and returns the failure message", async () => {
    mockQueueRows = [makeEntry(PLAYER_ID, "on_deck")];
    const { result } = renderHook(() => useQueue(SESSION_ID, PLAYER_ID));
    await waitFor(() => expect(result.current.loading).toBe(false));
    mockSetMyReady.mockResolvedValueOnce({
      success: false,
      error: "You're paused. Ask the organizer.",
    });

    let response: { error?: string } | undefined;
    await act(async () => {
      response = await result.current.setMyReady(true);
    });
    expect(response).toEqual({ error: "You're paused. Ask the organizer." });
    expect(result.current.myEntry?.ready_at).toBeNull();
  });

  it("Q-READY-3: a double tap while a request is in flight sends one action call", async () => {
    mockQueueRows = [makeEntry(PLAYER_ID, "on_deck")];
    const { result } = renderHook(() => useQueue(SESSION_ID, PLAYER_ID));
    await waitFor(() => expect(result.current.loading).toBe(false));

    let resolveAction!: (value: { success: boolean; readyAt?: string | null }) => void;
    mockSetMyReady.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveAction = resolve;
      })
    );
    let first!: Promise<{ error?: string }>;
    let second!: Promise<{ error?: string }>;
    act(() => {
      first = result.current.setMyReady(true);
      second = result.current.setMyReady(true);
    });
    expect(mockSetMyReady).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolveAction({ success: true, readyAt: result.current.myEntry?.ready_at ?? null });
      await Promise.all([first, second]);
    });
    expect(mockSetMyReady).toHaveBeenCalledTimes(1);
  });

  it("Q-READY-4: tapping again clears ready_at optimistically", async () => {
    mockQueueRows = [{ ...makeEntry(PLAYER_ID, "on_deck"), ready_at: "2027-01-03T00:00:00.000Z" }];
    const { result } = renderHook(() => useQueue(SESSION_ID, PLAYER_ID));
    await waitFor(() => expect(result.current.loading).toBe(false));
    mockSetMyReady.mockResolvedValueOnce({ success: true, readyAt: null });

    let response: { error?: string } | undefined;
    await act(async () => {
      response = await result.current.setMyReady(false);
    });
    expect(response).toEqual({});
    expect(mockSetMyReady).toHaveBeenCalledWith(SESSION_ID, false);
    expect(result.current.myEntry?.ready_at).toBeNull();
  });
});
