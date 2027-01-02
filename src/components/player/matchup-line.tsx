// ============================================================
// MatchupLine — one true fact under the roster
// ============================================================
// Rendered inside the amber pending overlay and the navy in-progress
// overlay. It is deliberately just two lines of text: no box, no
// card, no icon. The position number, court name and score entry
// stay the hierarchy.
//
// story === null (loading, failed or no access) renders nothing, so
// there is no skeleton or placeholder to push the score entry down.
// ============================================================

import type { MatchupStory } from "@/lib/matchup-story";

export function MatchupLine({
  story,
  tone,
}: {
  story: MatchupStory | null;
  tone: "amber" | "navy";
}) {
  if (!story) return null;

  const primaryCls = tone === "amber" ? "text-amber-950" : "text-foreground";
  const supportingCls = tone === "amber" ? "text-amber-950/75" : "text-muted-foreground";

  return (
    <div className="mt-2 px-6" data-testid="matchup-line">
      <p className={`text-[12px] font-semibold leading-snug ${primaryCls}`}>{story.primary}</p>
      {story.supporting && (
        <p className={`mt-0.5 text-[10px] leading-snug ${supportingCls}`}>{story.supporting}</p>
      )}
    </div>
  );
}
