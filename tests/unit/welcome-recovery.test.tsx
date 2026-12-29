// @vitest-environment happy-dom
// ============================================================
// WelcomeRecovery — paste-a-link recovery on /welcome
// ============================================================
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const { push } = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

import { WelcomeRecovery } from "@/components/join/welcome-recovery";

const SID = "00000000-0000-4000-8000-000000000001";

describe("WelcomeRecovery", () => {
  beforeEach(() => vi.clearAllMocks());

  it("WR-1: invalid input shows an error and does not navigate", async () => {
    const user = userEvent.setup();
    render(<WelcomeRecovery />);
    await user.type(screen.getByLabelText(/have a join link/i), "not a join link");
    await user.click(screen.getByRole("button", { name: /open link/i }));
    expect(screen.getByRole("alert")).toHaveTextContent(/doesn't look like a join link/i);
    expect(push).not.toHaveBeenCalled();
  });

  it("WR-2: a valid session link navigates to the canonical join path", async () => {
    const user = userEvent.setup();
    render(<WelcomeRecovery />);
    await user.type(screen.getByLabelText(/have a join link/i), "/j/" + SID);
    await user.click(screen.getByRole("button", { name: /open link/i }));
    expect(push).toHaveBeenCalledWith("/j/" + SID);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
