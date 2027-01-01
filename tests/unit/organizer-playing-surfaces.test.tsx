// @vitest-environment happy-dom
// ============================================================
// Organizer still visible on the court / on-deck card while playing
// ============================================================
// The Join Queue fix must not drop the organizer from the surfaces
// that own their current status. Queue-table pins live in
// queue-control-join-nudge.test.tsx; these pin the Courts tab.
//
//   OJQ-P-COURT  in_progress court card names the organizer
//   OJQ-OD-CARD  published on-deck card names the organizer
// ============================================================

import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { DndContext } from "@dnd-kit/core";
import { SortableContext } from "@dnd-kit/sortable";
import { CourtCard } from "@/components/organizer/court-card";
import { SortableCard } from "@/components/organizer/sortable-card";
import type { EnrichedMatch } from "@/hooks/use-organizer-data";
import type { Court } from "@/types/database";

vi.mock("@/components/organizer/h2h-strip", () => ({
  H2HStrip: () => null,
}));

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

const ORG_ROSTER = [
  seat("org-miggy", "Miggy", "a"),
  seat("p2", "Ben", "a"),
  seat("p3", "Cara", "b"),
  seat("p4", "Dev", "b"),
];

const makeMatch = (over: Partial<EnrichedMatch> = {}): EnrichedMatch =>
  ({
    id: "m1",
    session_id: "sess-1",
    created_at: new Date().toISOString(),
    started_at: new Date().toISOString(),
    status: "in_progress",
    is_published: true,
    is_held: false,
    held_ready_at: null,
    pulled_player_ids: [],
    pulled_from_match_id: null,
    is_mixed_level: false,
    final_classification: "auto_clean",
    court: null,
    court_id: "c1",
    players: ORG_ROSTER,
    ...over,
  }) as unknown as EnrichedMatch;

const COURT: Court = {
  id: "c1",
  session_id: "sess-1",
  name: "Court 1",
  status: "in_use",
  status_version: 0,
  created_at: new Date().toISOString(),
};

const noop = vi.fn();

describe("Courts tab — organizer stays on the matching surface", () => {
  it("OJQ-P-COURT: an in-progress court card names the organizer; Join Queue is not on this tab", () => {
    render(
      <CourtCard
        court={COURT}
        match={makeMatch()}
        timeLimitMinutes={null}
        isMatchmaking={false}
        isConfirmingCancel={false}
        isCancelling={false}
        isClearing={false}
        isUpdatingStatus={false}
        isRemoving={false}
        error={undefined}
        onCallNextMatch={noop}
        onInputScore={noop}
        onCancelRequest={noop}
        onCancelConfirm={noop}
        onCancelDismiss={noop}
        onClearOnDeckMatch={noop}
        onUpdateStatus={noop}
        onRemove={noop}
      />
    );

    expect(screen.getByText("Miggy")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /join queue/i })).not.toBeInTheDocument();
  });

  it("OJQ-OD-CARD: a published on-deck card names the organizer", () => {
    const match = makeMatch({
      status: "pending",
      court_id: null,
      started_at: null,
    });
    render(
      <DndContext>
        <SortableContext items={[match.id]}>
          <SortableCard
            match={match}
            sectionIndex={0}
            isDraft={false}
            isClearing={false}
            isPublishing={false}
            isOptimisticPublished={false}
            swapContext={null}
            onClear={vi.fn()}
            onPublish={vi.fn()}
            onPlayerTap={vi.fn()}
          />
        </SortableContext>
      </DndContext>
    );

    expect(screen.getByText("Miggy")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /join queue/i })).not.toBeInTheDocument();
  });
});
