"use client";

import { useMemo, useState } from "react";
import { RefreshCw, Search } from "lucide-react";
import { VipTag } from "@/components/ui/vip-tag";
import {
  annualScoreModeLabel,
  describeAnnualOrderingReason,
  formatAnnualScore,
  type AnnualOrderingReason,
} from "@/lib/annual-leaderboard";
import type { AnnualLeaderboardRow } from "@/types/leaderboard";

interface AnnualLeaderboardProps {
  year: number;
  rows: AnnualLeaderboardRow[];
  currentUserId: string | null;
  onRefresh?: () => void;
}

interface OrderingNote {
  previousRank: number;
  reason: AnnualOrderingReason;
}

const REASON_LABELS: Record<AnnualOrderingReason["criterion"], string> = {
  exact_score: "exact score",
  raw_win_pct: "win %",
  point_diff: "point differential",
  points_for: "points for",
  name: "name",
};

function orderingNoteText(note: OrderingNote): string {
  const { reason } = note;
  return `#${note.previousRank} is ahead by ${REASON_LABELS[reason.criterion]}: ${reason.previous} vs ${reason.current}`;
}

export function AnnualLeaderboard({
  year,
  rows,
  currentUserId,
  onRefresh,
}: AnnualLeaderboardProps) {
  const [query, setQuery] = useState("");
  const me = currentUserId ? (rows.find((row) => row.player_id === currentUserId) ?? null) : null;

  // One explanation per display-score collision, computed against the full
  // ranked set before any search filtering.
  const orderingNotes = useMemo(() => {
    const notes = new Map<string, OrderingNote>();
    for (let i = 1; i < rows.length; i += 1) {
      const reason = describeAnnualOrderingReason(rows[i - 1], rows[i]);
      if (reason) notes.set(rows[i].player_id, { previousRank: rows[i - 1].rank, reason });
    }
    return notes;
  }, [rows]);

  const normalizedQuery = query.trim().toLocaleLowerCase();
  const visibleRows = normalizedQuery
    ? rows.filter((row) => row.display_name.toLocaleLowerCase().includes(normalizedQuery))
    : rows;
  const filtering = normalizedQuery.length > 0;

  return (
    <div className="flex flex-col">
      <header className="flex items-end justify-between gap-3 border-b border-border px-1 pb-3 pt-2">
        <div className="min-w-0">
          <p className="font-mono text-[11px] font-bold uppercase tracking-[0.2em] text-accent">
            {year} season
          </p>
          <h1
            className="font-display font-black italic uppercase leading-[0.85] text-foreground"
            style={{ fontSize: "clamp(34px, 11vw, 52px)", letterSpacing: "-0.02em" }}
          >
            LEADERBOARD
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
            <div className="mt-0.5 font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
              {rows.length === 1 ? "PLAYER" : "PLAYERS"}
            </div>
          </div>
          {onRefresh && (
            <button
              type="button"
              onClick={onRefresh}
              className="grid h-10 w-10 place-items-center rounded-[10px] border border-border bg-transparent
                         text-muted-foreground transition-colors hover:bg-muted hover:text-foreground
                         focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              aria-label="Refresh annual leaderboard"
            >
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </div>
      </header>

      <details className="border-b border-border px-1 py-3">
        <summary className="cursor-pointer font-mono text-[11px] font-bold uppercase tracking-[0.16em] text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
          How ranking works
        </summary>
        <div className="mt-2 space-y-1.5 text-xs leading-relaxed text-muted-foreground">
          <p>
            <strong className="text-foreground">Under 100 games:</strong> score = wins.
          </p>
          <p>
            <strong className="text-foreground">At 100+ games:</strong> score = wins ÷ games × 100.
          </p>
          <p>
            Every player with at least one completed game is included. Ties use raw win percentage,
            then point differential, then points for, then name.
          </p>
          <p>
            Scores display two decimals; ordering uses exact values. A score correction changes this
            year&apos;s board.
          </p>
        </div>
      </details>

      {me && (
        <div
          className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-accent/25 px-4 py-2.5"
          style={{
            background: "linear-gradient(to right, oklch(0.68 0.17 62 / 0.18), transparent)",
          }}
        >
          <span className="shrink-0 bg-accent px-1.5 py-[3px] font-mono text-[9px] font-extrabold uppercase tracking-[0.18em] text-accent-foreground">
            YOU
          </span>
          <span className="font-display text-[22px] font-black italic leading-none text-accent">
            #{me.rank}
          </span>
          <span className="min-w-0 flex-1 truncate font-display text-[18px] font-bold uppercase text-foreground">
            {me.display_name}
          </span>
          <span className="font-display text-[20px] font-bold italic tabular-nums text-foreground">
            {formatAnnualScore(me.score)}
          </span>
          <span className="font-mono text-[10px] font-bold uppercase tracking-[0.12em] text-accent">
            {annualScoreModeLabel(me.score_mode)}
          </span>
          {me.games_played === 99 && (
            <span className="w-full font-mono text-[10px] text-muted-foreground">
              One more completed game switches you to win % scoring.
            </span>
          )}
        </div>
      )}

      {rows.length > 0 && (
        <section className="px-4 pb-4 pt-3">
          <div className="mb-2.5 flex items-center gap-2">
            <span className="font-mono text-[10px] font-bold uppercase tracking-[0.2em] text-accent">
              Top 3
            </span>
            <span className="h-px flex-1 bg-border" />
            <span className="font-mono text-[10px] font-bold uppercase tracking-[0.2em] text-muted-foreground">
              {year}
            </span>
          </div>
          <div className="grid grid-cols-[1fr_1.2fr_1fr] gap-1.5">
            <PodiumCard row={rows[1] ?? null} isMe={rows[1]?.player_id === currentUserId} />
            <PodiumCard row={rows[0] ?? null} isMe={rows[0]?.player_id === currentUserId} />
            <PodiumCard row={rows[2] ?? null} isMe={rows[2]?.player_id === currentUserId} />
          </div>
        </section>
      )}

      <div className="flex flex-wrap items-end gap-2 border-y border-border bg-muted/30 px-4 py-3">
        <div className="min-w-[180px] flex-1">
          <label
            htmlFor="annual-player-search"
            className="mb-1 block font-mono text-[10px] font-bold uppercase tracking-[0.16em] text-muted-foreground"
          >
            Find a player
          </label>
          <div className="relative">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <input
              id="annual-player-search"
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search names"
              aria-controls="annual-leaderboard-table"
              className="h-10 w-full rounded-lg border border-border bg-card pl-9 pr-3 text-sm text-foreground
                         outline-none transition-colors placeholder:text-muted-foreground
                         focus-visible:ring-2 focus-visible:ring-accent"
            />
          </div>
        </div>
        <p
          className="pb-2 font-mono text-[11px] tabular-nums text-muted-foreground"
          aria-live="polite"
        >
          {filtering ? `${visibleRows.length} of ${rows.length} players` : `${rows.length} players`}
        </p>
      </div>

      <table
        id="annual-leaderboard-table"
        className="w-full table-fixed border-collapse"
        aria-describedby="annual-scoring-help"
      >
        <caption className="sr-only">
          {year} leaderboard, ranked by annual score. All {rows.length} players with at least one
          completed game are included.
        </caption>
        <colgroup>
          <col className="w-11" />
          <col />
          <col className="w-[6.5rem]" />
        </colgroup>
        <thead>
          <tr className="border-b border-border bg-muted/40">
            <th
              scope="col"
              className="px-2 py-2 text-left font-mono text-[10px] font-bold uppercase tracking-[0.16em] text-muted-foreground"
            >
              #
            </th>
            <th
              scope="col"
              className="px-1 py-2 text-left font-mono text-[10px] font-bold uppercase tracking-[0.16em] text-muted-foreground"
            >
              Player
            </th>
            <th
              scope="col"
              className="px-4 py-2 text-right font-mono text-[10px] font-bold uppercase tracking-[0.16em] text-muted-foreground"
            >
              Score
            </th>
          </tr>
        </thead>
        <tbody>
          {visibleRows.map((row) => {
            const isMe = row.player_id === currentUserId;
            const note = orderingNotes.get(row.player_id);
            return (
              <tr
                key={row.player_id}
                className={`border-b border-border last:border-b-0 ${
                  isMe ? "bg-accent/10" : "hover:bg-muted/30"
                }`}
              >
                <td className="px-2 py-3 align-top font-mono text-xs font-bold tabular-nums text-muted-foreground">
                  {row.rank}
                </td>
                <td className="min-w-0 px-1 py-3 align-top">
                  <div className="flex min-w-0 items-center gap-1.5">
                    {isMe && (
                      <span className="shrink-0 bg-accent px-1.5 py-0.5 font-mono text-[8.5px] font-extrabold uppercase tracking-[0.14em] text-accent-foreground">
                        YOU
                      </span>
                    )}
                    <span
                      className="truncate font-display text-[18px] font-bold uppercase leading-tight text-foreground"
                      title={row.display_name}
                    >
                      {row.display_name}
                    </span>
                    {row.vip_tag && row.vip_theme && (
                      <VipTag tag={row.vip_tag} theme={row.vip_theme} />
                    )}
                  </div>
                  <p className="mt-0.5 font-mono text-[11px] text-muted-foreground">
                    {row.games_played} GP · {row.wins}W–{row.losses}L
                  </p>
                  {note && (
                    <p className="mt-1 max-w-[48ch] text-[11px] leading-snug text-muted-foreground">
                      {orderingNoteText(note)}
                    </p>
                  )}
                </td>
                <td className="px-4 py-3 text-right align-top">
                  <div className="font-display text-[22px] font-bold italic leading-none tabular-nums text-foreground">
                    {formatAnnualScore(row.score)}
                  </div>
                  <div className="mt-1 font-mono text-[10px] font-bold uppercase tracking-[0.12em] text-accent">
                    {annualScoreModeLabel(row.score_mode)}
                  </div>
                </td>
              </tr>
            );
          })}
          {visibleRows.length === 0 && (
            <tr>
              <td colSpan={3} className="px-4 py-10 text-center text-sm text-muted-foreground">
                No players match “{query.trim()}”.
              </td>
            </tr>
          )}
        </tbody>
      </table>
      <p id="annual-scoring-help" className="sr-only">
        Under 100 games the score is wins. At 100 or more games the score is wins divided by games
        times 100. Ties are resolved by raw win percentage, point differential, points for, then
        name.
      </p>
    </div>
  );
}

function PodiumCard({ row, isMe }: { row: AnnualLeaderboardRow | null; isMe: boolean }) {
  const isWinner = row?.rank === 1;
  return (
    <div
      className={`relative min-w-0 overflow-hidden rounded-[14px] border px-2.5 pb-3 pt-4 ${
        isWinner
          ? "border-accent/55 bg-[oklch(0.91_0.014_245)] dark:bg-[oklch(0.15_0.018_245)]"
          : "border-border bg-card"
      }`}
    >
      <div className="flex items-start justify-between gap-1">
        <span
          className={`font-display font-black italic leading-[0.85] ${
            isWinner ? "text-accent" : "text-foreground/50 dark:text-muted-foreground"
          }`}
          style={{ fontSize: isWinner ? "clamp(40px, 14vw, 64px)" : "clamp(32px, 11vw, 52px)" }}
        >
          {row ? `#${row.rank}` : "—"}
        </span>
        {isMe && (
          <span className="mt-1 shrink-0 font-mono text-[8px] font-extrabold uppercase tracking-[0.12em] text-accent">
            YOU
          </span>
        )}
      </div>
      <div
        className={`mt-2 truncate font-display text-[15px] font-bold uppercase ${
          isMe ? "text-accent" : "text-foreground"
        }`}
        title={row?.display_name}
      >
        {row ? row.display_name : "—"}
      </div>
      {row && (
        <>
          <div className="mt-2 flex flex-wrap items-baseline gap-x-1.5">
            <span className="font-display text-[24px] font-bold italic leading-none tabular-nums text-foreground">
              {formatAnnualScore(row.score)}
            </span>
            <span className="font-mono text-[9px] font-bold uppercase tracking-[0.1em] text-accent">
              {annualScoreModeLabel(row.score_mode)}
            </span>
          </div>
          <div className="mt-1 font-mono text-[10px] text-muted-foreground">
            {row.games_played} GP · {row.wins}W–{row.losses}L
          </div>
        </>
      )}
    </div>
  );
}

export function AnnualLeaderboardSkeleton({ year }: { year: number }) {
  return (
    <div className="flex flex-col" aria-busy="true">
      <span className="sr-only">Loading the {year} leaderboard</span>
      <div aria-hidden="true">
        <div className="flex items-end justify-between border-b border-border px-1 pb-3 pt-2">
          <div className="space-y-2">
            <div className="h-3 w-20 animate-pulse rounded bg-muted" />
            <div className="h-10 w-64 max-w-[65vw] animate-pulse rounded bg-muted" />
          </div>
          <div className="h-10 w-12 animate-pulse rounded bg-muted" />
        </div>
        <div className="border-b border-border py-4">
          <div className="h-4 w-40 animate-pulse rounded bg-muted" />
        </div>
        <div className="grid grid-cols-[1fr_1.2fr_1fr] gap-1.5 px-4 py-4">
          {[0, 1, 2].map((index) => (
            <div key={index} className="h-32 animate-pulse rounded-[14px] bg-muted" />
          ))}
        </div>
        <div className="border-y border-border bg-muted/30 px-4 py-3">
          <div className="h-9 w-full animate-pulse rounded-lg bg-muted" />
        </div>
        <div>
          {[0, 1, 2, 3, 4].map((index) => (
            <div
              key={index}
              className="grid grid-cols-[44px_1fr_104px] items-center gap-2 border-b border-border px-2 py-3"
            >
              <div className="h-4 w-5 animate-pulse rounded bg-muted" />
              <div className="h-5 w-40 max-w-full animate-pulse rounded bg-muted" />
              <div className="ml-auto h-6 w-16 animate-pulse rounded bg-muted" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
