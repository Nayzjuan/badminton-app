"use client";

// ============================================================
// match-roster.tsx — Shared player roster sub-components
// ============================================================
// Replaces BadmintonCourt in both OnDeckPanel and ActiveCourts
// with a CSS-grid roster layout:
//
//   col 1 (1fr)   │ col 2 (40px) │ col 3 (1fr)
//   ──────────────┼──────────────┼──────────────
//   row 1  label  │              │ label
//   row 2  A[0]   │    [VS]      │ B[0]
//   row 3  A[1]   │   (span 2)   │ B[1]
//
// Each player row is two lines:
//   Line 1 — "Name | TAG"   (name shrinks, tag always visible)
//   Line 2 — skill dot · abbreviation · optional swap icon
//
// Exported:
//   TeamsGrid       — the full 3-col grid
//   RosterPlayer    — shared player data shape
// ============================================================

import { useRef, useState } from "react";
import { ArrowLeftRight, Check, Flame } from "lucide-react";
import { VipTag } from "@/components/ui/vip-tag";
import { SKILL_META } from "@/lib/constants";
import type { SkillLevel } from "@/types/database";

// ── Types ──────────────────────────────────────────────────────

export interface RosterPlayer {
  player_id: string;
  display_name: string;
  skill_level: SkillLevel;
  /** VIP display label (e.g. "MVP"). null = no tag shown. */
  vip_tag?: string | null;
  /** VIP theme key (e.g. "cyber-neon"). Must pair with vip_tag. */
  vip_theme?: string | null;
  /** Current session win streak. 0 = no streak. Used for streak indicator (≥3). */
  win_streak?: number;
}

// ── Skill config (dark only) ────────────────────────────────────
// SKILL_META (from constants.ts) handles the themed light/dark dot colors.
// SKILL_CONFIG_DARK covers the always-dark navy court visualization where
// dot → text color only, matching the preview spec.
// ADV/U.INT → amber, INT/L.INT → teal, L.ADV → blue, BEG → muted
const SKILL_CONFIG_DARK: Record<SkillLevel, { color: string; abbr: string }> = {
  beginner: { color: "text-cc-t3", abbr: "Beg" },
  lower_intermediate: { color: "text-cc-accent", abbr: "L.Int" },
  intermediate: { color: "text-cc-accent", abbr: "Int" },
  upper_intermediate: { color: "text-cc-amber", abbr: "U.Int" },
  lower_advanced: { color: "text-cc-blue", abbr: "L.Adv" },
  advanced: { color: "text-cc-amber", abbr: "Adv" },
};

// ── Internal: skill indicators ─────────────────────────────────

// eslint-disable-next-line @typescript-eslint/no-unused-vars
function SkillDot({ level }: { level: SkillLevel }) {
  const { dot, abbr } = SKILL_META[level] ?? { dot: "bg-slate-400", abbr: "?" };
  return (
    <div className="flex shrink-0 items-center gap-1" aria-label={level}>
      <span className={`h-2 w-2 rounded-full ${dot}`} aria-hidden="true" />
      <span className="text-[10px] font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400 leading-none">
        {abbr}
      </span>
    </div>
  );
}

function SkillLevelDark({ level }: { level: SkillLevel }) {
  const { color, abbr } = SKILL_CONFIG_DARK[level] ?? { color: "text-white/40", abbr: "?" };
  return (
    <span
      className={`font-command text-[9px] font-bold uppercase tracking-[0.14em] leading-none ${color}`}
      aria-label={level}
    >
      {abbr}
    </span>
  );
}

// ── Internal: VS badge ─────────────────────────────────────────

function VsBadge({ dark: _dark }: { dark?: boolean }) {
  // Both on-deck (light) and court cards (dark) use vertical lines + text
  // per preview .vs-divider / .court-vs spec.
  return (
    <div className="flex flex-col items-center gap-1" aria-hidden="true">
      <div className="w-px h-3.5 bg-cc-border" />
      <span className="font-command text-[8px] font-bold text-cc-t3">VS</span>
      <div className="w-px h-3.5 bg-cc-border" />
    </div>
  );
}

// ── Internal: player row — light / on-deck ─────────────────────
// Two-line layout:
//   Line 1 — "Name | TAG": name shrinks first (no flex-1), tag is shrink-0
//   Line 2 — skill dot · swap icon (hover-reveal, only when swappable)
//
// When onSwapClick is provided, the whole row becomes a <button>
// and a swap icon is revealed on hover (line 2, ml-auto).

interface PlayerRowLightProps {
  player: RosterPlayer;
  /** Highlights this row — the swap source player. */
  isSelected?: boolean;
  /** Any picking mode active — show pointer affordance on this row. */
  isSwapTarget?: boolean;
  /** Called when row is tapped to initiate/complete a swap. */
  onSwapClick?: () => void;
  /** When myPlayerId is set: true = you, false = others (dim others). */
  isMe?: boolean;
  /** Pulled body of a held draft. */
  isHeld?: boolean;
  /** The player tapped "I'm ready" for this on-deck call. */
  isReady?: boolean;
}

function PlayerRowLight({
  player,
  isSelected,
  isSwapTarget,
  isMe,
  onSwapClick,
  isHeld = false,
  isReady = false,
}: PlayerRowLightProps) {
  const hasTag = !!(player.vip_tag && player.vip_theme);
  const winStreak = player.win_streak ?? 0;
  // isSelected (swap picking) takes priority — don't overlay streak while user
  // is actively choosing a swap target. Streak resumes when selection clears.
  const showStreak = winStreak >= 3 && !isSelected;

  const classes = [
    "streak-row group w-full clip-cut-tr px-3 py-2 text-left transition-colors relative overflow-hidden",
    isSelected
      ? "bg-cc-accent-dim outline outline-1 outline-cc-accent/55"
      : isSwapTarget || onSwapClick
        ? `${showStreak ? "streak-hot-border" : "bg-cc-bg-3"} hover:bg-cc-accent-dim cursor-pointer`
        : showStreak
          ? "streak-hot-border"
          : "bg-cc-bg-3",
  ].join(" ");

  const streakStyle = showStreak ? { background: "var(--cc-streak-dim)" } : undefined;

  const inner = (
    <>
      {/* Line 1 — name + VIP + streak indicator */}
      <div className="relative z-[1] flex items-center justify-between gap-2 overflow-hidden">
        <div className="flex items-center gap-1.5 overflow-hidden">
          <span
            className={`shrink min-w-0 truncate font-command text-[12px] leading-none ${
              isMe === false ? "font-medium text-cc-t2" : "font-medium text-cc-t1"
            }`}
          >
            {player.display_name}
          </span>
          {isReady && (
            <>
              <Check className="h-3.5 w-3.5 shrink-0 text-cc-accent" aria-hidden="true" />
              <span className="sr-only">Ready</span>
            </>
          )}
          {isHeld && (
            <span
              className="clip-cut-badge shrink-0 border border-cc-violet/40 bg-cc-violet-dim px-1.5 py-0.5
                         font-command text-[8px] uppercase tracking-[0.10em] text-cc-violet"
            >
              Held
            </span>
          )}
          {hasTag && (
            <>
              <span
                className="shrink-0 text-[11px] leading-none text-cc-t3 select-none"
                aria-hidden="true"
              >
                |
              </span>
              <span className="shrink-0 leading-none">
                <VipTag tag={player.vip_tag!} theme={player.vip_theme!} />
              </span>
            </>
          )}
        </div>
        {showStreak && (
          <span
            className="shrink-0 flex items-center gap-1.5"
            aria-label={`Win streak: ${winStreak}`}
          >
            <span className="flame-icon inline-flex items-center">
              <Flame className="h-4 w-4" />
            </span>
            <span
              className="streak-label font-command text-[9px] uppercase"
              style={{ letterSpacing: "0.18em" }}
            >
              Win Streak
            </span>
            <span className="streak-count font-command text-[13px]">×{winStreak}</span>
          </span>
        )}
      </div>
      {/* Line 2 — skill level + swap icon */}
      <div className="relative z-[1] mt-1 flex items-center gap-1.5">
        <SkillLevelDark level={player.skill_level} />
        {onSwapClick && (
          <ArrowLeftRight
            className="ml-auto h-3 w-3 flex-shrink-0 text-cc-accent opacity-0 transition-opacity group-hover:opacity-100"
            aria-hidden="true"
          />
        )}
      </div>
    </>
  );

  // Wrap in glow div only when streak is active — glow traces clip-path polygon.
  // button vs div determined by whether onSwapClick is provided.
  const element = onSwapClick ? (
    <button
      type="button"
      className={classes}
      style={streakStyle}
      onClick={onSwapClick}
      aria-label={`Swap ${player.display_name}${isReady ? ", ready" : ""}`}
      aria-pressed={isSelected ?? false}
      data-no-dnd="true"
      data-testid={`player-pill-${player.player_id}`}
    >
      {inner}
    </button>
  ) : (
    <div className={classes} style={streakStyle} data-testid={`player-pill-${player.player_id}`}>
      {inner}
    </div>
  );

  return showStreak ? <div className="streak-glow-wrapper">{element}</div> : element;
}

// ── Internal: player row — dark / active court ─────────────────

interface PlayerRowDarkProps {
  player: RosterPlayer;
  /** When set, this player's name renders bold white ("you are here"). */
  isMe?: boolean;
  /** Called after a 500ms long-press to initiate a live roster swap. */
  onLongPress?: () => void;
}

function PlayerRowDark({ player, isMe, onLongPress }: PlayerRowDarkProps) {
  const hasTag = !!(player.vip_tag && player.vip_theme);
  const winStreak = player.win_streak ?? 0;
  const hasStreak = winStreak >= 3;

  // ── Long-press detection ──────────────────────────────────────
  // 500ms hold → fire onLongPress. Visual: .lp-hold class animates
  // an orange fill over the hold duration (defined in globals.css).
  // useRef avoids re-renders during the press; state drives the CSS class.
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [isHolding, setIsHolding] = useState(false);

  function startPress() {
    if (!onLongPress) return;
    setIsHolding(true);
    timerRef.current = setTimeout(() => {
      setIsHolding(false);
      onLongPress();
    }, 500);
  }

  function cancelPress() {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setIsHolding(false);
  }

  const pressHandlers = onLongPress
    ? {
        onPointerDown: startPress,
        onPointerUp: cancelPress,
        onPointerLeave: cancelPress,
        onPointerCancel: cancelPress,
        // Prevent browser context menu on long-press (mobile)
        onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
        // Keyboard accessibility: Enter/Space immediately fires the swap
        onKeyDown: (e: React.KeyboardEvent) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onLongPress();
          }
        },
      }
    : {};

  return (
    <div className={hasStreak ? "streak-glow-wrapper" : undefined}>
      <div
        {...pressHandlers}
        className={[
          "streak-row w-full clip-cut-tr relative overflow-hidden transition-colors select-none",
          hasStreak
            ? "streak-hot-border"
            : onLongPress
              ? "bg-cc-bg-3"
              : "bg-cc-bg-3 hover:bg-cc-border",
          onLongPress ? "cursor-pointer touch-none" : "",
          isHolding ? "lp-hold" : "",
        ].join(" ")}
        style={hasStreak ? { background: "var(--cc-streak-dim)" } : undefined}
        role={onLongPress ? "button" : undefined}
        aria-label={onLongPress ? `Long-press to swap ${player.display_name}` : undefined}
        tabIndex={onLongPress ? 0 : undefined}
      >
        {/* Line 1 — name + VIP tag + streak indicator */}
        <div className="relative z-[1] flex items-center justify-between gap-2 px-3 pt-2 pb-1 overflow-hidden">
          <div className="flex items-center gap-1.5 overflow-hidden">
            <span
              className={`shrink min-w-0 truncate font-command text-[12px] leading-none ${
                isMe ? "font-bold text-cc-t1" : "font-medium text-cc-t1"
              }`}
            >
              {player.display_name}
            </span>
            {hasTag && (
              <>
                <span
                  className="shrink-0 text-[11px] leading-none text-cc-t3 select-none"
                  aria-hidden="true"
                >
                  |
                </span>
                <span className="shrink-0 leading-none">
                  <VipTag tag={player.vip_tag!} theme={player.vip_theme!} />
                </span>
              </>
            )}
          </div>
          {hasStreak && (
            <span
              className="shrink-0 flex items-center gap-1.5"
              aria-label={`Win streak: ${winStreak}`}
            >
              <span className="flame-icon inline-flex items-center">
                <Flame className="h-4 w-4" />
              </span>
              <span
                className="streak-label font-command text-[9px] uppercase"
                style={{ letterSpacing: "0.18em" }}
              >
                Win Streak
              </span>
              <span className="streak-count font-command text-[13px]">×{winStreak}</span>
            </span>
          )}
        </div>
        {/* Line 2 — skill level */}
        <div className="relative z-[1] px-3 pb-2 mt-1">
          <SkillLevelDark level={player.skill_level} />
        </div>
      </div>
    </div>
  );
}

// ── TeamsGrid (exported) ───────────────────────────────────────

export interface TeamsGridProps {
  teamA: RosterPlayer[];
  teamB: RosterPlayer[];
  /** When true, renders dark navy player rows (for active courts). */
  dark?: boolean;
  /** Column A label (defaults to "Team A"). */
  labelA?: string;
  /** Column B label (defaults to "Team B"). */
  labelB?: string;
  /**
   * The logged-in player's ID. When provided, their row gets bold-white
   * emphasis and all other rows are dimmed — used in the player's Live
   * Courts tab to make "you" instantly findable in a busy match roster.
   */
  myPlayerId?: string;
  // ── Swap interaction — on-deck (light) mode only ──────────────
  /** Called when a player row is tapped to initiate/complete a swap. */
  onPlayerTap?: (player: RosterPlayer, team: "a" | "b") => void;
  /** player_id of the currently selected swap-source (teal highlight). */
  selectedPlayerId?: string;
  /** True while any picking-mode swap is in progress. */
  isSwapModeActive?: boolean;
  // ── Live swap — active court (dark) mode only ─────────────────
  /** Called after a 500ms long-press on a player name to open the live swap sheet. */
  onLongPress?: (player: RosterPlayer, team: "a" | "b") => void;
  /** Pulled body on a held draft — violet mark on that seat only. */
  heldPlayerId?: string | null;
  /** Players currently marked ready for their next call. */
  readyPlayerIds?: ReadonlySet<string>;
}

export function TeamsGrid({
  teamA,
  teamB,
  dark,
  labelA = "Team A",
  labelB = "Team B",
  myPlayerId,
  onPlayerTap,
  selectedPlayerId,
  isSwapModeActive,
  onLongPress,
  heldPlayerId = null,
  readyPlayerIds,
}: TeamsGridProps) {
  const a0 = teamA[0];
  const a1 = teamA[1];
  const b0 = teamB[0];
  const b1 = teamB[1];
  const isPlayerReady = (player: RosterPlayer) => readyPlayerIds?.has(player.player_id) ?? false;

  // Guard — require two players per team
  if (!a0 || !a1 || !b0 || !b1) return null;

  return (
    <div className="grid gap-y-2 px-3 py-3" style={{ gridTemplateColumns: "1fr 40px 1fr" }}>
      {/* Row 1 — column labels.
          Dark (court cards): muted "Team A / Team B" per preview .team-header.
          Light/on-deck (light-style player rows): blue/amber per preview
          .team-label.yours / .team-label.opps. */}
      <div style={{ gridColumn: 1, gridRow: 1 }}>
        <span
          className={`font-command text-[9px] uppercase tracking-[0.20em] ${
            dark ? "text-cc-t3" : "text-cc-blue"
          }`}
        >
          {labelA}
        </span>
      </div>
      <div style={{ gridColumn: 2, gridRow: 1 }} aria-hidden="true" />
      <div style={{ gridColumn: 3, gridRow: 1 }} className="text-right">
        <span
          className={`font-command text-[9px] uppercase tracking-[0.20em] ${
            dark ? "text-cc-t3" : "text-cc-amber"
          }`}
        >
          {labelB}
        </span>
      </div>

      {/* VS badge — col 2, spans rows 2–3 */}
      <div
        style={{ gridColumn: 2, gridRow: "2 / span 2" }}
        className="flex items-center justify-center"
      >
        <VsBadge dark={dark} />
      </div>

      {/* Row 2 — first player pair */}
      <div style={{ gridColumn: 1, gridRow: 2 }}>
        {dark ? (
          <PlayerRowDark
            player={a0}
            isMe={myPlayerId ? myPlayerId === a0.player_id : undefined}
            onLongPress={onLongPress ? () => onLongPress(a0, "a") : undefined}
          />
        ) : (
          <PlayerRowLight
            player={a0}
            isSelected={selectedPlayerId === a0.player_id}
            isSwapTarget={isSwapModeActive && selectedPlayerId !== a0.player_id}
            isMe={myPlayerId ? myPlayerId === a0.player_id : undefined}
            isHeld={heldPlayerId === a0.player_id}
            isReady={isPlayerReady(a0)}
            onSwapClick={onPlayerTap ? () => onPlayerTap(a0, "a") : undefined}
          />
        )}
      </div>
      <div style={{ gridColumn: 3, gridRow: 2 }}>
        {dark ? (
          <PlayerRowDark
            player={b0}
            isMe={myPlayerId ? myPlayerId === b0.player_id : undefined}
            onLongPress={onLongPress ? () => onLongPress(b0, "b") : undefined}
          />
        ) : (
          <PlayerRowLight
            player={b0}
            isSelected={selectedPlayerId === b0.player_id}
            isSwapTarget={isSwapModeActive && selectedPlayerId !== b0.player_id}
            isMe={myPlayerId ? myPlayerId === b0.player_id : undefined}
            isHeld={heldPlayerId === b0.player_id}
            isReady={isPlayerReady(b0)}
            onSwapClick={onPlayerTap ? () => onPlayerTap(b0, "b") : undefined}
          />
        )}
      </div>

      {/* Row 3 — second player pair */}
      <div style={{ gridColumn: 1, gridRow: 3 }}>
        {dark ? (
          <PlayerRowDark
            player={a1}
            isMe={myPlayerId ? myPlayerId === a1.player_id : undefined}
            onLongPress={onLongPress ? () => onLongPress(a1, "a") : undefined}
          />
        ) : (
          <PlayerRowLight
            player={a1}
            isSelected={selectedPlayerId === a1.player_id}
            isSwapTarget={isSwapModeActive && selectedPlayerId !== a1.player_id}
            isMe={myPlayerId ? myPlayerId === a1.player_id : undefined}
            isHeld={heldPlayerId === a1.player_id}
            isReady={isPlayerReady(a1)}
            onSwapClick={onPlayerTap ? () => onPlayerTap(a1, "a") : undefined}
          />
        )}
      </div>
      <div style={{ gridColumn: 3, gridRow: 3 }}>
        {dark ? (
          <PlayerRowDark
            player={b1}
            isMe={myPlayerId ? myPlayerId === b1.player_id : undefined}
            onLongPress={onLongPress ? () => onLongPress(b1, "b") : undefined}
          />
        ) : (
          <PlayerRowLight
            player={b1}
            isSelected={selectedPlayerId === b1.player_id}
            isSwapTarget={isSwapModeActive && selectedPlayerId !== b1.player_id}
            isMe={myPlayerId ? myPlayerId === b1.player_id : undefined}
            isHeld={heldPlayerId === b1.player_id}
            isReady={isPlayerReady(b1)}
            onSwapClick={onPlayerTap ? () => onPlayerTap(b1, "b") : undefined}
          />
        )}
      </div>
    </div>
  );
}
