// @vitest-environment happy-dom
// ============================================================
// RecapOrganizerActions — the closed-session SessionRecap header
// ============================================================

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: { href: string; children: React.ReactNode } & Record<string, unknown>) => (
    <a href={String(href)} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("@/components/wrapped/share-canvas", () => ({ copyShareText: vi.fn() }));

import { copyShareText } from "@/components/wrapped/share-canvas";
import { RecapOrganizerActions } from "@/components/organizer/recap-organizer-actions";

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(copyShareText).mockResolvedValue(true);
});

afterEach(() => cleanup());

function renderActions() {
  return render(
    <RecapOrganizerActions sessionId="session-1" clubSlug="chillax" sessionName="Friday Night" />
  );
}

describe("RecapOrganizerActions", () => {
  it("shows Share night recap and a Preview link to the public recap", () => {
    renderActions();
    expect(screen.getByRole("button", { name: "Share night recap" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Preview" })).toHaveAttribute(
      "href",
      "/c/chillax/recap/session-1"
    );
  });

  it("falls back to copying the canonical recap link and says so", async () => {
    const user = userEvent.setup();
    renderActions();
    await user.click(screen.getByRole("button", { name: "Share night recap" }));

    await waitFor(() =>
      expect(copyShareText).toHaveBeenCalledWith(
        `${window.location.origin}/c/chillax/recap/session-1`
      )
    );
    expect(await screen.findByRole("status")).toHaveTextContent(/recap link copied/i);
  });

  it("reports a copy failure instead of pretending the link was shared", async () => {
    const user = userEvent.setup();
    vi.mocked(copyShareText).mockResolvedValueOnce(false);
    renderActions();
    await user.click(screen.getByRole("button", { name: "Share night recap" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/couldn.t copy the recap link/i);
  });
});
