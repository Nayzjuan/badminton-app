// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

const { prepare, setBypass } = vi.hoisted(() => ({
  prepare: vi.fn(),
  setBypass: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
}));
vi.mock("@/app/actions/year-wrapped", () => ({
  prepareYearWrappedLaunch: prepare,
  setYearWrappedBypass: setBypass,
}));

import { YearWrappedLaunch } from "@/components/year-wrapped/year-wrapped-launch";

afterEach(cleanup);

beforeEach(() => {
  prepare.mockReset();
  setBypass.mockReset();
});

const props = {
  clubSlug: "chillax",
  clubName: "Chillax",
  year: 2026,
  playerName: "Stelle",
  nextPath: "/c/chillax/play/00000000-0000-4000-8000-000000000001",
  exitLabel: "Enter session",
};

describe("YearWrappedLaunch transport recovery", () => {
  it("offers the exit when the launch call rejects but the bypass fallback succeeds", async () => {
    prepare.mockRejectedValue(new Error("network"));
    setBypass.mockResolvedValue({ success: true });

    render(<YearWrappedLaunch {...props} />);

    expect(await screen.findByRole("button", { name: /enter session/i })).toBeTruthy();
    expect(prepare).toHaveBeenCalledWith({ clubSlug: "chillax", year: 2026 });
    expect(setBypass).toHaveBeenCalledWith({ clubSlug: "chillax", year: 2026 });
  });

  it("does not offer the exit when the bypass fallback also fails", async () => {
    prepare.mockRejectedValue(new Error("network"));
    setBypass.mockResolvedValue({ success: false });

    render(<YearWrappedLaunch {...props} />);

    expect(
      await screen.findByText(
        "Something went wrong while opening your Year Wrapped. Please try again."
      )
    ).toBeTruthy();
    await waitFor(() => expect(setBypass).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: /enter session/i })).toBeNull();
  });
});
