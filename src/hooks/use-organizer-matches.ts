"use client";

// ============================================================
// useOrganizerMatches — active match state, subscriptions, actions
// ============================================================

import React, { useCallback, useEffect, useMemo, useRef } from "react";
import type { MutableRefObject } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import { useEnrichedMatches, type EnrichedMatch } from "@/hooks/use-enriched-matches";
import { subscribeToMatches, subscribeToMatchPlayers } from "@/lib/realtime";
import { trailingDebounce } from "@/lib/trailing-debounce";
import { REALTIME_REFETCH_DEBOUNCE_MS } from "@/lib/constants";
import { isHeldAwaitingReadiness } from "@/lib/cross-court/derive-held-state";
import {
  callNextMatch as callNextMatchAction,
  type MatchmakingResult,
} from "@/app/actions/matchmaking";
import {
  endMatchAction,
  cancelMatchAction,
  createManualMatchAction,
} from "@/app/actions/match-lifecycle";
import type { MatchActionCode } from "@/app/actions/_shared";
import {
  clearOnDeckMatch as clearOnDeckMatchAction,
  reorderOnDeckMatches as reorderOnDeckMatchesAction,
  publishMatchAction,
  publishAllDraftMatchesAction,
  refreshHeldReadiness,
  unlockHeldDraftReadiness,
} from "@/app/actions/match-drafts";
import {
  swapPlayerInMatch as swapPlayerInMatchAction,
  swapMatchPlayers as swapMatchPlayersAction,
  type SwapResult,
  type SwapMatchPlayersResult,
} from "@/app/actions/swap-player";
import type { Court, Profile } from "@/types/database";

/**
 * Factory for thin server-action wrappers (matches context).
 */
function useAction<TArgs extends unknown[]>(
  action: (...args: TArgs) => Promise<{ success: boolean; message?: string; error?: string }>,
  refreshers: (() => Promise<void>)[],
  deps: React.DependencyList
): (...args: TArgs) => Promise<{ error?: string }> {
  return useCallback(
    async (...args: TArgs): Promise<{ error?: string }> => {
      try {
        const result = await action(...args);
        if (!result.success) return { error: result.message ?? result.error ?? "Action failed" };
        await Promise.all(refreshers.map((r) => r()));
        return {};
      } catch (err) {
        return { error: err instanceof Error ? err.message : "Action failed" };
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    deps
  );
}

/**
 * Manages active match state, subscriptions, and the full match lifecycle action set.
 *
 * Composes `useEnrichedMatches` for the data layer and wraps every match server
 * action via the `useAction` factory so OrganizerDashboard stays a pure layout
 * renderer. Separating match actions from queue/court actions keeps each sub-hook
 * independently testable.
 */
export function useOrganizerMatches(
  sessionId: string,
  supabase: SupabaseClient<Database>,
  courtsRef: MutableRefObject<Court[]>,
  onProfilesLoaded: (profileMap: Map<string, Profile>) => void,
  fetchCourts: () => Promise<void>,
  fetchQueue: () => Promise<void>,
  onChannelStatusMatches?: (channelId: string, connected: boolean) => void,
  onChannelStatusMatchPlayers?: (channelId: string, connected: boolean) => void
): {
  activeMatches: EnrichedMatch[];
  setActiveMatches: React.Dispatch<React.SetStateAction<EnrichedMatch[]>>;
  fetchActiveMatches: () => Promise<void>;
  onDeckMatches: EnrichedMatch[];
  draftMatches: EnrichedMatch[];
  publishedOnDeckMatches: EnrichedMatch[];
  inProgressMatches: EnrichedMatch[];
  loading: boolean;
  /**
   * Monotonic counter — ticks on every `matches` / `match_players` realtime
   * event and immediately after any mutation that adds or removes a committed
   * match. Consumers that need to re-derive from the DB (e.g. the repeat-pairing
   * counts) key off this instead of opening their own realtime channel:
   * useOrganizerSession's health check expects exactly REALTIME_CHANNEL_COUNT
   * channels, so a sixth subscription would permanently break `realtimeConnected`.
   */
  matchesRevision: number;
  callNextMatch: (courtId: string) => Promise<MatchmakingResult>;
  /**
   * `confirmDuplicate` re-sends a create the server softly refused because these
   * same players already have a completed match in this session inside the recent
   * window. The refusal comes back as `duplicateMessage` (never `error`) so the
   * caller is forced to distinguish "ask and maybe retry" from "this failed" —
   * rendering it as an error would leave the organizer with no way through.
   */
  createManualMatch: (
    teamA: string[],
    teamB: string[],
    confirmDuplicate?: boolean
  ) => Promise<{ error?: string; duplicateMessage?: string }>;
  /**
   * `code` is forwarded verbatim from the server action rather than reduced to
   * a boolean here. "someone scored it first" and "someone cancelled it" are
   * both reasons the organizer's submit bounced, but they need opposite copy —
   * one says a score was kept, the other says no score exists — so the caller
   * has to be able to tell them apart. Reducing them at this layer is what
   * makes a wrong toast unavoidable downstream.
   */
  endMatch: (
    matchId: string,
    teamAScore: number,
    teamBScore: number
  ) => Promise<{ error?: string; code?: MatchActionCode }>;
  cancelMatch: (matchId: string) => Promise<{ error?: string }>;
  clearOnDeckMatch: (matchId: string) => Promise<{ error?: string }>;
  reorderOnDeckMatches: (orderedMatchIds: string[]) => Promise<{ error?: string }>;
  publishMatch: (matchId: string) => Promise<{ error?: string }>;
  publishAllDrafts: () => Promise<{
    error?: string;
    message?: string;
    publishedCount?: number;
    skippedCount?: number;
  }>;
  swapPlayer: (matchId: string, outPlayerId: string, inPlayerId: string) => Promise<SwapResult>;
  swapMatchPlayers: (
    aMatchId: string,
    aPlayerId: string,
    bMatchId: string,
    bPlayerId: string,
    sessionId: string
  ) => Promise<SwapMatchPlayersResult>;
  sourceCompletedAtById: ReadonlyMap<string, string>;
  unlockHold: (matchId: string) => Promise<{ error?: string }>;
  refreshHeld: () => Promise<void>;
} {
  const { activeMatches, setActiveMatches, fetchActiveMatches } = useEnrichedMatches(
    supabase,
    sessionId,
    courtsRef,
    { includeDrafts: true, onProfilesLoaded }
  );

  // ── Initial load ──────────────────────────────────────────────
  const [loading, setLoadingState] = React.useState(true);
  useEffect(() => {
    fetchActiveMatches().then(() => setLoadingState(false));
  }, [fetchActiveMatches]);

  // ── Committed-match revision ──────────────────────────────────
  // See the `matchesRevision` doc on the return type. `setMatchesRevision`
  // is a stable dispatcher, so bumping it inside the subscription effect
  // below does NOT touch that effect's dep array — channel stability holds.
  const [matchesRevision, setMatchesRevision] = React.useState(0);
  const bumpMatchesRevision = useCallback(() => setMatchesRevision((n) => n + 1), []);
  // Async shim so the bump can join a `useAction` refresher list.
  const bumpMatchesRevisionAsync = useCallback(async () => {
    setMatchesRevision((n) => n + 1);
  }, []);

  // ── Stable refs for subscriptions ────────────────────────────
  const fetchActiveMatchesRef = useRef(fetchActiveMatches);
  useEffect(() => {
    fetchActiveMatchesRef.current = fetchActiveMatches;
  }, [fetchActiveMatches]);

  // ── Realtime subscriptions ────────────────────────────────────
  // ONE debouncer shared by both streams, because both drive the SAME target:
  // a matchesRevision bump (which re-runs usePairCounts over in queue-control)
  // plus a full fetchActiveMatches — two round trips per event, un-debounced.
  //
  // One organizer action fans out into many rows. Each draft is 1 `matches` row
  // + 4 `match_players` rows, so a draft-cap regeneration at the deepest cap
  // (MAX_AUTO_DRAFTS_XLARGE = 6) delivers ~54 events: 24 match_players DELETEs on
  // the clear (that channel is unfiltered and Realtime skips RLS on DELETE; the 6
  // matches DELETEs are dropped by the PK-only OLD-row filter), then 6 + 24
  // INSERTs on the rebuild. An identity merge repoints every match_players row a
  // player ever had. At two round trips each that is ~108 requests from a single
  // tab, all collapsing to the same final state. `useSessionData` and
  // `useMatchHistory` already debounce for exactly this reason; these two
  // subscriptions were simply never converted.
  //
  // Sharing ONE debouncer (rather than one each) is deliberate: a match INSERT
  // and its four match_players INSERTs are the same logical event, so they must
  // collapse into a single refetch, not two.
  useEffect(() => {
    const matchesDeb = trailingDebounce(() => {
      bumpMatchesRevision();
      void fetchActiveMatchesRef.current();
    }, REALTIME_REFETCH_DEBOUNCE_MS);

    const unsubMatches = subscribeToMatches(
      supabase,
      sessionId,
      matchesDeb.run,
      undefined,
      onChannelStatusMatches
    );
    const unsubMatchPlayers = subscribeToMatchPlayers(
      supabase,
      sessionId,
      matchesDeb.run,
      undefined,
      onChannelStatusMatchPlayers
    );
    return () => {
      matchesDeb.cancel();
      unsubMatches();
      unsubMatchPlayers();
    };
  }, [
    supabase,
    sessionId,
    onChannelStatusMatches,
    onChannelStatusMatchPlayers,
    bumpMatchesRevision,
  ]);

  // ── Derived match lists ───────────────────────────────────────
  const onDeckMatches = useMemo(
    () => activeMatches.filter((m) => m.status === "pending"),
    [activeMatches]
  );
  const draftMatches = useMemo(() => onDeckMatches.filter((m) => !m.is_published), [onDeckMatches]);
  const publishedOnDeckMatches = useMemo(
    () => onDeckMatches.filter((m) => m.is_published),
    [onDeckMatches]
  );
  const inProgressMatches = useMemo(
    () => activeMatches.filter((m) => m.status === "in_progress"),
    [activeMatches]
  );

  const [sourceCompletedAtById, setSourceCompletedAtById] = React.useState<Map<string, string>>(
    () => new Map()
  );

  useEffect(() => {
    const inProgressIds = new Set(inProgressMatches.map((m) => m.id));
    const sourceIds = [
      ...new Set(
        draftMatches
          .filter(
            (m) =>
              isHeldAwaitingReadiness(m) &&
              m.pulled_from_match_id &&
              !inProgressIds.has(m.pulled_from_match_id)
          )
          .map((m) => m.pulled_from_match_id as string)
      ),
    ];
    if (sourceIds.length === 0) {
      return;
    }
    let cancelled = false;
    void supabase
      .from("matches")
      .select("id, completed_at")
      .in("id", sourceIds)
      .then(({ data, error }) => {
        if (cancelled || error || !data) return;
        const next = new Map<string, string>();
        for (const row of data) {
          if (row.completed_at) next.set(row.id, row.completed_at);
        }
        setSourceCompletedAtById(next);
      });
    return () => {
      cancelled = true;
    };
  }, [draftMatches, inProgressMatches, supabase]);

  // ── Match actions ─────────────────────────────────────────────

  const callNextMatch = useCallback(
    async (courtId: string): Promise<MatchmakingResult> => {
      const result = await callNextMatchAction(sessionId, courtId);
      await Promise.all([fetchCourts(), fetchActiveMatches()]);
      bumpMatchesRevision();
      return result;
    },
    [sessionId, fetchCourts, fetchActiveMatches, bumpMatchesRevision]
  );

  const createManualMatch = useCallback(
    async (teamA: string[], teamB: string[], confirmDuplicate = false) => {
      const result = await createManualMatchAction(sessionId, teamA, teamB, confirmDuplicate);
      if (result.code === "duplicate_roster") return { duplicateMessage: result.message };
      if (!result.success) return { error: result.message };
      await Promise.all([fetchQueue(), fetchActiveMatches()]);
      bumpMatchesRevision();
      return {};
    },
    [sessionId, fetchQueue, fetchActiveMatches, bumpMatchesRevision]
  );

  const endMatch = useCallback(
    async (matchId: string, teamAScore: number, teamBScore: number) => {
      const result = await endMatchAction(matchId, teamAScore, teamBScore);
      if (!result.success) {
        // Refetch on failure too. The most common failure here is losing the
        // race to a player who submitted the same match a moment earlier, and
        // in that case the board this modal was opened from is now wrong — the
        // court is free and the match has moved to history. Returning early
        // without refetching (what this did before) left the organizer looking
        // at a match that no longer exists, which invites recording it again.
        // fetchQueue belongs here for the same reason: the winner already
        // requeued the roster, and Match Control's Join Queue banner would
        // otherwise keep treating a now-waiting organizer as idle.
        await Promise.all([fetchCourts(), fetchQueue(), fetchActiveMatches()]);
        return { error: result.message, code: result.code };
      }
      await Promise.all([fetchCourts(), fetchQueue(), fetchActiveMatches()]);
      return {};
    },
    [fetchCourts, fetchQueue, fetchActiveMatches]
  );

  // Cancel drops the match out of COMMITTED_MATCH_STATUSES, so the pair
  // counts change — bump alongside the refetch rather than waiting for the
  // realtime echo. fetchQueue is required: a cancelled in-progress roster
  // returns to waiting, and Match Control's Join Queue banner keys off that
  // list — courts + matches alone leave a playing organizer looking idle.
  const cancelMatch = useAction(
    cancelMatchAction,
    [fetchCourts, fetchQueue, fetchActiveMatches, bumpMatchesRevisionAsync],
    [fetchCourts, fetchQueue, fetchActiveMatches, bumpMatchesRevisionAsync]
  );

  // Clearing an on-deck/draft match cancels it — same reasoning as above
  // (unpublished drafts are inside COMMITTED_MATCH_STATUSES).
  const clearOnDeckMatch = useAction(
    clearOnDeckMatchAction,
    [fetchQueue, fetchActiveMatches, bumpMatchesRevisionAsync],
    [fetchQueue, fetchActiveMatches, bumpMatchesRevisionAsync]
  );

  const reorderOnDeckMatches = useCallback(
    async (orderedMatchIds: string[]) => {
      const result = await reorderOnDeckMatchesAction(sessionId, orderedMatchIds);
      if (!result.success) return { error: result.message };
      return {};
    },
    [sessionId]
  );

  const publishMatch = useCallback(async (matchId: string): Promise<{ error?: string }> => {
    const result = await publishMatchAction(matchId);
    return result.success ? {} : { error: result.message };
  }, []);

  // `skippedCount` + `message` are forwarded on the SUCCESS path too: the bulk
  // publish reports partial failure as success-with-skips, so collapsing the
  // result to { publishedCount } (as this used to) discarded the only signal the
  // panel had that some drafts did not publish.
  const publishAllDrafts = useCallback(async (): Promise<{
    error?: string;
    message?: string;
    publishedCount?: number;
    skippedCount?: number;
  }> => {
    const result = await publishAllDraftMatchesAction(sessionId);
    return result.success
      ? {
          publishedCount: result.publishedCount,
          skippedCount: result.skippedCount,
          message: result.message,
        }
      : { error: result.message };
  }, [sessionId]);

  const swapPlayer = useCallback(
    async (matchId: string, outPlayerId: string, inPlayerId: string): Promise<SwapResult> => {
      const result = await swapPlayerInMatchAction(matchId, outPlayerId, inPlayerId);
      await Promise.all([fetchQueue(), fetchActiveMatches()]);
      bumpMatchesRevision();
      return result;
    },
    [fetchQueue, fetchActiveMatches, bumpMatchesRevision]
  );

  const swapMatchPlayers = useCallback(
    async (
      aMatchId: string,
      aPlayerId: string,
      bMatchId: string,
      bPlayerId: string,
      sId: string
    ): Promise<SwapMatchPlayersResult> => {
      const result = await swapMatchPlayersAction(aMatchId, aPlayerId, bMatchId, bPlayerId, sId);
      await fetchActiveMatches();
      bumpMatchesRevision();
      return result;
    },
    [fetchActiveMatches, bumpMatchesRevision]
  );

  const unlockHold = useCallback(
    async (matchId: string): Promise<{ error?: string }> => {
      const result = await unlockHeldDraftReadiness(matchId, sessionId);
      if (!result.success) return { error: result.message ?? "Unlock failed" };
      await fetchActiveMatches();
      return {};
    },
    [sessionId, fetchActiveMatches]
  );

  const refreshHeld = useCallback(async () => {
    const result = await refreshHeldReadiness(sessionId);
    if (result.success) await fetchActiveMatches();
  }, [sessionId, fetchActiveMatches]);

  return {
    activeMatches,
    setActiveMatches,
    fetchActiveMatches,
    onDeckMatches,
    draftMatches,
    publishedOnDeckMatches,
    inProgressMatches,
    loading,
    matchesRevision,
    callNextMatch,
    createManualMatch,
    endMatch,
    cancelMatch,
    clearOnDeckMatch,
    reorderOnDeckMatches,
    publishMatch,
    publishAllDrafts,
    swapPlayer,
    swapMatchPlayers,
    sourceCompletedAtById,
    unlockHold,
    refreshHeld,
  };
}
