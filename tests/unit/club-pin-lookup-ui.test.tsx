// @vitest-environment happy-dom
// ============================================================
// Club PIN lookup — UI suite (admin roster + command-center sheet)
// ============================================================
// Covers search, reveal/hide, failures not swallowed, the Google outcome,
// duplicate-name Reset-first, prop fingerprint sync, auto-hide and the
// canLookupClubPins permission gate.
// ============================================================

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import fs from "node:fs";
import path from "node:path";
import type * as React from "react";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock("@/app/actions/clubs", () => ({
  createClubInvite: vi.fn(),
  removeMember: vi.fn(),
  restoreMember: vi.fn(),
  changeMemberRole: vi.fn(),
}));
vi.mock("@/app/actions/sessions", () => ({ createSession: vi.fn() }));
vi.mock("@/app/actions/profile", () => ({
  getPlayerPin: vi.fn(),
  resetPlayerPin: vi.fn(),
  updatePlayerPin: vi.fn(),
  updatePlayerSkill: vi.fn(),
}));
vi.mock("@/app/actions/club-pin-lookup", () => ({
  getClubMemberPin: vi.fn(),
  resetClubMemberPin: vi.fn(),
  listClubMembersForPinLookup: vi.fn(),
}));

import { ClubAdminPanel } from "@/components/clubs/club-admin-panel";
import { ClubPinLookupSheet } from "@/components/clubs/club-pin-lookup-sheet";
import { ClubPinRevealControls } from "@/components/clubs/club-pin-reveal-controls";
import { QueueControl } from "@/components/organizer/queue-control";
import {
  getClubMemberPin,
  listClubMembersForPinLookup,
  resetClubMemberPin,
} from "@/app/actions/club-pin-lookup";
import { removeMember, restoreMember } from "@/app/actions/clubs";
import type { ClubPinLookupMember } from "@/lib/club-pin-lookup-types";
import type { QueueFullWithWaitTime } from "@/types/database";

type AdminMember = React.ComponentProps<typeof ClubAdminPanel>["members"][number];

function member(over: Partial<AdminMember> = {}): AdminMember {
  return {
    id: "m-1",
    player_id: "p-1",
    role: "member",
    display_name: "Mary",
    joined_at: "2026-01-01T00:00:00Z",
    is_active: true,
    deactivation_kind: null,
    skill_level: "intermediate",
    needs_rename: false,
    ...over,
  };
}

function renderAdmin(
  members: AdminMember[],
  over: Partial<React.ComponentProps<typeof ClubAdminPanel>> = {}
) {
  return render(
    <ClubAdminPanel
      clubId="club-1"
      clubSlug="chillax"
      clubName="Chillax"
      members={members}
      viewerRole="owner"
      viewerId="owner-1"
      {...over}
    />
  );
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("Admin roster — search, reveal, failures, Google, duplicates", () => {
  it("filters members by normalized substring and restores the full list on clear", async () => {
    renderAdmin([member(), member({ id: "m-2", player_id: "p-2", display_name: "Alvin" })]);
    const input = screen.getByLabelText(/search members/i);
    await userEvent.type(input, "  mary ");
    expect(screen.getByText("Mary")).toBeTruthy();
    expect(screen.queryByText("Alvin")).toBeNull();
    await userEvent.clear(input);
    expect(screen.getByText("Alvin")).toBeTruthy();
  });

  it("Reveal PIN is present before any digits; reveal shows them; Hide removes them", async () => {
    vi.mocked(getClubMemberPin).mockResolvedValue({ success: true, message: "OK", pin: "4821" });
    renderAdmin([member()]);
    expect(screen.queryByText("4821")).toBeNull();
    const reveal = screen.getByRole("button", { name: /Reveal PIN for Mary/ });
    await userEvent.click(reveal);
    await waitFor(() => expect(screen.getByText("4821")).toBeTruthy());
    await userEvent.click(screen.getByRole("button", { name: /Hide PIN for Mary/ }));
    expect(screen.queryByText("4821")).toBeNull();
  });

  it("a failed action shows its message (inline, not silent)", async () => {
    vi.mocked(getClubMemberPin).mockResolvedValue({ success: false, message: "Not allowed." });
    renderAdmin([member()]);
    await userEvent.click(screen.getByRole("button", { name: /Reveal PIN for Mary/ }));
    expect((await screen.findByRole("alert")).textContent).toContain("Not allowed.");
  });

  it("Google outcome shows the Google instruction and no PIN digits", async () => {
    vi.mocked(getClubMemberPin).mockResolvedValue({
      success: true,
      googleSignIn: true,
      message: "This player uses Google sign-in. Tell them to tap Continue with Google.",
    });
    renderAdmin([member()]);
    await userEvent.click(screen.getByRole("button", { name: /Reveal PIN for Mary/ }));
    expect(await screen.findByText(/uses Google sign-in/)).toBeTruthy();
    expect(screen.queryByText(/^\d{4}$/)).toBeNull();
  });

  it("two same-name rows offer Reset before Reveal", () => {
    const { container } = renderAdmin([
      member(),
      member({ id: "m-2", player_id: "p-2", display_name: "  mary  " }),
    ]);
    const rows = container.querySelectorAll("li");
    expect(rows.length).toBe(2);
    for (const row of Array.from(rows)) {
      const buttons = within(row as HTMLElement).getAllByRole("button");
      const names = buttons.map((b) => b.getAttribute("aria-label") ?? b.textContent ?? "");
      const resetIdx = names.findIndex((n) => /Reset PIN/i.test(n));
      const revealIdx = names.findIndex((n) => /Reveal PIN/i.test(n));
      expect(resetIdx).toBeGreaterThanOrEqual(0);
      expect(revealIdx).toBeGreaterThan(resetIdx);
    }
  });

  it("reset returns a new PIN and is rendered", async () => {
    vi.mocked(getClubMemberPin).mockResolvedValue({ success: true, message: "OK", pin: "1111" });
    vi.mocked(resetClubMemberPin).mockResolvedValue({
      success: true,
      message: "PIN reset",
      pin: "7777",
    });
    renderAdmin([member()]);
    await userEvent.click(screen.getByRole("button", { name: /Reveal PIN for Mary/ }));
    await waitFor(() => expect(screen.getByText("1111")).toBeTruthy());
    await userEvent.click(screen.getByRole("button", { name: /Reset PIN for Mary/ }));
    await waitFor(() => expect(screen.getByText("7777")).toBeTruthy());
  });
});

describe("Admin roster — prop sync and auto-hide", () => {
  it("prop sync: same id with changed deactivation_kind hides Reveal and shows the self-leave note", () => {
    const { rerender } = renderAdmin([member()]);
    expect(screen.getByRole("button", { name: /Reveal PIN for Mary/ })).toBeTruthy();
    rerender(
      <ClubAdminPanel
        clubId="club-1"
        clubSlug="chillax"
        clubName="Chillax"
        members={[member({ deactivation_kind: "self" })]}
        viewerRole="owner"
        viewerId="owner-1"
      />
    );
    expect(screen.queryByRole("button", { name: /Reveal PIN for Mary/ })).toBeNull();
    expect(screen.getByText(/scan the club QR to re-enable PIN recovery/)).toBeTruthy();
  });

  it("prop sync: a replaced player_id or a disappeared row drops the visible PIN", async () => {
    vi.mocked(getClubMemberPin).mockResolvedValue({ success: true, message: "OK", pin: "4821" });
    const { rerender } = renderAdmin([member()]);
    await userEvent.click(screen.getByRole("button", { name: /Reveal PIN for Mary/ }));
    await waitFor(() => expect(screen.getByText("4821")).toBeTruthy());

    rerender(
      <ClubAdminPanel
        clubId="club-1"
        clubSlug="chillax"
        clubName="Chillax"
        members={[member({ player_id: "p-new" })]}
        viewerRole="owner"
        viewerId="owner-1"
      />
    );
    expect(screen.queryByText("4821")).toBeNull();
  });

  it("auto-hide: after 15 seconds the PIN text is gone", async () => {
    vi.useFakeTimers();
    vi.mocked(getClubMemberPin).mockResolvedValue({ success: true, message: "OK", pin: "4821" });
    renderAdmin([member()]);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Reveal PIN for Mary/ }));
      await Promise.resolve();
    });
    expect(screen.getByText("4821")).toBeTruthy();
    await act(async () => {
      vi.advanceTimersByTime(15_000);
    });
    expect(screen.queryByText("4821")).toBeNull();
  });

  it("a revealed PIN does not resurrect after Remove -> Restore (or lost manageability)", async () => {
    vi.mocked(getClubMemberPin).mockResolvedValue({ success: true, message: "OK", pin: "4821" });
    vi.mocked(removeMember).mockResolvedValue({ success: true, message: "Member removed." });
    vi.mocked(restoreMember).mockResolvedValue({ success: true, message: "Member restored." });
    renderAdmin([member()]);

    await userEvent.click(screen.getByRole("button", { name: /Reveal PIN for Mary/ }));
    await waitFor(() => expect(screen.getByText("4821")).toBeTruthy());

    await userEvent.click(screen.getByRole("button", { name: "Remove Mary" }));
    await userEvent.click(screen.getByRole("button", { name: "Yes" }));
    expect(screen.queryByText("4821")).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Restore" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Reveal PIN for Mary/ })).toBeTruthy()
    );
    expect(screen.queryByText("4821")).toBeNull();
    expect(getClubMemberPin).toHaveBeenCalledTimes(1);
  });

  it("a role change that removes manageability drops the visible PIN", async () => {
    vi.mocked(getClubMemberPin).mockResolvedValue({ success: true, message: "OK", pin: "4821" });
    // Viewer is an admin; target starts as a plain member (manageable).
    const { rerender } = render(
      <ClubAdminPanel
        clubId="club-1"
        clubSlug="chillax"
        clubName="Chillax"
        members={[member()]}
        viewerRole="admin"
        viewerId="admin-1"
      />
    );
    await userEvent.click(screen.getByRole("button", { name: /Reveal PIN for Mary/ }));
    await waitFor(() => expect(screen.getByText("4821")).toBeTruthy());
    rerender(
      <ClubAdminPanel
        clubId="club-1"
        clubSlug="chillax"
        clubName="Chillax"
        members={[member({ role: "admin" })]}
        viewerRole="admin"
        viewerId="admin-1"
      />
    );
    expect(screen.queryByText("4821")).toBeNull();

    // Demoted back: no stale PIN resurrects; a fresh reveal is required.
    rerender(
      <ClubAdminPanel
        clubId="club-1"
        clubSlug="chillax"
        clubName="Chillax"
        members={[member({ role: "member" })]}
        viewerRole="admin"
        viewerId="admin-1"
      />
    );
    expect(screen.queryByText("4821")).toBeNull();
  });

  it("a late reveal response after Remove does not resurrect the PIN on Restore", async () => {
    const pending = deferred<{ success: boolean; message: string; pin?: string }>();
    vi.mocked(getClubMemberPin).mockReturnValue(pending.promise);
    vi.mocked(removeMember).mockResolvedValue({ success: true, message: "Member removed." });
    vi.mocked(restoreMember).mockResolvedValue({ success: true, message: "Member restored." });
    renderAdmin([member()]);

    await userEvent.click(screen.getByRole("button", { name: /Reveal PIN for Mary/ }));
    await userEvent.click(screen.getByRole("button", { name: "Remove Mary" }));
    await userEvent.click(screen.getByRole("button", { name: "Yes" }));
    await act(async () => {
      pending.resolve({ success: true, message: "OK", pin: "4821" });
    });
    await userEvent.click(screen.getByRole("button", { name: "Restore" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Reveal PIN for Mary/ })).toBeTruthy()
    );
    expect(screen.queryByText("4821")).toBeNull();
    expect(getClubMemberPin).toHaveBeenCalledTimes(1);
  });

  it("a late reset response after Hide does not show the PIN again", async () => {
    vi.mocked(getClubMemberPin).mockResolvedValue({ success: true, message: "OK", pin: "1111" });
    const pending = deferred<{ success: boolean; message: string; pin?: string }>();
    vi.mocked(resetClubMemberPin).mockReturnValue(pending.promise);
    renderAdmin([member()]);

    await userEvent.click(screen.getByRole("button", { name: /Reveal PIN for Mary/ }));
    await waitFor(() => expect(screen.getByText("1111")).toBeTruthy());
    await userEvent.click(screen.getByRole("button", { name: /Reset PIN for Mary/ }));
    await userEvent.click(screen.getByRole("button", { name: /Hide PIN for Mary/ }));
    expect(screen.queryByText("1111")).toBeNull();
    await act(async () => {
      pending.resolve({ success: true, message: "PIN reset", pin: "7777" });
    });
    expect(screen.queryByText("7777")).toBeNull();
  });
});

describe("ClubPinRevealControls", () => {
  it("uses cc-* tokens, not raw Tailwind palette classes", () => {
    const src = fs.readFileSync(
      path.join(process.cwd(), "src/components/clubs/club-pin-reveal-controls.tsx"),
      "utf8"
    );
    expect(src).toMatch(/cc-/);
    expect(src).not.toMatch(/\b(?:text|bg)-(?:emerald|amber|blue|green|slate|purple|fuchsia)-\d/);
  });

  it("renders nothing when not manageable", () => {
    const { container } = render(
      <ClubPinRevealControls
        clubId="club-1"
        playerId="p-1"
        playerName="Mary"
        canManage={false}
        pin={null}
        googleMessage={null}
        onPinChange={vi.fn()}
        onGoogleMessage={vi.fn()}
      />
    );
    expect(container.textContent).toBe("");
  });
});

function listMember(over: Partial<ClubPinLookupMember> = {}): ClubPinLookupMember {
  return {
    player_id: "p-9",
    display_name: "Zoe",
    role: "member",
    skill_level: "beginner",
    needs_rename: false,
    manageable: true,
    ...over,
  };
}

describe("Command-center Find PIN sheet", () => {
  it("canLookupClubPins=false -> no Find PIN control", () => {
    render(<ClubPinLookupSheet clubId="club-1" canLookupClubPins={false} />);
    expect(screen.queryByRole("button", { name: "Find PIN" })).toBeNull();
  });

  it("true -> control present; opening fetches the roster; a member not in tonight's queue is searchable", async () => {
    vi.mocked(listClubMembersForPinLookup).mockResolvedValue({
      success: true,
      message: "OK",
      members: [listMember(), listMember({ player_id: "p-10", display_name: "Alvin" })],
    });
    render(<ClubPinLookupSheet clubId="club-1" canLookupClubPins />);
    await userEvent.click(screen.getByRole("button", { name: "Find PIN" }));
    expect(listClubMembersForPinLookup).toHaveBeenCalledWith("club-1");
    expect(await screen.findByText("Zoe")).toBeTruthy();
    await userEvent.type(screen.getByLabelText(/search members/i), "alv");
    expect(screen.getByText("Alvin")).toBeTruthy();
    expect(screen.queryByText("Zoe")).toBeNull();
  });

  it("non-admin list failure shows the server message, not a blank list", async () => {
    vi.mocked(listClubMembersForPinLookup).mockResolvedValue({
      success: false,
      message: "Not allowed.",
      members: [],
    });
    render(<ClubPinLookupSheet clubId="club-1" canLookupClubPins />);
    await userEvent.click(screen.getByRole("button", { name: "Find PIN" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Not allowed.");
  });

  it("permission flipping false closes/clears the dialog; returning true needs a fresh open + fetch", async () => {
    vi.mocked(listClubMembersForPinLookup).mockResolvedValue({
      success: true,
      message: "OK",
      members: [listMember()],
    });
    vi.mocked(getClubMemberPin).mockResolvedValue({ success: true, message: "OK", pin: "4821" });
    const { rerender } = render(<ClubPinLookupSheet clubId="club-1" canLookupClubPins />);
    await userEvent.click(screen.getByRole("button", { name: "Find PIN" }));
    await userEvent.click(await screen.findByRole("button", { name: /Reveal PIN for Zoe/ }));
    await waitFor(() => expect(screen.getByText("4821")).toBeTruthy());

    rerender(<ClubPinLookupSheet clubId="club-1" canLookupClubPins={false} />);
    expect(screen.queryByRole("button", { name: "Find PIN" })).toBeNull();

    rerender(<ClubPinLookupSheet clubId="club-1" canLookupClubPins />);
    expect(screen.getByRole("button", { name: "Find PIN" })).toBeTruthy();
    expect(screen.queryByText("4821")).toBeNull();
    expect(screen.queryByText("Zoe")).toBeNull();
    expect(listClubMembersForPinLookup).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByRole("button", { name: "Find PIN" }));
    await waitFor(() => expect(listClubMembersForPinLookup).toHaveBeenCalledTimes(2));
    expect(await screen.findByText("Zoe")).toBeTruthy();
  });
});

describe("Queue Reveal PIN regression", () => {
  it("PIN column is present at desktop (lg:table-cell) and Reveal PIN renders", () => {
    const entry: QueueFullWithWaitTime = {
      id: "entry-1",
      session_id: "sess-1",
      player_id: "p-1",
      joined_at: new Date().toISOString(),
      games_played: 0,
      status: "waiting",
      position: 1,
      is_paused: false,
      paused_at: null,
      created_at: new Date().toISOString(),
      display_name: "Mary",
      skill_level: "intermediate",
      skill_level_int: 3,
      wait_minutes: 1,
      is_bottleneck: false,
      status_priority: 2,
    };
    render(
      <QueueControl
        sessionId="sess-1"
        queue={[entry]}
        onCreateManualMatch={vi.fn().mockResolvedValue({})}
        onRemoveFromQueue={vi.fn().mockResolvedValue({})}
        onPausePlayer={vi.fn().mockResolvedValue({})}
      />
    );
    const header = screen.getByText("PIN").closest("th");
    expect(header?.className).toContain("lg:table-cell");
    const reveal = screen.getByRole("button", { name: "Reveal PIN" });
    expect(reveal.closest("td")?.className).toContain("lg:table-cell");
  });
});
