// @vitest-environment happy-dom
// ============================================================
// RenameScreen — confirm-save navigates to the original next
// ============================================================
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const { push, refresh } = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, refresh, replace: vi.fn() }) }));
vi.mock("@/app/actions/rename", () => ({
  checkNameAvailable: vi.fn(async () => ({ available: true })),
  renamePlayer: vi.fn(async () => ({ success: true })),
}));
vi.mock("@/components/sign-out-button", () => ({
  SignOutButton: () => <button type="button">Sign out of the app entirely</button>,
}));

import { RenameScreen } from "@/components/player/rename-screen";
import { renamePlayer } from "@/app/actions/rename";

const SID = "00000000-0000-4000-8000-000000000001";

describe("RenameScreen", () => {
  beforeEach(() => vi.clearAllMocks());

  it("REN-UI-1: successful confirm saves pushes next and never calls router.refresh (no push/refresh race)", async () => {
    const user = userEvent.setup();
    render(
      <RenameScreen mode="confirm" currentName="Alice" next={"/j/" + SID} currentSkill="beginner" />
    );
    const btn = await screen.findByRole(
      "button",
      { name: /continue as alice/i },
      { timeout: 4000 }
    );
    await vi.waitFor(() => expect(btn.hasAttribute("disabled")).toBe(false), { timeout: 4000 });
    await user.click(btn);
    await vi.waitFor(() => expect(renamePlayer).toHaveBeenCalledWith("Alice", "beginner"));
    await vi.waitFor(() => expect(push).toHaveBeenCalledWith("/j/" + SID));
    expect(refresh).not.toHaveBeenCalled();
  });

  it("REN-UI-2: sign-out escape is rendered", () => {
    render(
      <RenameScreen mode="confirm" currentName="Alice" next="/play" currentSkill="beginner" />
    );
    expect(
      screen.getByRole("button", { name: /sign out of the app entirely/i })
    ).toBeInTheDocument();
  });
});
