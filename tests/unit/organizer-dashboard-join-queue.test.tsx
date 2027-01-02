// @vitest-environment happy-dom
// ============================================================
// OrganizerDashboard — wiring of the idle-only Join Queue nudge
// ============================================================
// The predicate and QueueControl have their own tests; this mounts the real
// OrganizerDashboard so the two load-bearing dashboard lines are pinned:
//   - organizerOnRoster = activeMatches roster includes profile.id
//   - organizerQueueStatus (own queue_entries row across ALL statuses)
//     → organizerHasQueueEntry prop
// Disabling either one turns one of these tests red.
//
//   OJQ-WIRE-COURT    on an active match roster → no Join Queue
//   OJQ-WIRE-PLAYING  own queue row `playing` (view omits it) → no Join Queue
//   OJQ-WIRE-QUEUED   waiting row in the queue list → no Join Queue
//   OJQ-WIRE-IDLE     no roster, no own row, not in the list → Join Queue
// ============================================================

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import type { EnrichedMatch } from "@/hooks/use-organizer-data";
import type { Profile, QueueFullWithWaitTime, QueueStatus, Session } from "@/types/database";

const ORG = "11111111-1111-4111-8111-111111111111";
const P2 = "22222222-2222-4222-8222-222222222222";
const SESSION_ID = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";

const hoisted = vi.hoisted(() => ({
  data: { current: null as unknown },
}));

vi.mock("sonner", () => {
  const toast = Object.assign(vi.fn(), {
    error: vi.fn(),
    success: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  });
  return { toast };
});

vi.mock("@/hooks/use-organizer-data", () => ({
  useOrganizerData: () => hoisted.data.current,
}));

vi.mock("@/hooks/use-club-slug", () => ({ useClubSlug: () => null }));

vi.mock("@/hooks/use-session-closed-watcher", () => ({
  useSessionClosedWatcher: () => ({
    handleSessionClosed: vi.fn(),
    handleChannelStatus: vi.fn(),
    suppressLocalClose: false,
  }),
}));

vi.mock("@/hooks/use-swap-state", () => ({
  useSwapState: () => ({
    swapContext: null,
    handlePlayerTap: vi.fn(),
    handleOpenBenchSwap: vi.fn(),
    handleCancelSwap: vi.fn(),
    handleSwapComplete: vi.fn(),
    showFloatingBar: false,
  }),
}));

vi.mock("@/hooks/use-organizer-alerts", () => ({
  useOrganizerAlerts: () => ({
    current: null,
    remaining: 0,
    dismiss: vi.fn(),
    refreshInbox: vi.fn(),
    enqueueNotice: vi.fn(),
  }),
}));

vi.mock("@/hooks/use-organizer-dashboard", () => ({
  useOrganizerDashboard: () => ({
    activeTab: "queue",
    setActiveTab: vi.fn(),
    tabs: [],
    switcherOpen: false,
    setSwitcherOpen: vi.fn(),
    moreMenuOpen: false,
    setMoreMenuOpen: vi.fn(),
    shareOpen: false,
    setShareOpen: vi.fn(),
    coOrgShareOpen: false,
    setCoOrgShareOpen: vi.fn(),
    closeOpen: false,
    setCloseOpen: vi.fn(),
    switcherRef: { current: null },
    moreMenuRef: { current: null },
    closing: false,
    handleCloseSession: vi.fn(),
    autoMatchmaking: false,
    togglingAuto: false,
    handleToggleAuto: vi.fn(),
    autoPublish: false,
    togglingAutoPublish: false,
    handleToggleAutoPublish: vi.fn(),
    capPhase: null,
    capPhaseActorName: null,
    isDashboardLocked: false,
    handleCapChange: vi.fn(),
    joinQueue: vi.fn().mockResolvedValue(undefined),
    isClosed: false,
    addingCourt: false,
    setAddingCourt: vi.fn(),
    clearingMatchIds: new Set<string>(),
    setClearingMatchIds: vi.fn(),
    publishingMatchIds: new Set<string>(),
    setPublishingMatchIds: vi.fn(),
    publishingAll: false,
    setPublishingAll: vi.fn(),
  }),
}));

// Child surfaces are not under test; keep only QueueControl real.
vi.mock("@/components/organizer/session-header", () => ({ OrganizerSessionHeader: () => null }));
vi.mock("@/components/organizer/organizer-center-alert", () => ({
  OrganizerCenterAlert: () => null,
}));
vi.mock("@/components/organizer/edit-match-dialog", () => ({ EditMatchDialog: () => null }));
vi.mock("@/components/organizer/active-courts", () => ({ ActiveCourts: () => null }));
vi.mock("@/components/organizer/on-deck-panel", () => ({ OnDeckPanel: () => null }));
vi.mock("@/components/organizer/swap-sheet", () => ({ SwapSheet: () => null }));
vi.mock("@/components/organizer/swap-floating-bar", () => ({ SwapFloatingBar: () => null }));
vi.mock("@/components/organizer/share-session-dialog", () => ({ ShareSessionDialog: () => null }));
vi.mock("@/components/organizer/co-organizer-share-dialog", () => ({
  CoOrganizerShareDialog: () => null,
}));
vi.mock("@/components/organizer/wait-time-monitor", () => ({ WaitTimeMonitor: () => null }));
vi.mock("@/components/organizer/match-history-panel", () => ({ MatchHistoryPanel: () => null }));
vi.mock("@/components/organizer/courtside-chrome", () => ({
  OrganizerDraftStrip: () => null,
  OrganizerOfflineBanner: () => null,
}));
vi.mock("@/components/leaderboard/leaderboard-page", () => ({ LeaderboardPage: () => null }));

vi.mock("@/app/actions/match-drafts", () => ({
  clearUnpublishedDraftsAction: vi.fn(),
}));
vi.mock("@/app/actions/profile", () => ({
  getPlayerPin: vi.fn(),
  resetPlayerPin: vi.fn(),
  updatePlayerPin: vi.fn(),
  updatePlayerSkill: vi.fn(),
}));
vi.mock("@/app/actions/repeat-pairing", () => ({
  getSessionPairCounts: vi.fn(),
  getPairMatches: vi.fn(),
}));

import { getSessionPairCounts } from "@/app/actions/repeat-pairing";
import { OrganizerDashboard } from "@/components/organizer/organizer-dashboard";

const profile = { id: ORG, display_name: "Miggy" } as unknown as Profile;
const session = {
  id: SESSION_ID,
  name: "Friday",
  is_active: true,
  auto_publish: false,
  is_auto_matchmaking_on: false,
  max_auto_drafts_override: null,
  court_time_limit_minutes: null,
} as unknown as Session;

function queueRow(playerId: string, displayName: string): QueueFullWithWaitTime {
  return {
    id: `qe-${playerId}`,
    session_id: SESSION_ID,
    player_id: playerId,
    joined_at: "2026-08-21T09:00:00.000Z",
    games_played: 0,
    status: "waiting",
    position: null,
    is_paused: false,
    paused_at: null,
    ready_at: null,
    created_at: "2026-08-21T09:00:00.000Z",
    display_name: displayName,
    skill_level: "intermediate",
    skill_level_int: 3,
    wait_minutes: 5,
    is_bottleneck: false,
    status_priority: 2,
  };
}

function matchWithOrganizer(): EnrichedMatch {
  return {
    id: "m-live",
    session_id: SESSION_ID,
    status: "in_progress",
    is_published: true,
    is_held: false,
    players: [{ player_id: ORG }, { player_id: P2 }, { player_id: "p3" }, { player_id: "p4" }],
  } as unknown as EnrichedMatch;
}

function buildData(input: {
  queue: QueueFullWithWaitTime[];
  activeMatches: EnrichedMatch[];
  organizerQueueStatus: QueueStatus | null;
}) {
  return {
    session,
    courts: [],
    queue: input.queue,
    organizerQueueStatus: input.organizerQueueStatus,
    activeMatches: input.activeMatches,
    onDeckMatches: [],
    draftMatches: [],
    inProgressMatches: input.activeMatches.filter((m) => m.status === "in_progress"),
    profiles: new Map(),
    loading: false,
    matchesRevision: 0,
    realtimeConnected: true,
    fetchCourts: vi.fn().mockResolvedValue(undefined),
    addCourt: vi.fn(),
    updateCourtStatus: vi.fn(),
    removeCourt: vi.fn(),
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
    removeFromQueue: vi.fn(),
    pausePlayer: vi.fn(),
    updateTimeLimit: vi.fn(),
    sourceCompletedAtById: new Map(),
    unlockHold: vi.fn(),
    refreshHeld: vi.fn(),
    capSaturation: null,
    dismissCapSaturation: vi.fn(),
    capSignal: { phase: null, opId: null, actorName: null },
  };
}

function renderDashboard(input: Parameters<typeof buildData>[0]) {
  hoisted.data.current = buildData(input);
  return render(<OrganizerDashboard profile={profile} session={session} />);
}

const joinButton = () => screen.queryByRole("button", { name: /join queue/i });
const BENCH = [queueRow(P2, "Ben")];

beforeEach(() => {
  vi.mocked(getSessionPairCounts).mockResolvedValue({
    success: true,
    data: { partnerships: [], opponents: [] },
  });
});

describe("OrganizerDashboard — Join Queue nudge wiring", () => {
  it("OJQ-WIRE-COURT: an organizer on an active match roster gets no banner", async () => {
    renderDashboard({
      queue: BENCH,
      activeMatches: [matchWithOrganizer()],
      organizerQueueStatus: null,
    });

    await waitFor(() => expect(screen.getByText("Ben")).toBeInTheDocument());
    expect(joinButton()).toBeNull();
  });

  it("OJQ-WIRE-PLAYING: an organizer whose own queue row is playing (view omits it) gets no banner", async () => {
    renderDashboard({
      queue: BENCH,
      activeMatches: [],
      organizerQueueStatus: "playing",
    });

    await waitFor(() => expect(screen.getByText("Ben")).toBeInTheDocument());
    expect(joinButton()).toBeNull();
  });

  it("OJQ-WIRE-QUEUED: a waiting organizer in the queue list gets no banner", async () => {
    renderDashboard({
      queue: [queueRow(ORG, "Miggy"), ...BENCH],
      activeMatches: [],
      organizerQueueStatus: "waiting",
    });

    await waitFor(() => expect(screen.getByText("Miggy")).toBeInTheDocument());
    expect(joinButton()).toBeNull();
  });

  it("OJQ-WIRE-IDLE: an organizer with no queue row and no roster sees Join Queue", async () => {
    renderDashboard({
      queue: BENCH,
      activeMatches: [],
      organizerQueueStatus: null,
    });

    await waitFor(() => expect(screen.getByText("Ben")).toBeInTheDocument());
    expect(joinButton()).toBeInTheDocument();
  });
});
