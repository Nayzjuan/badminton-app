// @vitest-environment happy-dom
// ============================================================
// Unit Tests — Player MatchHistory component
// ============================================================
//
//   PMH-1  initial fetch calls both actions and wires the subscription
//   PMH-2  pending/draft churn does not refetch
//   PMH-3  a burst of completed/cancelled/in_progress/DELETE collapses to
//          ONE history+corrections pair after the 200ms trailing debounce
//   PMH-4  a stale getMatchHistory response is ignored
//   PMH-5  a stale listMyScoreCorrections response is ignored
//   PMH-6  all-time view (sessionId omitted) does not subscribe
//   PMH-7  onSubmitted corrections refresh preserves history
//   PMH-8  unmount cancels a pending debounced refetch
// ============================================================

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, act, cleanup } from "@testing-library/react";
import type { MatchHistory as MatchHistoryType, SessionNotification } from "@/types/database";

// ── Hoisted mocks ─────────────────────────────────────────────

const actions = vi.hoisted(() => ({
  getMatchHistory: vi.fn(),
  listMyScoreCorrections: vi.fn(),
}));

const realtime = vi.hoisted(() => ({
  callbacks: [] as ((payload: unknown) => void)[],
  calls: [] as Array<{ sessionId: string; prefix: string | undefined }>,
  unsubs: 0,
}));

const fakeSupabase = vi.hoisted(() => ({}));

vi.mock("@/utils/supabase/client", () => ({
  createBrowserSupabaseClient: () => fakeSupabase,
}));

vi.mock("@/lib/realtime", () => ({
  subscribeToMatches: (
    _supabase: unknown,
    sessionId: string,
    onChange: (payload: unknown) => void,
    prefix?: string
  ) => {
    realtime.callbacks.push(onChange);
    realtime.calls.push({ sessionId, prefix });
    return () => {
      realtime.unsubs++;
    };
  },
}));

vi.mock("@/app/actions/history", () => ({
  getMatchHistory: actions.getMatchHistory,
}));

vi.mock("@/app/actions/notifications", () => ({
  listMyScoreCorrections: actions.listMyScoreCorrections,
}));

// Child stub: exposes the `pending` status the parent passes and invokes
// `onSubmitted` on click. The parent's correction-refresh path is what these
// tests pin; the dialog's own submit flow has its own coverage.
vi.mock("@/components/player/score-correction-request", () => ({
  ScoreCorrectionRequest: ({
    matchId,
    pending,
    onSubmitted,
  }: {
    matchId: string;
    pending?: { status?: string } | null;
    onSubmitted?: () => void;
  }) => (
    <div data-testid={`correction-${matchId}`}>
      <span data-testid="correction-state">{pending ? pending.status : "none"}</span>
      <button type="button" data-testid="submit-correction" onClick={() => onSubmitted?.()}>
        Submit correction
      </button>
    </div>
  ),
}));

import { MatchHistory } from "@/components/player/match-history";

// ── Fixtures ──────────────────────────────────────────────────

const SESSION_ID = "sess-1";
const PLAYER_ID = "player-1";

function makeMatch(over: Partial<MatchHistoryType> = {}): MatchHistoryType {
  return {
    player_id: PLAYER_ID,
    session_id: SESSION_ID,
    match_id: "match-1",
    court_id: "court-1",
    court_name: "Court A",
    team: "a",
    team_a_score: 21,
    team_b_score: 15,
    match_status: "completed",
    completed_at: "2026-01-01T10:20:00Z",
    created_method: "auto",
    modification_count: 0,
    final_classification: "auto_clean",
    game_scores: null,
    teammates: ["Partner One"],
    opponents: ["Opponent One", "Opponent Two"],
    club_id: "club-1",
    ...over,
  };
}

function makeNotification(over: Partial<SessionNotification> = {}): SessionNotification {
  return {
    id: "notification-1",
    session_id: SESSION_ID,
    kind: "score_correction",
    status: "unread",
    subject_player_id: PLAYER_ID,
    match_id: "match-1",
    payload: { playerName: "Player One" },
    resolved_by: null,
    resolved_at: null,
    created_at: "2026-01-01T11:00:00Z",
    ...over,
  };
}

// ── Helpers ───────────────────────────────────────────────────

type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void };

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/** Let queued microtasks (the component's awaits) settle without advancing timers. */
async function flush(ticks = 6) {
  await act(async () => {
    for (let i = 0; i < ticks; i++) await Promise.resolve();
  });
}

/** Advance fake timers inside act so debounced callbacks and the microtasks
 *  they kick off are applied to React state. */
async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function fireRealtime(payload: Record<string, unknown>) {
  act(() => {
    for (const cb of realtime.callbacks) cb(payload);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  actions.getMatchHistory.mockReset();
  actions.listMyScoreCorrections.mockReset();
  realtime.callbacks.length = 0;
  realtime.calls.length = 0;
  realtime.unsubs = 0;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

// ── Tests ─────────────────────────────────────────────────────

describe("MatchHistory (player) — realtime, debounce and race guards", () => {
  it("PMH-1: initial fetch calls both actions and wires the session-scoped subscription", async () => {
    actions.getMatchHistory.mockResolvedValue({ success: true, matches: [makeMatch()] });
    actions.listMyScoreCorrections.mockResolvedValue({ success: true, notifications: [] });

    render(<MatchHistory sessionId={SESSION_ID} playerId={PLAYER_ID} sessionActive />);
    await flush();

    expect(actions.getMatchHistory).toHaveBeenCalledTimes(1);
    expect(actions.getMatchHistory).toHaveBeenCalledWith(PLAYER_ID, SESSION_ID, undefined);
    expect(actions.listMyScoreCorrections).toHaveBeenCalledTimes(1);
    expect(actions.listMyScoreCorrections).toHaveBeenCalledWith(SESSION_ID);

    expect(realtime.calls).toHaveLength(1);
    expect(realtime.calls[0].sessionId).toBe(SESSION_ID);
    expect(realtime.calls[0].prefix).toBe("player-history");

    expect(screen.getByText("1 match")).toBeInTheDocument();
    expect(screen.queryByText("Loading history...")).not.toBeInTheDocument();
  });

  it("PMH-2: pending/draft churn does not refetch", async () => {
    actions.getMatchHistory.mockResolvedValue({ success: true, matches: [makeMatch()] });
    actions.listMyScoreCorrections.mockResolvedValue({ success: true, notifications: [] });

    render(<MatchHistory sessionId={SESSION_ID} playerId={PLAYER_ID} sessionActive />);
    await flush();
    actions.getMatchHistory.mockClear();
    actions.listMyScoreCorrections.mockClear();

    fireRealtime({ eventType: "INSERT", new: { status: "pending" }, old: {} });
    fireRealtime({ eventType: "UPDATE", new: { status: "pending" }, old: {} });
    // An event with no status at all is also irrelevant.
    fireRealtime({ eventType: "UPDATE", new: {}, old: {} });

    await advance(1_000);
    await flush();

    expect(actions.getMatchHistory).not.toHaveBeenCalled();
    expect(actions.listMyScoreCorrections).not.toHaveBeenCalled();
  });

  it("PMH-3: a burst of relevant events collapses to one history+corrections pair after 200ms", async () => {
    actions.getMatchHistory
      .mockResolvedValueOnce({ success: true, matches: [makeMatch()] })
      .mockResolvedValueOnce({
        success: true,
        matches: [makeMatch({ match_id: "match-2", court_name: "Court B" })],
      });
    actions.listMyScoreCorrections.mockResolvedValue({ success: true, notifications: [] });

    render(<MatchHistory sessionId={SESSION_ID} playerId={PLAYER_ID} sessionActive />);
    await flush();
    expect(actions.getMatchHistory).toHaveBeenCalledTimes(1);
    expect(actions.listMyScoreCorrections).toHaveBeenCalledTimes(1);

    // Four relevant event shapes in one burst — every accepted status plus
    // DELETE — and a pending event that must not arm/extend the timer.
    fireRealtime({ eventType: "UPDATE", new: { status: "completed" }, old: {} });
    fireRealtime({ eventType: "UPDATE", new: { status: "cancelled" }, old: {} });
    fireRealtime({ eventType: "UPDATE", new: { status: "in_progress" }, old: {} });
    fireRealtime({ eventType: "DELETE", new: {}, old: {} });
    fireRealtime({ eventType: "INSERT", new: { status: "pending" }, old: {} });

    // Trailing debounce: nothing fires mid-burst.
    await advance(150);
    expect(actions.getMatchHistory).toHaveBeenCalledTimes(1);
    expect(actions.listMyScoreCorrections).toHaveBeenCalledTimes(1);

    // A fresh relevant event re-arms the full 200ms window.
    fireRealtime({ eventType: "UPDATE", new: { status: "completed" }, old: {} });
    await advance(199);
    expect(actions.getMatchHistory).toHaveBeenCalledTimes(1);

    await advance(1);
    await flush();

    // Exactly one pair for the whole burst — not one pair per event.
    expect(actions.getMatchHistory).toHaveBeenCalledTimes(2);
    expect(actions.listMyScoreCorrections).toHaveBeenCalledTimes(2);
    expect(screen.getByText(/Court B/)).toBeInTheDocument();
  });

  it("PMH-4: a stale match-history response is ignored", async () => {
    const first = deferred<{ success: true; matches: MatchHistoryType[] }>();
    const second = deferred<{ success: true; matches: MatchHistoryType[] }>();
    actions.getMatchHistory.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    actions.listMyScoreCorrections.mockResolvedValue({ success: true, notifications: [] });

    render(<MatchHistory sessionId={SESSION_ID} playerId={PLAYER_ID} sessionActive />);
    await flush();
    expect(actions.getMatchHistory).toHaveBeenCalledTimes(1);

    fireRealtime({ eventType: "UPDATE", new: { status: "completed" }, old: {} });
    await advance(200);
    await flush();
    expect(actions.getMatchHistory).toHaveBeenCalledTimes(2);

    // Newest request resolves first.
    await act(async () => {
      second.resolve({
        success: true,
        matches: [makeMatch({ match_id: "match-new", court_name: "Court B" })],
      });
    });
    await flush();
    expect(screen.getByText(/Court B/)).toBeInTheDocument();
    expect(screen.queryByText("Loading history...")).not.toBeInTheDocument();

    // Older request resolves last — must not overwrite the newer result.
    await act(async () => {
      first.resolve({
        success: true,
        matches: [makeMatch({ match_id: "match-old", court_name: "Court A" })],
      });
    });
    await flush();

    expect(screen.getByText(/Court B/)).toBeInTheDocument();
    expect(screen.queryByText(/Court A/)).not.toBeInTheDocument();
  });

  it("PMH-5: a stale corrections response is ignored", async () => {
    const firstCorrections = deferred<{ success: true; notifications: SessionNotification[] }>();
    const secondCorrections = deferred<{ success: true; notifications: SessionNotification[] }>();
    actions.getMatchHistory.mockResolvedValue({ success: true, matches: [makeMatch()] });
    actions.listMyScoreCorrections
      .mockReturnValueOnce(firstCorrections.promise)
      .mockReturnValueOnce(secondCorrections.promise);

    render(<MatchHistory sessionId={SESSION_ID} playerId={PLAYER_ID} sessionActive />);
    await flush();
    expect(actions.listMyScoreCorrections).toHaveBeenCalledTimes(1);

    fireRealtime({ eventType: "UPDATE", new: { status: "completed" }, old: {} });
    await advance(200);
    await flush();
    expect(actions.listMyScoreCorrections).toHaveBeenCalledTimes(2);

    // Newest corrections resolve first: this match has a pending request.
    await act(async () => {
      secondCorrections.resolve({
        success: true,
        notifications: [makeNotification({ id: "notif-new", status: "unread" })],
      });
    });
    await flush();
    expect(screen.getByTestId("correction-state")).toHaveTextContent("unread");

    // Older corrections resolve last with a resolved request — ignored.
    await act(async () => {
      firstCorrections.resolve({
        success: true,
        notifications: [makeNotification({ id: "notif-old", status: "resolved" })],
      });
    });
    await flush();

    expect(screen.getByTestId("correction-state")).toHaveTextContent("unread");
  });

  it("PMH-6: all-time view (sessionId omitted) does not subscribe", async () => {
    actions.getMatchHistory.mockResolvedValue({ success: true, matches: [makeMatch()] });

    render(<MatchHistory playerId={PLAYER_ID} sessionActive />);
    await flush();

    expect(realtime.calls).toHaveLength(0);
    expect(actions.getMatchHistory).toHaveBeenCalledWith(PLAYER_ID, undefined, undefined);
    expect(actions.listMyScoreCorrections).not.toHaveBeenCalled();
    expect(screen.getByText("1 match")).toBeInTheDocument();
  });

  it("PMH-7: onSubmitted corrections refresh preserves history", async () => {
    actions.getMatchHistory.mockResolvedValue({ success: true, matches: [makeMatch()] });
    actions.listMyScoreCorrections
      .mockResolvedValueOnce({ success: true, notifications: [] })
      .mockResolvedValueOnce({
        success: true,
        notifications: [makeNotification({ id: "notif-new", status: "unread" })],
      });

    render(<MatchHistory sessionId={SESSION_ID} playerId={PLAYER_ID} sessionActive />);
    await flush();
    expect(screen.getByText("1 match")).toBeInTheDocument();
    expect(screen.getByTestId("correction-state")).toHaveTextContent("none");

    fireEvent.click(screen.getByTestId("submit-correction"));
    await flush();

    // Correction refresh only — history is neither refetched nor cleared, and
    // the loading state never returns.
    expect(actions.getMatchHistory).toHaveBeenCalledTimes(1);
    expect(actions.listMyScoreCorrections).toHaveBeenCalledTimes(2);
    expect(screen.getByText("1 match")).toBeInTheDocument();
    expect(screen.queryByText("Loading history...")).not.toBeInTheDocument();
    expect(screen.getByTestId("correction-state")).toHaveTextContent("unread");
    // Channel stability: the refresh must not tear down/rebuild the subscription.
    expect(realtime.calls).toHaveLength(1);
  });

  it("PMH-8: unmount cancels a pending debounced refetch", async () => {
    actions.getMatchHistory.mockResolvedValue({ success: true, matches: [makeMatch()] });
    actions.listMyScoreCorrections.mockResolvedValue({ success: true, notifications: [] });

    const { unmount } = render(
      <MatchHistory sessionId={SESSION_ID} playerId={PLAYER_ID} sessionActive />
    );
    await flush();

    fireRealtime({ eventType: "UPDATE", new: { status: "completed" }, old: {} });
    expect(realtime.unsubs).toBe(0);

    unmount();
    expect(realtime.unsubs).toBe(1);
    await advance(1_000);
    await flush();

    expect(actions.getMatchHistory).toHaveBeenCalledTimes(1);
    expect(actions.listMyScoreCorrections).toHaveBeenCalledTimes(1);
  });
});
