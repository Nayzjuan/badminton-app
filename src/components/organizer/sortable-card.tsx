"use client";

// ============================================================
// SortableCard + OverlayCard — on-deck match card components
// ============================================================
// Extracted from on-deck-panel.tsx for single-concern isolation.
//
// SortableCard: full interactive card with dnd-kit hooks,
//   player tap, publish, and clear actions.
// OverlayCard:  pure visual clone rendered in <DragOverlay>,
//   never calls useSortable.
// ============================================================

import { useEffect, useRef, useState } from "react";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { AlertTriangle, CheckCircle, Clock, GripVertical, Trash2, Users, X } from "lucide-react";
import { TeamsGrid, type RosterPlayer } from "@/components/organizer/match-roster";
import { H2HStrip } from "@/components/organizer/h2h-strip";
import { MatchOriginTag } from "@/components/organizer/match-origin-tag";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import type { EnrichedMatch } from "@/hooks/use-organizer-data";
import type { ReuseNotice } from "@/lib/derive-reuse-notice";
import type { CapSaturationPayload } from "@/lib/broadcast";
import {
  CRITICAL_WAIT_MINUTES,
  CROSS_COURT_REST_FALLBACK_MINUTES,
  MAX_PARTNERSHIP_REPEATS,
} from "@/lib/constants";
import {
  deriveHeldState,
  formatRestCountdown,
  isHeldAwaitingReadiness,
  restRemainingMs,
  type HeldState,
} from "@/lib/cross-court/derive-held-state";
import type { SwapContext } from "./on-deck-panel";

// ── Helpers ───────────────────────────────────────────────────

function getTeams(match: EnrichedMatch): {
  teamA: RosterPlayer[];
  teamB: RosterPlayer[];
} {
  return {
    teamA: match.players
      .filter((p) => p.team === "a")
      .map((p) => ({
        player_id: p.player_id,
        display_name: p.profile.display_name,
        skill_level: p.profile.skill_level,
        vip_tag: p.profile.vip_tag,
        vip_theme: p.profile.vip_theme,
        win_streak: p.win_streak ?? 0,
      })),
    teamB: match.players
      .filter((p) => p.team === "b")
      .map((p) => ({
        player_id: p.player_id,
        display_name: p.profile.display_name,
        skill_level: p.profile.skill_level,
        vip_tag: p.profile.vip_tag,
        vip_theme: p.profile.vip_theme,
        win_streak: p.win_streak ?? 0,
      })),
  };
}

function minutesSince(dateStr: string) {
  return Math.floor((Date.now() - new Date(dateStr).getTime()) / 60_000);
}

// ── CapSaturationNotice ───────────────────────────────────────
// Extracted to avoid duplicating the same JSX in both the empty-
// state and non-empty-state render paths. Returns null when
// capSaturation is null so callers need no extra guard.

export function CapSaturationNotice({
  capSaturation,
  onDismiss,
}: {
  capSaturation: CapSaturationPayload | null;
  onDismiss?: () => void;
}) {
  if (!capSaturation) return null;

  const isRedZone = capSaturation.type === "red_zone";
  const isRematch = capSaturation.reason === "immediate_rematch";
  const isConsecutive = capSaturation.reason === "consecutive";
  const heading = isRematch
    ? "Immediate rematch blocked"
    : isConsecutive
      ? "Last partnership blocked"
      : "Partner-pair cap reached";
  const body = isRematch
    ? isRedZone
      ? `${capSaturation.anchorPlayerName} has been waiting over ${CRITICAL_WAIT_MINUTES} min, but every available group would put someone back with a player from their last game. Manual assignment needed.`
      : `Could not form a match for ${capSaturation.anchorPlayerName} — every remaining group would repeat someone's last game. Assign manually or wait for a court to finish.`
    : isConsecutive
      ? isRedZone
        ? `${capSaturation.anchorPlayerName} has been waiting over ${CRITICAL_WAIT_MINUTES} min but seating them would reuse last game's teammates. Manual assignment needed.`
        : `Could not form a match for ${capSaturation.anchorPlayerName} — remaining combinations would reuse last game's teammates. Consider a manual override or wait for ongoing matches to finish.`
      : isRedZone
        ? `${capSaturation.anchorPlayerName} has been waiting over ${CRITICAL_WAIT_MINUTES} min but all available teammates have already hit the ${MAX_PARTNERSHIP_REPEATS}-game partner cap. Manual assignment needed.`
        : `Could not form a match for ${capSaturation.anchorPlayerName} — all partner combinations have reached the ${MAX_PARTNERSHIP_REPEATS}-game cap. Consider a manual override or wait for ongoing matches to finish.`;
  const noticeLabel = isRematch
    ? "Immediate-rematch notice"
    : isConsecutive
      ? "Last-partnership notice"
      : "Partner-pair cap notice";

  return (
    <div
      role="alert"
      aria-label={noticeLabel}
      className={[
        "clip-cut-sm border animate-in slide-in-from-top-1 fade-in duration-200",
        isRedZone ? "border-cc-red/40 bg-cc-red-dim" : "border-cc-amber/35 bg-cc-amber-dim",
      ].join(" ")}
    >
      <div className="flex items-start justify-between gap-3 px-4 py-3">
        <div className="flex items-start gap-2.5 min-w-0">
          <AlertTriangle
            className={[
              "h-4 w-4 mt-0.5 shrink-0",
              isRedZone ? "text-cc-red" : "text-cc-amber",
            ].join(" ")}
          />
          <div className="min-w-0">
            <p
              className={[
                "font-command text-[9.5px] uppercase tracking-[0.13em]",
                isRedZone ? "text-cc-red" : "text-cc-amber",
              ].join(" ")}
            >
              {heading}
              {isRedZone && <span className="ml-1.5">— Urgent</span>}
            </p>
            <p className="text-[11.5px] mt-0.5 leading-relaxed text-cc-t2">{body}</p>
          </div>
        </div>
        {onDismiss && (
          <button
            onClick={onDismiss}
            aria-label={`Dismiss ${noticeLabel.toLowerCase()}`}
            className="shrink-0 p-1 transition-colors text-cc-t3 hover:text-cc-t2"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    </div>
  );
}

// ── HeldBadge ─────────────────────────────────────────────────
// Cross-court held-draft identity + state chip (Phase 7). Violet = the
// "held / diverse" identity, distinct from amber (on-deck) and teal (command).
// A stamped held_ready_at flips it to a solid READY chip. Icon + text on every
// state (never colour-only — a11y). Names the pulled body so the organizer knows
// which player is still finishing on a court.
function pulledNameOf(match: EnrichedMatch): string | null {
  const pulledId = match.pulled_player_ids[0];
  return match.players.find((p) => p.player_id === pulledId)?.profile?.display_name ?? null;
}

function HeldBadge({ match, heldState }: { match: EnrichedMatch; heldState: HeldState }) {
  if (heldState === "none") return null;
  const pulledName = pulledNameOf(match);
  const ready = heldState === "ready";
  const aria =
    heldState === "ready"
      ? "Held cross-court draft — ready to promote"
      : heldState === "holding"
        ? `Held cross-court draft — ${pulledName ?? "a player"} still on court`
        : `Held cross-court draft — ${pulledName ?? "a player"} just finished, resting`;
  const sub =
    heldState === "holding" && pulledName
      ? `· ${pulledName} on court`
      : heldState === "resting" && pulledName
        ? `· ${pulledName} just finished`
        : null;
  return (
    <span
      role="status"
      aria-label={aria}
      className={[
        "clip-cut-badge border px-2 py-0.5 inline-flex items-center gap-1 min-w-0 max-w-full",
        "font-command text-[9px] uppercase tracking-[0.10em]",
        ready
          ? "bg-emerald-600 border-emerald-500 text-white"
          : "bg-cc-violet-dim border-cc-violet/40 text-cc-violet",
      ].join(" ")}
    >
      {ready ? (
        <CheckCircle className="h-2.5 w-2.5 shrink-0" />
      ) : (
        <Clock className="h-2.5 w-2.5 shrink-0" />
      )}
      <span className="shrink-0">
        {heldState === "ready" ? "Ready" : heldState === "holding" ? "Holding" : "Resting"}
      </span>
      {sub && (
        <span className="min-w-0 truncate normal-case tracking-normal opacity-80 @max-[340px]/card:hidden">
          {sub}
        </span>
      )}
    </span>
  );
}

function RestCountdownButton({
  sourceCompletedAt,
  pulledName,
  disabled,
  onExpired,
  onUnlock,
}: {
  sourceCompletedAt: string | null;
  pulledName: string | null;
  disabled: boolean;
  onExpired: () => void;
  onUnlock: () => Promise<{ error?: string }>;
}) {
  const [now, setNow] = useState(() => Date.now());
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [unlocking, setUnlocking] = useState(false);
  const [unlockError, setUnlockError] = useState<string | null>(null);
  const expiredFired = useRef(false);

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const remaining = restRemainingMs({
    sourceCompletedAt,
    now,
    restFallbackMs: CROSS_COURT_REST_FALLBACK_MINUTES * 60_000,
  });

  useEffect(() => {
    if (remaining === 0 && !expiredFired.current) {
      expiredFired.current = true;
      onExpired();
    }
  }, [remaining, onExpired]);

  async function confirmUnlock() {
    setUnlocking(true);
    setUnlockError(null);
    const result = await onUnlock();
    setUnlocking(false);
    if (result.error) {
      setUnlockError(result.error);
      return;
    }
    setConfirmOpen(false);
  }

  const label = remaining == null ? "REST" : `REST ${formatRestCountdown(remaining)}`;

  return (
    <>
      <button
        type="button"
        onClick={() => setConfirmOpen(true)}
        disabled={disabled || unlocking}
        aria-label="Skip rest to unlock Publish"
        className="flex min-w-0 items-center justify-center gap-1.5 clip-cut-sm
                   bg-cc-violet-dim hover:bg-cc-violet/20
                   border border-cc-violet/40
                   transition-colors px-3 min-h-[44px] font-command text-[10px] uppercase tracking-[0.10em] text-cc-violet
                   disabled:opacity-50 disabled:cursor-not-allowed
                   @max-[380px]/card:flex-1"
      >
        <Clock className="h-3.5 w-3.5 shrink-0" />
        <span className="tabular-nums whitespace-nowrap">{unlocking ? "Unlocking…" : label}</span>
      </button>
      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent className="w-[calc(100%-1.5rem)] max-w-md">
          <AlertDialogHeader>
            <AlertDialogTitle>Skip rest for this draft?</AlertDialogTitle>
            <AlertDialogDescription>
              {pulledName ?? "This player"} just finished. Skipping the{" "}
              {CROSS_COURT_REST_FALLBACK_MINUTES}-minute rest unlocks Publish now. They can be
              called to a court as soon as you publish.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {unlockError && <p className="px-6 text-sm text-cc-red">{unlockError}</p>}
          <AlertDialogFooter className="flex-col sm:flex-row sm:justify-end [&>button]:min-h-11 [&>button]:w-full sm:[&>button]:w-auto">
            <AlertDialogCancel disabled={unlocking}>Wait</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                void confirmUnlock();
              }}
              disabled={unlocking}
            >
              {unlocking ? "Unlocking…" : "Unlock Publish"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

// ── ReuseBadge ────────────────────────────────────────────────
// Equity signal (early-session diversity): this draft seats players
// who are ahead on games while an equal-or-larger cohort of fresher
// players is waiting. Amber = attention in the command-center
// vocabulary. Icon + text (never colour-only — a11y). The organizer
// can still publish — this is a visibility aid, not a block.
function ReuseBadge({ notice }: { notice: ReuseNotice | null | undefined }) {
  if (!notice) return null;
  return (
    <span
      role="status"
      aria-label={
        `${notice.overMinCount} player${notice.overMinCount !== 1 ? "s" : ""} in this draft ` +
        `played more games than ${notice.fresherWaiting} fresher waiting player${notice.fresherWaiting !== 1 ? "s" : ""}`
      }
      className="clip-cut-badge inline-flex min-w-0 max-w-full items-center gap-1 border px-2 py-0.5
                 font-command text-[9px] uppercase tracking-[0.10em]
                 bg-cc-amber-dim border-cc-amber/40 text-cc-amber"
    >
      <Users className="h-2.5 w-2.5 shrink-0" />
      {notice.fresherWaiting} fresher waiting
    </span>
  );
}

// ── SortableCard ─────────────────────────────────────────────
// ALL dnd-kit wiring lives here — no prop drilling, no child
// component boundaries for refs or listeners.

interface SortableCardProps {
  match: EnrichedMatch;
  /** Position label within its own section (draft or published). */
  sectionIndex: number;
  isDraft: boolean;
  isClearing: boolean;
  isPublishing: boolean;
  /** Optimistic: true while the publish animation is in-flight. */
  isOptimisticPublished: boolean;
  error?: string;
  swapContext: SwapContext | null;
  /**
   * Non-null when this draft reuses played players while fresher players
   * wait (deriveReuseNotice). Renders the amber ReuseBadge in the header.
   */
  reuseNotice?: ReuseNotice | null;
  /** Players currently marked ready for their next call. */
  readyPlayerIds?: ReadonlySet<string>;
  /** In-progress match ids — used to tell HOLDING from RESTING. */
  inProgressMatchIds?: ReadonlySet<string>;
  /** Source match completed_at for RESTING countdown. */
  sourceCompletedAt?: string | null;
  onClear: (id: string) => void;
  onPublish: (id: string) => void;
  /**
   * Task 3a — when non-null, the draft's primary button becomes
   * "Publish & start on <court>" and calls onPublishAndStart instead of
   * onPublish. Only the first publishable draft receives it.
   */
  publishAndStartCourtName?: string | null;
  onPublishAndStart?: (id: string) => void;
  onUnlockHold?: (id: string) => Promise<{ error?: string }>;
  onHeldRefresh?: () => void;
  onPlayerTap: (ctx: Omit<SwapContext, "mode">) => void;
}

export function SortableCard({
  match,
  sectionIndex,
  isDraft,
  isClearing,
  isPublishing,
  isOptimisticPublished,
  error,
  swapContext,
  reuseNotice = null,
  readyPlayerIds,
  inProgressMatchIds,
  sourceCompletedAt = null,
  onClear,
  onPublish,
  publishAndStartCourtName = null,
  onPublishAndStart,
  onUnlockHold,
  onHeldRefresh,
  onPlayerTap,
}: SortableCardProps) {
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: match.id });

  const { teamA, teamB } = getTeams(match);
  const mins = minutesSince(match.created_at);
  const roster = [...teamA, ...teamB];
  const readyCount = readyPlayerIds
    ? roster.filter((player) => readyPlayerIds.has(player.player_id)).length
    : 0;

  const style = {
    transform: CSS.Translate.toString(transform),
    transition,
    opacity: isDragging ? 0.3 : 1,
    zIndex: isDragging ? 50 : 1,
  };

  // ── Derive swap visual state for this card ─────────────────
  const isPickingMode = swapContext?.mode === "picking";
  const selectedPlayerId =
    isPickingMode && swapContext.matchId === match.id ? swapContext.outPlayerId : undefined;
  const isSwapModeActive = isPickingMode;

  // Optimistic transition: once the organizer clicks Publish the card
  // visually transitions from draft (dashed) to published (solid) even
  // before the server round-trip completes.
  const effectivelyDraft = isDraft && !isOptimisticPublished;

  // Cross-court held drafts are not publishable until held_ready_at is stamped —
  // see isHeldAwaitingReadiness for why that is true in BOTH unready states. The
  // button used to render unguarded, so the organizer was offered an action that
  // could only fail (CONFLICT) or produce a stuck on-deck match. Clear stays
  // available: abandoning the hold is the one thing they CAN legitimately do.
  const awaitingHold = isHeldAwaitingReadiness(match);
  const heldState = deriveHeldState({
    isHeld: match.is_held,
    heldReadyAt: match.held_ready_at,
    sourceStillPlaying:
      match.pulled_from_match_id != null &&
      (inProgressMatchIds?.has(match.pulled_from_match_id) ?? false),
  });
  const pulledId = match.pulled_player_ids[0] ?? null;
  const pulledName = pulledNameOf(match);

  // Build SwapContext from a player row tap.
  function handlePlayerTap(player: RosterPlayer, team: "a" | "b") {
    onPlayerTap({
      matchId: match.id,
      sessionId: match.session_id,
      outPlayerId: player.player_id,
      outTeam: team,
      outPlayerName: player.display_name,
      outPlayerSkill: player.skill_level,
      currentPlayers: match.players.map((p) => ({
        player_id: p.player_id,
        skill_level: p.profile.skill_level,
        display_name: p.profile.display_name,
      })),
    });
  }

  return (
    // Outer wrapper carries drop-shadow (clip-path on inner clips box-shadow)
    <div
      ref={setNodeRef}
      style={{
        ...style,
        filter: !effectivelyDraft
          ? selectedPlayerId
            ? "drop-shadow(0 4px 16px var(--cc-accent-glow))"
            : "drop-shadow(0 0 12px var(--cc-accent-glow))"
          : undefined,
      }}
    >
      <div
        className={[
          "relative @container/card clip-cut border-2 overflow-hidden",
          // Animate the border/bg change for the publish transition
          "transition-colors duration-[250ms] ease-out",
          // Draft: dashed slate border — indicates "hidden from players"
          // Published: solid teal border + corner accent + scan shimmer
          effectivelyDraft
            ? match.is_held
              ? "border-dashed border-cc-violet/50 bg-cc-violet-dim"
              : "border-dashed border-cc-border bg-cc-bg-2"
            : selectedPlayerId
              ? "border-cc-accent/80 bg-cc-bg-2 cc-corner-accent cc-scan"
              : "border-cc-deck-border bg-cc-bg-2 cc-corner-accent cc-scan",
        ].join(" ")}
      >
        {/* ── Card header row ────────────────────────────────── */}
        <div
          className={[
            "flex items-center gap-1 px-2 py-2.5 border-b transition-colors duration-[250ms] ease-out",
            effectivelyDraft
              ? "bg-cc-bg-3 border-cc-border"
              : "bg-cc-accent-dim border-cc-accent/20",
          ].join(" ")}
        >
          {/* DRAG HANDLE */}
          <div
            ref={setActivatorNodeRef}
            {...attributes}
            {...listeners}
            suppressHydrationWarning
            className="touch-none select-none cursor-grab active:cursor-grabbing
                     flex items-center justify-center p-1 rounded
                     hover:bg-cc-accent/10 transition-colors"
            aria-label="Drag to reorder"
          >
            <GripVertical
              className={[
                "h-5 w-5 shrink-0 transition-colors duration-[250ms]",
                effectivelyDraft ? "text-cc-t3" : "text-cc-accent",
              ].join(" ")}
            />
          </div>

          {/* Label + badges + origin tag */}
          <div className="pointer-events-none select-none flex flex-1 items-center justify-between gap-1 min-w-0 pl-1">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              {effectivelyDraft ? (
                <span className="shrink-0 text-sm font-bold text-cc-t2">
                  Draft #{sectionIndex + 1}
                </span>
              ) : (
                <span className="shrink-0 font-command text-[11px] uppercase tracking-[0.16em] text-cc-accent-text">
                  On Deck #{sectionIndex + 1}
                </span>
              )}
              {match.is_mixed_level && (
                <span
                  className="clip-cut-badge border px-2 py-0.5
                            font-command text-[9px] uppercase tracking-[0.10em]
                            bg-cc-accent-dim border-cc-accent/35 text-cc-accent-text"
                >
                  Mixed Level
                </span>
              )}
              {!match.is_held && <MatchOriginTag classification={match.final_classification} />}
              <HeldBadge match={match} heldState={heldState} />
              {match.is_held && match.final_classification.endsWith("_modified") && (
                <span className="font-command text-[9px] uppercase tracking-[0.10em] text-cc-t3">
                  Edited
                </span>
              )}
              <ReuseBadge notice={reuseNotice} />
            </div>
            <div className="flex shrink-0 flex-col items-end gap-0.5">
              {readyCount > 0 && (
                <span
                  className="font-command text-[9px] font-bold uppercase tracking-[0.10em] text-cc-accent"
                  aria-label={`${readyCount} of ${roster.length} players ready`}
                >
                  {readyCount}/{roster.length} ready
                </span>
              )}
              <span
                className={[
                  "text-xs font-medium transition-colors duration-[250ms]",
                  effectivelyDraft ? "text-cc-t3" : "text-cc-t2",
                ].join(" ")}
              >
                {mins === 0 ? "Just formed" : `${mins}m ago`}
              </span>
            </div>
          </div>
        </div>

        {/* ── Teams grid ─────────────────────────────────────── */}
        <TeamsGrid
          teamA={teamA}
          teamB={teamB}
          onPlayerTap={handlePlayerTap}
          selectedPlayerId={selectedPlayerId}
          isSwapModeActive={isSwapModeActive}
          heldPlayerId={match.is_held ? pulledId : null}
          readyPlayerIds={readyPlayerIds}
          labelA="Your Team"
          labelB="Opponents"
        />

        {/* ── H2H record strip ─────────────────────────────────── */}
        <H2HStrip
          teamAIds={teamA.map((p) => p.player_id)}
          teamBIds={teamB.map((p) => p.player_id)}
          sessionId={match.session_id}
        />

        {/* ── Footer ──────────────────────────────────────────── */}
        <div className="flex items-center justify-between gap-2 border-t border-cc-border bg-cc-bg-3 px-3 py-2 @max-[380px]/card:flex-col @max-[380px]/card:items-stretch">
          <p className="min-w-0 truncate text-xs text-cc-t3 @max-[380px]/card:whitespace-normal">
            {effectivelyDraft
              ? heldState === "holding"
                ? `Hidden from players — waiting for ${pulledName ?? "the pulled player"} to finish`
                : heldState === "resting"
                  ? "Publish unlocks after rest — tap the timer to skip"
                  : "Hidden from players — publish to reveal"
              : isPickingMode && selectedPlayerId
                ? "Tap another player to swap"
                : "Tap any player to start a swap"}
          </p>

          <div className="flex shrink-0 items-center gap-2 @max-[380px]/card:w-full">
            {effectivelyDraft && heldState === "resting" && onUnlockHold && (
              <RestCountdownButton
                sourceCompletedAt={sourceCompletedAt}
                pulledName={pulledName}
                disabled={isPickingMode}
                onExpired={() => onHeldRefresh?.()}
                onUnlock={() => onUnlockHold(match.id)}
              />
            )}
            {/* Publish button — drafts only, and never while a hold is unready. */}
            {effectivelyDraft && !awaitingHold && (
              <button
                onClick={() => {
                  if (publishAndStartCourtName && onPublishAndStart) onPublishAndStart(match.id);
                  else onPublish(match.id);
                }}
                disabled={isPublishing || isPickingMode}
                className="flex min-w-0 items-center justify-center gap-1.5 clip-cut-sm
                         bg-cc-accent hover:bg-cc-accent/90
                         border border-cc-accent/50
                         transition-colors px-3 min-h-[44px] font-command text-[10px] uppercase tracking-[0.10em] text-cc-btn-on-accent
                         disabled:opacity-50 disabled:cursor-not-allowed
                         @max-[380px]/card:flex-1"
              >
                <CheckCircle className="h-3.5 w-3.5 shrink-0" />
                {isPublishing
                  ? "Publishing…"
                  : publishAndStartCourtName
                    ? `Publish & start on ${publishAndStartCourtName}`
                    : "Publish"}
              </button>
            )}

            {/* Clear button */}
            <button
              onClick={() => onClear(match.id)}
              disabled={isClearing || isPickingMode}
              className="flex min-w-0 shrink-0 items-center justify-center gap-1.5 clip-cut-sm border border-cc-red/30
                       bg-cc-red-dim px-3 min-h-[44px] font-command text-[10px] uppercase tracking-[0.10em] text-cc-red
                       hover:bg-cc-red/20
                       disabled:opacity-50 disabled:cursor-not-allowed transition-colors
                       @max-[380px]/card:flex-1"
            >
              <Trash2 className="h-4 w-4 shrink-0" />
              {isClearing ? "Clearing…" : "Clear"}
            </button>
          </div>
        </div>

        {/* ── Inline error ───────────────────────────────────── */}
        {error && <p className="px-4 pb-2 text-xs text-cc-red">{error}</p>}
      </div>
    </div>
  );
}

// ── OverlayCard — pure visual, NO dnd hooks ──────────────────
// Rendered inside <DragOverlay>. Never calls useSortable.

export function OverlayCard({
  match,
  sectionIndex,
  isDraft,
}: {
  match: EnrichedMatch;
  sectionIndex: number;
  isDraft: boolean;
}) {
  const { teamA, teamB } = getTeams(match);
  const mins = minutesSince(match.created_at);

  return (
    <div
      className={[
        "relative clip-cut border-2 overflow-hidden rotate-1",
        isDraft
          ? "border-dashed border-cc-border bg-cc-bg-2"
          : "border-cc-deck-border bg-cc-bg-2 cc-corner-accent cc-scan",
      ].join(" ")}
      style={{
        filter: isDraft ? undefined : "drop-shadow(0 8px 24px var(--cc-accent-glow))",
      }}
    >
      <div
        className={[
          "flex items-center gap-1 px-2 py-2.5 border-b",
          isDraft ? "bg-cc-bg-3 border-cc-border" : "bg-cc-accent-dim border-cc-accent/20",
        ].join(" ")}
      >
        <div className="touch-none select-none cursor-grabbing flex items-center justify-center p-1 rounded">
          <GripVertical
            className={["h-5 w-5 shrink-0", isDraft ? "text-cc-t3" : "text-cc-accent"].join(" ")}
          />
        </div>
        <div className="pointer-events-none select-none flex flex-1 items-center justify-between min-w-0 pl-1">
          <div className="flex items-center gap-2 min-w-0">
            {isDraft ? (
              <span className="text-sm font-bold text-cc-t2">Draft #{sectionIndex + 1}</span>
            ) : (
              <span className="font-command text-[11px] uppercase tracking-[0.16em] text-cc-accent-text">
                On Deck #{sectionIndex + 1}
              </span>
            )}
            {match.is_mixed_level && (
              <span className="rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider bg-cc-accent-dim border-cc-accent/35 text-cc-accent-text">
                Mixed Level
              </span>
            )}
            <MatchOriginTag classification={match.final_classification} />
          </div>
          <span
            className={["text-xs font-medium shrink-0", isDraft ? "text-cc-t3" : "text-cc-t2"].join(
              " "
            )}
          >
            {mins === 0 ? "Just formed" : `${mins}m ago`}
          </span>
        </div>
      </div>

      <TeamsGrid teamA={teamA} teamB={teamB} labelA="Your Team" labelB="Opponents" />

      <div className="px-3 py-2 bg-cc-bg-3 border-t border-cc-border flex items-center justify-between gap-2">
        <p className="text-xs text-cc-t3">
          {isDraft ? "Hidden from players — publish to reveal" : "Tap any player to start a swap"}
        </p>
        <button
          disabled
          className="flex shrink-0 items-center gap-1.5 rounded-lg border border-cc-red/30 bg-cc-red-dim px-3 min-h-[44px] text-xs font-semibold text-cc-red opacity-50 cursor-not-allowed"
        >
          <Trash2 className="h-4 w-4" />
          Clear
        </button>
      </div>
    </div>
  );
}
