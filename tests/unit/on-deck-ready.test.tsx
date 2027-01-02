// @vitest-environment happy-dom
// ============================================================
// Organizer on-deck card — ready chevrons and "N/4 ready"
// ============================================================
// The queue rows passed to OnDeckPanel already carry ready_at; the card shows
// a check beside each ready player and the count, and shows nothing for a
// player who has not tapped.
// ============================================================

import { describe, it, expect, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { OnDeckPanel } from "@/components/organizer/on-deck-panel";
import type { EnrichedMatch } from "@/hooks/use-organizer-data";
import type { ReuseQueueRow } from "@/lib/derive-reuse-notice";

vi.mock("@/hooks/use-h2h", () => ({
  useH2H: () => ({ record: null, loading: false, error: null }),
}));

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
  seat("p4", "Dev", "b"),
];

const makeMatch = (over: Partial<EnrichedMatch> = {}): EnrichedMatch =>
  ({
    id: "m1",
    session_id: SESSION_ID,
    created_at: new Date().toISOString(),
    status: "pending",
    is_published: true,
    is_held: false,
    held_ready_at: null,
    pulled_player_ids: [],
    pulled_from_match_id: null,
    is_mixed_level: false,
    final_classification: "auto_clean",
    court: null,
    court_id: null,
    players: ROSTER,
    ...over,
  }) as unknown as EnrichedMatch;

function queueRows(readyIds: string[]): ReuseQueueRow[] {
  return ROSTER.map((player) => ({
    player_id: player.player_id,
    games_played: 0,
    status: "on_deck",
    is_paused: false,
    ready_at: readyIds.includes(player.player_id) ? "2027-01-03T00:30:00.000Z" : null,
  }));
}

function renderPanel(queue: ReuseQueueRow[]) {
  const noop = vi.fn().mockResolvedValue({});
  return render(
    <OnDeckPanel
      matches={[makeMatch()]}
      swapContext={null}
      onClearOnDeckMatch={noop}
      onReorderMatches={noop}
      onPlayerTap={vi.fn()}
      onPublishMatch={noop}
      onPublishAllDrafts={noop}
      isAutoMatchmakingOn={false}
      waitingCount={0}
      queue={queue}
    />
  );
}

describe("OnDeckPanel — ready indicators", () => {
  it("shows a check beside each ready player and '3/4 ready' on the card", () => {
    renderPanel(queueRows(["p1", "p2", "p3"]));

    expect(screen.getByLabelText("3 of 4 players ready")).toBeInTheDocument();
    expect(screen.getByText("3/4 ready")).toBeInTheDocument();
    expect(screen.getAllByText("Ready")).toHaveLength(3);
    expect(screen.getByTestId("player-pill-p1")).toHaveAccessibleName("Swap Ana, ready");
    expect(screen.getByTestId("player-pill-p4")).toHaveAccessibleName("Swap Dev");
    expect(within(screen.getByTestId("player-pill-p4")).queryByText("Ready")).toBeNull();
  });

  it("shows nothing ready when no player has tapped", () => {
    renderPanel(queueRows([]));

    expect(screen.queryByText(/\/4 ready/)).toBeNull();
    expect(screen.queryAllByText("Ready")).toHaveLength(0);
  });
});
