"use client";

// ============================================================
// useLeaderboard — Data + state hook for LeaderboardPage
// ============================================================
//
// Owns all fetch logic, realtime subscription, flash detection,
// monotonic sequence refs, and derived state for the leaderboard.
//
// Extracted from LeaderboardPage so:
//   - Fetch/subscription logic is testable without mounting the component
//   - The component becomes a near-pure layout renderer
//   - The flash-detection (prevIdsRef), stale-response guards
//     (fetchSessionSeq / fetchAnnualSeq), and debounced realtime
//     refetch all have locality inside this hook
//
// Params:
//   initialSessionId   — pre-selected session from props (may be null)
//   initialSessionName — display name for the pre-selected session
//   currentUserId      — logged-in user (null for unauthenticated)
//
// Note: `use-leaderboard.ts` was previously deleted during the Stadium
// refactor; this is a re-extraction with improved type exports and the
// handleClearSession / handleSessionPick named handlers added.
// ============================================================

import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import {
  getSessionLeaderboard,
  getYearLeaderboard,
  getLeaderboardYears,
  getMonthlyLeaderboard,
  getLeaderboardMonths,
  getPlayerStats,
  getPlayerMonthlyStats,
} from "@/app/actions/leaderboard";
import { createBrowserSupabaseClient } from "@/utils/supabase/client";
import { useAuthRecoveryRefetch } from "@/hooks/use-auth-recovery-refetch";
import { useClubSlug } from "@/hooks/use-club-slug";
import { useVisibilityRefresh } from "@/hooks/use-visibility-refresh";
import { subscribeToMatches } from "@/lib/realtime";
import { getAvailableLenses, momentumRows, type LeaderboardLens } from "@/lib/leaderboard-lens";
import {
  getCurrentManilaMonth,
  getCurrentManilaYear,
  isCurrentManilaMonth,
  msUntilNextManilaYear,
  type YearMonth,
} from "@/lib/month";
import type {
  AnnualLeaderboardRow,
  AnnualLeaderboardEmptyReason,
  LeaderboardRow,
  LeaderboardMonth,
} from "@/types/leaderboard";

// ── Constants ─────────────────────────────────────────────────

export const MIN_SESSION_GP = 1;
export const MIN_MONTH_GP = 8;
const YEAR_ROLLOVER_MAX_DELAY_MS = 24 * 60 * 60 * 1000;
const ANNUAL_ERROR_RETRY_MS = 30_000;

// ── Types ────────────────────────────────────────────────────

export type ScopeTab = "session" | "monthly" | "annual";

/** Session metadata used by the picker when sessionId is null */
export type LeaderboardSessionOption = {
  id: string;
  name: string;
  created_at: string;
  is_active: boolean;
};

export interface UseLeaderboardParams {
  initialSessionId?: string | null;
  initialSessionName?: string;
  currentUserId: string | null;
}

export interface UseLeaderboardResult {
  // Scope tab
  scopeTab: ScopeTab;
  setScopeTab: (tab: ScopeTab) => void;
  lens: LeaderboardLens;
  setLens: (lens: LeaderboardLens) => void;
  lenses: LeaderboardLens[];

  // Active session (may differ from initialSessionId after picker interaction)
  activeSessionId: string | null;
  activeSessionName: string | undefined;
  /** Call when user picks a session from the picker list */
  handleSessionPick: (s: LeaderboardSessionOption) => void;
  /** Call when user hits "Change session" — clears selection back to picker */
  handleClearSession: () => void;

  // Board data
  sessionRows: LeaderboardRow[];
  monthlyRows: LeaderboardRow[];
  annualRows: AnnualLeaderboardRow[];

  // Monthly scope: selected month + the months offered by the picker
  activeMonth: YearMonth;
  availableMonths: LeaderboardMonth[];
  /** Call when the user picks a month from the picker */
  handleMonthPick: (m: LeaderboardMonth) => void;

  // Annual scope: selected Manila year + selectable years (newest first)
  annualYear: number;
  availableYears: number[];
  followsCurrentYear: boolean;
  handleYearPick: (year: number) => void;
  annualEmptyReason: AnnualLeaderboardEmptyReason | null;

  // Loading / error
  sessionLoading: boolean;
  monthlyLoading: boolean;
  annualLoading: boolean;
  error: string | null;

  /**
   * Flash (new row pulse for 1.2 s): IDs of players who are new to the board
   * since the last refetch. Maintained by the hook's flash-detection logic.
   *
   * NOTE: currently not wired to StadiumLeaderboard — the component doesn't yet
   * pass this prop. Hook maintains state correctly; connecting it requires adding
   * a `flashedIds` prop to StadiumLeaderboard and passing it at the call sites.
   */
  flashedIds: Set<string>;

  // Hero card raw stats (below-threshold users)
  myStats: LeaderboardRow | null;
  myStatsLoading: boolean;

  // Derived — computed here so the component is pure layout
  activeRows: LeaderboardRow[];
  activeLoading: boolean;
  minGP: number | null;
  /** Current user's row in the qualified board (has real rank), or null */
  myRow: LeaderboardRow | null | undefined;
  handleRefresh: () => void;
}

// ── Hook ─────────────────────────────────────────────────────

/**
 * Data + state hook for the leaderboard page.
 *
 * Owns fetch, realtime subscription, flash detection, and all derived state so
 * LeaderboardPage stays a near-pure layout renderer. Switches between session-scoped
 * and annual-year views via `scopeTab`.
 */
export function useLeaderboard({
  initialSessionId,
  initialSessionName,
  currentUserId,
}: UseLeaderboardParams): UseLeaderboardResult {
  // Default tab: the live session when one is in context, else the current
  // month (the lobby's headline view — O-1).
  // Active club slug when rendered under /c/[clubSlug]/… ; null on the global
  // /leaderboard (→ all-clubs = today's behavior). Session board is club-implicit.
  const clubSlug = useClubSlug();
  const [scopeTab, setScopeTabState] = useState<ScopeTab>(initialSessionId ? "session" : "monthly");
  const [lens, setLensState] = useState<LeaderboardLens>("standings");
  const [activeSessionId, setActiveSessionId] = useState<string | null>(initialSessionId ?? null);
  const [activeSessionName, setActiveSessionName] = useState<string | undefined>(
    initialSessionName
  );
  const [sessionRows, setSessionRows] = useState<LeaderboardRow[]>([]);
  const [monthlyRows, setMonthlyRows] = useState<LeaderboardRow[]>([]);
  const [annualRows, setAnnualRows] = useState<AnnualLeaderboardRow[]>([]);
  const [annualYear, setAnnualYear] = useState<number>(() => getCurrentManilaYear());
  const [availableYears, setAvailableYears] = useState<number[]>([]);
  const [followsCurrentYear, setFollowsCurrentYear] = useState(true);
  const [annualEmptyReason, setAnnualEmptyReason] = useState<AnnualLeaderboardEmptyReason | null>(
    null
  );
  const [sessionLoading, setSessionLoading] = useState(!!initialSessionId);
  const [monthlyLoading, setMonthlyLoading] = useState(false);
  const [annualLoading, setAnnualLoading] = useState(false);
  // Monthly scope: default to the current Manila month (re-derived on mount so
  // it rolls over naturally). availableMonths populates the picker (lazy).
  const [activeMonth, setActiveMonth] = useState<YearMonth>(() => getCurrentManilaMonth());
  const [availableMonths, setAvailableMonths] = useState<LeaderboardMonth[]>([]);
  const [monthsFetched, setMonthsFetched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [flashedIds, setFlashedIds] = useState<Set<string>>(new Set());
  const [myStats, setMyStats] = useState<LeaderboardRow | null>(null);
  const [myStatsLoading, setMyStatsLoading] = useState(false);

  // ── Stale-response guards ─────────────────────────────────
  // Monotonic sequence refs (CLAUDE.md mandate): discard stale concurrent
  // fetch results so a slow-returning earlier fetch can't overwrite a
  // faster-returning later one. Critical when realtime triggers rapid refetches.
  const fetchSessionSeq = useRef(0);
  const fetchMonthlySeq = useRef(0);
  const fetchAnnualSeq = useRef(0);
  const fetchAnnualYearsSeq = useRef(0);
  const myStatsSeq = useRef(0);

  // Track previous row IDs to detect new entrants for flash effect.
  const prevIdsRef = useRef<Set<string>>(new Set());

  // ── Flash helper ──────────────────────────────────────────
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    return () => {
      if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
    };
  }, []);

  const flashNewEntrants = useCallback((rows: LeaderboardRow[]) => {
    const toFlash = new Set<string>();
    rows.forEach((r) => {
      if (!prevIdsRef.current.has(r.player_id)) toFlash.add(r.player_id);
    });
    prevIdsRef.current = new Set(rows.map((r) => r.player_id));
    if (toFlash.size === 0) return;
    setFlashedIds(toFlash);
    if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
    flashTimerRef.current = setTimeout(() => setFlashedIds(new Set()), 1200);
  }, []);

  // ── Fetch: session leaderboard ────────────────────────────
  const fetchSession = useCallback(
    async (background = false) => {
      if (!activeSessionId) return;
      const seq = ++fetchSessionSeq.current;
      if (!background) setSessionLoading(true);
      setError(null);
      const result = await getSessionLeaderboard(activeSessionId);
      // Stale-response guard: drop if a newer fetch has started.
      if (seq !== fetchSessionSeq.current) return;
      setSessionLoading(false);
      if (result.success) {
        flashNewEntrants(result.rows);
        setSessionRows(result.rows);
      } else {
        setError(result.error);
      }
    },
    [activeSessionId, flashNewEntrants]
  );

  // ── Fetch: annual leaderboard ─────────────────────────────
  const fetchAnnual = useCallback(
    async (background = false) => {
      const seq = ++fetchAnnualSeq.current;
      if (!background) setAnnualLoading(true);
      setError(null);
      try {
        const result = await getYearLeaderboard(annualYear, clubSlug);
        if (seq !== fetchAnnualSeq.current) return;
        setAnnualLoading(false);
        if (result.success) {
          setAnnualRows(result.rows);
          setAnnualEmptyReason(result.emptyReason);
        } else {
          setError(result.error);
        }
      } catch (err) {
        if (seq !== fetchAnnualSeq.current) return;
        setAnnualLoading(false);
        // A rejected server action (network drop, deploy 500) must enter the
        // same error state as a returned failure so the retry timer arms.
        setError(err instanceof Error ? err.message : "Unknown error");
      }
    },
    [annualYear, clubSlug]
  );

  const fetchAnnualYears = useCallback(async () => {
    const seq = ++fetchAnnualYearsSeq.current;
    try {
      const result = await getLeaderboardYears(clubSlug);
      if (seq !== fetchAnnualYearsSeq.current) return;
      if (result.success) {
        setAvailableYears(result.years);
      } else {
        // The board is still usable without the picker. Do not blank it for a
        // secondary metadata read; log for diagnosis and keep the current-year tab.
        console.warn("[useLeaderboard] years unavailable:", result.error);
      }
    } catch (err) {
      if (seq !== fetchAnnualYearsSeq.current) return;
      console.warn(
        "[useLeaderboard] years unavailable:",
        err instanceof Error ? err.message : "Unknown error"
      );
    }
  }, [clubSlug]);

  const checkYearRollover = useCallback((): boolean => {
    const currentYear = getCurrentManilaYear();
    if (currentYear === annualYear) return false;

    void fetchAnnualYears();
    if (!followsCurrentYear) return false;

    // Invalidate any in-flight response from the old year, then let the
    // annualYear-keyed effect fetch the new one.
    fetchAnnualSeq.current += 1;
    myStatsSeq.current += 1;
    setAnnualYear(currentYear);
    setAnnualRows([]);
    setAnnualEmptyReason(null);
    setAnnualLoading(true);
    setMyStats(null);
    setMyStatsLoading(false);
    return true;
  }, [annualYear, followsCurrentYear, fetchAnnualYears]);

  const handleYearPick = useCallback(
    (year: number) => {
      const currentYear = getCurrentManilaYear();
      if (!Number.isInteger(year) || year < 2000 || year > currentYear) return;
      const follows = year === currentYear;
      if (year === annualYear) {
        setFollowsCurrentYear(follows);
        return;
      }

      fetchAnnualSeq.current += 1;
      myStatsSeq.current += 1;
      setFollowsCurrentYear(follows);
      setAnnualYear(year);
      setAnnualRows([]);
      setAnnualEmptyReason(null);
      setAnnualLoading(true);
      setMyStats(null);
      setMyStatsLoading(false);
    },
    [annualYear]
  );

  const setScopeTab = useCallback(
    (tab: ScopeTab) => {
      if (tab !== scopeTab) setLensState("standings");
      if (tab === "annual" && scopeTab !== "annual" && !checkYearRollover()) {
        // Avoid showing the previous empty state for a frame before the
        // year-keyed fetch effect arms.
        setAnnualLoading(true);
        setAnnualEmptyReason(null);
      }
      setScopeTabState(tab);
    },
    [scopeTab, checkYearRollover]
  );

  const setLens = useCallback(
    (next: LeaderboardLens) => {
      if (!getAvailableLenses(scopeTab).includes(next)) return;
      setLensState(next);
    },
    [scopeTab]
  );

  // ── Fetch: monthly leaderboard ────────────────────────────
  // Re-memoizes on activeMonth, so switching months refetches; the seq guard
  // discards a slow prior-month result that returns after a newer pick.
  const fetchMonthly = useCallback(
    async (background = false) => {
      const seq = ++fetchMonthlySeq.current;
      if (!background) setMonthlyLoading(true);
      setError(null);
      const result = await getMonthlyLeaderboard(activeMonth.year, activeMonth.month, clubSlug);
      if (seq !== fetchMonthlySeq.current) return;
      setMonthlyLoading(false);
      if (result.success) {
        flashNewEntrants(result.rows);
        setMonthlyRows(result.rows);
      } else {
        setError(result.error);
      }
    },
    [activeMonth, flashNewEntrants, clubSlug]
  );

  // ── Initial load ──────────────────────────────────────────
  // Re-triggers when activeSessionId changes (fetchSession re-memoizes).
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    fetchSession();
  }, [fetchSession]);

  // ── Load annual on tab visit + on year change ──────────────
  useEffect(() => {
    if (scopeTab !== "annual") return;
    // If the tab sat idle across New Year, switch the selected year first.
    // State changes re-run this effect with the new annualYear.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (checkYearRollover()) return;
    void fetchAnnual();
  }, [scopeTab, checkYearRollover, fetchAnnual]);

  useEffect(() => {
    if (scopeTab !== "annual") return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void fetchAnnualYears();
  }, [scopeTab, fetchAnnualYears]);

  // Arm a lightweight rollover check for the next Manila Jan 1. The delay is
  // capped at 24h so it cannot overflow setTimeout and a sleeping tab rechecks
  // on its normal visibility refresh.
  useEffect(() => {
    if (scopeTab !== "annual") return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const arm = () => {
      if (cancelled) return;
      const delay = error
        ? ANNUAL_ERROR_RETRY_MS
        : Math.min(Math.max(msUntilNextManilaYear(), 250), YEAR_ROLLOVER_MAX_DELAY_MS);
      timer = setTimeout(() => {
        if (cancelled) return;
        const rolledOver = checkYearRollover();
        // A rollover fetch can beat the server's Manila midnight, or fail
        // transiently. Retry in the background instead of waiting for the user
        // to leave and re-enter the tab.
        if (!rolledOver && error) void fetchAnnual(true);
        arm();
      }, delay);
    };

    arm();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [scopeTab, checkYearRollover, error, fetchAnnual]);

  // ── Monthly: fetch board on tab visit + on month change ────
  // Monthly refetches when activeMonth changes, so this depends on fetchMonthly
  // (which re-memoizes per month).
  useEffect(() => {
    if (scopeTab !== "monthly") return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    fetchMonthly();
  }, [scopeTab, fetchMonthly]);

  // ── Lazy load the month picker options on first monthly visit ──
  useEffect(() => {
    if (scopeTab !== "monthly" || monthsFetched) return;
    let cancelled = false;
    getLeaderboardMonths(clubSlug).then((result) => {
      if (cancelled) return;
      setMonthsFetched(true);
      if (result.success) setAvailableMonths(result.months);
    });
    return () => {
      cancelled = true;
    };
  }, [scopeTab, monthsFetched, clubSlug]);

  // Mirror the latest board rows into refs so fetchMyStats can read them
  // without widening its dependency list (which would churn the realtime
  // subscription effect below). Synced via effect (refs are written after
  // commit, current before any handler/timer/effect calls fetchMyStats).
  const sessionRowsRef = useRef(sessionRows);
  const monthlyRowsRef = useRef(monthlyRows);
  useEffect(() => {
    sessionRowsRef.current = sessionRows;
    monthlyRowsRef.current = monthlyRows;
  }, [sessionRows, monthlyRows]);

  // ── Fetch hero card stats ─────────────────────────────────
  // Extracted as a stable callback so the realtime subscription can
  // also trigger it. Without this, a match completing while the player
  // is on the leaderboard tab would update the session rows (fetchSession)
  // but leave myStats stale until the user navigates away and back.
  const fetchMyStats = useCallback(
    async (background = false) => {
      const seq = ++myStatsSeq.current;
      if (!currentUserId) {
        setMyStatsLoading(false);
        return;
      }
      if (scopeTab === "session" && !activeSessionId) {
        setMyStats(null);
        setMyStatsLoading(false);
        return;
      }
      if (scopeTab === "annual") {
        // No below-threshold state exists on the annual board: a player with a
        // game is already "myRow", and a player without one has no stats to
        // fetch. Never call the old all-time player lookup here.
        setMyStats(null);
        setMyStatsLoading(false);
        return;
      }

      // Perf (#4 — DB audit): the hero card renders `myRow ?? myStats`, where
      // myRow is the player's row from the already-fetched board (real rank).
      // With MIN_SESSION_GP / MIN_MONTH_GP = 1, any player with ≥1 game is
      // already on that board, so re-running the full-board aggregation RPC
      // (get_session_leaderboard_public / get_monthly_leaderboard) purely to
      // pluck one row is wasted work — it doubled the heaviest read per 15 s
      // tick. Reuse the board row and skip the RPC; only players ABSENT from the
      // board (0 games → below-threshold hero state) need the fallback lookup.
      const boardRows = scopeTab === "session" ? sessionRowsRef.current : monthlyRowsRef.current;
      const onBoard = boardRows.find((r) => r.player_id === currentUserId);
      if (onBoard) {
        setMyStatsLoading(false);
        setMyStats(onBoard);
        return;
      }

      if (!background) setMyStatsLoading(true);
      const result =
        scopeTab === "monthly"
          ? await getPlayerMonthlyStats(
              currentUserId,
              activeMonth.year,
              activeMonth.month,
              clubSlug
            )
          : await getPlayerStats(currentUserId, activeSessionId!);
      // Stale-response guard: drop if a newer fetch (e.g. after a scope switch)
      // has started. Runs before loading/result so a late response can't clear a
      // loading flag or overwrite rows owned by the newer fetch.
      if (seq !== myStatsSeq.current) return;
      setMyStatsLoading(false);
      if (result.success) setMyStats(result.row);
    },
    [currentUserId, scopeTab, activeSessionId, activeMonth, clubSlug]
  );

  // Initial load + reload on scope/session change.
  useEffect(() => {
    if (!currentUserId) {
      myStatsSeq.current += 1;
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setMyStatsLoading(false);
      return;
    }
    if (scopeTab === "session" && !activeSessionId) {
      // Invalidate any in-flight hero fetch for the session being cleared, so
      // its late response cannot repopulate myStats or latch myStatsLoading.
      myStatsSeq.current += 1;
      setMyStats(null);
      setMyStatsLoading(false);
      return;
    }
    if (scopeTab === "annual") {
      myStatsSeq.current += 1;
      setMyStats(null);
      setMyStatsLoading(false);
      return;
    }
    setMyStats(null); // clear stale immediately while loading
    fetchMyStats();
  }, [currentUserId, scopeTab, activeSessionId, annualYear, fetchMyStats]);

  // ── Realtime: refetch session board + hero stats on match changes ──
  // Ref-based callback (CLAUDE.md mandate) keeps the subscription
  // stable across re-renders. Re-subscribes only when scopeTab or
  // activeSessionId actually changes.
  //
  // Debounce 500 ms collapses bursts (score submit → multiple
  // match_players updates + matches UPDATE) into one refetch.
  //
  // Only active on session scope with a real sessionId.
  const fetchSessionRef = useRef(fetchSession);
  useEffect(() => {
    fetchSessionRef.current = fetchSession;
  }, [fetchSession]);

  const fetchMonthlyRef = useRef(fetchMonthly);
  useEffect(() => {
    fetchMonthlyRef.current = fetchMonthly;
  }, [fetchMonthly]);

  const fetchMyStatsRef = useRef(fetchMyStats);
  useEffect(() => {
    fetchMyStatsRef.current = fetchMyStats;
  }, [fetchMyStats]);

  useEffect(() => {
    // Live updates ride a session's match stream. Subscribe for the active
    // session board, OR for the monthly board when viewing the CURRENT month
    // during a live session (new completed matches fall into this month).
    const liveSession = scopeTab === "session" && !!activeSessionId;
    const liveMonthly =
      scopeTab === "monthly" &&
      !!activeSessionId &&
      isCurrentManilaMonth(activeMonth.year, activeMonth.month);
    if (!liveSession && !liveMonthly) return;

    const supabase = createBrowserSupabaseClient();
    let debounce: ReturnType<typeof setTimeout> | null = null;
    const refetch = () => {
      if (debounce) clearTimeout(debounce);
      debounce = setTimeout(() => {
        if (liveSession) fetchSessionRef.current(true);
        else fetchMonthlyRef.current(true);
        fetchMyStatsRef.current(true); // keep hero card in sync with updated stats
      }, 500);
    };
    const unsubscribe = subscribeToMatches(supabase, activeSessionId!, refetch, "leaderboard");
    // Polling fallback — 15 s interval ensures the board never goes stale even
    // when anon/non-member viewers have RLS policies that filter realtime
    // `matches` events before they reach the client (mirrors the same
    // fallback in use-tv-board.ts).
    // Skip ticks while the tab is hidden — the visibility refresh below
    // reconverges the board the moment the tab comes back.
    const poll = setInterval(() => {
      if (document.visibilityState !== "visible") return;
      refetch();
    }, 15_000);
    return () => {
      if (debounce) clearTimeout(debounce);
      clearInterval(poll);
      unsubscribe();
    };
  }, [scopeTab, activeSessionId, activeMonth]);

  // ── Handlers ──────────────────────────────────────────────

  const handleSessionPick = useCallback((s: LeaderboardSessionOption) => {
    setActiveSessionId(s.id);
    setActiveSessionName(s.name);
    setSessionRows([]); // clear stale rows immediately
    setMyStats(null); // clear stale hero card data
  }, []);

  const handleClearSession = useCallback(() => {
    setActiveSessionId(null);
    setActiveSessionName(undefined);
    setSessionRows([]);
  }, []);

  const handleMonthPick = useCallback((m: LeaderboardMonth) => {
    setActiveMonth({ year: m.year, month: m.month });
    setMonthlyRows([]); // clear stale rows immediately (loading skeleton shows)
    setMyStats(null); // clear stale hero card data
  }, []);

  // Fetches only the active board; `background` suppresses the loading
  // skeleton for silent re-syncs (poll, visibility, auth recovery).
  const refreshActive = useCallback(
    (background: boolean) => {
      if (scopeTab === "session" && activeSessionId) fetchSession(background);
      else if (scopeTab === "monthly") fetchMonthly(background);
      else if (scopeTab === "annual") {
        fetchAnnual(background);
        // The selected year can stay current while the year set changes
        // (signing in, joining a club, or a past season gaining data). The
        // ordinary refresh and foreground paths must update the picker too.
        void fetchAnnualYears();
      }
    },
    [scopeTab, activeSessionId, fetchSession, fetchMonthly, fetchAnnual, fetchAnnualYears]
  );

  const handleRefresh = useCallback(() => {
    if (scopeTab === "annual" && checkYearRollover()) return;
    refreshActive(false);
  }, [scopeTab, checkYearRollover, refreshActive]);

  const handleForegroundRefresh = useCallback(() => {
    // If the year changed while this tab was asleep, checkYearRollover clears
    // the stale board and updates the year. The yearly fetch effect then loads
    // the new board; do not issue an extra fetch under the old year label.
    if (scopeTab === "annual" && checkYearRollover()) return;
    refreshActive(true);
    fetchMyStatsRef.current(true);
  }, [scopeTab, checkYearRollover, refreshActive]);

  // Re-fetch the active board + hero stats the instant the tab returns to the
  // foreground (phone unlock / tab restore). The realtime + 15 s poll above
  // only cover a live session / current month and never fire immediately on
  // unlock; this covers every board (incl. annual / past months) at once.
  // Each fetch is seq-guarded, so overlapping with the poll is safe.
  useVisibilityRefresh(() => {
    handleForegroundRefresh();
  });

  // Auth recovery → refetch the active board + hero card. The 15 s poll above
  // only covers a live session / current month; this reconverges every board
  // (incl. annual / past months) the moment a died-and-restored auth session
  // comes back, instead of waiting for the next tab-refocus.
  const authRecoveryClient = useMemo(() => createBrowserSupabaseClient(), []);
  useAuthRecoveryRefetch(authRecoveryClient, () => {
    handleForegroundRefresh();
  });

  // ── Derived state ─────────────────────────────────────────

  const lenses = useMemo(() => getAvailableLenses(scopeTab), [scopeTab]);
  const scopeRows =
    scopeTab === "session" ? sessionRows : scopeTab === "monthly" ? monthlyRows : annualRows;
  const activeRows =
    scopeTab === "session" && lens === "momentum" ? momentumRows(sessionRows) : scopeRows;
  const activeLoading =
    scopeTab === "session"
      ? sessionLoading
      : scopeTab === "monthly"
        ? monthlyLoading
        : annualLoading;
  const minGP =
    scopeTab === "session" ? MIN_SESSION_GP : scopeTab === "monthly" ? MIN_MONTH_GP : null;
  const myRow = currentUserId ? scopeRows.find((r) => r.player_id === currentUserId) : null;

  return {
    scopeTab,
    setScopeTab,
    lens,
    setLens,
    lenses,
    activeSessionId,
    activeSessionName,
    handleSessionPick,
    handleClearSession,
    sessionRows,
    monthlyRows,
    annualRows,
    activeMonth,
    availableMonths,
    handleMonthPick,
    annualYear,
    availableYears,
    followsCurrentYear,
    handleYearPick,
    annualEmptyReason,
    sessionLoading,
    monthlyLoading,
    annualLoading,
    error,
    flashedIds,
    myStats: scopeTab === "annual" ? null : myStats,
    myStatsLoading,
    activeRows,
    activeLoading,
    minGP,
    myRow,
    handleRefresh,
  };
}
