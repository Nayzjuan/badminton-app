// @vitest-environment node
// ============================================================
// Unit Tests — unsubscribeAndRemove (client-side Web Push)
// ============================================================
// Covers src/lib/notifications/push-client.ts:
//   PC-1 DB delete error logs and returns false (after browser unsubscribe)
//   PC-2 successful DB delete returns true and logs no error
//   PC-3 no browser subscription returns true without touching the DB
//
// Strategy: mock the browser Supabase client, stub window/navigator with a
// fake service worker registration and push subscription.
// ============================================================

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// ── Mock browser Supabase client ──────────────────────────────
let deleteError: { message: string } | null = null;
let fromCalls: string[] = [];
let deleteFilterCalls: Array<[string, unknown]> = [];

function makeClient() {
  return {
    from: (table: string) => {
      fromCalls.push(table);
      return {
        delete: () => ({
          eq: (col1: string, val1: unknown) => {
            deleteFilterCalls.push([col1, val1]);
            return {
              eq: (col2: string, val2: unknown) => {
                deleteFilterCalls.push([col2, val2]);
                return Promise.resolve({ data: null, error: deleteError });
              },
            };
          },
        }),
      };
    },
  };
}

vi.mock("@/utils/supabase/client", () => ({
  createBrowserSupabaseClient: () => makeClient(),
}));

import { unsubscribeAndRemove } from "@/lib/notifications/push-client";

// ── Fake service worker / browser globals ─────────────────────
let currentSubscription: {
  endpoint: string;
  unsubscribe: ReturnType<typeof vi.fn>;
} | null = null;
let unsubscribeMock: ReturnType<typeof vi.fn>;

function getSubscriptionMock() {
  return Promise.resolve(currentSubscription);
}

describe("unsubscribeAndRemove", () => {
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    deleteError = null;
    fromCalls = [];
    deleteFilterCalls = [];
    unsubscribeMock = vi.fn().mockResolvedValue(true);
    currentSubscription = {
      endpoint: "https://push/device-1",
      unsubscribe: unsubscribeMock,
    };
    consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    vi.stubGlobal("window", {});
    vi.stubGlobal("navigator", {
      serviceWorker: {
        ready: Promise.resolve({
          pushManager: {
            getSubscription: getSubscriptionMock,
          },
        }),
      },
    });
  });

  afterEach(() => {
    consoleErrorSpy.mockRestore();
    vi.unstubAllGlobals();
  });

  // ── PC-1 ────────────────────────────────────────────────────
  it("PC-1: DB delete error logs and returns false after browser unsubscribe", async () => {
    deleteError = { message: "database unavailable" };

    const res = await unsubscribeAndRemove("u1");

    expect(res).toBe(false);
    expect(unsubscribeMock).toHaveBeenCalledTimes(1);
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      "[push-client] Failed to remove subscription:",
      deleteError
    );
    expect(fromCalls).toEqual(["push_subscriptions"]);
    expect(deleteFilterCalls).toEqual([
      ["user_id", "u1"],
      ["endpoint", "https://push/device-1"],
    ]);
  });

  // ── PC-2 ────────────────────────────────────────────────────
  it("PC-2: successful DB delete returns true and logs no error", async () => {
    const res = await unsubscribeAndRemove("u1");

    expect(res).toBe(true);
    expect(unsubscribeMock).toHaveBeenCalledTimes(1);
    expect(consoleErrorSpy).not.toHaveBeenCalled();
    expect(fromCalls).toEqual(["push_subscriptions"]);
    expect(deleteFilterCalls).toEqual([
      ["user_id", "u1"],
      ["endpoint", "https://push/device-1"],
    ]);
  });

  // ── PC-3 ────────────────────────────────────────────────────
  it("PC-3: no browser subscription returns true without touching the DB", async () => {
    currentSubscription = null;

    const res = await unsubscribeAndRemove("u1");

    expect(res).toBe(true);
    expect(unsubscribeMock).not.toHaveBeenCalled();
    expect(fromCalls).toEqual([]);
    expect(deleteFilterCalls).toEqual([]);
    expect(consoleErrorSpy).not.toHaveBeenCalled();
  });
});
