// ============================================================
// canReadSession — creator / organizer / player / active club member
// ============================================================

import { vi, describe, it, expect, beforeEach } from "vitest";

vi.mock("@/utils/supabase/service", () => ({ createServiceClient: vi.fn() }));

import { createServiceClient } from "@/utils/supabase/service";
import { canReadSession } from "@/lib/session-access";

const SESSION_ID = "00000000-0000-4000-8000-000000000010";
const USER_ID = "00000000-0000-4000-8000-0000000000a1";
const OTHER_ID = "00000000-0000-4000-8000-0000000000a2";
const CLUB_ID = "00000000-0000-4000-8000-0000000000c1";

type Resp = { data?: unknown; error?: { message: string } | null };
type Call = { table: string; filters: [string, unknown][] };

function stub(map: Record<string, Resp>) {
  const calls: Call[] = [];
  const from = vi.fn((table: string) => {
    const call: Call = { table, filters: [] };
    calls.push(call);
    const builder: Record<string, unknown> = {};
    builder["select"] = () => builder;
    builder["eq"] = (col: string, val: unknown) => {
      call.filters.push([col, val]);
      return builder;
    };
    builder["limit"] = () => builder;
    builder["maybeSingle"] = () => Promise.resolve(map[table] ?? { data: null, error: null });
    return builder;
  });
  vi.mocked(createServiceClient).mockReturnValue({ from } as never);
  return { calls, from };
}

const SESSION = { created_by: OTHER_ID, club_id: CLUB_ID };

beforeEach(() => {
  vi.clearAllMocks();
});

describe("canReadSession", () => {
  it("rejects malformed ids before creating a client", async () => {
    expect(await canReadSession("not-a-uuid", SESSION_ID)).toBe(false);
    expect(await canReadSession(USER_ID, "not-a-uuid")).toBe(false);
    expect(createServiceClient).not.toHaveBeenCalled();
  });

  it("allows the session creator without further reads", async () => {
    const { calls } = stub({
      sessions: { data: { ...SESSION, created_by: USER_ID }, error: null },
    });
    expect(await canReadSession(USER_ID.toUpperCase(), SESSION_ID)).toBe(true);
    expect(calls.map((call) => call.table)).toEqual(["sessions"]);
  });

  it("allows a session organizer row", async () => {
    const { calls } = stub({
      sessions: { data: SESSION, error: null },
      session_organizers: { data: { id: "so-1" }, error: null },
    });
    expect(await canReadSession(USER_ID, SESSION_ID)).toBe(true);
    const call = calls.find((c) => c.table === "session_organizers");
    expect(call?.filters).toEqual([
      ["session_id", SESSION_ID],
      ["user_id", USER_ID],
    ]);
  });

  it("allows a player with any queue row in the session", async () => {
    const { calls } = stub({
      sessions: { data: SESSION, error: null },
      queue_entries: { data: { id: "qe-1" }, error: null },
    });
    expect(await canReadSession(USER_ID, SESSION_ID)).toBe(true);
    const call = calls.find((c) => c.table === "queue_entries");
    expect(call?.filters).toEqual([
      ["session_id", SESSION_ID],
      ["player_id", USER_ID],
    ]);
  });

  it("allows an active member of the session's club", async () => {
    const { calls } = stub({
      sessions: { data: SESSION, error: null },
      club_members: { data: { id: "cm-1" }, error: null },
    });
    expect(await canReadSession(USER_ID, SESSION_ID)).toBe(true);
    const call = calls.find((c) => c.table === "club_members");
    expect(call?.filters).toEqual([
      ["club_id", CLUB_ID],
      ["player_id", USER_ID],
      ["is_active", true],
    ]);
  });

  it("refuses someone with none of the three relationships", async () => {
    stub({ sessions: { data: SESSION, error: null } });
    expect(await canReadSession(USER_ID, SESSION_ID)).toBe(false);
  });

  it("does not query club_members when the session has no club", async () => {
    const { calls } = stub({
      sessions: { data: { created_by: OTHER_ID, club_id: null }, error: null },
    });
    expect(await canReadSession(USER_ID, SESSION_ID)).toBe(false);
    expect(calls.some((c) => c.table === "club_members")).toBe(false);
  });

  it("fails closed when the session is missing or its read errors", async () => {
    stub({ sessions: { data: null, error: null } });
    expect(await canReadSession(USER_ID, SESSION_ID)).toBe(false);
    stub({ sessions: { data: null, error: { message: "boom" } } });
    expect(await canReadSession(USER_ID, SESSION_ID)).toBe(false);
  });

  it("fails closed on any read error in organizer, queue or membership", async () => {
    for (const table of ["session_organizers", "queue_entries", "club_members"]) {
      stub({
        sessions: { data: SESSION, error: null },
        [table]: { data: null, error: { message: "boom" } },
      });
      expect(await canReadSession(USER_ID, SESSION_ID)).toBe(false);
    }
  });

  it("fails closed when the service client throws", async () => {
    vi.mocked(createServiceClient).mockImplementation(() => {
      throw new Error("no client");
    });
    expect(await canReadSession(USER_ID, SESSION_ID)).toBe(false);
  });
});
