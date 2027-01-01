// ============================================================
// Matchmaking slot planning — pure helpers
// ============================================================
//
// Extracted from runEngineInternal so the replay harness can use the same
// rules production uses: dynamic cap, override ceiling, mode-dependent
// draftCount, soft-gate decision, and the per-slot pool-diversity cap.
//
// Split so production's query order does not change. The in-progress match
// count is still fetched lazily — only when softGateDecision returns
// "needs-active-count".
// ============================================================

import {
  CRITICAL_WAIT_MINUTES,
  GATE_HOLD_MINUTES,
  GATE_POOL_THRESHOLD,
  HARD_CAP_GAMES_CEILING,
  HARD_WAIT_CAP_MINUTES,
  MIN_FREE_POOL_FOR_ON_DECK,
  PLAYERS_PER_MATCH,
} from "@/lib/constants";
import {
  getDynamicDraftCap,
  isRedZonePlayer,
  type PairRuleFlags,
  type ScoredPlayer,
} from "@/lib/matchmaking-core";
import { isHeldAwaitingReadiness } from "@/lib/cross-court/derive-held-state";

export type PendingCapRow = {
  is_published: boolean;
  is_held: boolean;
  held_ready_at: string | null;
};

export function countDraftsAgainstCap(autoPublish: boolean, pendingRows: PendingCapRow[]): number {
  return autoPublish
    ? pendingRows.filter((m) => m.is_published || m.is_held).length
    : pendingRows.filter((m) => !m.is_published && !isHeldAwaitingReadiness(m)).length;
}

export function planSlots(args: {
  waitingCount: number;
  override: number | null;
  autoPublish: boolean;
  pendingRows: PendingCapRow[];
  /**
   * MATCHMAKING_DRAFT_TOTAL_CAP. Draft mode only: also bound TOTAL pending
   * matches (published on-deck + unpublished drafts + held) by the engine's own
   * dynamic cap (3/5/6 by waiting-pool size), independently of the organizer's
   * unpublished-draft override. Off unless explicitly passed/true.
   */
  draftTotalCap?: boolean;
}): {
  dynamicCap: number;
  effectiveCap: number;
  draftCount: number;
  totalPending: number;
  slotsAvailable: number;
} {
  const dynamicCap = getDynamicDraftCap(args.waitingCount);
  const effectiveCap = args.override != null ? Math.min(args.override, dynamicCap) : dynamicCap;
  const draftCount = countDraftsAgainstCap(args.autoPublish, args.pendingRows);
  const totalPending = args.pendingRows.length;
  const draftSlots = Math.max(0, effectiveCap - draftCount);
  // Draft mode only. `max_auto_drafts_override` remains a ceiling for the
  // UNPUBLISHED draft count; this is a second, independent budget on the TOTAL
  // pending set, using the dynamic 3/5/6 cap. A published on-deck match must
  // not consume the organizer's override budget (that would stop new drafts on
  // a 4-court night capped at 1 or 2), while it still counts toward the total.
  const useTotalCap = !args.autoPublish && args.draftTotalCap === true;
  const totalSlots = Math.max(0, dynamicCap - totalPending);
  return {
    dynamicCap,
    effectiveCap,
    draftCount,
    totalPending,
    slotsAvailable: useTotalCap ? Math.min(draftSlots, totalSlots) : draftSlots,
  };
}

/**
 * Soft-gate first half. "release" = generate. "needs-active-count" = fetch
 * in-progress matches; defer only when that count is > 0.
 */
export function softGateDecision(args: {
  bypassGate: boolean;
  waitingCount: number;
  maxWait: number;
}): "release" | "needs-active-count" {
  if (args.bypassGate) return "release";
  if (args.waitingCount <= 0 || args.waitingCount > GATE_POOL_THRESHOLD) return "release";
  if (args.maxWait >= CRITICAL_WAIT_MINUTES || args.maxWait >= GATE_HOLD_MINUTES) {
    return "release";
  }
  return "needs-active-count";
}

/** Pool-diversity cap from slot 2 onwards. Slot 0 is always allowed. */
export function shouldContinueSlot(args: {
  slotIndex: number;
  estimatedWaiting: number;
  bypassGate: boolean;
}): boolean {
  if (args.bypassGate || args.slotIndex === 0) return true;
  return args.estimatedWaiting >= PLAYERS_PER_MATCH + MIN_FREE_POOL_FOR_ON_DECK;
}

function isEnvFlagEnabled(env: string | undefined): boolean {
  if (env == null || env.trim() === "") return true;
  const v = env.trim().toLowerCase();
  return v !== "false" && v !== "0" && v !== "off";
}

export function isFreshnessRefreshEnabled(
  env: string | undefined = process.env.MATCHMAKING_FRESHNESS_REFRESH
): boolean {
  return isEnvFlagEnabled(env);
}

export function isNoImmediateRematchEnabled(
  env: string | undefined = process.env.MATCHMAKING_NO_IMMEDIATE_REMATCH
): boolean {
  return isEnvFlagEnabled(env);
}

export function isSharedGamesPreferenceEnabled(
  env: string | undefined = process.env.MATCHMAKING_SHARED_GAMES_PREFERENCE
): boolean {
  return isEnvFlagEnabled(env);
}

export function isLeastRematchFallbackEnabled(
  env: string | undefined = process.env.MATCHMAKING_LEAST_REMATCH_FALLBACK
): boolean {
  return isEnvFlagEnabled(env);
}

export function readPairRuleFlags(): PairRuleFlags {
  return {
    noImmediateRematch: isNoImmediateRematchEnabled(),
    sharedGamesPreference: isSharedGamesPreferenceEnabled(),
    leastRematchFallback: isLeastRematchFallbackEnabled(),
  };
}

// ─────────────────────────────────────────────────────────────
// Task 3 — MATCHMAKING_REMATCH_DEFER
// ─────────────────────────────────────────────────────────────
// The only Task 3 flag. Unlike the pair-rule flags above (unset = ON), this
// one ships OFF: an unset/empty variable is OFF. Only an explicit "on"
// (trimmed, case-insensitive) enables it, because deferring trades a served
// rematch for an idle court and the rollout is deliberate. Do NOT route this
// through isEnvFlagEnabled.
export function isRematchDeferEnabled(
  env: string | undefined = process.env.MATCHMAKING_REMATCH_DEFER
): boolean {
  return env != null && env.trim().toLowerCase() === "on";
}

// ─────────────────────────────────────────────────────────────
// MATCHMAKING_DRAFT_TOTAL_CAP — opt-in total pending budget (draft mode)
// ─────────────────────────────────────────────────────────────
// Ships OFF (explicit "on" only), like MATCHMAKING_REMATCH_DEFER. When on,
// draft-mode sessions also limit the TOTAL pending matches (published on-deck +
// unpublished drafts + held) to the engine's dynamic cap (3/5/6 by waiting-pool
// size). The organizer's max_auto_drafts_override stays a ceiling on the
// UNPUBLISHED-draft count only, so a night capped at 1–2 drafts can still
// publish and keep up to the dynamic total.
export function isDraftTotalCapEnabled(
  env: string | undefined = process.env.MATCHMAKING_DRAFT_TOTAL_CAP
): boolean {
  return env != null && env.trim().toLowerCase() === "on";
}

/**
 * A pending row can fill a free court only when it is published and READY:
 * an unpublished draft is hidden from promotion, and an unready held draft is
 * not promotable yet (held_ready_at must be stamped and due).
 */
export function isReadyPublishedPending(row: PendingCapRow, nowMs: number = Date.now()): boolean {
  if (!row.is_published) return false;
  if (!row.is_held) return true;
  if (row.held_ready_at === null) return false;
  return new Date(row.held_ready_at).getTime() <= nowMs;
}

/**
 * Task 3b's "a court needs a match" test: an `available` court outnumbers the
 * published, ready pending matches that could fill it. When it does, the
 * engine must serve the best four it has (even a rematch) rather than wait —
 * the free court would otherwise idle.
 */
export function aCourtNeedsMatch(args: {
  courts: ReadonlyArray<{ status: string }>;
  pending: ReadonlyArray<PendingCapRow>;
  nowMs?: number;
}): boolean {
  const now = args.nowMs ?? Date.now();
  const available = args.courts.filter((c) => c.status === "available").length;
  const readyPublished = args.pending.filter((m) => isReadyPublishedPending(m, now)).length;
  return available > readyPublished;
}

/**
 * Deferral never waits on the front of the queue: a Red Zone or Hard Cap
 * anchor is seated now. `isRedZonePlayer` already covers every Hard Cap wait
 * (25 >= 20), but the Hard Cap test is stated explicitly so the two tiers
 * cannot drift apart.
 */
export function anchorBlocksRematchDefer(
  anchor: Pick<ScoredPlayer, "wait_minutes" | "priorityScore" | "isPulled" | "games_played">
): boolean {
  if (anchor.isPulled) return false;
  if (isRedZonePlayer(anchor)) return true;
  const wait = anchor.wait_minutes ?? 0;
  return wait >= HARD_WAIT_CAP_MINUTES && anchor.games_played < HARD_CAP_GAMES_CEILING;
}

/**
 * D3 — may this anchor anchor an **escape hold** (Task 4)?
 *
 * An escape hold is a hold created on a rematch fallback. D3 relaxes the
 * ordinary `anchorBlocksReach` margin (17 min) to the Red Zone line: a player
 * may anchor an escape hold only while their wait is **under 20 min**. Red
 * Zone and Hard Cap players are never held — `isRedZonePlayer` is true at
 * wait >= CRITICAL_WAIT_MINUTES and at/above RED_ZONE_SCORE_FLOOR, so both
 * arms are blocked. A pulled body is never an anchor.
 */
export function anchorAllowsEscapeHold(
  anchor: Pick<ScoredPlayer, "wait_minutes" | "priorityScore" | "isPulled" | "games_played">
): boolean {
  if (anchor.isPulled) return false;
  if (isRedZonePlayer(anchor)) return false;
  const wait = anchor.wait_minutes ?? 0;
  return !(wait >= HARD_WAIT_CAP_MINUTES && anchor.games_played < HARD_CAP_GAMES_CEILING);
}

/**
 * D4 — on sessions with **2 or fewer courts**, at most **1 unready escape hold**
 * may exist. The global cap of 2 unready holds (CROSS_COURT_MAX_UNREADY_HOLDS,
 * enforced by hasFeedableCapacity) stays as it is.
 *
 * Called when an escape hold is about to be created: on a small session no
 * unready hold may already exist (so creation brings the count to at most 1);
 * on a larger session this adds nothing. `unreadyHolds === null` (a failed
 * read) blocks the creation — fail closed, an unreadable count must not
 * authorise a reservation.
 */
export function escapeHoldBlockedByD4(args: {
  courtCount: number;
  unreadyHolds: number | null;
}): boolean {
  if (args.courtCount > 2) return false;
  return args.unreadyHolds === null || args.unreadyHolds >= 1;
}

/**
 * Task 3b's after-compose decision. Defer (stop WITHOUT committing the
 * fallback) only when ALL of these hold:
 *   - the flag is explicitly on;
 *   - this is not Call Next (`bypassGate` — "fill this court now");
 *   - the four in hand is the rematch fallback (no clean four existed);
 *   - no court needs a match (otherwise a court would idle for no gain);
 *   - at least one match is in progress (something can finish and wake us up);
 *   - the anchor is not Red Zone or Hard Cap.
 * A deferral is NOT cap saturation: no cap-saturation alert is broadcast.
 */
export function shouldDeferRematchFallback(args: {
  enabled: boolean;
  bypassGate: boolean;
  rematchFallback: boolean;
  anchorIsUrgent: boolean;
  courtNeedsMatch: boolean;
  inProgressCount: number;
}): boolean {
  return (
    args.enabled &&
    !args.bypassGate &&
    args.rematchFallback === true &&
    !args.anchorIsUrgent &&
    !args.courtNeedsMatch &&
    args.inProgressCount > 0
  );
}
