// @vitest-environment happy-dom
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

  it("does nothing on excluded paths such as /start", async () => {
    window.history.replaceState({}, "", "/start");
    const navigate = vi.fn();
    render(<YearWrappedRefreshGate navigate={navigate} />);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(getYearWrappedRefreshRedirect).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });
});
