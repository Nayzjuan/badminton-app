// @vitest-environment happy-dom
// ============================================================
// useSessionNotices — load, merge, expiry and refocus
// ============================================================

import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({ getActive: vi.fn() }));
vi.mock("@/app/actions/session-notices", () => ({
  getActiveSessionNotices: mocks.getActive,
}));

import { useSessionNotices } from "@/hooks/use-session-notices";
import type { ActiveSessionNotice } from "@/lib/session-notice";

function notice(id: string, createdAtOffsetMs = 0, expiresInMs = 60_000): ActiveSessionNotice {
  const base = Date.now();
  return {
    id,
    body: `Notice ${id}`,
    createdAt: new Date(base - createdAtOffsetMs).toISOString(),
    expiresAt: new Date(base + expiresInMs).toISOString(),
  };
}

beforeEach(() => {
  mocks.getActive.mockReset();
});

describe("useSessionNotices", () => {
  it("loads active notices newest first", async () => {
    const older = notice("older", 5_000);
    const newer = notice("newer", 500);
    mocks.getActive.mockResolvedValue({ success: true, notices: [older, newer] });

    const { result } = renderHook(() => useSessionNotices("sess-1"));
    await waitFor(() => expect(result.current.notices).toHaveLength(2));
    expect(result.current.notices.map((n) => n.id)).toEqual(["newer", "older"]);
  });

  it("keeps a sent broadcast received while a load is in flight", async () => {
    let resolveLoad!: (value: unknown) => void;
    mocks.getActive.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveLoad = resolve;
      })
    );

    const { result } = renderHook(() => useSessionNotices("sess-1"));
    const sent = notice("sent", 1_000);
    act(() => result.current.receive({ action: "sent", notice: sent }));
    expect(result.current.notices.map((n) => n.id)).toEqual(["sent"]);

    await act(async () => {
      resolveLoad({ success: true, notices: [] });
      await Promise.resolve();
    });
    await waitFor(() => expect(result.current.notices.map((n) => n.id)).toEqual(["sent"]));
  });

  it("keeps other active notices from an in-flight load when a broadcast arrives", async () => {
    let resolveLoad!: (value: unknown) => void;
    mocks.getActive.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveLoad = resolve;
      })
    );

    const { result } = renderHook(() => useSessionNotices("sess-1"));
    const a = notice("a", 200);
    const b = notice("b", 100);
    const c = notice("c");
    act(() => result.current.receive({ action: "sent", notice: c }));

    await act(async () => {
      resolveLoad({ success: true, notices: [a, b] });
      await Promise.resolve();
    });
    await waitFor(() => expect(result.current.notices.map((n) => n.id)).toEqual(["c", "b", "a"]));
  });

  it("does not resurrect a removed notice when a stale load resolves", async () => {
    let resolveLoad!: (value: unknown) => void;
    mocks.getActive.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveLoad = resolve;
      })
    );

    const { result } = renderHook(() => useSessionNotices("sess-1"));
    const one = notice("one");
    act(() => result.current.receive({ action: "sent", notice: one }));
    act(() => result.current.receive({ action: "removed", id: "one" }));
    expect(result.current.notices).toEqual([]);

    await act(async () => {
      resolveLoad({ success: true, notices: [one] });
      await Promise.resolve();
    });
    await waitFor(() => expect(result.current.notices).toEqual([]));
  });

  it("removes a notice from a removal broadcast", async () => {
    const one = notice("one");
    mocks.getActive.mockResolvedValue({ success: true, notices: [one] });
    const { result } = renderHook(() => useSessionNotices("sess-1"));
    await waitFor(() => expect(result.current.notices).toHaveLength(1));

    act(() => result.current.receive({ action: "removed", id: "one" }));
    expect(result.current.notices).toEqual([]);
  });

  it("drops an expired notice on its timer", async () => {
    const short = notice("short", 0, 50);
    mocks.getActive.mockResolvedValue({ success: true, notices: [short] });
    const { result } = renderHook(() => useSessionNotices("sess-1"));
    await waitFor(() => expect(result.current.notices).toHaveLength(1));

    await waitFor(() => expect(result.current.notices).toEqual([]), { timeout: 1_000 });
  });

  it("refreshes on visibility and browser reconnect", async () => {
    const a = notice("a");
    const b = notice("b", 100);
    const c = notice("c", 200);
    mocks.getActive
      .mockResolvedValueOnce({ success: true, notices: [a] })
      .mockResolvedValueOnce({ success: true, notices: [b] })
      .mockResolvedValueOnce({ success: true, notices: [c] });

    const { result } = renderHook(() => useSessionNotices("sess-1"));
    await waitFor(() => expect(result.current.notices.map((n) => n.id)).toEqual(["a"]));

    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "visible",
    });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await waitFor(() => expect(result.current.notices.map((n) => n.id)).toEqual(["b"]));

    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    await waitFor(() => expect(result.current.notices.map((n) => n.id)).toEqual(["c"]));
  });
});
