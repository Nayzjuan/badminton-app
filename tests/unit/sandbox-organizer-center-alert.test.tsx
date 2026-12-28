// @vitest-environment happy-dom

import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import SandboxOrganizerCenterAlertPage from "@/app/sandbox/organizer-center-alert/page";

describe("SandboxOrganizerCenterAlertPage", () => {
  it("renders paused badges relative to now, not months-old absolute stamps", () => {
    const { container } = render(<SandboxOrganizerCenterAlertPage />);
    const text = container.textContent ?? "";

    expect(text).toContain("Paused 15m");
    expect(text).toContain("Paused 30m");
    expect(text).toContain("Paused 45m");

    const pausedMinutes = [...text.matchAll(/Paused (\d+)m/g)].map((match) => Number(match[1]));
    expect(pausedMinutes.length).toBeGreaterThanOrEqual(3);
    expect(pausedMinutes.every((minutes) => minutes <= 45)).toBe(true);
  });
});
