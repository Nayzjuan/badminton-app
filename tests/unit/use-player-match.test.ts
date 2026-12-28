// @vitest-environment happy-dom
// ============================================================
// Unit Tests — usePlayerMatch Hook
// ============================================================
// Tests the core data-fetching and state-computation logic of
// usePlayerMatch without a real Supabase connection.
//
//   U-1  Loading state on mount
//   U-2  No assignment → currentMatch is null
//   U-3  Assigned to in_progress match → currentMatch populated
//   U-4  Assigned to pending match → onDeckPosition computed
//   U-5  Realtime event triggers re-fetch
//   U-6  refresh() callable from outside
//   U-HELD-1..5  Queue events refresh only the badge; burst/stale guards
//
// Strategy: mock @/utils/supabase/client and @/lib/realtime so
// the hook runs against an in-memory client that returns fixtures.
// ============================================================

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, waitFor, act } from "@testing-library/react";
import { usePlayerMatch } from "@/hooks/use-player-match";
import { REALTIME_REFETCH_DEBOUNCE_MS } from "@/lib/constants";

// ── Fixtures ──────────────────────────────────────────────────

const SESSION_ID = "sess-111";
const PLAYER_ID = "player-me";
const MATCH_ID = "match-aaa";
const COURT_ID = "court-1";

const mockMatch = {
  id: MATCH_ID,
  session_id: SESSION_ID,
  court_id: COURT_ID,
  status: "in_progress",
  is_published: true,
  sort_order: 0,
  created_at: "2026-01-01T00:00:00Z",
  team_a_score: 21,
  team_b_score: 15,
  is_mixed_level: false,
  origin: "auto",
  is_on_deck: false,
  started_at: "2026-01-01T00:05:00Z",
  completed_at: null,
};

const mockCourt = {
  id: COURT_ID,
  session_id: SESSION_ID,
  name: "Court 1",
  status: "in_use",
};

// Full Profile rows (all columns) so a future field access fails loudly rather
// than silently returning undefined.
const profileBase = {
  pin: null,
  vip_tag: null,
  vip_theme: null,
  needs_rename: false,
  collided_name: null,
  flagged_at: null,
  needs_name_confirm: false,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};
const mockProfiles = [
  { id: PLAYER_ID, display_name: "Me", skill_level: "intermediate", ...profileBase },
  { id: "player-t1", display_name: "Teammate", skill_level: "intermediate", ...profileBase },
  { id: "player-o1", display_name: "Opp1", skill_level: "advanced", ...profileBase },
  { id: "player-o2", display_name: "Opp2", skill_level: "beginner", ...profileBase },
];

// ── Mock Supabase Client ──────────────────────────────────────

let mockResponses: Record<string, unknown[]> = {};
let mockResponseQueue: Record<string, unknown[][]> = {};
let mockQueryCounts: Record<string, number> = {};
// Tables listed here answer the NEXT query with an error instead of rows —
// exercises the preserve-stale-on-error paths.
let mockErrorTables = new Set<string>();
// The auth-loss guard (real hasAuthSession via importOriginal below) probes
// auth.getSession; null = "this client has fallen back to anon".
let mockAuthSession: { access_token: string } | null = { access_token: "test-jwt" };
let authChangeCallback: ((event: string) => void) | null = null;

function nextResponse(table: string): unknown[] {
  const queue = mockResponseQueue[table];
  if (queue && queue.length > 0) {
    return queue.shift()!;
  }
  return mockResponses[table] ?? [];
}

function buildMockClient() {
  return {
    from: (table: string) => {
      mockQueryCounts[table] = (mockQueryCounts[table] ?? 0) + 1;
      return {
        select: (_cols: string) => {
          const chain: Record<string, unknown> = {
            eq: () => chain,
            in: () => chain,
            or: () => chain,
            order: () => chain,
            limit: () => chain,
            maybeSingle: async () => {
              const rows = nextResponse(table);
              return { data: rows[0] ?? null, error: null };
            },
            single: async () => {
              const rows = nextResponse(table);
              return { data: rows[0] ?? null, error: null };
            },
            then: (onFulfilled: (value: unknown) => unknown) => {
              if (mockErrorTables.has(table)) {
                mockErrorTables.delete(table);
                return Promise.resolve({ data: null, error: { message: "boom" } }).then(
                  onFulfilled
                );
              }
              return Promise.resolve({
                data: nextResponse(table),
                error: null,
              }).then(onFulfilled);
            },
          };
          return chain;
        },
      };
    },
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

// ── Mock Modules ──────────────────────────────────────────────

const upcomingHeldAction = vi.hoisted(() => ({
  getUpcomingHeldDraft: vi.fn(),
}));
const getUpcomingHeldMock = upcomingHeldAction.getUpcomingHeldDraft;

vi.mock("@/app/actions/upcoming-match", () => ({
  getUpcomingHeldDraft: upcomingHeldAction.getUpcomingHeldDraft,
}));

// importOriginal keeps the real hasAuthSession (the hook imports it from this
// module) running against the mock client's auth stub.
vi.mock("@/utils/supabase/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/supabase/client")>()),
  createBrowserSupabaseClient: () => buildMockClient(),
}));

let matchCallback: (() => void) | null = null;
let playerCallback: (() => void) | null = null; // eslint-disable-line @typescript-eslint/no-unused-vars
let queueCallback: (() => void) | null = null;
let queuePrefix: string | undefined;

vi.mock("@/lib/realtime", () => ({
  subscribeToMatches: (_client: unknown, _sessionId: string, cb: () => void) => {
    matchCallback = cb;
    return () => {
      matchCallback = null;
    };
  },
  subscribeToMatchPlayers: (_client: unknown, _sessionId: string, cb: () => void) => {
    playerCallback = cb;
    return () => {
      playerCallback = null;
    };
  },
  // Third stream — see the comment in use-player-match.ts. A held cross-court
  // draft is pending+unpublished, so the draft firewall hides both its `matches`
  // row and its `match_players` rows from the very player it reserves; the
  // `queue_entries` flip to 'drafted' is the only event that reaches them.
  subscribeToQueue: (
    _client: unknown,
    _sessionId: string,
    cb: () => void,
    channelPrefix?: string
  ) => {
    queueCallback = cb;
    queuePrefix = channelPrefix;
    return () => {
      queueCallback = null;
    };
  },
}));

// ── Helpers ──────────────────────────────────────────────────

/** Let queued microtasks (the hook's sequential awaits) settle. */
const flush = async (ticks = 50) => {
  await act(async () => {
    for (let i = 0; i < ticks; i++) await Promise.resolve();
  });
};

/** Advance the fake clock past the trailing debounce and flush the follow-up. */
const tick = async (ms = REALTIME_REFETCH_DEBOUNCE_MS) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  await flush();
};

type HeldSuccess = {
  success: true;
  upcoming: { reserved: boolean; ready: boolean };
};

function deferredHeld() {
  let resolve!: (value: HeldSuccess) => void;
  const promise = new Promise<HeldSuccess>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function setupInProgressMatch() {
  mockResponseQueue.match_players = [
    [{ match_id: MATCH_ID, team: "a", matches: { session_id: SESSION_ID } }],
    [
      { player_id: PLAYER_ID, team: "a" },
      { player_id: "player-t1", team: "a" },
      { player_id: "player-o1", team: "b" },
      { player_id: "player-o2", team: "b" },
    ],
  ];
  mockResponses.matches = [mockMatch];
  mockResponses.courts = [mockCourt];
  mockResponses.profiles = mockProfiles;
}

async function mountInProgress() {
  setupInProgressMatch();
  const rendered = renderHook(() => usePlayerMatch(SESSION_ID, PLAYER_ID));
  await waitFor(() => expect(rendered.result.current.loading).toBe(false));
  expect(rendered.result.current.currentMatch?.match.status).toBe("in_progress");
  return rendered;
}

// ── Tests ─────────────────────────────────────────────────────

describe("usePlayerMatch — Unit Suite", () => {
  beforeEach(() => {
    mockResponses = {};
    mockResponseQueue = {};
    mockQueryCounts = {};
    mockErrorTables = new Set();
    mockAuthSession = { access_token: "test-jwt" };
    authChangeCallback = null;
    matchCallback = null;
    playerCallback = null;
    queueCallback = null;
    queuePrefix = undefined;
    getUpcomingHeldMock.mockReset();
    getUpcomingHeldMock.mockResolvedValue({
      success: true,
      upcoming: { reserved: false, ready: false },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  // ── U-1 ────────────────────────────────────────────────────
  it("U-1: starts in loading state", () => {
    mockResponses.match_players = [];

    const { result } = renderHook(() => usePlayerMatch(SESSION_ID, PLAYER_ID));

    expect(result.current.loading).toBe(true);
    expect(result.current.currentMatch).toBeNull();
  });

  // ── U-2 ────────────────────────────────────────────────────
  it("U-2: no assignment → currentMatch is null after fetch", async () => {
    mockResponses.match_players = [];

    const { result } = renderHook(() => usePlayerMatch(SESSION_ID, PLAYER_ID));

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.currentMatch).toBeNull();
  });

  // ── U-3 ────────────────────────────────────────────────────
  it("U-3: assigned to in_progress match → currentMatch populated", async () => {
    mockResponseQueue.match_players = [
      // 1st query: my assignments
      [{ match_id: MATCH_ID, team: "a", matches: { session_id: SESSION_ID } }],
      // 2nd query: all players in match
      [
        { player_id: PLAYER_ID, team: "a" },
        { player_id: "player-t1", team: "a" },
        { player_id: "player-o1", team: "b" },
        { player_id: "player-o2", team: "b" },
      ],
    ];
    mockResponses.matches = [mockMatch];
    mockResponses.courts = [mockCourt];
    mockResponses.profiles = mockProfiles;

    const { result } = renderHook(() => usePlayerMatch(SESSION_ID, PLAYER_ID));

    await waitFor(() => expect(result.current.loading).toBe(false));

    const cm = result.current.currentMatch;
    expect(cm).not.toBeNull();
    expect(cm?.match.id).toBe(MATCH_ID);
    expect(cm?.match.status).toBe("in_progress");
    expect(cm?.court?.id).toBe(COURT_ID);
    expect(cm?.myTeam).toBe("a");
    expect(cm?.teammates.length).toBe(1);
    expect(cm?.opponents.length).toBe(2);
    expect(cm?.onDeckPosition).toBeNull(); // in_progress → no position
  });

  // ── U-4 ────────────────────────────────────────────────────
  it("U-4: assigned to pending match → onDeckPosition computed", async () => {
    const pendingMatch = { ...mockMatch, status: "pending" };
    mockResponseQueue.match_players = [
      [{ match_id: MATCH_ID, team: "b", matches: { session_id: SESSION_ID } }],
      [
        { player_id: PLAYER_ID, team: "b" },
        { player_id: "player-t1", team: "b" },
        { player_id: "player-o1", team: "a" },
        { player_id: "player-o2", team: "a" },
      ],
    ];
    mockResponses.matches = [pendingMatch];
    mockResponses.courts = [];
    mockResponses.profiles = mockProfiles;

    const { result } = renderHook(() => usePlayerMatch(SESSION_ID, PLAYER_ID));

    await waitFor(() => expect(result.current.loading).toBe(false));

    const cm = result.current.currentMatch;
    expect(cm).not.toBeNull();
    expect(cm?.match.status).toBe("pending");
    expect(cm?.onDeckPosition).toBe(1);
    expect(cm?.totalOnDeck).toBe(1);
  });

  // ── U-5 ────────────────────────────────────────────────────
  it("U-5: realtime event triggers re-fetch", async () => {
    mockResponseQueue.match_players = [
      [{ match_id: MATCH_ID, team: "a", matches: { session_id: SESSION_ID } }],
      [
        { player_id: PLAYER_ID, team: "a" },
        { player_id: "player-t1", team: "a" },
        { player_id: "player-o1", team: "b" },
        { player_id: "player-o2", team: "b" },
      ],
    ];
    mockResponses.matches = [mockMatch];
    mockResponses.courts = [mockCourt];
    mockResponses.profiles = mockProfiles;

    const { result } = renderHook(() => usePlayerMatch(SESSION_ID, PLAYER_ID));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.currentMatch).not.toBeNull();

    // Simulate a realtime event that clears the assignment
    mockResponseQueue.match_players = [[], []];
    matchCallback?.();

    await waitFor(() => expect(result.current.currentMatch).toBeNull());
  });

  // ── U-HELD-1 .. U-HELD-5 ───────────────────────────────────
  it("U-HELD-1: another player's drafted row refreshes only the held badge (the pulled player's only signal)", async () => {
    const { result } = await mountInProgress();
    getUpcomingHeldMock.mockClear();
    getUpcomingHeldMock.mockResolvedValue({
      success: true,
      upcoming: { reserved: true, ready: true },
    });

    // The subscription exists at all, and carries a channelPrefix so it cannot
    // collide with the other queue subscribers in the same session.
    expect(queueCallback).toBeTypeOf("function");
    expect(queuePrefix).toBe("player-match");

    // create_held_cross_court_match flips three OTHER players' queue_entries
    // rows to 'drafted' in the same transaction as the (firewalled) match
    // insert. The handler is payload-agnostic; that event alone must refresh
    // the badge after the trailing debounce.
    vi.useFakeTimers();
    act(() => {
      queueCallback?.();
    });
    expect(getUpcomingHeldMock).not.toHaveBeenCalled();

    await tick();
    expect(getUpcomingHeldMock).toHaveBeenCalledTimes(1);
    expect(getUpcomingHeldMock).toHaveBeenCalledWith(SESSION_ID);
    expect(result.current.upcomingHeld).toEqual({ reserved: true, ready: true });
  });

  it("U-HELD-2: a queue event does not rerun full assignment/roster queries and calls the badge action once", async () => {
    await mountInProgress();
    getUpcomingHeldMock.mockClear();
    mockQueryCounts = {};

    vi.useFakeTimers();
    act(() => {
      queueCallback?.();
    });
    await tick();

    expect(getUpcomingHeldMock).toHaveBeenCalledTimes(1);
    expect(mockQueryCounts).toEqual({});
  });

  it("U-HELD-3: a queue burst collapses into one badge action", async () => {
    const { result } = await mountInProgress();
    getUpcomingHeldMock.mockClear();
    getUpcomingHeldMock.mockResolvedValue({
      success: true,
      upcoming: { reserved: true, ready: false },
    });

    vi.useFakeTimers();
    act(() => {
      for (let i = 0; i < 3; i++) queueCallback?.();
    });
    expect(getUpcomingHeldMock).not.toHaveBeenCalled();

    // Trailing edge: nothing at 20ms before the window closes.
    await tick(REALTIME_REFETCH_DEBOUNCE_MS - 20);
    expect(getUpcomingHeldMock).not.toHaveBeenCalled();

    await tick(20);
    expect(getUpcomingHeldMock).toHaveBeenCalledTimes(1);
    expect(result.current.upcomingHeld).toEqual({ reserved: true, ready: false });
  });

  it("U-HELD-4: pending or no-match state does not call the badge action", async () => {
    // Pending (on-deck) match — not on court yet.
    const pendingMatch = { ...mockMatch, status: "pending" };
    mockResponseQueue.match_players = [
      [{ match_id: MATCH_ID, team: "a", matches: { session_id: SESSION_ID } }],
      [
        { player_id: PLAYER_ID, team: "a" },
        { player_id: "player-t1", team: "a" },
        { player_id: "player-o1", team: "b" },
        { player_id: "player-o2", team: "b" },
      ],
    ];
    mockResponses.matches = [pendingMatch];
    mockResponses.courts = [mockCourt];
    mockResponses.profiles = mockProfiles;

    const pending = renderHook(() => usePlayerMatch(SESSION_ID, PLAYER_ID));
    await waitFor(() => expect(pending.result.current.loading).toBe(false));
    expect(pending.result.current.currentMatch?.match.status).toBe("pending");
    expect(getUpcomingHeldMock).not.toHaveBeenCalled();

    vi.useFakeTimers();
    act(() => {
      queueCallback?.();
    });
    await tick();
    expect(getUpcomingHeldMock).not.toHaveBeenCalled();
    pending.unmount();
    vi.useRealTimers();

    // No assignment at all.
    mockResponseQueue.match_players = [];
    mockResponses.matches = [];
    const empty = renderHook(() => usePlayerMatch(SESSION_ID, PLAYER_ID));
    await waitFor(() => expect(empty.result.current.loading).toBe(false));
    expect(empty.result.current.currentMatch).toBeNull();

    vi.useFakeTimers();
    act(() => {
      queueCallback?.();
    });
    await tick();
    expect(getUpcomingHeldMock).not.toHaveBeenCalled();
  });

  it("U-HELD-5: a stale badge response cannot overwrite a newer result", async () => {
    const { result } = await mountInProgress();
    getUpcomingHeldMock.mockClear();

    const stale = deferredHeld();
    const fresh = deferredHeld();
    getUpcomingHeldMock
      .mockImplementationOnce(() => stale.promise)
      .mockImplementationOnce(() => fresh.promise);

    vi.useFakeTimers();
    act(() => {
      queueCallback?.();
    });
    await tick();
    expect(getUpcomingHeldMock).toHaveBeenCalledTimes(1);

    act(() => {
      queueCallback?.();
    });
    await tick();
    expect(getUpcomingHeldMock).toHaveBeenCalledTimes(2);

    // The newer request resolves first and sets the current badge.
    await act(async () => {
      fresh.resolve({ success: true, upcoming: { reserved: true, ready: true } });
      await Promise.resolve();
    });
    await flush();
    expect(result.current.upcomingHeld).toEqual({ reserved: true, ready: true });

    // The older request resolves later (not reserved) and must be dropped.
    await act(async () => {
      stale.resolve({ success: true, upcoming: { reserved: false, ready: false } });
      await Promise.resolve();
    });
    await flush();
    expect(result.current.upcomingHeld).toEqual({ reserved: true, ready: true });
  });

  it("U-HELD-5b: a badge response landing after leaving in-progress cannot resurrect it", async () => {
    const { result } = await mountInProgress();
    getUpcomingHeldMock.mockClear();

    const stale = deferredHeld();
    getUpcomingHeldMock.mockImplementationOnce(() => stale.promise);

    vi.useFakeTimers();
    act(() => {
      queueCallback?.();
    });
    await tick();
    expect(getUpcomingHeldMock).toHaveBeenCalledTimes(1);

    // A match event now resolves the player's match back to pending (on-deck),
    // which leaves in_progress and clears the badge.
    const pendingMatch = { ...mockMatch, status: "pending" };
    mockResponseQueue.match_players = [
      [{ match_id: MATCH_ID, team: "a", matches: { session_id: SESSION_ID } }],
      [
        { player_id: PLAYER_ID, team: "a" },
        { player_id: "player-t1", team: "a" },
        { player_id: "player-o1", team: "b" },
        { player_id: "player-o2", team: "b" },
      ],
    ];
    mockResponses.matches = [pendingMatch];
    mockResponses.courts = [mockCourt];
    mockResponses.profiles = mockProfiles;

    act(() => {
      matchCallback?.();
    });
    await tick();
    await flush();
    expect(result.current.currentMatch?.match.status).toBe("pending");
    expect(result.current.upcomingHeld).toBeNull();

    // The in-flight badge response from the in_progress era lands now.
    await act(async () => {
      stale.resolve({ success: true, upcoming: { reserved: true, ready: true } });
      await Promise.resolve();
    });
    await flush();
    expect(result.current.upcomingHeld).toBeNull();
  });

  // ── U-new-1 ─────────────────────────────────────────────────
  it("U-new-1: player assigned to a completed match → currentMatch null (no active match found, line 100 path)", async () => {
    // Player has a match_players assignment but the match is "completed"
    // → it doesn't pass the .or("status.eq.in_progress,...") filter
    // → matches returns [] → setCurrentMatch(null) early return (line 100)
    mockResponseQueue.match_players = [
      // First query: assignments exist
      [{ match_id: MATCH_ID, team: "a", matches: { session_id: SESSION_ID } }],
    ];
    // matches query returns empty (completed match not in active filter)
    mockResponses.matches = [];

    const { result } = renderHook(() => usePlayerMatch(SESSION_ID, PLAYER_ID));

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.currentMatch).toBeNull();
  });

  // ── U-new-2 ─────────────────────────────────────────────────
  it("U-new-2: match_players roster query returns null → state HELD, no crash, no wipe", async () => {
    // Player has an active match assignment, but the second match_players query
    // (fetching all 4 players in the match) returns null — a DB blip.
    //
    // CONTRACT CHANGE (Heads Up flash fix): this used to commit
    // `currentMatch = null`, which tore the alert down over a transient
    // failure. A roster we cannot re-fetch is a blip, not "the match is
    // gone" — the hook now preserves state and leaves `loading` untouched
    // (still true here, since this is the initial load), so the dashboard
    // keeps its skeleton until a retry succeeds.
    mockResponseQueue.match_players = [
      [{ match_id: MATCH_ID, team: "a", matches: { session_id: SESSION_ID } }],
      null as unknown as unknown[], // second call: data=null → preserve-stale path
    ];
    mockResponses.matches = [mockMatch];
    mockResponses.courts = [];

    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { result } = renderHook(() => usePlayerMatch(SESSION_ID, PLAYER_ID));

    // The mount fetch settles on the preserve-stale path — the error log is
    // its completion signal (loading:false would never arrive, by design).
    await waitFor(() => expect(errSpy).toHaveBeenCalled());
    expect(result.current.loading).toBe(true);
    expect(result.current.currentMatch).toBeNull();
    errSpy.mockRestore();
  });

  // ── U-6 ────────────────────────────────────────────────────
  it("U-6: refresh() is callable and re-fetches", async () => {
    mockResponseQueue.match_players = [
      [{ match_id: MATCH_ID, team: "a", matches: { session_id: SESSION_ID } }],
      [
        { player_id: PLAYER_ID, team: "a" },
        { player_id: "player-t1", team: "a" },
        { player_id: "player-o1", team: "b" },
        { player_id: "player-o2", team: "b" },
      ],
    ];
    mockResponses.matches = [mockMatch];
    mockResponses.courts = [mockCourt];
    mockResponses.profiles = mockProfiles;

    const { result } = renderHook(() => usePlayerMatch(SESSION_ID, PLAYER_ID));
    await waitFor(() => expect(result.current.loading).toBe(false));

    // Clear assignment and refresh manually
    mockResponseQueue.match_players = [[], []];
    await result.current.refresh();

    await waitFor(() => expect(result.current.currentMatch).toBeNull());
  });

  // ── U-AUTH: anon-fallback guard (the "Heads Up" flash) ─────
  // An anon-window fetch answers "no assignments" for a player who is
  // actually on deck. Committing it painted "Ready to play?" (cold start)
  // or tore the alert down mid-transition. Empty-without-auth must hold.

  it("U-AUTH-1: cold start — empty assignments without auth keep loading (no join-card flash)", async () => {
    mockResponses.match_players = [];
    mockAuthSession = null;

    const { result } = renderHook(() => usePlayerMatch(SESSION_ID, PLAYER_ID));

    // Drive a full fetch to completion: it must NOT commit the anon
    // emptiness — loading stays true, so the dashboard shows the skeleton
    // instead of the "Ready to play?" join card.
    await act(async () => {
      await result.current.refresh();
    });
    expect(result.current.loading).toBe(true);
    expect(result.current.currentMatch).toBeNull();
  });

  it("U-AUTH-2: mid-session — empty assignments without auth preserve the alert; authed empty clears it", async () => {
    mockResponseQueue.match_players = [
      [{ match_id: MATCH_ID, team: "a", matches: { session_id: SESSION_ID } }],
      [
        { player_id: PLAYER_ID, team: "a" },
        { player_id: "player-t1", team: "a" },
        { player_id: "player-o1", team: "b" },
        { player_id: "player-o2", team: "b" },
      ],
    ];
    mockResponses.matches = [mockMatch];
    mockResponses.courts = [mockCourt];
    mockResponses.profiles = mockProfiles;

    const { result } = renderHook(() => usePlayerMatch(SESSION_ID, PLAYER_ID));
    await waitFor(() => expect(result.current.currentMatch).not.toBeNull());

    // Auth dies; the next fetch sees no assignments (anon). Hold the alert.
    mockAuthSession = null;
    mockResponseQueue.match_players = [[]];
    await act(async () => {
      await result.current.refresh();
    });
    expect(result.current.currentMatch).not.toBeNull();

    // Recovery: TOKEN_REFRESHED refires the fetch; a genuinely-authed empty
    // (the match is truly over) must still clear the alert.
    mockAuthSession = { access_token: "test-jwt" };
    mockResponseQueue.match_players = [[]];
    act(() => {
      authChangeCallback?.("TOKEN_REFRESHED");
    });
    await waitFor(() => expect(result.current.currentMatch).toBeNull());
  });

  it("U-ERR-1: a query error preserves the current match instead of wiping it", async () => {
    mockResponseQueue.match_players = [
      [{ match_id: MATCH_ID, team: "a", matches: { session_id: SESSION_ID } }],
      [
        { player_id: PLAYER_ID, team: "a" },
        { player_id: "player-t1", team: "a" },
        { player_id: "player-o1", team: "b" },
        { player_id: "player-o2", team: "b" },
      ],
    ];
    mockResponses.matches = [mockMatch];
    mockResponses.courts = [mockCourt];
    mockResponses.profiles = mockProfiles;

    const { result } = renderHook(() => usePlayerMatch(SESSION_ID, PLAYER_ID));
    await waitFor(() => expect(result.current.currentMatch).not.toBeNull());

    // This chain runs 5–6 queries per realtime event — one blip must not
    // tear the Heads Up takeover down.
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mockErrorTables.add("match_players");
    await act(async () => {
      await result.current.refresh();
    });
    expect(result.current.currentMatch).not.toBeNull();
    expect(errSpy).toHaveBeenCalled();
    errSpy.mockRestore();
  });
});
