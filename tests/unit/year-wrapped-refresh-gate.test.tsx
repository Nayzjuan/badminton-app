// @vitest-environment happy-dom
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";

const { getYearWrappedRefreshRedirect } = vi.hoisted(() => ({
  getYearWrappedRefreshRedirect: vi.fn(),
}));

vi.mock("@/app/actions/year-wrapped", () => ({
  getYearWrappedRefreshRedirect,
}));

import { YearWrappedRefreshGate } from "@/components/year-wrapped/year-wrapped-refresh-gate";

const SID = "00000000-0000-4000-8000-000000000001";
const NEXT = `/c/chillax/play/${SID}?joined=1`;
const TARGET = `/c/chillax/wrapped/year/2026?launch=1&next=${encodeURIComponent(NEXT)}`;

beforeEach(() => {
  vi.clearAllMocks();
  getYearWrappedRefreshRedirect.mockReset();
  window.history.replaceState({}, "", NEXT);
});

afterEach(() => {
  cleanup();
  window.history.replaceState({}, "", "/");
});

describe("YearWrappedRefreshGate", () => {
  it("redirects once when a fresh document mounts on an eligible page", async () => {
    getYearWrappedRefreshRedirect.mockResolvedValue(TARGET);
    const navigate = vi.fn();
    const { rerender } = render(<YearWrappedRefreshGate navigate={navigate} />);

    await waitFor(() => expect(getYearWrappedRefreshRedirect).toHaveBeenCalledWith({ next: NEXT }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith(TARGET));

    rerender(<YearWrappedRefreshGate navigate={navigate} />);
    expect(getYearWrappedRefreshRedirect).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledTimes(1);
  });

  it("still redirects under StrictMode remount", async () => {
    getYearWrappedRefreshRedirect.mockResolvedValue(TARGET);
    const navigate = vi.fn();
    render(
      <StrictMode>
        <YearWrappedRefreshGate navigate={navigate} />
      </StrictMode>
    );
    await waitFor(() => expect(navigate).toHaveBeenCalledWith(TARGET));
    expect(getYearWrappedRefreshRedirect).toHaveBeenCalledTimes(1);
  });

  it("does nothing on excluded paths such as /start, login, and TV", async () => {
    const navigate = vi.fn();
    for (const path of ["/", `/tv/${SID}`, `/c/chillax/tv/${SID}`, "/start"]) {
      getYearWrappedRefreshRedirect.mockClear();
      navigate.mockClear();
      window.history.replaceState({}, "", path);
      render(<YearWrappedRefreshGate navigate={navigate} />);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(getYearWrappedRefreshRedirect).not.toHaveBeenCalled();
      expect(navigate).not.toHaveBeenCalled();
      cleanup();
    }
  });

  it("does not redirect if the document navigates away before the check returns", async () => {
    let resolveRedirect: (url: string | null) => void = () => {};
    getYearWrappedRefreshRedirect.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRedirect = resolve;
        })
    );
    const navigate = vi.fn();
    render(<YearWrappedRefreshGate navigate={navigate} />);
    await waitFor(() => expect(getYearWrappedRefreshRedirect).toHaveBeenCalledWith({ next: NEXT }));

    window.history.replaceState({}, "", "/c/chillax/wrapped/session-1/player-1");
    resolveRedirect(TARGET);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(navigate).not.toHaveBeenCalled();
  });

  it("does not redirect if session-close has already moved to the lobby", async () => {
    let resolveRedirect: (url: string | null) => void = () => {};
    getYearWrappedRefreshRedirect.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRedirect = resolve;
        })
    );
    const navigate = vi.fn();
    render(<YearWrappedRefreshGate navigate={navigate} />);
    await waitFor(() => expect(getYearWrappedRefreshRedirect).toHaveBeenCalledWith({ next: NEXT }));

    window.history.replaceState({}, "", "/c/chillax");
    resolveRedirect(TARGET);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(navigate).not.toHaveBeenCalled();
  });

  it("still redirects when the delayed check returns on the same page", async () => {
    let resolveRedirect: (url: string | null) => void = () => {};
    getYearWrappedRefreshRedirect.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRedirect = resolve;
        })
    );
    const navigate = vi.fn();
    render(<YearWrappedRefreshGate navigate={navigate} />);
    await waitFor(() => expect(getYearWrappedRefreshRedirect).toHaveBeenCalledWith({ next: NEXT }));

    resolveRedirect(TARGET);
    await waitFor(() => expect(navigate).toHaveBeenCalledWith(TARGET));
  });
});
