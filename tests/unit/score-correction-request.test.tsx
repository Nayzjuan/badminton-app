// @vitest-environment happy-dom
// ============================================================
// Unit Tests: player score correction request orientation
// ============================================================
//
// The history card above the request form is player-relative: its own score
// comes first. The correction form must share that order while still sending
// the server's fixed (team_a_score, team_b_score) payload.
//
// SCP-1 Team A: own-first values submit in (A, B) order.
// SCP-2 Team B: own-first values submit in (B, A) order as (A, B) arguments.
// SCP-3 Team B: the pending confirmation is also own-first.
// ============================================================

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import React from "react";
import type { SessionNotification } from "@/types/database";

vi.mock("@/app/actions/notifications", () => ({
  requestScoreCorrection: vi.fn(),
}));

import { requestScoreCorrection } from "@/app/actions/notifications";
import { ScoreCorrectionRequest } from "@/components/player/score-correction-request";

const mockRequest = vi.mocked(requestScoreCorrection);
const MATCH_ID = "44444444-4444-4444-8444-444444444444";

const pending = {
  id: "11111111-1111-4111-8111-111111111111",
  session_id: "22222222-2222-4222-8222-222222222222",
  kind: "score_correction",
  status: "unread",
  subject_player_id: "33333333-3333-4333-8333-333333333333",
  match_id: MATCH_ID,
  payload: {
    playerName: "Alex",
    proposedScoreA: 15,
    proposedScoreB: 31,
  },
  resolved_by: null,
  resolved_at: null,
  created_at: "2026-12-18T00:00:00.000Z",
} as SessionNotification;

function renderForm(myTeam: "a" | "b", initialScoreA = 15, initialScoreB = 21) {
  return render(
    <ScoreCorrectionRequest
      matchId={MATCH_ID}
      teamALabel="Team A players"
      teamBLabel="Team B players"
      initialScoreA={initialScoreA}
      initialScoreB={initialScoreB}
      myTeam={myTeam}
      sessionActive
      pending={undefined}
    />
  );
}

describe("ScoreCorrectionRequest — player-relative orientation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequest.mockResolvedValue({ success: true, message: "Correction requested." });
  });

  it("SCP-1: Team A's own-first fields keep their (A, B) submission order", async () => {
    const user = userEvent.setup();
    renderForm("a");

    await user.click(screen.getByRole("button", { name: /request score correction/i }));
    const inputs = screen.getAllByRole("spinbutton");
    expect(inputs.map((input) => (input as HTMLInputElement).value)).toEqual(["15", "21"]);

    await user.clear(inputs[0]);
    await user.type(inputs[0], "31");
    await user.clear(inputs[1]);
    await user.type(inputs[1], "15");
    await user.click(screen.getByRole("button", { name: /send request/i }));

    await waitFor(() => expect(mockRequest).toHaveBeenCalledWith(MATCH_ID, 31, 15));
  });

  it("SCP-2: Team B's own-first fields submit as team A then team B arguments", async () => {
    const user = userEvent.setup();
    renderForm("b");

    await user.click(screen.getByRole("button", { name: /request score correction/i }));
    const inputs = screen.getAllByRole("spinbutton");
    expect(inputs.map((input) => (input as HTMLInputElement).value)).toEqual(["21", "15"]);

    await user.clear(inputs[0]);
    await user.type(inputs[0], "31");
    await user.clear(inputs[1]);
    await user.type(inputs[1], "15");
    await user.click(screen.getByRole("button", { name: /send request/i }));

    await waitFor(() => expect(mockRequest).toHaveBeenCalledWith(MATCH_ID, 15, 31));
  });

  it("SCP-3: Team B's pending confirmation is own-first", () => {
    render(
      <ScoreCorrectionRequest
        matchId={MATCH_ID}
        teamALabel="Team A players"
        teamBLabel="Team B players"
        initialScoreA={15}
        initialScoreB={31}
        myTeam="b"
        sessionActive
        pending={pending}
      />
    );

    expect(screen.getByText(/Correction requested \(31–15\)\./i)).toBeInTheDocument();
  });
});
