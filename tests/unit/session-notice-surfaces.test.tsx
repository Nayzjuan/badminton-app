// @vitest-environment happy-dom
// ============================================================
// Notice surfaces — MatchAlert line and TV band
// ============================================================

import { describe, it, expect, vi, afterEach } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MatchAlert } from "@/components/player/match-alert";
import { TvNoticeBand } from "@/app/tv/[sessionId]/tv-board";
import type { Profile } from "@/types/database";

vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
  cb(0);
  return 0;
});
vi.stubGlobal("cancelAnimationFrame", () => {});

const NOTICE = {
  id: "n1",
  body: "Court 2 closing early",
  createdAt: "2027-01-03T12:00:00.000Z",
  expiresAt: "2027-01-03T12:15:00.000Z",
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
    created_at: "2027-01-01T00:00:00Z",
    updated_at: "2027-01-01T00:00:00Z",
  };
}

const baseProps = {
  myDisplayName: "Me",
  mySkillLevel: "intermediate" as const,
  teammates: [profile("t1", "Teammate")],
  opponents: [profile("o1", "Opp1"), profile("o2", "Opp2")],
  isMixedLevel: false,
  notice: NOTICE,
};

afterEach(() => cleanup());

describe("notice surfaces", () => {
  it("shows one notice line inside the pending MatchAlert", () => {
    render(
      <MatchAlert
        {...baseProps}
        matchStatus="pending"
        court={null}
        onDeckPosition={1}
        totalOnDeck={1}
      />
    );
    expect(screen.getByText("Court 2 closing early")).toBeInTheDocument();
  });

  it("shows one notice line inside the in-progress MatchAlert", () => {
    render(
      <MatchAlert
        {...baseProps}
        matchStatus="in_progress"
        court={{
          id: "c1",
          session_id: "s1",
          name: "Court 2",
          status: "in_use",
          status_version: 0,
          created_at: "2027-01-01T00:00:00Z",
        }}
      />
    );
    expect(screen.getByText("Court 2 closing early")).toBeInTheDocument();
  });

  it("renders the TV bottom band with the notice text", () => {
    render(<TvNoticeBand notice={NOTICE} />);
    expect(screen.getByTestId("tv-notice-band")).toHaveTextContent("Court 2 closing early");
  });
});
