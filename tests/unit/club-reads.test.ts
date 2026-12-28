// ============================================================
// Club reads — roster embed and session column lockdown
// ============================================================
// getClubMembers used two sequential reads (club_members, then profiles by
// id). It now selects the FK-hinted profiles embed in one query.
// getClubSessions must never select organizer_passcode or the co-organizer
// invite token for lobby/leaderboard session lists.
// ============================================================

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return { ...actual, cache: (fn: unknown) => fn };
});

const { createServiceClient } = vi.hoisted(() => ({ createServiceClient: vi.fn() }));
vi.mock("@/utils/supabase/service", () => ({ createServiceClient }));
vi.mock("@/utils/supabase/server", () => ({ createServerSupabaseClient: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn(), notFound: vi.fn() }));

import { getClubMembers, getClubSessions } from "@/lib/clubs";
import { PUBLIC_SESSION_COLUMNS } from "@/types/database";

type Recorded = { table: string; select?: string; ops: string[] };

function builder(result: { data: unknown; error: unknown }, rec: Recorded) {
  const b: Record<string, unknown> = {};
  const self = () => b;
  b["select"] = (cols: unknown) => {
    rec.select = String(cols);
    return b;
  };
  b["eq"] = (col: string, val: unknown) => {
    rec.ops.push(`eq:${col}=${String(val)}`);
    return b;
  };
  b["order"] = (col: string, opts: unknown) => {
    rec.ops.push(`order:${col}:${JSON.stringify(opts)}`);
    return b;
  };
  b["in"] = self;
  b["maybeSingle"] = async () => result;
  b["single"] = async () => result;
  b["then"] = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
    Promise.resolve(result).then(res, rej);
  return b;
}

function install(result: { data: unknown; error: unknown }) {
  const calls: Recorded[] = [];
  const from = vi.fn((table: string) => {
    const rec: Recorded = { table, ops: [] };
    calls.push(rec);
    return builder(result, rec);
  });
  vi.mocked(createServiceClient).mockReturnValue({ from } as never);
  return { calls, from };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("getClubMembers", () => {
  it("reads roster + names in ONE FK-hinted embedded select and sorts in memory", async () => {
    const { calls } = install({
      data: [
        {
          id: "m-member-b",
          player_id: "p2",
          role: "member",
          joined_at: "2026-01-02T00:00:00Z",
          is_active: true,
          profiles: { display_name: "Bea" },
        },
        {
          id: "m-owner",
          player_id: "p3",
          role: "owner",
          joined_at: "2026-01-03T00:00:00Z",
          is_active: true,
          profiles: { display_name: "Ari" },
        },
        {
          id: "m-inactive",
          player_id: "p4",
          role: "admin",
          joined_at: "2026-01-04T00:00:00Z",
          is_active: false,
          profiles: null,
        },
      ],
      error: null,
    });

    const rows = await getClubMembers("club-1", { includeInactive: true });

    expect(calls).toHaveLength(1);
    expect(calls[0].table).toBe("club_members");
    expect(calls[0].select).toContain("profiles!club_members_player_id_fkey(display_name)");
    expect(calls[0].ops).toContain("eq:club_id=club-1");
    expect(calls[0].ops).not.toContain("eq:is_active=true");
    expect(rows.map((r) => r.id)).toEqual(["m-owner", "m-member-b", "m-inactive"]);
    expect(rows.map((r) => r.display_name)).toEqual(["Ari", "Bea", "Unknown player"]);
  });

  it("filters to active members when includeInactive is omitted", async () => {
    const { calls } = install({ data: [], error: null });
    await getClubMembers("club-1");
    expect(calls).toHaveLength(1);
    expect(calls[0].ops).toContain("eq:is_active=true");
  });

  it("still throws on a query error (never treats a blip as an empty roster)", async () => {
    install({ data: null, error: { message: "db down" } });
    await expect(getClubMembers("club-1")).rejects.toThrow(/getClubMembers: db down/);
  });
});

describe("getClubSessions", () => {
  it("selects PUBLIC_SESSION_COLUMNS (no secrets) and returns Session shapes", async () => {
    const { calls } = install({
      data: [
        {
          id: "s1",
          name: "Thursday",
          is_active: true,
          created_at: "2026-01-01T00:00:00Z",
        },
      ],
      error: null,
    });

    const sessions = await getClubSessions("club-1");

    expect(calls).toHaveLength(1);
    expect(calls[0].table).toBe("sessions");
    expect(calls[0].select).toBe(PUBLIC_SESSION_COLUMNS);
    expect(calls[0].select).not.toContain("*");
    expect(calls[0].select).not.toContain("organizer_passcode");
    expect(calls[0].select).not.toContain("co_organizer_invite_token");
    expect(calls[0].ops).toContain("eq:is_hidden=false");
    expect(calls[0].ops).toContain('order:created_at:{"ascending":false}');
    expect(sessions).toEqual([
      {
        id: "s1",
        name: "Thursday",
        is_active: true,
        created_at: "2026-01-01T00:00:00Z",
        organizer_passcode: null,
        co_organizer_invite_token: null,
      },
    ]);
  });

  it("throws the original error on a session query failure", async () => {
    install({ data: null, error: { message: "db down" } });
    await expect(getClubSessions("club-1")).rejects.toThrow(/getClubSessions: db down/);
  });
});
