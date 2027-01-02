"use client";

// ============================================================
// MomentumLeaderboard — session rows on a current win streak
// ============================================================
// A lens over the already-loaded session rows, not a second ranking system.
// Only players on runs of 2+ appear. The streak takes the numeral column; the
// record is secondary on the right.
// ============================================================

import { RefreshCw } from "lucide-react";
import { VipTag } from "@/components/ui/vip-tag";
import type { LeaderboardRow } from "@/types/leaderboard";

interface MomentumLeaderboardProps {
  /** Session name, shown above the heading. */
  title?: string;
  rows: LeaderboardRow[];
  currentUserId: string | null;
  onRefresh?: () => void;
  scopeLabel?: string;
}

const GRID_COLS = "64px minmax(0,1fr) auto";

export function MomentumLeaderboard({
  title,
  rows,
  currentUserId,
  onRefresh,
  scopeLabel,
}: MomentumLeaderboardProps) {
  return (
    <div className="flex flex-col">
      <header className="flex items-end justify-between gap-3 border-b border-border px-1 pb-3 pt-2">
        <div className="min-w-0">
          {title && (
            <p className="truncate font-mono text-[9.5px] font-bold uppercase tracking-[0.2em] text-accent">
              {title}
            </p>
          )}
          <h1
            className="font-display font-black italic uppercase leading-[0.85] text-foreground"
            style={{ fontSize: "clamp(34px, 11vw, 52px)", letterSpacing: "-0.02em" }}
          >
            MOMENTUM
          </h1>
        </div>
        <div className="flex shrink-0 items-end gap-2.5 pb-1">
          <div className="text-right">
            <div
              className="font-display font-black italic leading-[0.9] text-accent"
              style={{ fontSize: "clamp(28px, 9vw, 44px)" }}
            >
              {rows.length}
            </div>
            <div className="mt-0.5 font-mono text-[9px] uppercase tracking-[0.18em] text-muted-foreground">
              {rows.length === 1 ? "PLAYER" : "PLAYERS"}
            </div>
          </div>
          {onRefresh && (
            <button
              type="button"
              onClick={onRefresh}
              className="grid h-11 w-11 place-items-center rounded-[10px] border border-border bg-transparent
                         text-muted-foreground transition-colors hover:bg-muted hover:text-foreground
                         focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              aria-label="Refresh leaderboard"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
      </header>

      <div role="table" aria-label="Momentum leaderboard" className="flex flex-col">
        <div role="rowgroup">
          <div
            role="row"
            className="grid items-center border-y border-border bg-muted/40 px-4 py-1.5
                       font-mono text-[9px] font-bold uppercase tracking-[0.16em] text-muted-foreground"
            style={{ gridTemplateColumns: GRID_COLS, gap: "10px" }}
          >
            <span role="columnheader" className="text-left">
              Run
            </span>
            <span role="columnheader" className="text-left">
              Player
            </span>
            <span role="columnheader" className="text-right">
              Record
            </span>
          </div>
        </div>

        <div role="rowgroup">
          {rows.map((row) => {
            const isMe = row.player_id === currentUserId;
            return (
              <div
                key={row.player_id}
                role="row"
                className={`grid items-center border-b border-border px-4 py-3 transition-colors
                  ${isMe ? "bg-accent/10" : "hover:bg-muted/30"}`}
                style={{ gridTemplateColumns: GRID_COLS, gap: "10px" }}
              >
                <span
                  role="cell"
                  className="flex flex-col items-start"
                  aria-label={`${row.win_streak}-game win streak`}
                >
                  <span
                    className="font-display text-[30px] font-black italic leading-[0.85] text-accent"
                    aria-hidden="true"
                  >
                    {row.win_streak}
                  </span>
                  <span
                    className="mt-0.5 font-mono text-[8px] font-bold uppercase tracking-[0.1em] text-muted-foreground"
                    aria-hidden="true"
                  >
                    in a row
                  </span>
                </span>

                <span role="cell" className="flex min-w-0 items-center gap-1.5">
                  {isMe && (
                    <span
                      className="shrink-0 bg-accent px-1.5 py-0.5 font-mono text-[8.5px] font-extrabold
                                 uppercase tracking-[0.14em] text-accent-foreground"
                    >
                      YOU
                    </span>
                  )}
                  <span
                    className="truncate font-display text-[18px] font-bold uppercase text-foreground"
                    style={{ letterSpacing: "0.02em" }}
                  >
                    {row.display_name}
                  </span>
                  {row.vip_tag && row.vip_theme && (
                    <VipTag tag={row.vip_tag} theme={row.vip_theme} />
                  )}
                </span>

                <span
                  role="cell"
                  className="text-right font-mono text-[10px] tabular-nums text-muted-foreground"
                >
                  <span className="block font-semibold text-foreground">
                    <span className="text-primary">{row.wins}W</span>–
                    <span className="text-destructive">{row.losses}L</span>
                  </span>
                  <span className="block text-[9px] uppercase tracking-[0.12em] text-muted-foreground/70">
                    {row.games_played} GP
                  </span>
                </span>
              </div>
            );
          })}
        </div>
      </div>

      <p className="px-4 pb-4 pt-3 text-center font-mono text-[9px] uppercase tracking-[0.14em] text-muted-foreground/60">
        {scopeLabel ? `${scopeLabel} · ` : ""}Win streaks of 2+ · Ranked by streak, then wins
      </p>
    </div>
  );
}
