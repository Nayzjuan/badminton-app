// @vitest-environment happy-dom
// ============================================================
// Pending MatchAlert — "I'm ready" toggle
// ============================================================
// The pending overlay's bottom control is optimistic via the parent-owned
// readyAt prop (the queue hook above it). Tests cover label/ARIA state, the
// in-flight double-tap guard, both action refusal messages, and the exiting
// MatchAlertPresence layer still showing the ready label after the match ends.
// ============================================================

import { describe, it, expect, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { MatchAlert, MatchAlertPresence } from "@/components/player/match-alert";
import type { Court, Profile } from "@/types/database";

vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
  cb(0);
  return 0;
});
vi.stubGlobal("cancelAnimationFrame", () => {});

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
};

const READY_AT = "2027-01-03T00:30:00.000Z";

describe("MatchAlert — pending ready toggle", () => {
  it("renders no ready control when no handler is supplied", () => {
    render(
      <MatchAlert
        {...baseProps}
        matchStatus="pending"
        court={null}
        onDeckPosition={1}
        totalOnDeck={1}
      />
    );
    expect(screen.queryByRole("button", { name: /i'm ready/i })).toBeNull();
  });

  it("toggles ready on and off through the controlled readyAt prop", async () => {
    const user = userEvent.setup();
    const onToggleReady = vi.fn().mockResolvedValue({});
    const props = {
      ...baseProps,
      matchStatus: "pending" as const,
      court: null,
      onDeckPosition: 1,
      totalOnDeck: 1,
      onToggleReady,
    };
    const { rerender } = render(<MatchAlert {...props} readyAt={null} />);

    const readyButton = screen.getByRole("button", { name: "I'm ready" });
    expect(readyButton).toHaveAttribute("aria-pressed", "false");
    await user.click(readyButton);
    expect(onToggleReady).toHaveBeenCalledWith(true);

    rerender(<MatchAlert {...props} readyAt={READY_AT} />);
    const undoButton = screen.getByRole("button", {
      name: /ready\. organizer can see it/i,
    });
    expect(undoButton).toHaveAttribute("aria-pressed", "true");
    await user.click(undoButton);
    expect(onToggleReady).toHaveBeenLastCalledWith(false);
  });

  it("ignores a second tap while the first ready request is in flight", async () => {
    let resolveToggle!: (value: { error?: string }) => void;
    const onToggleReady = vi.fn(
      () =>
        new Promise<{ error?: string }>((resolve) => {
          resolveToggle = resolve;
        })
    );
    render(
      <MatchAlert
        {...baseProps}
        matchStatus="pending"
        court={null}
        readyAt={null}
        onToggleReady={onToggleReady}
      />
    );

    const button = screen.getByRole("button", { name: "I'm ready" });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(onToggleReady).toHaveBeenCalledTimes(1);
    expect(button).toHaveAttribute("aria-disabled", "true");
    await act(async () => resolveToggle({}));
  });

  it.each(["You're paused. Ask the organizer.", "You're not on deck any more."])(
    "shows the refusal message: %s",
    async (message) => {
      const user = userEvent.setup();
      const onToggleReady = vi.fn().mockResolvedValue({ error: message });
      render(
        <MatchAlert
          {...baseProps}
          matchStatus="pending"
          court={null}
          readyAt={null}
          onToggleReady={onToggleReady}
        />
      );

      await user.click(screen.getByRole("button", { name: "I'm ready" }));
      expect(await screen.findByRole("alert")).toHaveTextContent(message);
    }
  );
});

function PresenceHarness() {
  const [readyAt, setReadyAt] = useState<string | null>(null);
  const [show, setShow] = useState(true);
  return (
    <div>
      <button type="button" onClick={() => setShow(false)}>
        Dismiss overlay
      </button>
      <MatchAlertPresence
        active={
          show
            ? {
                ...baseProps,
                matchStatus: "pending",
                court: null,
                readyAt,
                onToggleReady: async (next) => {
                  setReadyAt(next ? READY_AT : null);
                  return {};
                },
              }
            : null
        }
      />
    </div>
  );
}

describe("MatchAlertPresence — ready state through exit", () => {
  it("keeps a ready state set after mount visible in the exiting layer", async () => {
    const user = userEvent.setup();
    const { container } = render(<PresenceHarness />);

    await user.click(screen.getByRole("button", { name: "I'm ready" }));
    expect(screen.getByText("Ready. Organizer can see it.")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Dismiss overlay" }));
    // The overlay is now the aria-hidden outgoing slide layer; its snapshot
    // must carry the optimistic ready state rather than reverting to "I'm ready".
    expect(screen.getByText("Ready. Organizer can see it.")).toBeInTheDocument();
    const outgoing = container.querySelector('[aria-hidden="true"]');
    expect(outgoing).toHaveAttribute("inert");
    expect(outgoing?.querySelector("button")).not.toBeNull();
  });

  it("re-homes focus to the overlay root when pending becomes in_progress", () => {
    const court: Court = {
      id: "court-1",
      session_id: "sess-1",
      name: "Court 1",
      status: "in_use",
      status_version: 0,
      created_at: "2027-01-01T00:00:00Z",
    };
    const pending = {
      ...baseProps,
      matchStatus: "pending" as const,
      court: null,
      readyAt: null,
      onToggleReady: vi.fn().mockResolvedValue({}),
    };
    const inProgress = {
      ...baseProps,
      matchStatus: "in_progress" as const,
      court,
      scoreSlot: <button type="button">Enter score</button>,
    };
    const { container, rerender } = render(<MatchAlertPresence active={pending} />);

    const readyButton = screen.getByRole("button", { name: "I'm ready" });
    readyButton.focus();
    expect(readyButton).toHaveFocus();

    rerender(<MatchAlertPresence active={inProgress} />);
    const root = container.firstElementChild as HTMLElement;
    expect(root).toHaveAttribute("tabindex", "-1");
    expect(document.activeElement).toBe(root);
    expect(screen.getByRole("region", { name: /match starting/i })).toBeInTheDocument();
  });
});
