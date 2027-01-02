// @vitest-environment happy-dom
// ============================================================
// MatchupLine + MatchAlert rendering
// ============================================================
// * no story (loading / failed / no access) renders nothing at all
// * the line sits under the roster in both overlay layouts
// * the court call and score entry keep their position and presence
// * a story that loads after mount survives the exit animation
//   (MatchAlertPresence keeps the latest same-status props)
// ============================================================

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, act } from "@testing-library/react";
import { MatchAlert, MatchAlertPresence } from "@/components/player/match-alert";
import { MatchupLine } from "@/components/player/matchup-line";
import type { Court, Profile } from "@/types/database";
import type { MatchupStory } from "@/lib/matchup-story";

vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
  cb(0);
  return 0;
});
vi.stubGlobal("cancelAnimationFrame", () => {});

const COURT: Court = {
  id: "court-1",
  session_id: "sess-1",
  name: "Court 2",
  status: "in_use",
  status_version: 0,
  created_at: "2026-01-01T00:00:00Z",
};

function profile(id: string, name: string): Profile {
  return {
    id,
    display_name: name,
    skill_level: "intermediate",
    pin: "1234",
    vip_tag: null,
    vip_theme: null,
    needs_rename: false,
    collided_name: null,
    flagged_at: null,
    needs_name_confirm: false,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };
}

const BASE = {
  myDisplayName: "Me",
  mySkillLevel: "intermediate" as const,
  teammates: [profile("t1", "Ana")],
  opponents: [profile("o1", "Marco"), profile("o2", "Lee")],
  isMixedLevel: false,
};

const STORY: MatchupStory = {
  primary: "Same four as before. You lead 2–1.",
  supporting: "You're 4–2 against Marco.",
};

function active(status: "pending" | "in_progress", matchup: MatchupStory | null) {
  return {
    ...BASE,
    matchStatus: status,
    court: status === "in_progress" ? COURT : null,
    matchup,
    onDeckPosition: 1,
    totalOnDeck: 1,
    scoreSlot: status === "in_progress" ? <div data-testid="score-entry">Score entry</div> : null,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("MatchupLine", () => {
  it("renders nothing with no story", () => {
    const { container } = render(<MatchupLine story={null} tone="amber" />);
    expect(container).toBeEmptyDOMElement();
  });

  it("renders the primary line and at most one supporting line", () => {
    const { container } = render(<MatchupLine story={STORY} tone="amber" />);
    expect(screen.getByText(STORY.primary)).toBeInTheDocument();
    expect(screen.getByText(STORY.supporting!)).toBeInTheDocument();
    expect(container.querySelectorAll("p")).toHaveLength(2);
  });

  it("renders only the primary line when there is no supporting fact", () => {
    const { container } = render(
      <MatchupLine story={{ primary: "Met Marco once. You won.", supporting: null }} tone="navy" />
    );
    expect(container.querySelectorAll("p")).toHaveLength(1);
    expect(screen.getByText("Met Marco once. You won.")).toBeInTheDocument();
  });
});

describe("MatchAlert — matchup placement", () => {
  it("shows the line under the roster in the pending layout", () => {
    render(<MatchAlert {...BASE} matchStatus="pending" court={null} matchup={STORY} />);
    const line = screen.getByTestId("matchup-line");
    expect(line).toHaveTextContent(STORY.primary);
    expect(line).toHaveTextContent(STORY.supporting!);
    expect(screen.getByText("Your Team")).toBeInTheDocument();
  });

  it("shows the line in the in_progress layout and keeps court call before score entry", () => {
    render(
      <MatchAlert {...active("in_progress", STORY)} matchStatus="in_progress" court={COURT} />
    );
    const line = screen.getByTestId("matchup-line");
    const heading = screen.getByRole("heading", { name: /court 2/i });
    const score = screen.getByTestId("score-entry");
    const precedes = (a: Node, b: Node) =>
      Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

    expect(screen.getByText(STORY.primary)).toBeInTheDocument();
    expect(precedes(heading, line)).toBe(true);
    expect(precedes(line, score)).toBe(true);
  });

  it("renders no line without a story, leaving the rest intact", () => {
    render(
      <MatchAlert
        {...BASE}
        matchStatus="in_progress"
        court={COURT}
        scoreSlot={<div data-testid="score-entry">Score entry</div>}
      />
    );
    expect(screen.queryByTestId("matchup-line")).toBeNull();
    expect(screen.getByRole("heading", { name: /court 2/i })).toBeInTheDocument();
    expect(screen.getByTestId("score-entry")).toBeInTheDocument();
  });
});

describe("MatchAlertPresence — exit snapshot", () => {
  it("keeps a story that loads after mount through the exit animation", () => {
    const { rerender } = render(<MatchAlertPresence active={active("pending", null)} />);
    expect(screen.queryByTestId("matchup-line")).toBeNull();

    // The hook resolves after mount; the same status keeps the same overlay,
    // now with the story as a prop.
    rerender(<MatchAlertPresence active={active("pending", STORY)} />);
    expect(screen.getByText(STORY.primary)).toBeInTheDocument();

    // The match goes away: the outgoing layer must snapshot the LATEST props,
    // not the props from when the overlay first mounted.
    rerender(<MatchAlertPresence active={null} />);
    expect(screen.getByText(STORY.primary)).toBeInTheDocument();

    // After the exit animation the layer is gone.
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(screen.queryByText(STORY.primary)).toBeNull();
  });

  it("keeps the latest story through a pending to in_progress crossfade", () => {
    const { rerender } = render(<MatchAlertPresence active={active("pending", null)} />);
    rerender(<MatchAlertPresence active={active("pending", STORY)} />);
    rerender(<MatchAlertPresence active={active("in_progress", STORY)} />);
    // Both the incoming and outgoing layers now carry the story.
    expect(screen.getAllByText(STORY.primary).length).toBeGreaterThanOrEqual(1);

    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(screen.getAllByText(STORY.primary)).toHaveLength(1);
  });
});
