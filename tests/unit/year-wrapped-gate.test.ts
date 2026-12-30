import { vi, describe, it, expect, beforeEach } from "vitest";

vi.mock("@/utils/supabase/server", () => ({ createServerSupabaseClient: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: vi.fn() }));

import { cookies } from "next/headers";
import { createServerSupabaseClient } from "@/utils/supabase/server";
import { maybeYearWrappedLaunch } from "@/lib/year-wrapped-gate";

function cookieStore(value?: string) {
  return { get: vi.fn(() => (value ? { value } : undefined)) };
}

function installGate(result: { data?: unknown; error?: unknown } | Error) {
  const rpc = vi.fn(
    result instanceof Error ? () => Promise.reject(result) : () => Promise.resolve(result)
  );
  vi.mocked(createServerSupabaseClient).mockResolvedValue({ rpc } as never);
  return rpc;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(cookies).mockResolvedValue(cookieStore() as never);
});

describe("Year Wrapped gate helper", () => {
  it("returns the launch URL with a validated next path when published and unseen", async () => {
    const rpc = installGate({ data: [{ year: 2026, launched: false }], error: null });
    expect(
      await maybeYearWrappedLaunch({
        clubId: "club-1",
        clubSlug: "chillax",
        nextPath: "/play",
      })
    ).toBe("/c/chillax/wrapped/year/2026?launch=1&next=%2Fplay");
    expect(rpc).toHaveBeenCalledWith("get_year_wrapped_gate", { p_club_id: "club-1" });
  });

  it("preserves a session next including joined=1", async () => {
    installGate({ data: [{ year: 2026, launched: false }], error: null });
    expect(
      await maybeYearWrappedLaunch({
        clubId: "club-1",
        clubSlug: "chillax",
        nextPath: "/c/chillax/play/session-1?joined=1",
      })
    ).toBe(
      `/c/chillax/wrapped/year/2026?launch=1&next=${encodeURIComponent(
        "/c/chillax/play/session-1?joined=1"
      )}`
    );
  });

  it("does nothing after launch or before publication", async () => {
    installGate({ data: [{ year: 2026, launched: true }], error: null });
    expect(
      await maybeYearWrappedLaunch({ clubId: "club-1", clubSlug: "chillax", nextPath: "/play" })
    ).toBeNull();

    installGate({ data: [], error: null });
    expect(
      await maybeYearWrappedLaunch({ clubId: "club-1", clubSlug: "chillax", nextPath: "/play" })
    ).toBeNull();
  });

  it("fails open on an RPC error or thrown rejection", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    installGate({ data: null, error: { message: "boom" } });
    expect(
      await maybeYearWrappedLaunch({ clubId: "club-1", clubSlug: "chillax", nextPath: "/play" })
    ).toBeNull();

    installGate(new Error("offline"));
    expect(
      await maybeYearWrappedLaunch({ clubId: "club-1", clubSlug: "chillax", nextPath: "/play" })
    ).toBeNull();
    errorSpy.mockRestore();
  });

  it("honours only the matching club/year bypass cookie", async () => {
    installGate({ data: [{ year: 2026, launched: false }], error: null });
    vi.mocked(cookies).mockResolvedValue(cookieStore("chillax:2026") as never);
    expect(
      await maybeYearWrappedLaunch({ clubId: "club-1", clubSlug: "chillax", nextPath: "/play" })
    ).toBeNull();

    vi.mocked(cookies).mockResolvedValue(cookieStore("other-club:2026") as never);
    expect(
      await maybeYearWrappedLaunch({ clubId: "club-1", clubSlug: "chillax", nextPath: "/play" })
    ).toBe("/c/chillax/wrapped/year/2026?launch=1&next=%2Fplay");
  });

  it("rejects a self-referential next and falls back to /play", async () => {
    installGate({ data: [{ year: 2026, launched: false }], error: null });
    expect(
      await maybeYearWrappedLaunch({
        clubId: "club-1",
        clubSlug: "chillax",
        nextPath: "/c/chillax/wrapped/year/2026?launch=1",
      })
    ).toBe("/c/chillax/wrapped/year/2026?launch=1&next=%2Fplay");
  });
});
