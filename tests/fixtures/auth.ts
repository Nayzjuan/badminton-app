// ============================================================
// Auth Fixture — Programmatic Login Helpers
// ============================================================
// Signs bot accounts into the live app without touching the
// login form UI, keeping test setup fast and deterministic.
//
// Strategy:
//   1. Use the Supabase admin API to generate a fresh session
//      for the organizer bot (a permanent email-based account).
//   2. Inject the session as @supabase/ssr cookies directly
//      into the Playwright browser context — no UI form needed.
//   3. Navigate to /play to let the middleware validate the
//      session and exchange it for refreshed tokens.
//   4. Save the resulting browser storage state so the organizer
//      context can be reused across tests without re-signing-in.
//
// The organizer bot is a fixed account (created once via init-sandbox.ts).
// Player bots are anonymous DB rows — they never need a browser
// session for the Scenario A test (the organizer acts on them).
//
// Cookie format used by @supabase/ssr v0.10.x:
//   name:  sb-{projectRef}-auth-token
//   value: JSON.stringify(session)  (plain, not base64 by default)
//   If encodeURIComponent(value).length > 3180, chunks as .0, .1, …
// ============================================================

import { createClient } from "@supabase/supabase-js";
import type { BrowserContext, Page } from "@playwright/test";
import path from "path";
import fs from "fs";
import { isFilledValue } from "../helpers/env-placeholder";
import { markYearWrappedSeenForUser } from "./year-wrapped-marks";

// ── Admin client (service role) ───────────────────────────────
function getAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY!;
  return createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

// ── Constants ─────────────────────────────────────────────────
// No literal fallbacks. This fixture authenticates against a REAL Supabase
// project, so a default password here is a live credential — and the bot is a
// permanent club member (tests/helpers/teardown.ts never deletes it), so the
// session it hands out reads the real member roster through profiles_select.
// Fail loudly instead: an unset variable must stop the run, not silently log in.
function requiredEnv(name: string): string {
  const value = process.env[name];
  // An uncopied placeholder is not a credential — share the test with
  // init-sandbox.ts rather than restating it, so the two cannot drift.
  if (!isFilledValue(value)) {
    throw new Error(
      `Missing ${name}. The E2E organizer bot has no default credentials. ` +
        "Set TEST_ORGANIZER_EMAIL / TEST_ORGANIZER_PASSWORD / TEST_ORGANIZER_PIN " +
        "in .env.test, which is gitignored and loaded by playwright.config.ts."
    );
  }
  return value;
}

const ORGANIZER_EMAIL = requiredEnv("TEST_ORGANIZER_EMAIL");
const ORGANIZER_PASSWORD = requiredEnv("TEST_ORGANIZER_PASSWORD");
const ORGANIZER_PIN = requiredEnv("TEST_ORGANIZER_PIN");

// Storage state is saved here — gitignored, rebuilt when missing.
export const ORGANIZER_STORAGE_STATE = path.resolve(
  __dirname,
  "../../.playwright/organizer-storage-state.json"
);

// ── findUserIdByEmail ────────────────────────────────────────────
// Paginated fallback lookup used when createUser() reports "already
// registered" — the account exists but listUsers()'s default single
// page (50 users) can miss it once the live table grows past that,
// or once a prior run's teardown leaves an orphaned bot behind.
async function findUserIdByEmail(
  db: ReturnType<typeof getAdminClient>,
  email: string,
  label: string
): Promise<string> {
  const perPage = 1000;
  for (let page = 1; page <= 20; page++) {
    const { data, error } = await db.auth.admin.listUsers({ page, perPage });
    if (error) {
      throw new Error(`[seed] findUserIdByEmail(${label}): ${error.message}`);
    }
    // listUsers() can resolve with neither an error nor a payload — a gateway
    // 5xx between here and GoTrue yields an empty body. Reading `data.users`
    // then throws a bare TypeError naming neither the bot nor this call, which
    // is what makes an already-flaky lookup unreadable in CI output.
    if (!data?.users) {
      throw new Error(
        `[seed] findUserIdByEmail(${label}): listUsers returned no payload on page ${page}.`
      );
    }
    const found = data.users.find((u) => u.email === email);
    if (found) return found.id;
    if (data.users.length < perPage) break; // last page reached, exhausted
  }
  throw new Error(
    `[seed] findUserIdByEmail(${label}): no account matching ${email} was found across up to ` +
      `${perPage * 20} accounts. If this is the organizer bot, run: npm run test:setup`
  );
}

// ── findOrCreateBotUser ──────────────────────────────────────────
// Idempotent bot creation: creates a throwaway auth user + profile,
// or reuses the existing account if it was already created by a
// prior run (e.g. an aborted/network-flaky run whose teardown never
// got to delete it). Deterministic e2e bot emails otherwise collide
// hard on "already registered" — this self-heals instead.
export async function findOrCreateBotUser(
  email: string,
  displayName: string,
  opts: { skill?: string; pin?: string; password?: string } = {}
): Promise<string> {
  const db = getAdminClient();
  const { data, error } = await db.auth.admin.createUser({
    email,
    email_confirm: true,
    ...(opts.password ? { password: opts.password } : {}),
    user_metadata: { display_name: displayName },
  });

  let userId: string;
  if (error || !data.user) {
    const alreadyExists =
      error?.message?.includes("already been registered") ||
      error?.message?.includes("already exists") ||
      error?.message?.includes("already registered");
    if (!alreadyExists) {
      throw new Error(`[seed] findOrCreateBotUser(${displayName}): ${error?.message}`);
    }
    userId = await findUserIdByEmail(db, email, displayName);
  } else {
    userId = data.user.id;
  }

  const { error: profileErr } = await db.from("profiles").upsert(
    {
      id: userId,
      display_name: displayName,
      skill_level: opts.skill ?? "intermediate",
      pin: opts.pin ?? "1234",
    },
    { onConflict: "id" }
  );
  if (profileErr) {
    throw new Error(
      `[seed] findOrCreateBotUser(${displayName}): profile upsert failed: ${profileErr.message}`
    );
  }

  await markYearWrappedSeenForUser(db, userId);
  return userId;
}

// ── ensureOrganizerAccount ─────────────────────────────────────
// Idempotent: creates the organizer bot Supabase account if it
// doesn't exist yet. Run once before the first test of the suite.
export async function ensureOrganizerAccount(): Promise<string> {
  const db = getAdminClient();

  const organizerId = await findOrCreateBotUser(ORGANIZER_EMAIL, "E2E_OrganizerBot", {
    pin: ORGANIZER_PIN,
    password: ORGANIZER_PASSWORD,
  });

  await ensureOrganizerClubMembership(db, organizerId);

  return organizerId;
}

// ── ensureOrganizerClubMembership ───────────────────────────────
// Enrolls the organizer bot in the sandbox session's club. Specs now
// navigate directly to club-scoped routes (/c/[slug]/...), bypassing the
// legacy root shims that used to auto-enroll via ensureClubMembership on
// first navigation — so membership must be seeded explicitly instead.
// No-ops during init-sandbox.ts's first-ever bootstrap run, when
// TEST_SESSION_ID doesn't exist yet.
async function ensureOrganizerClubMembership(
  db: ReturnType<typeof getAdminClient>,
  organizerId: string
): Promise<void> {
  const sessionId = process.env.TEST_SESSION_ID;
  if (!sessionId) return;

  const { data: session } = await db
    .from("sessions")
    .select("club_id")
    .eq("id", sessionId)
    .maybeSingle();
  if (!session?.club_id) return;

  const { error } = await db
    .from("club_members")
    .upsert(
      { club_id: session.club_id, player_id: organizerId, role: "member" as const },
      { onConflict: "club_id,player_id" }
    );
  if (error) {
    throw new Error(`[auth] Failed to enroll organizer bot in club: ${error.message}`);
  }
}

// ── injectSupabaseCookies ──────────────────────────────────────
// Encodes a Supabase session into @supabase/ssr-compatible cookies
// and injects them into a Playwright browser context.
//
// Mirrors @supabase/ssr v0.10.x chunker.ts (MAX_CHUNK_SIZE = 3180).
// The value is plain JSON; chunked into .0, .1, … when needed.
async function injectSupabaseCookies(
  page: Page,
  session: { access_token: string; refresh_token: string; [key: string]: unknown },
  baseURL: string
): Promise<void> {
  const projectRef = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!).hostname.split(".")[0];
  const parsed = new URL(baseURL);
  const domain = parsed.hostname;
  const secure = parsed.protocol === "https:";
  const cookieName = `sb-${projectRef}-auth-token`;
  const sessionJson = JSON.stringify(session);

  // Chunk algorithm matching @supabase/ssr's createChunks()
  const MAX_CHUNK_SIZE = 3180;
  const encoded = encodeURIComponent(sessionJson);

  type PlaywrightCookie = {
    name: string;
    value: string;
    domain: string;
    path: string;
    httpOnly: boolean;
    secure: boolean;
    sameSite: "Lax";
  };

  let cookies: PlaywrightCookie[];

  if (encoded.length <= MAX_CHUNK_SIZE) {
    // Fits in a single cookie — no chunking needed
    cookies = [
      {
        name: cookieName,
        value: sessionJson,
        domain,
        path: "/",
        httpOnly: false,
        secure,
        sameSite: "Lax",
      },
    ];
  } else {
    // Split into chunks, preserving URI-encoding boundaries.
    // Each chunk value is stored DECODED (plain text), matching how
    // @supabase/ssr stores them — the cookie serializer handles encoding.
    const chunks: string[] = [];
    let remaining = encoded; // URL-encoded string, used only for length measurement

    while (remaining.length > 0) {
      let head = remaining.slice(0, MAX_CHUNK_SIZE);
      // Don't truncate a %-escape sequence (which is always 3 chars: %XX)
      const lastEscape = head.lastIndexOf("%");
      if (lastEscape > MAX_CHUNK_SIZE - 3) {
        head = head.slice(0, lastEscape);
      }
      // Store the decoded value; advance by the encoded slice we consumed
      chunks.push(decodeURIComponent(head));
      remaining = remaining.slice(head.length);
    }

    cookies = chunks.map((value, i) => ({
      name: `${cookieName}.${i}`,
      value,
      domain,
      path: "/",
      httpOnly: false,
      secure,
      sameSite: "Lax",
    }));
  }

  await page.context().addCookies(cookies);
}

// ── signInOrganizerBot ─────────────────────────────────────────
// Signs the organizer bot into a Playwright browser context by
// injecting Supabase session cookies directly — no UI form needed.
// This bypasses the anonymous login form which is incompatible with
// the email+password organizer bot account.
// Saves storage state for reuse on subsequent calls.
export async function signInOrganizerBot(
  page: Page,
  baseURL: string,
  opts?: { force?: boolean }
): Promise<void> {
  // If we already have a saved storage state, skip sign-in entirely —
  // unless the caller needs cookies minted for THIS origin (localhost
  // vs the live Vercel host are not interchangeable).
  if (!opts?.force && fs.existsSync(ORGANIZER_STORAGE_STATE)) {
    return;
  }

  const db = getAdminClient();

  // Sign in with email+password using the standard auth API.
  // signInWithPassword() works with the service-role key client (same as anon key
  // for non-admin auth operations) and returns a full session object.
  const { data: signInData, error: signInErr } = await db.auth.signInWithPassword({
    email: ORGANIZER_EMAIL,
    password: ORGANIZER_PASSWORD,
  });

  if (signInErr || !signInData?.session) {
    throw new Error(
      `[auth] signInWithPassword failed for organizer bot: ${signInErr?.message ?? "no session returned"}.\n` +
        "Ensure the account exists by running: npm run test:setup"
    );
  }

  // Inject the session as @supabase/ssr cookies into the browser context
  await injectSupabaseCookies(
    page,
    signInData.session as unknown as Record<string, unknown> & {
      access_token: string;
      refresh_token: string;
    },
    baseURL
  );

  // ── Vercel Deployment Protection bypass ────────────────────
  // If Vercel Authentication is enabled, we must get past Vercel's
  // login wall BEFORE our Supabase cookies matter.
  //
  // Strategy A (preferred, stable): VERCEL_BYPASS_SECRET is set in
  // playwright.config.ts extraHTTPHeaders — every request bypasses
  // automatically. No action needed here.
  //
  // Strategy B (fallback, 23-hour window): VERCEL_SHARE_URL is set —
  // append _vercel_share=TOKEN directly to the /play URL so Vercel
  // validates the token AND serves the app page in a single request.
  //
  // ⚠️  Why not navigate to the share URL first?
  // The share URL redirect chains through vercel.com (auth domain), so
  // the _vercel_jwt cookie gets set on vercel.com — NOT on the
  // deployment subdomain. A subsequent navigation to /play then hits
  // Vercel auth again because the deployment domain has no cookie.
  // Appending the token to /play avoids this cross-domain cookie split.
  let playUrl = `${baseURL}/play`;
  const shareUrl = process.env.VERCEL_SHARE_URL;
  if (!process.env.VERCEL_BYPASS_SECRET && shareUrl) {
    const token = new URL(shareUrl).searchParams.get("_vercel_share");
    if (token) {
      playUrl = `${baseURL}/play?_vercel_share=${token}`;
      console.log("[auth] Appending _vercel_share token to /play URL to bypass Vercel auth…");
    }
  }

  // Navigate to /play — middleware will validate cookies and redirect
  // appropriately. The organizer bot has no active queue entry, so it
  // should land on /play (session picker).
  // Explicit timeout rather than inheriting use.navigationTimeout: /play opens a
  // Supabase realtime websocket, so "networkidle" is not guaranteed to be reached
  // at all. Bound it here so the failure names the navigation instead of surfacing
  // as the enclosing beforeAll hook running out its 60s test timeout.
  await page.goto(playUrl, { waitUntil: "networkidle", timeout: 30_000 });

  // The middleware may redirect — wait for any /play or /organizer URL
  await page.waitForURL(/\/(play|organizer)/, { timeout: 20_000 });

  // Persist storage state for all subsequent test re-uses — skip when
  // force-signing a one-off origin so we do not overwrite the CI file
  // with localhost cookies.
  if (!opts?.force) {
    fs.mkdirSync(path.dirname(ORGANIZER_STORAGE_STATE), { recursive: true });
    await page.context().storageState({ path: ORGANIZER_STORAGE_STATE });
    console.log(`[auth] Organizer bot signed in via cookie injection → saved storage state`);
  }
}

// ── clearOrganizerStorageState ────────────────────────────────
// Call this if the organizer session appears expired or a test
// needs a fresh sign-in (rare — only needed when Supabase rotates
// JWTs or the bot account is recreated).
export function clearOrganizerStorageState(): void {
  if (fs.existsSync(ORGANIZER_STORAGE_STATE)) {
    fs.rmSync(ORGANIZER_STORAGE_STATE);
  }
}

// ── loadOrganizerContext ──────────────────────────────────────
// Applies saved organizer storage state to a browser context so
// every test page starts authenticated without re-signing in.
export async function loadOrganizerContext(context: BrowserContext): Promise<void> {
  if (!fs.existsSync(ORGANIZER_STORAGE_STATE)) {
    throw new Error(
      "[auth] Organizer storage state not found.\n" +
        "Run signInOrganizerBot() in a global setup step first."
    );
  }

  // storageState is already applied at context creation time when
  // the test uses `use: { storageState: ORGANIZER_STORAGE_STATE }`.
  // This function exists for explicit context loading in tests that
  // manage their own context (e.g., multi-context realtime tests).
  // A run killed mid-write leaves this file truncated. Unguarded, the next run
  // dies on a bare SyntaxError that names neither the file nor the remedy, and
  // the file is gitignored so there is nothing to diff against.
  let state: { cookies?: Parameters<BrowserContext["addCookies"]>[0] };
  try {
    state = JSON.parse(fs.readFileSync(ORGANIZER_STORAGE_STATE, "utf8"));
  } catch (err) {
    throw new Error(
      `[auth] Organizer storage state at ${ORGANIZER_STORAGE_STATE} is unreadable: ` +
        `${err instanceof Error ? err.message : String(err)}.\n` +
        "Delete the file and re-run — signInOrganizerBot() rebuilds it."
    );
  }
  await context.addCookies(state.cookies ?? []);
}

// ── getOrganizerUserId ────────────────────────────────────────
// Returns the Supabase user ID of the organizer bot (needed when
// the test needs to assert DB rows owned by the organizer).
export async function getOrganizerUserId(): Promise<string> {
  const db = getAdminClient();
  // Must paginate: listUsers() defaults to a single 50-user page, and the live
  // project is well past that, so the bot (created once, long ago) is never on
  // it. This is the same trap findUserIdByEmail was written for.
  return findUserIdByEmail(db, ORGANIZER_EMAIL, "organizer bot");
}
