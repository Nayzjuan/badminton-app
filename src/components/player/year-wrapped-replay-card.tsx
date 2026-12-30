import Link from "next/link";
import { Sparkles } from "lucide-react";
import { clubYearWrapped } from "@/lib/club-paths";
import type { YearWrappedReplay } from "@/lib/year-wrapped-types";

/**
 * Year Wrapped replay cards for every active club with a published year.
 * These are the persistent "see it again" entry, mirroring the Session
 * Wrapped history chips. Links carry ?recap=1 (skip intro) and never claim.
 */
export function YearWrappedReplayCard({ replays }: { replays: YearWrappedReplay[] }) {
  if (replays.length === 0) return null;

  return (
    <section aria-labelledby="year-wrapped-replay-title" className="space-y-3">
      <p
        id="year-wrapped-replay-title"
        className="text-[10px] font-black uppercase tracking-[0.18em] text-muted-foreground"
      >
        Year Wrapped
      </p>
      <div className="space-y-2">
        {replays.map((replay) => (
          <Link
            key={`${replay.clubSlug}:${replay.year}`}
            href={`${clubYearWrapped(replay.clubSlug, replay.year)}?recap=1&next=${encodeURIComponent("/play")}`}
            prefetch={false}
            className="flex items-center justify-between gap-3 rounded-xl border border-border
                       bg-card px-4 py-3 transition-colors hover:bg-muted/50"
          >
            <div className="flex items-center gap-2.5">
              <Sparkles className="h-4 w-4 shrink-0 text-amber-500" aria-hidden="true" />
              <div className="min-w-0">
                <p className="text-sm font-semibold text-foreground">{replay.year} Wrapped</p>
                <p className="truncate text-xs text-muted-foreground">{replay.clubName}</p>
              </div>
            </div>
            <span className="shrink-0 text-xs font-semibold text-muted-foreground">Open ›</span>
          </Link>
        ))}
      </div>
    </section>
  );
}
