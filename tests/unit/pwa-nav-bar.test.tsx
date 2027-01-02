// @vitest-environment happy-dom
// ============================================================
// PwaNavBar — Home must not loop on /welcome or /rename
// ============================================================
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";

const state = vi.hoisted(() => ({ pathname: "/play" }));
vi.mock("next/navigation", () => ({
  usePathname: () => state.pathname,
  useRouter: () => ({ push: vi.fn(), back: vi.fn() }),
}));
vi.mock("@/hooks/use-club-slug", () => ({ useClubSlug: () => null }));

import { PwaNavBar } from "@/components/pwa-nav-bar";

describe("PwaNavBar", () => {
  beforeEach(() => {
    state.pathname = "/play";
  });

  it("PN-1: Home is present on normal player pages", () => {
    render(<PwaNavBar />);
    expect(screen.getByRole("button", { name: /go home/i })).toBeInTheDocument();
  });

  it("PN-2: Home is hidden on /welcome (it would loop back to /welcome)", () => {
    state.pathname = "/welcome";
    render(<PwaNavBar />);
    expect(screen.queryByRole("button", { name: /go home/i })).not.toBeInTheDocument();
  });

  it("PN-4: Home is hidden on / (it would bounce via /play back to /)", () => {
    state.pathname = "/";
    render(<PwaNavBar />);
    expect(screen.queryByRole("button", { name: /go home/i })).not.toBeInTheDocument();
  });

  it("PN-5: Home is hidden on a Night Recap page", () => {
    state.pathname = "/c/chillax/recap/session-1";
    render(<PwaNavBar />);
    expect(screen.queryByRole("button", { name: /go home/i })).not.toBeInTheDocument();
  });

  it("PN-3: Home is hidden on /rename (the rename gate would bounce it back)", () => {
    state.pathname = "/rename";
    render(<PwaNavBar />);
    expect(screen.queryByRole("button", { name: /go home/i })).not.toBeInTheDocument();
  });
});
