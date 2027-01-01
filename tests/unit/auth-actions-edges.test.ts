// ============================================================
// auth actions — validation, registration outcomes, sign-out helpers
// ============================================================
// Pins the remaining branches of src/app/actions/auth.ts that the focused
// reconnect suites do not reach:
//
//   AA-1  invalid display name → field error before any client/DB call
//   AA-2  invalid skill → field error before any client/DB call
//   AA-3  invalid PIN → field error before any client/DB call
//   AA-4  already-authed registration upserts the profile and redirects
//   AA-5  already-authed upsert 23505 → PIN-blind name_taken
//   AA-6  already-authed upsert other error → profile_write_failed
//   AA-7  fresh signup auth error → auth_failed (no upsert attempted)
//   AA-8  fresh signup safety-net upsert 23505 → sign out + name_taken
//   AA-9  fresh signup safety-net upsert other error → sign out + profile_write_failed
//   AA-10 fresh signup success → redirect through /start
//   AA-11 reconnectPlayer invalid name / PIN → field errors, no service client
//   AA-12 signOut / playerLogOut sign out then redirect to /
//   AA-13 getCurrentProfile returns null without a user, and hides the PIN
// ============================================================

import { vi, describe, it, expect, beforeEach } from "vitest";

class NavError extends Error {}

vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new NavError(url);
  }),
}));
vi.mock("next/headers", () => ({ headers: vi.fn().mockResolvedValue({ get: () => null }) }));
vi.mock("@/utils/supabase/server", () => ({ createServerSupabaseClient: vi.fn() }));
vi.mock("@/utils/supabase/service", () => ({ createServiceClient: vi.fn() }));
vi.mock("@/lib/clubs", () => ({
  getClubBySlug: vi.fn(),
  resolveSessionClubSlug: vi.fn(),
  ensureClubMembership: vi.fn(),
}));
vi.mock("@/lib/dup-name", () => ({ isNameTaken: vi.fn().mockResolvedValue(false) }));
vi.mock("@/lib/leaderboard-refresh", () => ({ shouldRefreshLeaderboard: () => false }));

import { createServerSupabaseClient } from "@/utils/supabase/server";
import { createServiceClient } from "@/utils/supabase/service";
import {
  signInAnonymously,
  reconnectPlayer,
  signOut,
  playerLogOut,
  getCurrentProfile,
} from "@/app/actions/auth";

type Resp = { data?: unknown; error?: { message?: string; code?: string } | null };

const USER_ID = "00000000-0000-0000-0000-0000000000a1";
const NAME_TAKEN = /already registered/i;

function profileBuilder(
  handlers: { select?: Resp; upsert?: Resp; single?: Resp },
  log: { upsertCalls: unknown[][] }
) {
  let mode: "select" | "upsert" | "single" = "select";
  const b: Record<string, unknown> = {};
  for (const m of ["select", "ilike", "eq", "in", "order", "limit"]) {
    b[m] = (...args: unknown[]) => {
      void args;
      return b;
    };
  }
  b.upsert = (...args: unknown[]) => {
    mode = "upsert";
    log.upsertCalls.push(args);
    return b;
  };
  b.maybeSingle = () => {
    mode = "select";
    return Promise.resolve(handlers.select ?? { data: null, error: null });
  };
  b.single = () =>
    Promise.resolve(handlers.single ?? handlers.select ?? { data: null, error: null });
  b.then = (res: (v: Resp) => unknown, rej?: (e: unknown) => unknown) => {
    const payload =
      mode === "upsert"
        ? (handlers.upsert ?? { data: null, error: null })
        : (handlers.select ?? { data: null, error: null });
    return Promise.resolve(payload).then(res, rej);
  };
  return b;
}

function installService(
  opts: {
    select?: Resp;
    upsert?: Resp;
    single?: Resp;
  } = {}
) {
  const log = { upsertCalls: [] as unknown[][] };
  vi.mocked(createServiceClient).mockReturnValue({
    from: vi.fn(() => profileBuilder(opts, log)),
    rpc: vi.fn(async () => ({ data: null, error: null })),
  } as unknown as ReturnType<typeof createServiceClient>);
  return log;
}

function installServer(
  opts: {
    user?: { id: string } | null;
    signIn?: { data: { user: { id: string } | null } | null; error: { message: string } | null };
    profile?: Resp;
  } = {}
) {
  const auth = {
    getUser: vi.fn(async () => ({
      data: { user: opts.user === undefined ? null : opts.user },
      error: null,
    })),
    signOut: vi.fn(async () => ({ error: null })),
    signInAnonymously: vi.fn(async () => opts.signIn ?? { data: { user: null }, error: null }),
  };
  const from = vi.fn(() =>
    profileBuilder({ single: opts.profile ?? { data: null, error: null } }, { upsertCalls: [] })
  );
  vi.mocked(createServerSupabaseClient).mockResolvedValue({
    auth,
    from,
  } as unknown as Awaited<ReturnType<typeof createServerSupabaseClient>>);
  return { auth, from };
}

function registrationForm(overrides: Partial<Record<string, string>> = {}): FormData {
  const form = new FormData();
  form.set("display_name", overrides.display_name ?? "Alice");
  form.set("skill_level", overrides.skill_level ?? "intermediate");
  form.set("pin", overrides.pin ?? "4821");
  if (overrides.session_id) form.set("session_id", overrides.session_id);
  if (overrides.club_slug) form.set("club_slug", overrides.club_slug);
  if (overrides.next) form.set("next", overrides.next);
  return form;
}

async function expectRedirect(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    throw new Error("expected a redirect");
  } catch (error) {
    if (error instanceof NavError) return error.message;
    throw error;
  }
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("signInAnonymously — client validation", () => {
  it.each([
    ["AA-1", { display_name: "X" }, "name", "invalid_name"],
    ["AA-2", { skill_level: "legend" }, "skill", "invalid_skill"],
    ["AA-3", { pin: "12" }, "pin", "invalid_pin"],
  ] as const)("%s: rejects %s before touching Supabase", async (_id, overrides, field, code) => {
    const result = await signInAnonymously(registrationForm(overrides));
    expect(result).toMatchObject({ success: false, field, code });
    expect(createServerSupabaseClient).not.toHaveBeenCalled();
    expect(createServiceClient).not.toHaveBeenCalled();
  });
});

describe("signInAnonymously — already authenticated (upsert)", () => {
  it("AA-4: upserts the profile and redirects through /start to the fallback destination", async () => {
    installServer({ user: { id: USER_ID } });
    const log = installService();
    const destination = await expectRedirect(signInAnonymously(registrationForm()));
    expect(destination).toBe("/start?next=%2Fwelcome");
    expect(log.upsertCalls).toHaveLength(1);
    expect(log.upsertCalls[0]?.[0]).toMatchObject({
      id: USER_ID,
      display_name: "Alice",
      skill_level: "intermediate",
      pin: "4821",
    });
  });

  it("AA-4b: a session id destination falls back to the share route", async () => {
    installServer({ user: { id: USER_ID } });
    installService();
    const destination = await expectRedirect(
      signInAnonymously(registrationForm({ session_id: "session-123" }))
    );
    expect(destination).toBe("/start?next=%2Fj%2Fsession-123");
  });

  it("AA-5: a 23505 on the authenticated upsert is a PIN-blind name_taken", async () => {
    installServer({ user: { id: USER_ID } });
    installService({ upsert: { error: { code: "23505", message: "duplicate key" } } });
    const result = await signInAnonymously(registrationForm());
    expect(result).toMatchObject({ success: false, field: "name", code: "name_taken" });
    expect((result as { error: string }).error).toMatch(NAME_TAKEN);
  });

  it("AA-6: another authenticated upsert error is profile_write_failed", async () => {
    installServer({ user: { id: USER_ID } });
    installService({ upsert: { error: { code: "XX000", message: "boom" } } });
    const result = await signInAnonymously(registrationForm());
    expect(result).toMatchObject({
      success: false,
      field: "form",
      code: "profile_write_failed",
    });
  });
});

describe("signInAnonymously — fresh anonymous signup", () => {
  it("AA-7: an auth failure surfaces auth_failed and never upserts", async () => {
    const { auth } = installServer({
      signIn: { data: { user: null }, error: { message: "anonymous sign-ins disabled" } },
    });
    const log = installService();
    const result = await signInAnonymously(registrationForm());
    expect(result).toMatchObject({
      success: false,
      field: "form",
      code: "auth_failed",
      error: "anonymous sign-ins disabled",
    });
    expect(auth.signInAnonymously).toHaveBeenCalledTimes(1);
    expect(log.upsertCalls).toHaveLength(0);
  });

  it("AA-8: a 23505 on the safety-net upsert signs out and returns name_taken", async () => {
    const { auth } = installServer({
      signIn: { data: { user: { id: USER_ID } }, error: null },
    });
    installService({ upsert: { error: { code: "23505", message: "duplicate key" } } });
    const result = await signInAnonymously(registrationForm());
    expect(result).toMatchObject({ success: false, field: "name", code: "name_taken" });
    expect(auth.signOut).toHaveBeenCalledTimes(1);
  });

  it("AA-9: another safety-net upsert error signs out and returns profile_write_failed", async () => {
    const { auth } = installServer({
      signIn: { data: { user: { id: USER_ID } }, error: null },
    });
    installService({ upsert: { error: { code: "XX000", message: "boom" } } });
    const result = await signInAnonymously(registrationForm());
    expect(result).toMatchObject({
      success: false,
      field: "form",
      code: "profile_write_failed",
    });
    expect(auth.signOut).toHaveBeenCalledTimes(1);
  });

  it("AA-10: a clean signup upserts the profile and redirects through /start", async () => {
    const { auth } = installServer({
      signIn: { data: { user: { id: USER_ID } }, error: null },
    });
    const log = installService();
    const destination = await expectRedirect(
      signInAnonymously(registrationForm({ club_slug: "chillax" }))
    );
    expect(destination).toBe("/start?next=%2Fc%2Fchillax%2Fjoin");
    expect(auth.signOut).not.toHaveBeenCalled();
    expect(log.upsertCalls).toHaveLength(1);
    expect(log.upsertCalls[0]?.[0]).toMatchObject({
      id: USER_ID,
      display_name: "Alice",
      skill_level: "intermediate",
      pin: "4821",
    });
  });
});

describe("reconnectPlayer — input validation", () => {
  it("AA-11: invalid name and PIN are field errors before any service call", async () => {
    expect(await reconnectPlayer("X", "4821")).toMatchObject({
      success: false,
      field: "name",
    });
    expect(await reconnectPlayer("Alice", "12")).toMatchObject({
      success: false,
      field: "pin",
    });
    expect(createServiceClient).not.toHaveBeenCalled();
    expect(createServerSupabaseClient).not.toHaveBeenCalled();
  });
});

describe("sign-out helpers and getCurrentProfile", () => {
  it("AA-12: signOut and playerLogOut sign the session out then redirect to /", async () => {
    const first = installServer();
    expect(await expectRedirect(signOut())).toBe("/");
    expect(first.auth.signOut).toHaveBeenCalledTimes(1);

    const second = installServer();
    expect(await expectRedirect(playerLogOut())).toBe("/");
    expect(second.auth.signOut).toHaveBeenCalledTimes(1);
  });

  it("AA-13: getCurrentProfile returns null without a user, and never leaks the PIN", async () => {
    installServer({ user: null });
    expect(await getCurrentProfile()).toBeNull();

    const withUser = installServer({
      user: { id: USER_ID },
      profile: {
        data: { id: USER_ID, display_name: "Alice", pin: "4821" },
        error: null,
      },
    });
    expect(await getCurrentProfile()).toEqual({
      id: USER_ID,
      display_name: "Alice",
      pin: null,
    });
    expect(withUser.from).toHaveBeenCalledWith("profiles");

    installServer({ user: { id: USER_ID }, profile: { data: null, error: null } });
    expect(await getCurrentProfile()).toBeNull();
  });
});
