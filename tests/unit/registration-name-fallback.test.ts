// ============================================================
// signInAnonymously — name-precheck fallback only after a read error
// ============================================================
// The raw ilike lookup (check 1) that succeeds with no holder already proves
// the name is free: isNameTaken is a strict subset of it. The second profile
// read is only the fail-open cover for a check-1 error.
// ============================================================

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/utils/supabase/server", () => ({ createServerSupabaseClient: vi.fn() }));
vi.mock("@/utils/supabase/service", () => ({ createServiceClient: vi.fn() }));
vi.mock("@/lib/clubs", () => ({
  ensureClubMembership: vi.fn(),
  getClubBySlug: vi.fn().mockResolvedValue(null),
  resolveSessionClubSlug: vi.fn(),
}));
vi.mock("next/headers", () => ({ headers: vi.fn().mockResolvedValue({ get: () => null }) }));
vi.mock("next/navigation", () => ({
  redirect: vi.fn(() => {
    throw new Error("REDIRECTED");
  }),
}));

import { createServerSupabaseClient } from "@/utils/supabase/server";
import { createServiceClient } from "@/utils/supabase/service";
import { signInAnonymously } from "@/app/actions/auth";

type Resp = { data?: unknown; error?: unknown };
const AUTH_STUB = "AUTH_STUB_REACHED";

function builder(resp: Resp) {
  const b: Record<string, unknown> = {};
  const self = () => b;
  for (const m of ["select", "eq", "ilike", "in", "order", "limit"]) b[m] = self;
  b["maybeSingle"] = () => Promise.resolve(resp);
  b["single"] = () => Promise.resolve(resp);
  b["then"] = (res: (v: Resp) => unknown, rej?: (e: unknown) => unknown) =>
    Promise.resolve(resp).then(res, rej);
  return b;
}

let profileQueries = 0;

function install(responses: Resp[]) {
  profileQueries = 0;
  let index = 0;
  const from = vi.fn((table: string) => {
    if (table !== "profiles") return builder({ data: null, error: null });
    profileQueries++;
    return builder(responses[index++] ?? { data: null, error: null });
  });
  vi.mocked(createServiceClient).mockReturnValue({ from } as never);
  vi.mocked(createServerSupabaseClient).mockResolvedValue({
    auth: {
      getUser: async () => ({ data: { user: null } }),
      signInAnonymously: async () => ({
        data: { user: null },
        error: { message: AUTH_STUB },
      }),
    },
  } as never);
}

function form(name: string) {
  const fd = new FormData();
  fd.set("display_name", name);
  fd.set("skill_level", "intermediate");
  fd.set("pin", "4821");
  return fd;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("signInAnonymously name checks", () => {
  it("RF-1: clean no-holder first read skips isNameTaken (ONE profile query)", async () => {
    install([{ data: null, error: null }]);
    const r = await signInAnonymously(form("BrandNewName"));
    expect(r).toMatchObject({ success: false, error: AUTH_STUB, code: "auth_failed" });
    expect(profileQueries).toBe(1);
  });

  it("RF-2: a first-check read error still falls back to isNameTaken and blocks a hit", async () => {
    install([
      { data: null, error: { message: "transient read error" } },
      { data: [{ id: "holder", display_name: "Alice" }], error: null },
    ]);
    const r = await signInAnonymously(form("Alice"));
    expect(r).toMatchObject({ success: false, code: "name_taken", field: "name" });
    expect(r?.error).toMatch(/already registered/i);
    expect(profileQueries).toBe(2);
  });

  it("RF-3: a first-check read error with no holder falls through (fail-open cover)", async () => {
    install([
      { data: null, error: { message: "transient read error" } },
      { data: [], error: null },
    ]);
    const r = await signInAnonymously(form("FreeName"));
    expect(r).toMatchObject({ success: false, error: AUTH_STUB, code: "auth_failed" });
    expect(profileQueries).toBe(2);
  });
});
