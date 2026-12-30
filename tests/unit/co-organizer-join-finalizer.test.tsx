// @vitest-environment happy-dom
// ============================================================
// CoOrganizerJoinFinalizer — terminal invite errors offer exits, not futile Retry
// ============================================================
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";

const { replace, router } = vi.hoisted(() => {
  const replace = vi.fn();
  return { replace, router: { replace, push: vi.fn() } };
});
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/app/actions/sessions", () => ({ redeemCoOrganizerInvite: vi.fn() }));
vi.mock("@/components/sign-out-button", () => ({
  SignOutButton: () => <button type="button">Sign out of the app entirely</button>,
}));

import { CoOrganizerJoinFinalizer } from "@/components/join/co-organizer-join-finalizer";
import { redeemCoOrganizerInvite } from "@/app/actions/sessions";

const TOKEN = "abcdefghijklmnopqrstuvwxyz012345";

describe("CoOrganizerJoinFinalizer", () => {
  beforeEach(() => vi.clearAllMocks());

  it("COJ-1: invalid/expired invite shows Go home, hides Retry", async () => {
    vi.mocked(redeemCoOrganizerInvite).mockResolvedValue({
      success: false,
      message: "This invite is invalid or expired.",
    });
    render(<CoOrganizerJoinFinalizer token={TOKEN} />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/invalid or expired/i);
    expect(screen.queryByRole("button", { name: /^retry$/i })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /go home/i })).toHaveAttribute("href", "/");
    expect(replace).not.toHaveBeenCalled();
  });

  it("COJ-4: a profile-load failure is transient and keeps Retry", async () => {
    vi.mocked(redeemCoOrganizerInvite).mockResolvedValue({
      success: false,
      message: "Unable to load your profile. Please try again.",
    });
    render(<CoOrganizerJoinFinalizer token={TOKEN} />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/unable to load your profile/i);
    expect(screen.getByRole("button", { name: /^retry$/i })).toBeInTheDocument();
    expect(screen.queryByText(/fresh co-organizer QR/i)).not.toBeInTheDocument();
  });

  it("COJ-5: a signed-out caller keeps the co-org invite and sees no fresh-QR copy", async () => {
    vi.mocked(redeemCoOrganizerInvite).mockResolvedValue({
      success: false,
      message: "Not authenticated.",
    });
    render(<CoOrganizerJoinFinalizer token={TOKEN} />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/not authenticated/i);
    expect(screen.queryByRole("button", { name: /^retry$/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/fresh co-organizer QR/i)).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /go to sign in/i })).toHaveAttribute(
      "href",
      "/?next=" + encodeURIComponent("/o/" + TOKEN)
    );
  });

  it("COJ-6: a transient invite-check failure keeps Retry (not fresh-QR copy)", async () => {
    vi.mocked(redeemCoOrganizerInvite).mockResolvedValue({
      success: false,
      message: "Could not check this invite. Please try again.",
    });
    render(<CoOrganizerJoinFinalizer token={TOKEN} />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/could not check this invite/i);
    expect(screen.getByRole("button", { name: /^retry$/i })).toBeInTheDocument();
    expect(screen.queryByText(/fresh co-organizer QR/i)).not.toBeInTheDocument();
  });

  it("COJ-2: a transient failure keeps Retry and offers Go home", async () => {
    vi.mocked(redeemCoOrganizerInvite).mockResolvedValue({
      success: false,
      message: "Service unavailable. Please try again.",
    });
    render(<CoOrganizerJoinFinalizer token={TOKEN} />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/service unavailable/i);
    expect(screen.getByRole("button", { name: /^retry$/i })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /go home/i })).toHaveAttribute("href", "/");
  });

  it("COJ-3: successful redemption replaces with the organizer destination", async () => {
    vi.mocked(redeemCoOrganizerInvite).mockResolvedValue({
      success: true,
      message: "Joined as co-organizer.",
      destination: "/c/chillax/organizer/session-1",
    });
    render(<CoOrganizerJoinFinalizer token={TOKEN} />);
    await vi.waitFor(() => {
      expect(replace).toHaveBeenCalledWith("/start?next=%2Fc%2Fchillax%2Forganizer%2Fsession-1");
    });
  });
});
