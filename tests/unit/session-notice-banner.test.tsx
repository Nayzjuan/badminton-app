// @vitest-environment happy-dom
// ============================================================
// SessionNoticeBanner — message, age and local dismiss
// ============================================================

import { describe, it, expect, vi, afterEach } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { SessionNoticeBanner } from "@/components/session-notice-banner";

const NOW = Date.parse("2027-01-03T12:00:00.000Z");

afterEach(() => {
  vi.restoreAllMocks();
});

describe("SessionNoticeBanner", () => {
  it("shows the message as headline with its age and dismisses by id", () => {
    vi.spyOn(Date, "now").mockReturnValue(NOW);
    const onDismiss = vi.fn();
    render(
      <SessionNoticeBanner
        notice={{
          id: "n1",
          body: "Court 2 closing early",
          createdAt: new Date(NOW - 2 * 60_000).toISOString(),
          expiresAt: new Date(NOW + 60_000).toISOString(),
        }}
        onDismiss={onDismiss}
      />
    );

    expect(screen.getByRole("status")).toHaveTextContent("Court 2 closing early");
    expect(screen.getByText("2m ago")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss notice" }));
    expect(onDismiss).toHaveBeenCalledWith("n1");
  });
});
