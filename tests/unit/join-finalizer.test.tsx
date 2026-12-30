// @vitest-environment happy-dom
// ============================================================
// JoinFinalizer — retry on failure, replace on success/rename
// ============================================================

import { describe, it, expect, vi, beforeEach } from "vitest";
import { StrictMode } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const { replace, router } = vi.hoisted(() => {
  const replace = vi.fn();
  return { replace, router: { replace } };
});
vi.mock("next/navigation", () => ({
  useRouter: () => router,
}));

vi.mock("@/app/actions/registration", () => ({
  completeRegistrationJoinAction: vi.fn(),
}));

vi.mock("@/lib/registration-analytics", () => ({
  trackRegistration: vi.fn(),
}));

vi.mock("@/components/sign-out-button", () => ({
  SignOutButton: () => <button type="button">Sign out of the app entirely</button>,
}));

import { JoinFinalizer } from "@/components/join/join-finalizer";
import { completeRegistrationJoinAction } from "@/app/actions/registration";
import { trackRegistration } from "@/lib/registration-analytics";

const SID = "00000000-0000-4000-8000-000000000001";

describe("JoinFinalizer", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("JF-1: success replace()s the derived destination and emits transitions only", async () => {
    vi.mocked(completeRegistrationJoinAction).mockResolvedValue({
      success: true,
      destination: `/c/chillax/play/${SID}`,
      membershipAction: "created",
      queueAction: "inserted",
      joined: true,
    });
    render(
      <StrictMode>
        <JoinFinalizer clubSlug="chillax" sessionId={SID} />
      </StrictMode>
    );
    await vi.waitFor(() => {
      expect(replace).toHaveBeenCalledWith(
        `/start?next=%2Fc%2Fchillax%2Fplay%2F${SID}%3Fjoined%3D1`
      );
    });
    expect(trackRegistration).toHaveBeenCalledWith(
      expect.objectContaining({ step: "membership_transition" })
    );
    expect(trackRegistration).toHaveBeenCalledWith(
      expect.objectContaining({ step: "queue_transition" })
    );
  });

  it("JF-2: unchanged no-ops do not emit transition events", async () => {
    vi.mocked(completeRegistrationJoinAction).mockResolvedValue({
      success: true,
      destination: `/c/chillax/play/${SID}`,
      membershipAction: "unchanged",
      queueAction: "unchanged",
      joined: false,
    });
    render(<JoinFinalizer clubSlug="chillax" sessionId={SID} />);
    await vi.waitFor(() => expect(replace).toHaveBeenCalled());
    expect(trackRegistration).not.toHaveBeenCalledWith(
      expect.objectContaining({ step: "membership_transition" })
    );
    expect(trackRegistration).not.toHaveBeenCalledWith(
      expect.objectContaining({ step: "queue_transition" })
    );
  });

  it("JF-3: a retryable failure shows Retry and a second click re-invokes the action", async () => {
    const user = userEvent.setup();
    vi.mocked(completeRegistrationJoinAction)
      .mockResolvedValueOnce({
        success: false,
        error: "Could not join this club. Please try again.",
        code: "membership_failed",
      })
      .mockResolvedValueOnce({
        success: true,
        destination: `/c/chillax/play/${SID}`,
        membershipAction: "unchanged",
        queueAction: "unchanged",
        joined: false,
      });
    render(<JoinFinalizer clubSlug="chillax" sessionId={SID} />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/could not join this club/i);
    const retry = screen.getByRole("button", { name: /retry/i });
    expect(retry.className).toMatch(/\bbg-cc-amber\b/);
    expect(retry.className).toMatch(/\btext-cc-btn-on-accent\b/);
    expect(retry.className).not.toMatch(/bg-amber-500/);
    const before = vi.mocked(completeRegistrationJoinAction).mock.calls.length;
    await user.click(screen.getByRole("button", { name: /retry/i }));
    await vi.waitFor(() =>
      expect(vi.mocked(completeRegistrationJoinAction).mock.calls.length).toBeGreaterThan(before)
    );
  });

  it("JF-4: rename result replace()s /rename with the canonical next", async () => {
    vi.mocked(completeRegistrationJoinAction).mockResolvedValue({
      success: false,
      requiresRename: true,
      next: `/j/${SID}`,
    });
    render(<JoinFinalizer clubSlug="chillax" sessionId={SID} />);
    await vi.waitFor(() => {
      expect(replace).toHaveBeenCalledWith(`/rename?next=${encodeURIComponent(`/j/${SID}`)}`);
    });
  });

  it("JF-5: a terminal failure offers exits, not a futile Retry", async () => {
    vi.mocked(completeRegistrationJoinAction).mockResolvedValue({
      success: false,
      error: "This session has ended or the link is invalid.",
      code: "session_invalid",
    });
    render(<JoinFinalizer clubSlug="chillax" sessionId={SID} />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/session has ended/i);
    expect(screen.queryByRole("button", { name: /^retry$/i })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /go home/i })).toHaveAttribute("href", "/");
    expect(screen.getByRole("button", { name: /sign out/i })).toBeInTheDocument();
  });

  it("JF-6: an unauthenticated failure points at sign-in, not Retry", async () => {
    vi.mocked(completeRegistrationJoinAction).mockResolvedValue({
      success: false,
      error: "Not signed in.",
      code: "unauthenticated",
    });
    render(<JoinFinalizer clubSlug="chillax" sessionId={SID} />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/not signed in/i);
    expect(screen.queryByRole("button", { name: /^retry$/i })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /go to sign in/i })).toHaveAttribute(
      "href",
      "/?next=" + encodeURIComponent("/j/" + SID)
    );
  });

  it("JF-8: an unauthenticated club-only join keeps the club join context through sign-in", async () => {
    vi.mocked(completeRegistrationJoinAction).mockResolvedValue({
      success: false,
      error: "Not signed in.",
      code: "unauthenticated",
    });
    render(<JoinFinalizer clubSlug="chillax" />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/not signed in/i);
    expect(screen.getByRole("link", { name: /go to sign in/i })).toHaveAttribute(
      "href",
      "/?next=" + encodeURIComponent("/c/chillax/join")
    );
  });

  it("JF-7: a thrown action is retryable and still offers a home exit", async () => {
    vi.mocked(completeRegistrationJoinAction).mockRejectedValue(new Error("network"));
    render(<JoinFinalizer clubSlug="chillax" sessionId={SID} />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/something went wrong/i);
    expect(screen.getByRole("button", { name: /^retry$/i })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /go home/i })).toHaveAttribute("href", "/");
  });
});
