// @vitest-environment happy-dom
// ============================================================
// SessionNoticeComposer — form, count, send, remove
// ============================================================

import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const mocks = vi.hoisted(() => ({
  notices: [] as Array<{ id: string; body: string; createdAt: string; expiresAt: string }>,
  refresh: vi.fn(async () => {}),
  receive: vi.fn(),
  send: vi.fn(),
  remove: vi.fn(),
}));

vi.mock("@/app/actions/session-notices", () => ({
  sendSessionNotice: mocks.send,
  removeSessionNotice: mocks.remove,
}));

import { SessionNoticeComposer } from "@/components/organizer/session-notice-composer";

const NOTICE = {
  id: "n1",
  body: "Court 2 closing early",
  createdAt: new Date(Date.now() - 60_000).toISOString(),
  expiresAt: new Date(Date.now() + 600_000).toISOString(),
};

beforeEach(() => {
  mocks.notices = [];
  mocks.refresh.mockReset().mockResolvedValue(undefined);
  mocks.receive.mockReset();
  mocks.send.mockReset();
  mocks.remove.mockReset();
});

function renderComposer(isClosed = false) {
  return render(
    <SessionNoticeComposer
      sessionId="sess-1"
      isClosed={isClosed}
      notices={mocks.notices}
      refresh={mocks.refresh}
      receive={mocks.receive}
    />
  );
}

describe("SessionNoticeComposer", () => {
  it("is not rendered once the session is closed", () => {
    renderComposer(true);
    expect(screen.queryByTestId("session-notice-composer-button")).toBeNull();
  });

  it("opens the form, refreshes notices, and shows the count only in the last 40", async () => {
    const user = userEvent.setup();
    renderComposer();

    await user.click(screen.getByRole("button", { name: "Live notices" }));
    expect(mocks.refresh).toHaveBeenCalled();
    const textarea = screen.getByLabelText("Notice message");
    expect(screen.getByRole("button", { name: "Send to everyone" })).toBeDisabled();
    expect(screen.getByRole("option", { name: "15 min" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "1 hour" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Until close" })).toBeInTheDocument();

    fireEvent.change(textarea, { target: { value: "a".repeat(240) } });
    expect(screen.queryByText("240/280")).toBeNull();
    fireEvent.change(textarea, { target: { value: "a".repeat(241) } });
    expect(screen.getByText("241/280")).toBeInTheDocument();
    fireEvent.change(textarea, { target: { value: "a".repeat(281) } });
    expect(screen.getByText("281/280")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send to everyone" })).toBeDisabled();
  });

  it("sends with the chosen duration and hands the notice to the live store", async () => {
    const user = userEvent.setup();
    const sent = { ...NOTICE, id: "n2", body: "Court 2 closing early" };
    mocks.send.mockResolvedValue({ success: true, message: "Notice sent.", notice: sent });
    renderComposer();

    await user.click(screen.getByRole("button", { name: "Live notices" }));
    await user.type(screen.getByLabelText("Notice message"), "Court 2 closing early");
    await user.selectOptions(screen.getByLabelText("Notice duration"), "60");
    await user.click(screen.getByRole("button", { name: "Send to everyone" }));

    await waitFor(() =>
      expect(mocks.send).toHaveBeenCalledWith("sess-1", "Court 2 closing early", 60)
    );
    expect(mocks.receive).toHaveBeenCalledWith({ action: "sent", notice: sent });
    expect(await screen.findByText("Notice sent.")).toBeInTheDocument();
    expect(screen.getByLabelText("Notice message")).toHaveValue("");
  });

  it("shows the refusal from the server as an alert", async () => {
    const user = userEvent.setup();
    mocks.send.mockResolvedValue({
      success: false,
      error: "Three notices are already live. Remove one first.",
    });
    renderComposer();

    await user.click(screen.getByRole("button", { name: "Live notices" }));
    await user.type(screen.getByLabelText("Notice message"), "Hello");
    await user.click(screen.getByRole("button", { name: "Send to everyone" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Three notices are already live. Remove one first."
    );
  });

  it("lists active notices and removes one through the action", async () => {
    mocks.notices = [NOTICE];
    mocks.remove.mockResolvedValue({ success: true, message: "Notice removed." });
    const user = userEvent.setup();
    renderComposer();

    await user.click(screen.getByRole("button", { name: "Live notices" }));
    expect(screen.getByText("Court 2 closing early")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Remove notice:/ }));

    expect(mocks.remove).toHaveBeenCalledWith("sess-1", "n1");
    expect(mocks.receive).toHaveBeenCalledWith({ action: "removed", id: "n1" });
    expect(await screen.findByText("Notice removed.")).toBeInTheDocument();
  });

  it("shows notices added to the lifted store while the popover is open", async () => {
    const user = userEvent.setup();
    const { rerender } = renderComposer();
    await user.click(screen.getByRole("button", { name: "Live notices" }));
    expect(screen.getByText("No live notices.")).toBeInTheDocument();

    rerender(
      <SessionNoticeComposer
        sessionId="sess-1"
        isClosed={false}
        notices={[NOTICE]}
        refresh={mocks.refresh}
        receive={mocks.receive}
      />
    );
    expect(screen.getByText("Court 2 closing early")).toBeInTheDocument();
  });
});
