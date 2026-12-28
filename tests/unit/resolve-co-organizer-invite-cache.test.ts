// ============================================================
// lookupCoOrganizerInvite — request-scoped React cache
// ============================================================
// /o/[token]'s generateMetadata and page each call the lookup. React cache
// dedupes them to one service-role session read within a request.
// ============================================================

import { describe, it, expect, vi, beforeEach } from "vitest";

const cacheMocks = vi.hoisted(() => ({
  memo: new Map<(...args: unknown[]) => unknown, Map<string, unknown>>(),
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    cache: (fn: (...args: unknown[]) => unknown) => {
      const wrapper = (...args: unknown[]) => {
        let perFn = cacheMocks.memo.get(fn);
        if (!perFn) {
          perFn = new Map();
          cacheMocks.memo.set(fn, perFn);
        }
        const key = String(args[0]);
        if (perFn.has(key)) return perFn.get(key);
        const result = fn(...args);
        perFn.set(key, result);
        return result;
      };
      return wrapper;
    },
  };
});

const { createServiceClient } = vi.hoisted(() => ({ createServiceClient: vi.fn() }));
vi.mock("@/utils/supabase/service", () => ({ createServiceClient }));

import { lookupCoOrganizerInvite } from "@/lib/resolve-co-organizer-invite";

const TOKEN_A = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const TOKEN_B = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

function install() {
  const from = vi.fn((table: string) => {
    const b: Record<string, unknown> = {};
    const self = () => b;
    b["select"] = self;
    b["eq"] = self;
    b["maybeSingle"] = async () =>
      table === "sessions"
        ? {
            data: {
              id: "session-1",
              name: "Friday",
              is_active: true,
              ended_at: null,
              is_hidden: false,
              clubs: { slug: "chillax", name: "CHILLAX" },
            },
            error: null,
          }
        : { data: null, error: null };
    return b;
  });
  vi.mocked(createServiceClient).mockReturnValue({ from } as never);
  return from;
}

beforeEach(() => {
  vi.clearAllMocks();
  cacheMocks.memo.clear();
});

describe("lookupCoOrganizerInvite request cache", () => {
  it("two calls with the same token share ONE session read", async () => {
    const from = install();
    const [a, b] = await Promise.all([
      lookupCoOrganizerInvite(TOKEN_A),
      lookupCoOrganizerInvite(TOKEN_A),
    ]);

    expect(from).toHaveBeenCalledTimes(1);
    expect(a).toEqual(b);
    expect(a).toMatchObject({ ok: true, sessionId: "session-1", clubSlug: "chillax" });
  });

  it("different tokens still get separate reads", async () => {
    const from = install();
    await lookupCoOrganizerInvite(TOKEN_A);
    await lookupCoOrganizerInvite(TOKEN_B);
    expect(from).toHaveBeenCalledTimes(2);
  });
});
