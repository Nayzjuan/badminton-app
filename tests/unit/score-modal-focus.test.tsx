// @vitest-environment happy-dom
// ============================================================
// Unit Tests: ScoreModal initial focus vs. user input
// ============================================================
//
// The score dialog used an 80 ms timer to focus Team A. Under load that timer
// could fire after the player had already focused Team B; the next digit then
// landed in Team A (observed as team A "218" while team B held "1").
//
// SMF-1 Opening the dialog focuses the Team A score input.
// SMF-2 A pending setup timer cannot move focus away from Team B.
// ============================================================

import { describe, it, expect, vi, afterEach } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import { ScoreModal } from "@/components/organizer/score-modal";
import type { EnrichedMatch } from "@/hooks/use-organizer-data";

const MATCH = {
  id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
  court: { name: "Court 1" },
  players: [
    { team: "a", profile: { display_name: "Ada" } },
    { team: "a", profile: { display_name: "Bea" } },
    { team: "b", profile: { display_name: "Cam" } },
    { team: "b", profile: { display_name: "Dee" } },
  ],
} as unknown as EnrichedMatch;

function renderModal() {
  render(<ScoreModal open match={MATCH} onSubmit={() => Promise.resolve({})} onClose={vi.fn()} />);
  return screen.getAllByRole("spinbutton");
}

afterEach(() => {
  vi.useRealTimers();
});

describe("ScoreModal initial focus", () => {
  it("SMF-1: opening the dialog focuses the Team A score input", async () => {
    const inputs = renderModal();

    await waitFor(() => expect(inputs[0]).toHaveFocus());
  });

  it("SMF-2: a delayed setup focus cannot steal focus from Team B", () => {
    vi.useFakeTimers();
    const inputs = renderModal();

    act(() => inputs[1].focus());
    expect(inputs[1]).toHaveFocus();

    act(() => vi.advanceTimersByTime(200));
    expect(inputs[1]).toHaveFocus();
  });
});
