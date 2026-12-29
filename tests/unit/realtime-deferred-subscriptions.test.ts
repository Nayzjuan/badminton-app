// @vitest-environment node
// ============================================================
// Unit Tests — deferred subscription lifecycle (realtime.ts)
// ============================================================
// All public subscription helpers now share subscribeDeferredChannel:
//   RD-1 every helper defers channel construction until auth is ready
//   RD-2 unsubscribe before auth never constructs/removes a channel
//   RD-3 channel names/filters/private config stay exact
//   RD-4 bare CLOSED reports disconnected while active, without console noise
//   RD-5 cleanup CLOSED is ignored; it cannot clobber a newer subscription
//   RD-6 subscribeToSessionSettings uses session-settings:{id}, not a counted row
// ============================================================

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

let releaseAuth: () => void;
let authReady: Promise<void>;

vi.mock("@/utils/supabase/client", () => ({
  whenRealtimeAuthReady: () => authReady,
}));

import {
  subscribeToCourts,
  subscribeToMatchPlayers,
  subscribeToOrganizerBroadcast,
  subscribeToProfiles,
  subscribeToSessionRow,
  subscribeToSessionSettings,
} from "@/lib/realtime";

type StatusHandler = (status: string, err?: Error) => void;

function makeFakeClient() {
  const channelCalls: Array<{ name: string; opts: unknown }> = [];
  const onCalls: Array<{ event: string; config: unknown }> = [];
  const removed: unknown[] = [];
  let statusHandler: StatusHandler | null = null;

  const chan = {
    on: vi.fn((event: string, config: unknown) => {
      onCalls.push({ event, config });
      return chan;
    }),
    subscribe: vi.fn((cb: StatusHandler) => {
      statusHandler = cb;
      return chan;
    }),
  };

  const client = {
    channel: vi.fn((name: string, opts?: unknown) => {
      channelCalls.push({ name, opts });
      return chan;
    }),
    removeChannel: vi.fn((c: unknown) => {
      removed.push(c);
    }),
  };

  return {
    client,
    chan,
    channelCalls,
    onCalls,
    removed,
    status: () => statusHandler,
  };
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
const SESSION = "11111111-2222-3333-4444-555555555555";

beforeEach(() => {
  authReady = new Promise<void>((resolve) => {
    releaseAuth = resolve;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("deferred subscription lifecycle", () => {
  it("RD-1/RD-2: defers the join until auth is ready and never joins after cleanup", async () => {
    const { client, channelCalls, removed } = makeFakeClient();
    const unsub = subscribeToCourts(client as never, SESSION, vi.fn());

    await flush();
    expect(channelCalls).toHaveLength(0);

    releaseAuth();
    await flush();
    expect(channelCalls).toHaveLength(1);
    expect(channelCalls[0].name).toBe(`courts:${SESSION}`);

    unsub();
    expect(removed).toHaveLength(1);

    const cancelled = makeFakeClient();
    const unsubCancelled = subscribeToCourts(cancelled.client as never, SESSION, vi.fn());
    unsubCancelled();
    releaseAuth();
    await flush();
    expect(cancelled.channelCalls).toHaveLength(0);
    expect(cancelled.removed).toHaveLength(0);
  });

  it("RD-3: preserves channel names, table filters and private broadcast config", async () => {
    const { client, channelCalls } = makeFakeClient();
    const unsubs = [
      subscribeToCourts(client as never, SESSION, vi.fn(), "session-data"),
      subscribeToMatchPlayers(client as never, SESSION, vi.fn(), "tv"),
      subscribeToSessionRow(client as never, SESSION, vi.fn(), "session-data"),
      subscribeToSessionRow(client as never, SESSION, vi.fn()),
      subscribeToProfiles(client as never, SESSION, vi.fn(), "session-data"),
      subscribeToSessionSettings(client as never, SESSION, vi.fn()),
      subscribeToOrganizerBroadcast(client as never, SESSION, { onIntervention: vi.fn() }),
    ];

    releaseAuth();
    await flush();

    const names = channelCalls.map((c) => c.name);
    expect(names).toEqual([
      `session-data:courts:${SESSION}`,
      `tv:match_players:${SESSION}`,
      `session-data:session-row:${SESSION}`,
      `session-row:${SESSION}`,
      `session-data:profiles:${SESSION}`,
      `session-settings:${SESSION}`,
      `session-events:${SESSION}`,
    ]);
    expect(channelCalls[6].opts).toEqual({ config: { private: true } });
    unsubs.forEach((u) => u());
  });

  it("RD-4/RD-5: reports active CLOSED once, ignores cleanup CLOSED and console noise", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { client, status, removed } = makeFakeClient();
    const onStatus = vi.fn();

    const unsub = subscribeToCourts(client as never, SESSION, vi.fn(), undefined, onStatus);
    releaseAuth();
    await flush();

    const handler = status();
    expect(handler).not.toBeNull();
    handler?.("SUBSCRIBED");
    expect(onStatus).toHaveBeenLastCalledWith(`courts:${SESSION}`, true);

    handler?.("CLOSED");
    expect(onStatus).toHaveBeenLastCalledWith(`courts:${SESSION}`, false);
    expect(errorSpy).not.toHaveBeenCalled();
    expect(onStatus).toHaveBeenCalledTimes(2);

    unsub();
    handler?.("CLOSED");
    handler?.("CHANNEL_ERROR");
    expect(onStatus).toHaveBeenCalledTimes(2);
    expect(errorSpy).not.toHaveBeenCalled();
    expect(removed).toHaveLength(1);
  });

  it("RD-5: an old subscription's late CLOSED cannot clear a newer same-name subscription", async () => {
    const oldClient = makeFakeClient();
    const oldStatus = vi.fn();
    const unsubOld = subscribeToCourts(
      oldClient.client as never,
      SESSION,
      vi.fn(),
      undefined,
      oldStatus
    );
    releaseAuth();
    await flush();
    const oldHandler = oldClient.status();
    oldHandler?.("SUBSCRIBED");
    unsubOld();

    const newClient = makeFakeClient();
    const newStatus = vi.fn();
    const unsubNew = subscribeToCourts(
      newClient.client as never,
      SESSION,
      vi.fn(),
      undefined,
      newStatus
    );
    await flush();
    const newHandler = newClient.status();
    newHandler?.("SUBSCRIBED");
    expect(newStatus).toHaveBeenLastCalledWith(`courts:${SESSION}`, true);

    oldHandler?.("CLOSED");
    expect(oldStatus).toHaveBeenCalledTimes(1);
    expect(newStatus).toHaveBeenLastCalledWith(`courts:${SESSION}`, true);
    unsubNew();
  });

  it("RD-6: subscribeToSessionSettings keeps the metadata topic and UPDATE filter", async () => {
    const { client, channelCalls, onCalls } = makeFakeClient();
    const onChange = vi.fn();
    const unsub = subscribeToSessionSettings(client as never, SESSION, onChange);

    releaseAuth();
    await flush();

    expect(channelCalls[0].name).toBe(`session-settings:${SESSION}`);
    expect(onCalls[0]).toEqual({
      event: "postgres_changes",
      config: {
        event: "UPDATE",
        schema: "public",
        table: "sessions",
        filter: `id=eq.${SESSION}`,
      },
    });
    expect(onCalls[0]).not.toHaveProperty("onStatus");
    unsub();
  });
});
