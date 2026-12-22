// @vitest-environment happy-dom
// ============================================================
// Task 3a — "Publish & start on Court N" UI contract
// ============================================================
// The draft-mode one-tap path, at the component boundary:
//
//   UI-PS-1  flag on + free court + nothing on deck → the first publishable
//            draft's button reads "Publish & start on Court 1"; clicking it
//            publishes FIRST, then calls the existing Call Next for that court
//   UI-PS-2  the second step fails → the match STAYS published (optimistic
//            state is not reverted) and the error is shown on the card
//   UI-PS-3  step 1 fails → Call Next is never called, optimistic state reverts
//   UI-PS-4  no free court (startCourt null) → plain "Publish", no Call Next
//   UI-PS-5  something is already published on deck → no one-tap action
//   UI-PS-6  flag off → never offered, even with a startCourt passed
//   UI-PS-7  two drafts → only the first publishable draft gets the action
// ============================================================

import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { OnDeckPanel } from "@/components/organizer/on-deck-panel";
import type { EnrichedMatch } from "@/hooks/use-organizer-data";

// H2HStrip fetches history through Supabase; it renders null for a first
// meeting anyway, so stub the hook rather than the network.
vi.mock("@/hooks/use-h2h", () => ({
  useH2H: () => ({ record: null, loading: false, error: null }),
}));

const SESSION_ID = "00000000-0000-4000-8000-000000000001";
const COURT_ID = "00000000-0000-4000-8000-0000000000c1";
const START_COURT = { id: COURT_ID, name: "Court 1" };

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
    is_published: false,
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

const noop = vi.fn().mockResolvedValue({});

function renderPanel(
  matches: EnrichedMatch[],
  over: {
    onPublishMatch?: (id: string) => Promise<{ error?: string }>;
    onCallNextMatch?: (courtId: string) => Promise<{ success: boolean; message: string }>;
    rematchDeferEnabled?: boolean;
    startCourt?: { id: string; name: string } | null;
  } = {}
) {
  return render(
    <OnDeckPanel
      matches={matches}
      swapContext={null}
      onClearOnDeckMatch={noop}
      onReorderMatches={noop}
      onPlayerTap={vi.fn()}
      onPublishMatch={over.onPublishMatch ?? noop}
      onPublishAllDrafts={noop}
      isAutoMatchmakingOn
      waitingCount={8}
      rematchDeferEnabled={over.rematchDeferEnabled ?? false}
      startCourt={over.startCourt ?? null}
      onCallNextMatch={over.onCallNextMatch}
    />
  );
}

describe("OnDeckPanel — Publish & start on Court N (Task 3a)", () => {
  it("UI-PS-1: publishes first, then calls the existing Call Next for that court", async () => {
    const onPublish = vi.fn().mockResolvedValue({});
    const onCallNext = vi
      .fn()
      .mockResolvedValue({ success: true, message: "On-deck match promoted to court!" });
    renderPanel([makeMatch()], {
      rematchDeferEnabled: true,
      startCourt: START_COURT,
      onPublishMatch: onPublish,
      onCallNextMatch: onCallNext,
    });

    const btn = screen.getByRole("button", { name: /publish & start on court 1/i });
    fireEvent.click(btn);

    await waitFor(() => expect(onCallNext).toHaveBeenCalledWith(COURT_ID));
    expect(onPublish).toHaveBeenCalledWith("m1");
    expect(onPublish.mock.invocationCallOrder[0]).toBeLessThan(
      onCallNext.mock.invocationCallOrder[0]
    );
  });

  it("UI-PS-2: when Call Next fails the match stays published and the error is shown", async () => {
    const onPublish = vi.fn().mockResolvedValue({});
    const onCallNext = vi.fn().mockRejectedValue(new Error("Court is busy."));
    renderPanel([makeMatch()], {
      rematchDeferEnabled: true,
      startCourt: START_COURT,
      onPublishMatch: onPublish,
      onCallNextMatch: onCallNext,
    });

    fireEvent.click(screen.getByRole("button", { name: /publish & start on court 1/i }));

    // The card moved into the published (On Deck) section — the optimistic
    // published state was NOT reverted after the second step failed.
    await waitFor(() => expect(screen.getByText(/On Deck #1/)).toBeInTheDocument());
    // The error is the LATER state update (after the rejected Call Next): it
    // can render one tick after the optimistic published move. Wait for it —
    // a bare getByText here flaked in CI when the intermediate render was
    // observed first (run 51106024095).
    await waitFor(() =>
      expect(
        screen.getByText(/Published, but could not start on Court 1: Court is busy\./)
      ).toBeInTheDocument()
    );
    expect(onPublish).toHaveBeenCalledTimes(1);
    expect(onCallNext).toHaveBeenCalledTimes(1);
  });

  it("UI-PS-3: when publishing fails Call Next is never called and the error is shown", async () => {
    const onPublish = vi.fn().mockResolvedValue({ error: "Publish refused." });
    const onCallNext = vi.fn().mockResolvedValue({ success: true, message: "ok" });
    renderPanel([makeMatch()], {
      rematchDeferEnabled: true,
      startCourt: START_COURT,
      onPublishMatch: onPublish,
      onCallNextMatch: onCallNext,
    });

    fireEvent.click(screen.getByRole("button", { name: /publish & start on court 1/i }));

    await waitFor(() => expect(screen.getByText("Publish refused.")).toBeInTheDocument());
    expect(onCallNext).not.toHaveBeenCalled();
    // Failed step 1 reverted the optimistic state: the draft is still a draft.
    expect(screen.getByText(/Draft #1/)).toBeInTheDocument();
  });

  it("UI-PS-4: no free court → plain Publish, Call Next untouched", async () => {
    const onPublish = vi.fn().mockResolvedValue({});
    const onCallNext = vi.fn();
    renderPanel([makeMatch()], {
      rematchDeferEnabled: true,
      startCourt: null,
      onPublishMatch: onPublish,
      onCallNextMatch: onCallNext,
    });

    expect(screen.queryByRole("button", { name: /publish & start/i })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^publish$/i }));
    await waitFor(() => expect(onPublish).toHaveBeenCalledWith("m1"));
    expect(onCallNext).not.toHaveBeenCalled();
  });

  it("UI-PS-5: something already published on deck → one-tap is not offered", async () => {
    const onCallNext = vi.fn();
    renderPanel([makeMatch(), makeMatch({ id: "m2", is_published: true })], {
      rematchDeferEnabled: true,
      startCourt: START_COURT,
      onCallNextMatch: onCallNext,
    });

    expect(screen.queryByRole("button", { name: /publish & start/i })).toBeNull();
    expect(screen.getByRole("button", { name: /^publish$/i })).toBeInTheDocument();
  });

  it("UI-PS-6: flag off → never offered even when a startCourt is passed", async () => {
    renderPanel([makeMatch()], {
      rematchDeferEnabled: false,
      startCourt: START_COURT,
      onCallNextMatch: vi.fn(),
    });

    expect(screen.queryByRole("button", { name: /publish & start/i })).toBeNull();
    expect(screen.getByRole("button", { name: /^publish$/i })).toBeInTheDocument();
  });

  it("UI-PS-7: two drafts → only the FIRST publishable draft gets the one-tap action", () => {
    renderPanel([makeMatch({ id: "m1" }), makeMatch({ id: "m2" })], {
      rematchDeferEnabled: true,
      startCourt: START_COURT,
      onCallNextMatch: vi.fn(),
    });

    expect(screen.getAllByRole("button", { name: /publish & start on court 1/i })).toHaveLength(1);
    // The second draft still has its ordinary Publish button.
    expect(screen.getAllByRole("button", { name: /^publish$/i })).toHaveLength(1);
  });
});
