// ============================================================
// reconnectPlayer wiring — the batched picker drives migration/return
// ============================================================
// Proves auth.ts actually uses pickReconnectTarget's profile id for
// migrate_player_identity and its session id in the reconnect response
// (helper unit tests alone cannot catch a mis-wired caller).
// ============================================================

import { vi, describe, it, expect, beforeEach } from "vitest";

vi.mock("@/utils/supabase/server", () => ({ createServerSupabaseClient: vi.fn() }));
vi.mock("@/utils/supabase/service", () => ({ createServiceClient: vi.fn() }));
vi.mock("@/lib/clubs", () => ({
  ensureClubMembership: vi.fn(),
  getClubBySlug: vi.fn().mockResolvedValue(null),
  resolveSessionClubSlug: vi.fn(),
}));
vi.mock("@/lib/reconnect-target", () => ({ pickReconnectTarget: vi.fn() }));
vi.mock("next/headers", () => ({ headers: vi.fn().mockResolvedValue({ get: () => null }) }));

import { createServerSupabaseClient } from "@/utils/supabase/server";
import { createServiceClient } from "@/utils/supabase/service";
import { pickReconnectTarget } from "@/lib/reconnect-target";
import { reconnectPlayer } from "@/app/actions/auth";

type Resp = { data?: unknown; error?: unknown };

function builder(resp: Resp) {
  const b: Record<string, unknown> = {};
  const self = () => b;
  for (const m of ["select", "eq", "ilike", "in", "order", "limit", "update", "insert"])
    b[m] = self;
  b["maybeSingle"] = () => Promise.resolve(resp);
  b["single"] = () => Promise.resolve(resp);
  b["then"] = (res: (v: Resp) => unknown, rej?: (e: unknown) => unknown) =>
    Promise.resolve(resp).then(res, rej);
  return b;
}

const OPEN = {
  data: {
    attempt_id: "a1",
    over_subject_limit: false,
    over_ip_limit: false,
    spray_suspected: false,
  },
  error: null,
};
const FIRST = "00000000-0000-0000-0000-00000000000a";
const SECOND = "00000000-0000-0000-0000-00000000000b";
const NEW_ID = "00000000-0000-0000-0000-00000000000c";
const TARGET_SESSION = "00000000-0000-0000-0000-0000000000aa";

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(createServerSupabaseClient).mockResolvedValue({
    auth: {
      signOut: vi.fn(async () => ({ error: null })),
      signInAnonymously: vi.fn(async () => ({
        data: { user: { id: NEW_ID } },
        error: null,
      })),
    },
  } as unknown as Awaited<ReturnType<typeof createServerSupabaseClient>>);
});

describe("reconnectPlayer uses the batched picker result", () => {
  it("migrates the returned profile id and returns its session id", async () => {
    let profileReads = 0;
    const svc = {
      rpc: vi.fn((name: string) => {
        if (name === "reconnect_record_and_check") return builder(OPEN);
        if (name === "migrate_player_identity") {
          return Promise.resolve({ data: false, error: null });
        }
        return builder({ data: null, error: null });
      }),
      from: vi.fn((table: string) => {
        if (table === "profiles") {
          profileReads++;
          if (profileReads === 1) {
            return builder({
              data: [
                { id: FIRST },
                { id: SECOND },
              ],
              error: null,
            });
          }
          return builder({
            data: { needs_rename: false, needs_name_confirm: false },
            error: null,
          });
        }
        return builder({ data: null, error: null });
      }),
      auth: {
        admin: {
          getUserById: vi.fn(async () => ({
            data: { user: { identities: [{ provider: "anonymous" }] } },
          })),
          deleteUser: vi.fn(async () => ({ error: null })),
        },
      },
    };
    vi.mocked(createServiceClient).mockReturnValue(
      svc as unknown as ReturnType<typeof createServiceClient>
    );
    vi.mocked(pickReconnectTarget).mockResolvedValue({
      profileId: SECOND,
      sessionId: TARGET_SESSION,
    });

    const result = await reconnectPlayer("Alice", "4821");

    expect(pickReconnectTarget).toHaveBeenCalledTimes(1);
    expect(vi.mocked(pickReconnectTarget).mock.calls[0]?.[1]).toEqual([
      { id: FIRST },
      { id: SECOND },
    ]);
    expect(svc.rpc).toHaveBeenCalledWith("migrate_player_identity", {
      p_old_user_id: SECOND,
      p_new_user_id: NEW_ID,
    });
    expect(result.success).toBe(true);
    expect(result.sessionId).toBe(TARGET_SESSION);
  });
});
