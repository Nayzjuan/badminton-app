"use client";

// Sandbox: held-draft card at phone / zoom column widths.
// Route: /sandbox/held-draft-card

import { DndContext } from "@dnd-kit/core";
import { SortableContext } from "@dnd-kit/sortable";
import { SortableCard } from "@/components/organizer/sortable-card";
import type { EnrichedMatch } from "@/hooks/use-organizer-data";

const SESSION_ID = "00000000-0000-4000-8000-000000000001";

type RosterRow = EnrichedMatch["players"][number];

const seat = (id: string, name: string, team: "a" | "b"): RosterRow =>
  ({
    id: `mp-${id}`,
    player_id: id,
    team,
    win_streak: 0,
    profile: {
      id,
      display_name: name,
      skill_level: "intermediate",
      vip_tag: null,
      vip_theme: null,
    },
  }) as unknown as RosterRow;

const ROSTER = [
  seat("p1", "Ana", "a"),
  seat("p2", "Ben", "a"),
  seat("p3", "Cara", "b"),
  seat("p4", "Christopher-Alexander", "b"),
];

const SANDBOX_NOW = Date.now();
const RESTING_COMPLETED_AT = new Date(SANDBOX_NOW - 45_000).toISOString();
const READY_STAMP = new Date(SANDBOX_NOW).toISOString();

const base = (over: Partial<EnrichedMatch> = {}): EnrichedMatch =>
  ({
    id: "m1",
    session_id: SESSION_ID,
    created_at: new Date(SANDBOX_NOW - 90_000).toISOString(),
    status: "pending",
    is_published: false,
    is_held: true,
    held_ready_at: null,
    pulled_player_ids: ["p4"],
    pulled_from_match_id: "src-1",
    is_mixed_level: true,
    final_classification: "held_clean",
    court: null,
    court_id: null,
    players: ROSTER,
    ...over,
  }) as unknown as EnrichedMatch;

const WIDTHS = [
  { label: "320 phone", width: 320 },
  { label: "375 phone", width: 375 },
  { label: "420 tablet col", width: 420 },
];

function CardFrame({
  match,
  inProgressMatchIds,
  sourceCompletedAt,
}: {
  match: EnrichedMatch;
  inProgressMatchIds?: ReadonlySet<string>;
  sourceCompletedAt?: string | null;
}) {
  return (
    <DndContext>
      <SortableContext items={[match.id]}>
        <SortableCard
          match={match}
          sectionIndex={0}
          isDraft
          isClearing={false}
          isPublishing={false}
          isOptimisticPublished={false}
          swapContext={null}
          inProgressMatchIds={inProgressMatchIds}
          sourceCompletedAt={sourceCompletedAt}
          onUnlockHold={async () => ({})}
          onHeldRefresh={() => undefined}
          onClear={() => undefined}
          onPublish={() => undefined}
          onPlayerTap={() => undefined}
        />
      </SortableContext>
    </DndContext>
  );
}

export default function SandboxHeldDraftCardPage() {
  const holding = base({ id: "hold" });
  const resting = base({ id: "rest" });
  const ready = base({ id: "ready", held_ready_at: READY_STAMP });

  return (
    <div className="min-h-screen bg-cc-bg p-4 text-cc-t1">
      <h1 className="font-command text-lg uppercase tracking-[0.12em]">Held draft card widths</h1>
      <p className="mt-1 text-sm text-cc-t3">
        Real SortableCard. Check wrap, 44px actions, and the skip-rest dialog on a 320px column.
      </p>

      {[
        { title: "Holding", match: holding, inProgress: new Set(["src-1"]) as ReadonlySet<string> },
        {
          title: "Resting",
          match: resting,
          completedAt: RESTING_COMPLETED_AT,
        },
        { title: "Ready", match: ready },
      ].map((row) => (
        <section key={row.title} className="mt-8">
          <h2 className="font-command text-xs uppercase tracking-[0.14em] text-cc-violet">
            {row.title}
          </h2>
          <div className="mt-3 flex flex-wrap gap-6">
            {WIDTHS.map((w) => (
              <div key={`${row.title}-${w.width}`} className="space-y-2">
                <p className="font-mono text-[11px] text-cc-t3">{w.label}</p>
                <div style={{ width: w.width }}>
                  <CardFrame
                    match={{ ...row.match, id: `${row.match.id}-${w.width}` }}
                    inProgressMatchIds={row.inProgress}
                    sourceCompletedAt={row.completedAt}
                  />
                </div>
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
