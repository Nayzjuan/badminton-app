"use client";

// ============================================================
// LeaderboardLensTabs — quiet text lens row under the scope tabs
// ============================================================
// Only rendered when the active scope offers more than one lens. Styled as
// text + underline (not a second pill/tab bar). Keyboard follows APG tabs.
// ============================================================

import { LEADERBOARD_LENS_LABELS, type LeaderboardLens } from "@/lib/leaderboard-lens";

interface LeaderboardLensTabsProps {
  lenses: LeaderboardLens[];
  lens: LeaderboardLens;
  onLensChange: (lens: LeaderboardLens) => void;
}

export function LeaderboardLensTabs({ lenses, lens, onLensChange }: LeaderboardLensTabsProps) {
  if (lenses.length <= 1) return null;

  return (
    <div
      role="tablist"
      aria-label="Leaderboard lens"
      aria-orientation="horizontal"
      className="-mt-2 flex items-center gap-5 px-1"
    >
      {lenses.map((lensKey, idx) => {
        const selected = lens === lensKey;
        return (
          <button
            key={lensKey}
            role="tab"
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            onClick={() => onLensChange(lensKey)}
            onKeyDown={(e) => {
              if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
              e.preventDefault();
              const dir = e.key === "ArrowRight" ? 1 : -1;
              const nextIdx = (idx + dir + lenses.length) % lenses.length;
              onLensChange(lenses[nextIdx]);
              (
                e.currentTarget.parentElement?.children[nextIdx] as HTMLElement | undefined
              )?.focus();
            }}
            className={[
              "relative inline-flex min-h-[44px] items-center rounded-sm text-xs font-semibold transition-colors",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent",
              selected ? "text-foreground" : "text-muted-foreground hover:text-foreground",
            ].join(" ")}
          >
            {LEADERBOARD_LENS_LABELS[lensKey]}
            {selected && (
              <span
                aria-hidden="true"
                className="absolute inset-x-0 bottom-1 h-0.5 rounded-full bg-accent"
              />
            )}
          </button>
        );
      })}
    </div>
  );
}
