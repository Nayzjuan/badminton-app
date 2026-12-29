"use server";

// ============================================================
// Session Lifecycle — Server Actions
// ============================================================
// createSession        — creates a new session with uniqueness-
//                        enforced passcode (auto-generated if blank)
// joinAsCoOrganizer    — co-organizer joins using ONLY the passcode
// closeSession         — archives an active session
// applyDraftCapOverride — saves the max-draft cap and, when Auto is ON,
//                        clears drafts + re-runs the engine, emitting the
//                        co-organizer lockout broadcasts around that work
// ============================================================

import { createServerSupabaseClient } from "@/utils/supabase/server";
import { createServiceClient } from "@/utils/supabase/service";
import { after } from "next/server";
import { runEngineForSession, scheduleEngineForSession } from "@/app/actions/matchmaking";
import {
  broadcastSessionClosed,
  broadcastAutoMatchmakingToggled,
  broadcastAutoPublishToggled,
  broadcastDraftCapPhase,
} from "@/lib/broadcast";
import type { DraftCapPhase } from "@/lib/broadcast";
import { clearAllUnpublishedDrafts } from "@/app/actions/match-drafts";
import { isSessionOrganizer, isSessionActive, getActorContext } from "@/app/actions/_shared";
import { isClubAdmin, ensureClubMembershipById } from "@/lib/clubs";
import { isValidUUID } from "@/lib/validate";
import { getClientIp } from "@/lib/client-ip";
import { withTimeout } from "@/lib/with-timeout";
import type { ScoringFormat } from "@/types/database";
import { scoringFormatSchema } from "@/lib/schemas/sessions";
import {
  generateCoOrganizerInviteToken,
  isCoOrganizerInviteTokenShape,
} from "@/lib/co-organizer-invite";
import { clubOrganizer, sessionCoOrgShare } from "@/lib/club-paths";

// ── Passcode auto-generation ──────────────────────────────────

const BIRDIE_WORDS = [
  "BIRDIE",
  "SMASH",
  "DRIVE",
  "CLEAR",
  "DROPS",
  "RALLY",
  "SERVE",
  "COURT",
  "NETSH",
  "LUNGE",
];

/** Uniform crypto-random integer in [0, max) — no modulo bias for our small maxes. */
function randInt(max: number): number {
  const arr = new Uint32Array(1);
  crypto.getRandomValues(arr);
  return arr[0] % max;
}

/**
 * Generates a random badminton-themed passcode.
 * Format: one of the BIRDIE_WORDS + a 4-digit suffix, e.g. "SMASH4271".
 *
 * The word list is public (only 10 values), so the real entropy is the digits.
 * The old form was WORD + ONE digit = 100 total combinations with Math.random —
 * walkable in ~100 requests, and a co-organizer passcode grants full session
 * rights. Now crypto-random with 4 digits = 100,000 combinations, and
 * joinAsCoOrganizer is rate-limited (see recordAndCheckJoinRateLimit), so brute
 * force is no longer practical. Still human-typeable (~9 chars, under the 20-cap).
 */
function generatePasscode(): string {
  const word = BIRDIE_WORDS[randInt(BIRDIE_WORDS.length)];
  const digits = String(randInt(10000)).padStart(4, "0");
  return `${word}${digits}`;
}

// ── createSession ─────────────────────────────────────────────

export type CreateSessionResult = {
  success: boolean;
  message: string;
  sessionId?: string;
  passcode?: string;
  /** Set when creation was refused because another active session was just
   *  created in the same club — the one the caller should join instead. */
  existingSessionId?: string;
};

/**
 * Creates a new session for the authenticated user.
 *
 * • If passcode is provided, it is trimmed/uppercased and checked with an
 *   exact match against active sessions before insert; the partial unique
 *   index remains authoritative for a concurrent insert.
 * • If passcode is blank, auto-generates a badminton-themed code and retries
 *   the INSERT on 23505 with a fresh candidate (initial attempt + up to 5
 *   retries), so the INSERT itself is the collision check.
 * • Uses the service-role client so RLS cannot hide the cross-session checks
 *   or block the insert; SELECT-then-INSERT is best-effort, with the unique
 *   indexes catching races.
 */
export async function createSession(opts: {
  name: string;
  scoring: ScoringFormat;
  passcode?: string;
  /** Required at runtime: the caller must be an active owner/admin of this
   *  club (isClubAdmin). Optional in the type only for the pre-auth shape. */
  clubId?: string;
}): Promise<CreateSessionResult> {
  // Auth gate
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { success: false, message: "Not authenticated." };

  // ── Input validation ──────────────────────────────────────
  const trimmedName = opts.name.trim();
  if (!trimmedName) return { success: false, message: "Session name is required." };
  if (trimmedName.length > 60) {
    return { success: false, message: "Session name must be 60 characters or less." };
  }
  if (opts.passcode && opts.passcode.trim().length > 20) {
    return { success: false, message: "Passcode must be 20 characters or less." };
  }

  // Validate scoring format against the canonical ScoringFormat enum at runtime.
  // TypeScript narrows the type at compile time but `opts.scoring` arrives as an
  // unknown value from the client; a crafted call could send any string.
  const scoringResult = scoringFormatSchema.safeParse(opts.scoring);
  if (!scoringResult.success) {
    return { success: false, message: scoringResult.error.issues[0].message };
  }
  const scoring: ScoringFormat = scoringResult.data;

  // Club scoping (multi-tenant): a session ALWAYS belongs to an explicit club,
  // and the caller must be that club's owner/admin.
  //
  // clubId is REQUIRED. The old behaviour — omit clubId and let the
  // sessions.club_id DB DEFAULT route the session into CHILLAX, skipping the
  // admin check entirely — was a privilege-escalation primitive: any
  // authenticated user (including an anonymous one) could self-provision a real
  // organizer session in the founding club without being a member, which then
  // unlocked the whole organizer server-action surface. Both real callers
  // (club-admin-panel, organizer-entry) always pass a clubId, so requiring it
  // costs no legitimate flow.
  const clubId = opts.clubId?.trim();
  if (!clubId) {
    return { success: false, message: "A club is required to create a session." };
  }
  if (!isValidUUID(clubId)) return { success: false, message: "Invalid club." };
  if (!(await isClubAdmin(user.id, clubId))) {
    return { success: false, message: "Only club owners and admins can create sessions." };
  }

  const service = createServiceClient();

  // ── Duplicate-creation guard ──────────────────────────────
  // 07/25 incident: two organizers created "the" Saturday session 343 ms
  // apart; three players checked into the wrong one and were dumped when it
  // was closed. A second ACTIVE session in the same club within this window
  // is far more likely a race than intent, so refuse it and point the caller
  // at the existing one. The window is long enough to cover "both organizers
  // tap Create as the gym opens" and short enough to never block a genuine
  // second session later in the day.
  //
  // Best-effort SELECT-then-INSERT: a sub-commit-latency tie can still slip
  // through. Closing that fully needs a partial UNIQUE on
  // `(club_id) WHERE is_active AND NOT is_hidden` — PARKED, not in this
  // change. Time-window uniqueness cannot be expressed as an index. This
  // catches the realistic human race; the 343 ms real one would have been
  // caught. See MEMORY.md (duplicate active session per club).
  // is_hidden=false keeps the E2E sandbox session out of the guard.
  const DUPLICATE_SESSION_WINDOW_MS = 10 * 60_000;
  const dupCutoff = new Date(Date.now() - DUPLICATE_SESSION_WINDOW_MS).toISOString();
  const { data: justCreated } = await service
    .from("sessions")
    .select("id, name")
    .eq("club_id", clubId)
    .eq("is_active", true)
    .eq("is_hidden", false)
    .gte("created_at", dupCutoff)
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();

  if (justCreated) {
    return {
      success: false,
      message: `"${justCreated.name}" was created in this club moments ago — join it instead of starting a duplicate.`,
      existingSessionId: justCreated.id,
    };
  }

  // Determine the passcode to use. Exact match (.eq) — ILIKE would allow SQL
  // wildcard characters (% or _) to match unintended sessions.
  const suppliedPasscode = opts.passcode?.trim() ? opts.passcode.trim().toUpperCase() : null;

  if (suppliedPasscode) {
    // Uniqueness check — no active session may share this passcode.
    const { data: conflict } = await service
      .from("sessions")
      .select("id")
      .eq("is_active", true)
      .eq("organizer_passcode", suppliedPasscode)
      .maybeSingle();

    if (conflict) {
      return {
        success: false,
        message:
          "This passcode is currently in use by another active session. Please choose a different one.",
      };
    }
  }

  // Insert the session. A supplied code is inserted once (the pre-check above
  // handles the common conflict; 23505 below handles a racing insert). An
  // auto-generated code retries on 23505 with a fresh candidate — the partial
  // unique index on active organizer_passcode is the authoritative check.
  let finalPasscode = suppliedPasscode ?? generatePasscode();
  let session: { id: string } | null = null;
  let insertError: { code?: string; message: string } | null = null;

  for (let attempt = 0; attempt <= 5; attempt++) {
    if (attempt > 0) {
      if (suppliedPasscode) break;
      finalPasscode = generatePasscode();
    }

    const inserted = await service
      .from("sessions")
      .insert({
        name: trimmedName,
        created_by: user.id,
        scoring,
        organizer_passcode: finalPasscode,
        co_organizer_invite_token: generateCoOrganizerInviteToken(),
        club_id: clubId,
      })
      .select("id")
      .single();

    session = inserted.data;
    insertError = inserted.error;

    if (!insertError && session) break;
    if (insertError?.code !== "23505") break;
  }

  if (insertError || !session) {
    // 23505 = unique_violation — the partial unique index on
    // (organizer_passcode) WHERE is_active = true fired. This is the
    // authoritative DB guard against the TOCTOU window between the app-layer
    // check above and INSERT, and it is the collision signal for auto codes.
    if (insertError?.code === "23505") {
      return {
        success: false,
        message: suppliedPasscode
          ? "This passcode is currently in use by another active session. Please choose a different one."
          : "Could not generate a unique passcode. Please try again.",
      };
    }
    return {
      success: false,
      message: insertError?.message ?? "Failed to create session.",
    };
  }

  return {
    success: true,
    message: "Session created.",
    sessionId: session.id,
    passcode: finalPasscode,
  };
}

// ── joinAsCoOrganizer ─────────────────────────────────────────

export type JoinCoOrganizerResult = {
  success: boolean;
  message: string;
  sessionId?: string;
  /** Session's own club, so the client does not navigate with the hub slug. */
  clubSlug?: string;
};

// ── Rate limiting for the co-organizer passcode-join brute-force surface ──
/** Failed attempts allowed for one ACCOUNT before lockout, within the window. */
const JOIN_MAX_FAILED_USER = 10;
/**
 * Failed attempts allowed for one IP before lockout, within the window.
 *
 * Deliberately far above the per-account limit. A badminton club is the
 * canonical single-NAT environment — the whole venue shares one gym Wi-Fi, and
 * mobile users share CGNAT — so a tight IP budget is a griefing DoS: a handful
 * of co-organizers fumbling a 9-character code, or one malcontent on the venue
 * network, would lock co-organizer join for everyone. 60/15min is still far
 * below what brute-forcing a 100k-combination passcode needs (~17 days from a
 * single IP) while sitting well clear of plausible venue traffic.
 */
const JOIN_MAX_FAILED_IP = 60;
/** Rolling lockout window, minutes. */
const JOIN_WINDOW_MIN = 15;

/**
 * Co-organizer join flow using ONLY the session passcode.
 *
 * 1. Rate-limit the caller (by user_id and IP) — the passcode space is small
 *    enough to be worth brute-forcing, and a hit grants full session rights.
 * 2. Looks up an active session whose organizer_passcode matches (exact).
 * 3. Inserts a session_organizers row for the caller.
 *
 * Security: returns the same generic error when nothing matches — never reveals
 * whether the passcode exists — and records every attempt for the rate limiter.
 */
export async function joinAsCoOrganizer(passcode: string): Promise<JoinCoOrganizerResult> {
  const INVALID = "Invalid passcode. No active session found.";
  const LOCKED = "Too many attempts. Please wait a few minutes and try again.";

  // Auth gate
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { success: false, message: "Not authenticated." };

  const normalized = passcode.trim().toUpperCase();
  if (!normalized) return { success: false, message: INVALID };

  // Service client — bypass RLS so we can search all active sessions and
  // read/write the (service-role-only) attempts log.
  const service = createServiceClient();

  // ── Rate-limit gate ──────────────────────────────────────────
  // One RPC records the attempt and returns the in-window verdict in a SINGLE
  // transaction. A read-then-write pair let concurrent serverless invocations
  // all observe a sub-threshold count and pass together, and a swallowed insert
  // error silently disabled the limiter. This is atomic and FAIL-CLOSED: any
  // error denies the join rather than waving it through.
  const ip = await getClientIp();
  const { data: gate, error: gateErr } = await service
    .rpc("cojoin_record_and_check", {
      p_user_id: user.id,
      p_ip: ip,
      p_window_min: JOIN_WINDOW_MIN,
      p_user_max: JOIN_MAX_FAILED_USER,
      p_ip_max: JOIN_MAX_FAILED_IP,
    })
    .maybeSingle();

  if (gateErr || !gate) {
    console.error("[joinAsCoOrganizer] rate-limit check failed:", gateErr?.message);
    return { success: false, message: LOCKED };
  }
  if (gate.over_user_limit || gate.over_ip_limit) {
    // Log WHICH arm fired so support can tell shared-venue-IP exhaustion apart
    // from a genuine per-account brute force.
    console.warn(
      `[joinAsCoOrganizer] locked out (user=${gate.over_user_limit} ip=${gate.over_ip_limit})`
    );
    return { success: false, message: LOCKED };
  }

  // The attempt above was recorded pessimistically as a failure; flip it once a
  // passcode actually matches so legitimate joins don't burn the window.
  // attempt_id is null only on the over-limit path, which returned above.
  const attemptId = gate.attempt_id;
  const markAttemptSucceeded = async () => {
    if (!attemptId) {
      // Unreachable: null only comes back on the over-limit path, which
      // returned above. Warn rather than no-op silently — a broken contract
      // here would quietly burn a legitimate organizer's budget.
      console.warn("[joinAsCoOrganizer] no attempt id to flip — limiter contract changed?");
      return;
    }
    // Destructure the error rather than using .then(onRejected): a PostgREST
    // builder RESOLVES with { data, error } on a DB error and only rejects on a
    // transport throw, so a rejection handler here would be dead code — and a
    // silently-failed flip leaves a legitimate join logged as a failure,
    // burning one of the caller's 10-per-15-min slots with nothing in the log.
    const { error } = await service
      .from("co_organizer_join_attempts")
      .update({ succeeded: true })
      .eq("id", attemptId);
    if (error) {
      console.error("[joinAsCoOrganizer] attempt-log update failed:", error.message);
    }
  };

  // Exact match — ILIKE would allow SQL wildcard characters (%, _) to
  // match unintended sessions. The passcode is already normalised to
  // uppercase so case-insensitivity is not needed here.
  const { data: session } = await service
    .from("sessions")
    .select("id, created_by, club_id, clubs(slug)")
    .eq("is_active", true)
    .eq("organizer_passcode", normalized)
    .maybeSingle();

  // The pessimistic attempt row is already logged as a failure — nothing to do.
  if (!session) return { success: false, message: INVALID };

  // Prevent the primary organizer from joining their own session. The passcode
  // was CORRECT, so clear the pessimistic failure — the limiter exists to
  // punish wrong guesses, not an organizer typing their own code.
  if (session.created_by === user.id) {
    await markAttemptSucceeded();
    return { success: false, message: "You are already the primary organizer of this session." };
  }

  const sessionClub = session as unknown as {
    club_id?: string;
    clubs?: { slug?: string } | null;
  };
  const clubSlug = sessionClub.clubs?.slug;
  if (!sessionClub.club_id || !clubSlug) {
    return { success: false, message: "Failed to join session. Please try again." };
  }

  const enrolled = await enrollInSessionClub(sessionClub.club_id, user.id);
  if (!enrolled) return { success: false, message: "Failed to join session. Please try again." };

  const admitted = await admitSessionOrganizer(service, session.id, user.id);
  if (!admitted) return { success: false, message: INVALID };

  await markAttemptSucceeded();
  return {
    success: true,
    message: "Joined as co-organizer.",
    sessionId: session.id,
    clubSlug,
  };
}

/** Enroll the caller in the session's club (additive) by the already-read id. */
async function enrollInSessionClub(clubId: string, userId: string): Promise<boolean> {
  const enroll = await ensureClubMembershipById(clubId, userId);
  if (!enroll.ok) {
    console.error(`[enrollInSessionClub] ${enroll.reason} for ${clubId}`);
    return false;
  }
  return true;
}

async function admitSessionOrganizer(
  service: ReturnType<typeof createServiceClient>,
  sessionId: string,
  userId: string
): Promise<boolean> {
  const { data, error } = await service.rpc("admit_session_organizer", {
    p_session_id: sessionId,
    p_user_id: userId,
  });
  if (error) {
    console.error("[admitSessionOrganizer] rpc failed:", error.message);
    return false;
  }
  return data === true;
}

const INVITE_INVALID = "This invite is invalid or expired.";

export type CoOrganizerInviteResult = {
  success: boolean;
  message: string;
  token?: string;
  path?: string;
};

/**
 * Return (and lazily mint) the co-organizer QR token for a session.
 * Only an organizer of that session may call this. Hidden / closed /
 * close-in-flight sessions are refused.
 */
export async function getOrCreateCoOrganizerInvite(
  sessionId: string
): Promise<CoOrganizerInviteResult> {
  if (!isValidUUID(sessionId)) return { success: false, message: INVITE_INVALID };

  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { success: false, message: "Not authenticated." };
  if (!(await isSessionOrganizer(user.id, sessionId))) {
    return { success: false, message: "Not authorized. Organizer access required." };
  }

  const service = createServiceClient();
  const { data: session, error } = await service
    .from("sessions")
    .select("co_organizer_invite_token, is_active, ended_at, is_hidden")
    .eq("id", sessionId)
    .maybeSingle();
  if (error) {
    console.error("[getOrCreateCoOrganizerInvite] read failed:", error.message);
    return { success: false, message: INVITE_INVALID };
  }
  if (!session || !session.is_active || session.ended_at || session.is_hidden) {
    return { success: false, message: INVITE_INVALID };
  }
  if (session.co_organizer_invite_token) {
    return {
      success: true,
      message: "Invite ready.",
      token: session.co_organizer_invite_token,
      path: sessionCoOrgShare(session.co_organizer_invite_token),
    };
  }

  const token = generateCoOrganizerInviteToken();
  const { data: stamped, error: stampErr } = await service
    .from("sessions")
    .update({ co_organizer_invite_token: token })
    .eq("id", sessionId)
    .eq("is_active", true)
    .is("ended_at", null)
    .eq("is_hidden", false)
    .is("co_organizer_invite_token", null)
    .select("co_organizer_invite_token")
    .maybeSingle();
  if (stampErr) {
    console.error("[getOrCreateCoOrganizerInvite] mint failed:", stampErr.message);
    return { success: false, message: INVITE_INVALID };
  }
  const minted = stamped?.co_organizer_invite_token;
  if (minted) {
    return {
      success: true,
      message: "Invite ready.",
      token: minted,
      path: sessionCoOrgShare(minted),
    };
  }

  // Lost the race — another organizer minted first. Re-read with the same
  // liveness predicates as the initial read: a session may have closed between
  // the mint attempt and this read, and must not hand out a token after that.
  const { data: raced } = await service
    .from("sessions")
    .select("co_organizer_invite_token")
    .eq("id", sessionId)
    .eq("is_active", true)
    .is("ended_at", null)
    .eq("is_hidden", false)
    .maybeSingle();
  if (!raced?.co_organizer_invite_token) return { success: false, message: INVITE_INVALID };
  return {
    success: true,
    message: "Invite ready.",
    token: raced.co_organizer_invite_token,
    path: sessionCoOrgShare(raced.co_organizer_invite_token),
  };
}

export type RedeemCoOrganizerInviteResult = {
  success: boolean;
  message: string;
  destination?: string;
  requiresRename?: boolean;
  next?: string;
};

/**
 * Admit a co-organizer from /o/[token]. Does NOT enqueue them.
 * Rename-pending profiles are sent to /rename before elevation.
 */
export async function redeemCoOrganizerInvite(
  token: string
): Promise<RedeemCoOrganizerInviteResult> {
  const trimmed = token.trim();
  const next = isCoOrganizerInviteTokenShape(trimmed) ? sessionCoOrgShare(trimmed) : "/play";

  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { success: false, message: "Not authenticated." };

  const { data: profile, error: profileErr } = await supabase
    .from("profiles")
    .select("id, needs_rename, needs_name_confirm")
    .eq("id", user.id)
    .maybeSingle();
  if (profileErr || !profile) {
    return { success: false, message: "Unable to load your profile. Please try again." };
  }
  if (profile.needs_rename || profile.needs_name_confirm) {
    return { success: false, requiresRename: true, next, message: "Name confirmation required." };
  }

  if (!isCoOrganizerInviteTokenShape(trimmed)) {
    return { success: false, message: INVITE_INVALID };
  }

  const service = createServiceClient();
  const { data: session, error } = await service
    .from("sessions")
    .select("id, is_active, ended_at, is_hidden, club_id, clubs(slug)")
    .eq("co_organizer_invite_token", trimmed)
    .maybeSingle();
  if (error) {
    console.error("[redeemCoOrganizerInvite] lookup failed:", error.message);
    // A transient lookup failure is retryable — do not present it as a dead invite.
    return { success: false, message: "Could not check this invite. Please try again." };
  }
  if (!session || !session.is_active || session.ended_at || session.is_hidden) {
    return { success: false, message: INVITE_INVALID };
  }

  const sessionClub = session as unknown as {
    club_id?: string;
    clubs?: { slug?: string } | null;
  };
  const clubSlug = sessionClub.clubs?.slug;
  if (!sessionClub.club_id || !clubSlug) return { success: false, message: INVITE_INVALID };

  const enrolled = await enrollInSessionClub(sessionClub.club_id, user.id);
  if (!enrolled) return { success: false, message: INVITE_INVALID };

  const admitted = await admitSessionOrganizer(service, session.id, user.id);
  if (!admitted) return { success: false, message: INVITE_INVALID };

  return {
    success: true,
    message: "Joined as co-organizer.",
    destination: clubOrganizer(clubSlug, session.id),
  };
}

// ── toggleAutoMatchmaking ─────────────────────────────────────

export type ToggleAutoMatchmakingResult = {
  success: boolean;
  isOn: boolean;
  message: string;
};

/**
 * Flips the `is_auto_matchmaking_on` boolean for a session.
 * When ON:  engine immediately runs to fill on-deck slots from the queue.
 * When OFF: engine is silent — organizer uses manual "Add to On Deck".
 */
export async function toggleAutoMatchmaking(
  sessionId: string
): Promise<ToggleAutoMatchmakingResult> {
  if (!isValidUUID(sessionId)) {
    return { success: false, isOn: false, message: "Invalid session ID." };
  }

  // Auth gate
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { success: false, isOn: false, message: "Not authenticated." };

  // Organization and liveness are independent reads; run them in parallel.
  // (isSessionOrganizer still owns the three-path organizer predicate.)
  let isOrganizer: boolean;
  let active: boolean;
  try {
    [isOrganizer, active] = await Promise.all([
      isSessionOrganizer(user.id, sessionId),
      isSessionActive(sessionId),
    ]);
  } catch (err) {
    console.error("[toggleAutoMatchmaking] gate failed:", err);
    return {
      success: false,
      isOn: false,
      message: "Couldn't toggle auto-matchmaking. Please try again.",
    };
  }
  if (!isOrganizer) {
    return { success: false, isOn: false, message: "Not authorized. Organizer access required." };
  }

  // A co-organizer whose board never learned the session closed can still hit
  // this toggle. Flipping it ON would then run the engine against a closed
  // session, drafting matches for players who have already gone home.
  if (!active) {
    return { success: false, isOn: false, message: "This session has ended." };
  }

  const service = createServiceClient();

  // Atomic flip via DB function — eliminates the read→write
  // lost-update race that existed when we did SELECT then UPDATE.
  const { data: newValue, error: rpcErr } = await service.rpc("toggle_auto_matchmaking", {
    p_session_id: sessionId,
  });

  if (rpcErr) {
    return { success: false, isOn: false, message: rpcErr.message };
  }
  if (newValue === null || newValue === undefined) {
    return { success: false, isOn: false, message: "Session not found." };
  }

  // If toggled ON, immediately run the engine so the on-deck queue
  // fills up right away without waiting for the next player event.
  if (newValue) {
    await scheduleEngineForSession(sessionId);
  }

  // Broadcast the new toggle state to all co-organizers on this session.
  // Uses Broadcast (not postgres_changes) so it bypasses the sessions
  // table RLS SELECT policy — co-organizers (non-creators) would
  // otherwise never receive the Realtime UPDATE event.
  // Fire-and-forget: after() keeps the invocation alive for the emit without
  // delaying the response. The sender itself never rejects.
  after(() => broadcastAutoMatchmakingToggled(sessionId, newValue));

  return {
    success: true,
    isOn: newValue,
    message: newValue ? "Auto-matchmaking enabled." : "Auto-matchmaking paused.",
  };
}

// ── updateSessionSettings ─────────────────────────────────────

/**
 * Updates mutable session settings (e.g. court_time_limit_minutes).
 * Caller must be an organizer of the session.
 */
export async function updateSessionSettings(
  sessionId: string,
  updates: { court_time_limit_minutes?: number | null }
): Promise<{ success?: boolean; error?: string }> {
  if (!isValidUUID(sessionId)) return { success: false, error: "Invalid session ID." };

  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { success: false, error: "Not authenticated." };

  const svc = createServiceClient();

  const isOrganizer = await isSessionOrganizer(user.id, sessionId);
  if (!isOrganizer) return { success: false, error: "Not an organizer of this session." };

  // Explicitly allowlist updatable fields — prevents a crafted call from
  // updating sensitive columns (is_active, organizer_passcode, created_by, etc.)
  // even though TypeScript narrows `updates` at compile time.
  // Each allowed field is destructured and re-assembled into a typed object.
  if (updates.court_time_limit_minutes === undefined) return {};

  // Validate bounds: null disables the time limit; integers must be 5–180 min.
  if (updates.court_time_limit_minutes !== null) {
    const mins = updates.court_time_limit_minutes;
    if (!Number.isInteger(mins) || mins < 5 || mins > 180) {
      return { success: false, error: "Court time limit must be between 5 and 180 minutes." };
    }
  }

  // Use service client for the write so the primary organizer's update is
  // never silently blocked by write-side RLS on the sessions table.
  const { error } = await svc
    .from("sessions")
    .update({ court_time_limit_minutes: updates.court_time_limit_minutes })
    .eq("id", sessionId);

  if (error) return { success: false, error: "Failed to update session settings." };
  return {};
}

// ── applyDraftCapOverride ─────────────────────────────────────
// Single server-owned orchestration of a draft-cap change:
//   gate → persist → clear → engine → all three lockout broadcasts.
//
// Replaces setCapAndClearDrafts plus the client-side three-phase emit, which
// never worked: src/lib/broadcast.ts was reachable from the browser bundle,
// where SUPABASE_SERVICE_ROLE_KEY is undefined, so every phase was dropped at
// the missing-key guard and the co-organizer lockout overlay never engaged.
//
// ONE action, not two, because the process that TAKES the lock must be the
// process that RELEASES it. With a client-orchestrated split, a tab closed
// between phase 1 and phase 2 leaves every co-organizer locked with no 'done'
// ever coming.

// NOT exported: a "use server" module may only export async functions
// (see _shared.ts:19-22). The receiver clamps this into its own bounds
// independently, which also means the lease can be retuned server-side without
// shipping a client deploy.
const CAP_PHASE_LOCK_TTL_MS = 45_000;

export type ApplyDraftCapResult = {
  success: boolean;
  message?: string;
  error?: string;
  /** Whether auto-matchmaking was ON — i.e. whether the engine actually ran. */
  autoIsOn?: boolean;
  clearedCount?: number;
};

/**
 * Save the organizer's max-draft override and, when Auto is ON, clear all
 * unpublished drafts and re-run the engine against the new cap — emitting the
 * clearing/generating/done lockout broadcasts around that work so every OTHER
 * organizer's dashboard locks and unlocks in step.
 *
 * SECURITY — this is deliberately NOT a general-purpose emit endpoint. There is
 * no `phase` parameter and there must never be one: the phase strings are
 * server-side literals, so no authorized caller can emit a lock without its
 * matching unlock. A `broadcastCapPhaseAction(sessionId, phase)` would recreate,
 * behind a gate, exactly the forgery capability that migration 20260723100000
 * closed by refusing an INSERT policy on realtime.messages.
 *
 * `opId` is minted by the calling tab so it can recognise (and ignore) its own
 * echo — the REST broadcast has no sending socket, so Realtime fans every
 * message back to the actor too. It is validated as a UUID and only ever echoed.
 */
export async function applyDraftCapOverride(
  sessionId: string,
  cap: number | null,
  opId: string
): Promise<ApplyDraftCapResult> {
  // Gate order is load-bearing: uuid → bounds → opId → auth → organizer.
  // Nothing below emits until all of them have passed.
  if (!isValidUUID(sessionId)) {
    return { success: false, error: "Invalid session ID." };
  }
  // Validate cap: null = dynamic, 1–5 = override ceiling.
  if (cap !== null && (!Number.isInteger(cap) || cap < 1 || cap > 5)) {
    return { success: false, error: "Cap must be null or an integer between 1 and 5." };
  }
  if (!isValidUUID(opId)) {
    return { success: false, error: "Invalid operation ID." };
  }

  // Auth, authorization and the cap write share ONE try/catch: client
  // construction and PostgREST transport can both throw, and CLAUDE.md forbids
  // throwing out of a server action — the caller would get a network-shaped
  // rejection instead of a result. Collapsing them into a single handler is safe
  // precisely because this whole span is emit-free (see the box below): no path
  // through it can leave anyone holding a lock.
  let actor: Awaited<ReturnType<typeof getActorContext>>;
  let autoIsOn: boolean;
  try {
    const supabase = await createServerSupabaseClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return { success: false, error: "Not authenticated." };

    // Independent lookups → run in parallel. The denial message is uniform:
    // isSessionOrganizer returns false for both "not yours" and "does not exist",
    // so a distinct message would turn this into a session-UUID existence oracle.
    const [isOrganizer, actorContext] = await Promise.all([
      isSessionOrganizer(user.id, sessionId),
      getActorContext(user.id),
    ]);
    if (!isOrganizer) return { success: false, error: "Organizer access required." };
    actor = actorContext;

    // Persist the override and read is_auto_matchmaking_on atomically in one
    // UPDATE...RETURNING statement. This eliminates the race window where a
    // co-organizer toggle between a separate read and write would produce a stale value.
    // The is_active + ended_at predicates refuse both a closed night and the
    // close-claim window (ended_at stamped while is_active is still true), so a
    // stale organizer board cannot clear drafts or schedule the engine.
    const { data: updatedSession, error: updateErr } = await createServiceClient()
      .from("sessions")
      .update({ max_auto_drafts_override: cap })
      .eq("id", sessionId)
      .eq("is_active", true)
      .is("ended_at", null)
      .select("is_auto_matchmaking_on")
      .maybeSingle();

    if (updateErr) {
      // Nothing was locked — emit nothing.
      return { success: false, error: `Failed to save cap: ${updateErr.message}` };
    }
    if (!updatedSession) {
      // The UPDATE matched no active row (closed between the gate and write).
      // Nothing was locked — emit nothing.
      return { success: false, error: "This session has ended." };
    }

    autoIsOn = updatedSession.is_auto_matchmaking_on ?? false;
  } catch (err) {
    console.error("[applyDraftCapOverride] pre-flight failed:", err);
    return { success: false, error: "Couldn't save the draft cap. Please try again." };
  }

  // ┌──────────────────────────────────────────────────────────────────────┐
  // │ NOTHING ABOVE THIS LINE EMITS. Every rejection path is emit-free, so  │
  // │ a failed or forged call can never leave anyone holding a lock.        │
  // └──────────────────────────────────────────────────────────────────────┘

  // Every emit is AWAITED, not void'd. Two reasons: (1) ordering — POST N+1 is
  // not issued until N has been ingested, so a 'done' cannot overtake its
  // 'clearing' and strand every co-organizer behind an overlay that has no
  // dismiss control; (2) Vercel freezes the instance once the response is sent,
  // so a trailing void'd fetch can be killed mid-flight. postBroadcast never
  // rejects; the .catch keeps that true even if that ever changes, so no emit
  // can break this action's return contract.
  const emit = (phase: DraftCapPhase) =>
    broadcastDraftCapPhase(sessionId, phase, cap, {
      opId,
      actorId: actor.id,
      actorName: actor.name,
      ttlMs: CAP_PHASE_LOCK_TTL_MS,
    }).catch((err) => {
      console.warn("[applyDraftCapOverride] broadcast failed (non-fatal):", phase, err);
    });

  if (!autoIsOn) {
    // Auto is OFF: the preference is stored, nothing was cleared, nothing
    // regenerated — so NO lock is taken. A lone terminal 'done' is emitted
    // purely so every co-organizer refetches and their cap chip converges. It
    // is inversion-proof precisely because no 'clearing' is ever emitted here.
    await emit("done");
    return { success: true, autoIsOn: false, clearedCount: 0 };
  }

  await emit("clearing");

  try {
    // Wrapped like the engine call below, and for the same reason: CLAUDE.md
    // forbids throwing out of a server action. Without this, a PostgREST/fetch
    // failure inside the clear would emit 'done' from the finally and then
    // REJECT — the caller gets a network-shaped error rather than a result.
    let clearResult: Awaited<ReturnType<typeof clearAllUnpublishedDrafts>>;
    try {
      clearResult = await clearAllUnpublishedDrafts(sessionId);
    } catch (err) {
      console.error("[applyDraftCapOverride] clearAllUnpublishedDrafts threw:", err);
      return { success: false, autoIsOn: true, error: "Failed to clear drafts." };
    }
    if (!clearResult.success) {
      return { success: false, autoIsOn: true, error: clearResult.message };
    }

    await emit("generating");

    try {
      await runEngineForSession(sessionId);
    } catch (err) {
      // Best-effort. The cap is persisted and the drafts are cleared — both
      // organizer-visible guarantees already hold — and the next queue mutation
      // re-runs the engine anyway. CLAUDE.md: never throw out of a server action.
      console.error("[applyDraftCapOverride] engine threw unexpectedly:", err);
    }

    return {
      success: true,
      autoIsOn: true,
      clearedCount: clearResult.clearedCount,
      message: `Draft cap applied. ${clearResult.clearedCount} draft(s) cleared.`,
    };
  } finally {
    // THE single unlock point for the locked region. Covers the clear-failure
    // early return, the engine path, and any unexpected throw. An async
    // function's promise does not settle until its finally completes, so this
    // POST is on the wire BEFORE the HTTP response and cannot be lost to
    // post-response instance suspension. Do NOT move this into after():
    // after() work that fails cannot report back, and 'done' must not be
    // best-effort — it is what releases every co-organizer's dashboard.
    await emit("done");
  }
}

// ── toggleAutoPublish ─────────────────────────────────────────

export type ToggleAutoPublishResult = {
  success: boolean;
  isOn: boolean;
  message: string;
  /** Drafts cleared on an ON flip (D3). 0 on OFF flips and when nothing pending. */
  clearedCount?: number;
};

/**
 * Flips the `auto_publish` mode for a session.
 *
 *   ON  (D3): persist auto_publish=true, then — when Auto-Matchmaking is ON —
 *             clear all unpublished drafts (return players to waiting) and re-run
 *             the engine, which now writes matches straight to On Deck. Fills
 *             immediately (D8).
 *   OFF (D4): persist auto_publish=false only. Live published on-deck matches are
 *             committed and left untouched; the engine generates drafts for the
 *             NEXT batch.
 *
 * Auto-publish is meaningless while Auto-Matchmaking is OFF (the engine never
 * runs), so the UI disables this toggle in that state (D11). Defensively, an ON
 * flip while Auto-Matchmaking is OFF persists the preference but skips the
 * clear-and-rerun — there is nothing to regenerate against.
 *
 * Takes an explicit target (not an atomic flip) so the result is deterministic
 * under concurrent organizer clicks — last write wins, mirroring applyDraftCapOverride.
 */
export async function toggleAutoPublish(
  sessionId: string,
  enabled: boolean
): Promise<ToggleAutoPublishResult> {
  if (!isValidUUID(sessionId)) {
    return { success: false, isOn: false, message: "Invalid session ID." };
  }

  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { success: false, isOn: false, message: "Not authenticated." };

  let isOrganizer: boolean;
  try {
    isOrganizer = await isSessionOrganizer(user.id, sessionId);
  } catch (err) {
    console.error("[toggleAutoPublish] organizer check failed:", err);
    return {
      success: false,
      isOn: false,
      message: "Couldn't toggle auto-publish. Please try again.",
    };
  }
  if (!isOrganizer) {
    return { success: false, isOn: false, message: "Organizer access required." };
  }

  let db: ReturnType<typeof createServiceClient>;
  try {
    db = createServiceClient();
  } catch (err) {
    console.error("[toggleAutoPublish] service client unavailable:", err);
    return {
      success: false,
      isOn: false,
      message: "Couldn't toggle auto-publish. Please try again.",
    };
  }

  // Persist the new mode and read is_auto_matchmaking_on atomically — closes the
  // read→write race where a co-organizer toggle lands between a separate read and write.
  // is_active + ended_at null refuse both a closed night and the close-claim
  // window atomically, so a stale board cannot clear drafts or schedule the engine.
  let updatedSession: { auto_publish: boolean; is_auto_matchmaking_on: boolean } | null;
  let updateErr: { message: string } | null;
  try {
    const updated = await db
      .from("sessions")
      .update({ auto_publish: enabled })
      .eq("id", sessionId)
      .eq("is_active", true)
      .is("ended_at", null)
      .select("auto_publish, is_auto_matchmaking_on")
      .maybeSingle();
    updatedSession = updated.data;
    updateErr = updated.error;
  } catch (err) {
    console.error("[toggleAutoPublish] update threw:", err);
    return {
      success: false,
      isOn: false,
      message: "Couldn't toggle auto-publish. Please try again.",
    };
  }

  if (updateErr) {
    return {
      success: false,
      isOn: false,
      message: `Failed to save auto-publish: ${updateErr.message}`,
    };
  }
  if (!updatedSession) {
    return { success: false, isOn: false, message: "This session has ended." };
  }

  const autoMmOn = updatedSession.is_auto_matchmaking_on ?? false;

  // Broadcast the new state to co-organizers regardless of the path taken.
  // Fire-and-forget: after() keeps the invocation alive for the emit without
  // delaying the response. The sender itself never rejects.
  after(() => broadcastAutoPublishToggled(sessionId, enabled));

  if (!enabled) {
    // OFF flip (D4): leave live on-deck matches alone, engine drafts going forward.
    return { success: true, isOn: false, message: "Auto-publish disabled." };
  }

  // ON flip (D3). Only meaningful while the engine can run.
  if (!autoMmOn) {
    return {
      success: true,
      isOn: true,
      message: "Auto-publish enabled — it takes effect once Auto-Matchmaking is on.",
      clearedCount: 0,
    };
  }

  // Clear unpublished drafts so the engine can regenerate them as published
  // on-deck matches against the cap, then run it immediately (D8).
  // Wrapped like applyDraftCapOverride's clear so a transport throw cannot make
  // the server action reject after the preference was persisted and broadcast.
  let clearResult: Awaited<ReturnType<typeof clearAllUnpublishedDrafts>>;
  try {
    clearResult = await clearAllUnpublishedDrafts(sessionId);
  } catch (err) {
    console.error("[toggleAutoPublish] clearAllUnpublishedDrafts threw:", err);
    return { success: false, isOn: true, message: "Failed to clear drafts." };
  }
  if (!clearResult.success) {
    return { success: false, isOn: true, message: clearResult.message };
  }

  await scheduleEngineForSession(sessionId);

  return {
    success: true,
    isOn: true,
    message: "Auto-publish enabled.",
    clearedCount: clearResult.clearedCount,
  };
}

// ── getSessionForOrganizer ────────────────────────────────────

export type GetSessionResult = {
  success: boolean;
  session?: import("@/types/database").Session;
  error?: string;
};

/**
 * Lightweight read-only fetch of a session row for the organizer dashboard
 * polling / reconnect layers (Layer 2 + Layer 3 of the auto-toggle sync fix).
 *
 * Why a server action and not a direct browser-client query?
 *   `sessions_select` allows organizers and club members to read the PUBLIC
 *   columns, but the column grants omit organizer_passcode and
 *   co_organizer_invite_token. The service-role client is required because
 *   this action returns the full row (including the secrets) and RLS/column
 *   grants would otherwise block those columns. The organizer gate below is
 *   what keeps the secrets scoped to organizers.
 *
 * Auth: organizer check (same as toggleAutoMatchmaking / updateSessionSettings).
 *   1. authenticated (RLS client getUser)
 *   2. isSessionOrganizer (created_by, session_organizers, or club owner/admin)
 * The session row includes organizer_passcode — restricting to organizers
 * ensures a plain authenticated player cannot read it by knowing the session UUID.
 */
export async function getSessionForOrganizer(sessionId: string): Promise<GetSessionResult> {
  if (!isValidUUID(sessionId)) return { success: false, error: "Invalid session ID." };

  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { success: false, error: "Not authenticated." };

  const service = createServiceClient();

  // isSessionOrganizer does the created_by fast-path + session_organizers
  // fallback in a single helper — no need for a separate existence fetch.
  const isOrganizer = await isSessionOrganizer(user.id, sessionId);
  if (!isOrganizer) return { success: false, error: "Not authorized. Organizer access required." };

  // ── Fetch full session row ────────────────────────────────────
  const { data, error } = await service.from("sessions").select("*").eq("id", sessionId).single();

  if (error || !data) {
    return { success: false, error: error?.message ?? "Session not found." };
  }

  return { success: true, session: data };
}

// ── getPlayerSessionStatus ────────────────────────────────────

export type PlayerSessionStatusResult =
  | {
      success: true;
      isActive: boolean;
      /**
       * Whether THIS caller has a `session_wrapped_stats` row for the session,
       * i.e. whether a redirect to Wrapped would render a real recap.
       *
       * Only meaningful when `isActive` is false — it is always false while the
       * session is still running, because the rows are written at close.
       */
      hasWrapped: boolean;
    }
  | { success: false; error: string };

/**
 * Reports whether a session is still running, for the player side.
 *
 * Why this exists: `session_closed` used to reach players over the broadcast
 * channel and nowhere else. Nothing the player dashboard polls carries the
 * fact — useSessionData reads `courts` and `queue_entries`, never the session
 * row — so a player whose channel never joined (or dropped across the exact
 * moment the organizer closed) sat on a frozen dashboard indefinitely.
 * useOrganizerBroadcast now calls this as a slow fallback. See
 * PENDING_WORK_2026-07-23.md §2.3.
 *
 * Why a server action rather than a client read: `sessions_select` is
 * `is_session_organizer(id) OR is_club_member(club_id)`. Every client that can
 * mount the caller has already passed the club layout's membership gate, so
 * that predicate holds for them AT MOUNT — but it is not a property of the
 * player, it is a property of a row that can change under them. If an admin
 * soft-removes a member (`club_members.is_active = false`) mid-session, the
 * predicate starts failing AND `session_access_level` goes NULL, so the private
 * broadcast channel refuses the join at the same instant. That player is
 * stranded on both paths, and only an RLS-bypassing read can answer them. The
 * action returns a single boolean, never the row (which carries
 * organizer_passcode).
 *
 * Not covered, deliberately: a de-authed client. The `getUser()` gate below and
 * the `TO authenticated` channel policy fail together, so this is a fallback
 * for a dead CHANNEL, not for a dead SESSION. Auth loss has its own recovery
 * path (APP_MANIFEST §3.26) and a `sessions` read is not the place to re-solve
 * it — reporting "closed" to someone whose token merely expired would eject
 * them from a live session.
 *
 * Disclosure: an authenticated caller who already knows a session UUID learns
 * only whether it is active. `lookup_active_session` already exposes almost the
 * same bit to anon for the QR-join path — with ONE genuine delta: it carries
 * `AND s.is_active = true`, so it collapses "closed session" and "no such
 * session" into the same empty answer, whereas this action distinguishes them
 * (`{ success: true, isActive: false }` vs. `{ success: false }`). That is one
 * bit, to an
 * authenticated caller, about a UUID they already hold — accepted, not nil.
 * Booked in PENDING_WORK_2026-07-23.md §4 alongside the other `"use server"`
 * oracles.
 */
export async function getPlayerSessionStatus(
  sessionId: string
): Promise<PlayerSessionStatusResult> {
  if (!isValidUUID(sessionId)) return { success: false, error: "Invalid session ID." };

  const userClient = await createServerSupabaseClient();
  const {
    data: { user },
  } = await userClient.auth.getUser();
  if (!user) return { success: false, error: "Not authenticated." };

  let service: ReturnType<typeof createServiceClient>;
  try {
    service = createServiceClient();
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : String(err) };
  }

  const { data, error } = await service
    .from("sessions")
    .select("is_active")
    .eq("id", sessionId)
    .maybeSingle();

  if (error) return { success: false, error: "Failed to read session status." };
  // No row: treat as unknown, not as closed. The caller navigates only on a
  // definite `isActive: false`, so an ambiguous answer holds the dashboard
  // rather than yanking a player out of a session that is still live.
  if (!data) return { success: false, error: "Session not found." };

  // Still running: nothing has been computed yet, so skip the second read.
  if (data.is_active) return { success: true, isActive: true, hasWrapped: false };

  // Closed: does a recap actually exist for this caller? Scoped to
  // `user.id` — never a caller-supplied player id — so this cannot be used to
  // probe whether some other player attended.
  const { data: wrapped, error: wrappedError } = await service
    .from("session_wrapped_stats")
    .select("id")
    .eq("session_id", sessionId)
    .eq("player_id", user.id)
    .maybeSingle();

  // A failed lookup must not strand the player on a dead board. Fall back to
  // "no recap", which routes them to the club lobby — a page that always
  // renders — instead of a Wrapped page that may be all zeros.
  return { success: true, isActive: false, hasWrapped: !wrappedError && Boolean(wrapped) };
}

export type CloseSessionResult = {
  success: boolean;
  message: string;
  /** true when compute_session_wrapped succeeded and Wrapped pages are ready. */
  wrappedReady?: boolean;
  /**
   * true when the Realtime API accepted the `session_closed` broadcast.
   *
   * false does NOT mean the close failed — the session row is committed either
   * way. It means the fast path to every connected phone did not go out, so
   * players will be moved by the slower fallbacks (their `sessions` row
   * subscription, or the status poll) instead of instantly. The organizer's UI
   * uses this to say so, and to offer `renotifySessionClosed`.
   */
  delivered?: boolean;
  /**
   * true when the close was refused because the session was ALREADY closed.
   *
   * The organizer's UI treats this as a success — a double-submit, or a
   * co-organizer who closed it first, is not an error the organizer can act on,
   * and showing "Session is already closed." in red next to a board that is
   * genuinely finished is the wrong story. An explicit flag rather than
   * matching on `message`, so re-wording the copy cannot silently turn this
   * back into a red toast.
   */
  alreadyClosed?: boolean;
  /**
   * true when another closer has claimed (`ended_at` set) but `is_active` is
   * still true — Wrapped is in flight. The UI must NOT treat this as a
   * finished night: navigating away would leave the board while the session
   * is still live. Stay; the watcher will move this tab when the flip lands.
   */
  closeInFlight?: boolean;
};

/**
 * Hard ceiling on the WHOLE Wrapped pre-compute phase — not on each call.
 *
 * 08/15/2026 prod: PostgREST never returned from these RPCs (Warp "Thread
 * killed by timeout manager" on a ~60 s cadence). The same two calls
 * completed in well under a second as postgres. closeSession awaited them
 * *before* flipping `is_active`, so the platform killed the action and the
 * session stayed open. Losing this race abandons the wait, not the query —
 * the RPC may still finish and write rows after we close. That is the
 * desired outcome: a hung Wrapped pre-compute must never strand an open
 * session.
 *
 * The budget is a PHASE budget because the phase makes up to three calls
 * (ledger, compute, compute retry) plus a backoff. A per-call ceiling
 * multiplies: three hung calls at 3 s each plus the 600 ms backoff is 9.6 s,
 * which overruns the ~10 s serverless budget the ceiling exists to protect
 * — the phase would blow the deadline while every individual call looks
 * obedient. One shared deadline is the invariant that actually holds:
 * whatever happens inside, `is_active` flips within this many ms.
 *
 * 5 s is ~3× the historical PostgREST max for the ledger + compute pair
 * (~827 ms each) and leaves room for the flip + broadcast. Note the broadcast
 * helper's own worst case is ~6.3 s (two 3 s attempts + 300 ms backoff), so a
 * first-attempt timeout can still push the close past a tight platform limit
 * before teardown runs.
 */
const CLOSE_WRAPPED_PHASE_MS = 5_000;

/**
 * How long a close-claim (`ended_at` stamped, `is_active` still true) is
 * treated as an in-flight close rather than a crashed one. Must sit well
 * above the Wrapped phase budget so a healthy closer is never stolen from
 * mid-compute; short enough that a serverless kill after the claim cannot
 * leave the night un-closeable.
 */
const CLOSE_CLAIM_STALE_MS = 30_000;

type CloseClaimResult =
  | { ok: true; claimedAt: string }
  | { ok: false; alreadyClosed?: boolean; closeInFlight?: boolean; message: string };

/**
 * Exclusive claim on closing this session, WITHOUT flipping `is_active`.
 *
 * The client watcher redirects on `is_active === false` (postgres_changes
 * and the status poll). Wrapped rows must exist before that flip, or
 * viewers get sent to the lobby instead of their recap. So the claim
 * stamps `ended_at` while leaving the session "live"; the loser of the
 * CAS never runs `compute_session_wrapped` — that is the whole point.
 * Two concurrent closes used to both pass an `is_active` read, both
 * compute awards, then the slower one re-ran Wrapped after the winner
 * had already cancelled pending matches and drained the queue.
 *
 * A crashed closer (claim landed, process died before the flip) leaves
 * `ended_at` set and `is_active` true. After CLOSE_CLAIM_STALE_MS a
 * later organizer can steal the claim with a CAS on the old `ended_at`.
 */
async function claimSessionClose(
  supabase: ReturnType<typeof createServiceClient>,
  sessionId: string
): Promise<CloseClaimResult> {
  const claimedAt = new Date().toISOString();
  const { data: claimed, error: claimErr } = await supabase
    .from("sessions")
    .update({ ended_at: claimedAt })
    .eq("id", sessionId)
    .eq("is_active", true)
    .is("ended_at", null)
    .select("id");

  if (claimErr) {
    return { ok: false, message: `Failed to close session: ${claimErr.message}` };
  }
  if (claimed && claimed.length > 0) return { ok: true, claimedAt };

  const { data: row, error: readErr } = await supabase
    .from("sessions")
    .select("id, is_active, ended_at")
    .eq("id", sessionId)
    .maybeSingle();

  if (readErr) {
    return { ok: false, message: `Failed to close session: ${readErr.message}` };
  }
  // Organizer gate already passed; a missing row here is a concurrent delete,
  // not "you don't organize this". Same message as the pre-claim miss.
  if (!row) return { ok: false, message: "Session not found." };
  if (!row.is_active) {
    return { ok: false, alreadyClosed: true, message: "Session is already closed." };
  }
  // Claim UPDATE returned 0 rows but the re-read is still claimable.
  // Do not label that alreadyClosed — the night is live (OD-22l).
  if (!row.ended_at) {
    return { ok: false, message: "Could not close the session. Please try again." };
  }

  const claimedMs = Date.parse(row.ended_at);
  const age = Number.isFinite(claimedMs) ? Date.now() - claimedMs : Number.POSITIVE_INFINITY;
  if (age < CLOSE_CLAIM_STALE_MS) {
    return {
      ok: false,
      closeInFlight: true,
      message: "Another organizer is closing this session.",
    };
  }

  const stealClaimedAt = new Date().toISOString();
  const { data: stolen, error: stealErr } = await supabase
    .from("sessions")
    .update({ ended_at: stealClaimedAt })
    .eq("id", sessionId)
    .eq("is_active", true)
    .eq("ended_at", row.ended_at)
    .select("id");

  if (stealErr) {
    return { ok: false, message: `Failed to close session: ${stealErr.message}` };
  }
  if (stolen && stolen.length > 0) return { ok: true, claimedAt: stealClaimedAt };

  // Steal lost the CAS. Re-read: the night may already be flipped, or
  // another recoverer now holds the claim. Do not treat "0 steal rows"
  // as alreadyClosed — that is the OD-22l failure mode (leave a live board).
  const { data: afterSteal, error: afterErr } = await supabase
    .from("sessions")
    .select("id, is_active, ended_at")
    .eq("id", sessionId)
    .maybeSingle();
  if (afterErr) {
    return { ok: false, message: `Failed to close session: ${afterErr.message}` };
  }
  if (!afterSteal || !afterSteal.is_active) {
    return { ok: false, alreadyClosed: true, message: "Session is already closed." };
  }
  return {
    ok: false,
    closeInFlight: true,
    message: "Another organizer is closing this session.",
  };
}

type CloseRpcOutcome = "ok" | "timeout" | "failed";

/** Absolute deadline for the Wrapped phase, shared by every call in it. */
function startPhaseBudget(totalMs: number) {
  const endsAt = Date.now() + totalMs;
  return { remaining: () => Math.max(0, endsAt - Date.now()) };
}

async function runCloseRpc(
  label: string,
  budgetMs: number,
  run: () => PromiseLike<{ error: { message: string; code?: string } | null }>
): Promise<{ outcome: CloseRpcOutcome; code?: string }> {
  // Attach a rejection handler BEFORE racing. After a timeout we abandon the
  // wait, not the fetch — PostgREST will still reject later (Warp thread-kill)
  // and that must not surface as an unhandledRejection. A separate .catch
  // (not folded into withTimeout) keeps throw distinct from timeout so the
  // compute retry still sees a real failure.
  const pending = Promise.resolve(run());
  void pending.catch(() => {});
  if (budgetMs <= 0) {
    // The phase is spent. Still FIRE the call — an abandoned RPC is exactly
    // what a timeout produces here, and postgres landing the rows late is
    // strictly better than never landing them — but do not wait for it.
    console.warn(`[closeSession] ${label} fired unawaited — Wrapped phase budget spent`);
    return { outcome: "timeout" };
  }
  try {
    const result = await withTimeout(pending, budgetMs);
    if (result === null) {
      console.warn(`[closeSession] ${label} exceeded ${budgetMs}ms — continuing with close`);
      return { outcome: "timeout" };
    }
    if (result.error) {
      console.warn(`[closeSession] ${label} failed:`, result.error.message);
      return { outcome: "failed", code: result.error.code };
    }
    return { outcome: "ok" };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`[closeSession] ${label} threw:`, msg);
    return { outcome: "failed" };
  }
}

export async function closeSession(sessionId: string): Promise<CloseSessionResult> {
  if (!isValidUUID(sessionId)) return { success: false, message: "Invalid session ID." };

  // ── Auth gate ────────────────────────────────────────────────
  // closeSession is a destructive operation — all callers must be an
  // organizer of the session. Without this check any authenticated user
  // who learns a session UUID can close it (service client bypasses RLS).
  const userClient = await createServerSupabaseClient();
  const {
    data: { user },
  } = await userClient.auth.getUser();
  if (!user) return { success: false, message: "Not authenticated." };

  // Construct the service client BEFORE the organizer gate, even though the
  // gate must precede every *lookup*. Building it reveals nothing about
  // sessionId, and isSessionOrganizer calls createServiceClient() itself,
  // unguarded (_shared.ts). With SUPABASE_SERVICE_ROLE_KEY missing, gating
  // first would throw out of this action instead of returning the documented
  // { success: false, message } shape — and would leave this try/catch, which
  // exists for exactly that case, unreachable.
  let supabase: ReturnType<typeof createServiceClient>;
  try {
    supabase = createServiceClient();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { success: false, message: msg };
  }

  // ── Organizer check — BEFORE any lookup keyed on sessionId ───
  // Order matters, not just presence. This gate used to sit below the
  // fetch, which handed any authenticated caller holding a session UUID a
  // three-way oracle: "Session not found." (does not exist) vs "Session is
  // already closed." (exists, closed) vs "Not authorized." (exists, active,
  // someone else's). isSessionOrganizer returns false for both "not yours"
  // and "does not exist", so gating first collapses all three into one
  // answer. Same rule as `applyDraftCapOverride` (above its Promise.all), and
  // renotifySessionClosed's gate-before-LOOKUP order — that axis only.
  const isOrganizer = await isSessionOrganizer(user.id, sessionId);
  if (!isOrganizer) {
    return { success: false, message: "Not authorized. Organizer access required." };
  }

  // Exclusive claim BEFORE Wrapped. Stamps `ended_at` while leaving
  // `is_active` true so client watchers (which redirect on the is_active
  // flip) do not fire until awards exist. The loser never runs
  // compute_session_wrapped: alreadyClosed if the night is done, closeInFlight
  // if another closer is still in Wrapped.
  const claim = await claimSessionClose(supabase, sessionId);
  if (!claim.ok) {
    return {
      success: false,
      message: claim.message,
      alreadyClosed: claim.alreadyClosed,
      closeInFlight: claim.closeInFlight,
    };
  }

  // Resolve the closer's display name while Wrapped runs — the flip/broadcast
  // path needs it, but the profile read is independent of the claim. The catch
  // is attached immediately so an early return on the flip cannot leave an
  // unhandled rejection, and a failed lookup only drops the optional name.
  const closerPromise = getActorContext(user.id).catch((err) => {
    console.warn("[closeSession] closer profile lookup failed (non-fatal):", err);
    return { id: user.id, name: null as string | null };
  });

  // ── 0. Pre-compute Wrapped stats ────────────────────────────
  // Runs before broadcast so rows exist when players' browsers
  // receive the session_closed event. Bounded: a hung RPC used to
  // block the is_active flip entirely (08/15 Saturday session sat
  // open for two days). Failure or timeout is non-fatal — we close
  // anyway and wrappedReady=false sends viewers to the lobby.
  //
  // Step 0a: refresh_cross_session_stats populates the all-time
  // rivalry and partnership ledgers from this session's completed
  // matches. Must run before compute_session_wrapped so the award
  // RPC can read up-to-date cross-session data.
  const budget = startPhaseBudget(CLOSE_WRAPPED_PHASE_MS);
  const ledger = await runCloseRpc("refresh_cross_session_stats", budget.remaining(), () =>
    supabase.rpc("refresh_cross_session_stats", { p_session_id: sessionId })
  );

  // Step 0b: compute per-player stats and awards.
  //
  // supabase.rpc() usually resolves with { data, error }, but a
  // PostgREST thread-kill or fetch abort THROWS. runCloseRpc covers
  // both. Retry once on a fast error, never on timeout / 57014 /
  // 55P03 — those mean the budget is gone and retrying queues behind
  // the same holder (and stacks another hung PostgREST thread).
  let wrappedReady = false;
  {
    const first = await runCloseRpc("compute_session_wrapped", budget.remaining(), () =>
      supabase.rpc("compute_session_wrapped", { p_session_id: sessionId })
    );
    if (first.outcome === "ok") {
      wrappedReady = true;
    } else if (first.outcome === "failed" && first.code !== "57014" && first.code !== "55P03") {
      // The backoff spends phase budget too, so it never outlives the deadline.
      await new Promise((r) => setTimeout(r, Math.min(600, budget.remaining())));
      const retry = await runCloseRpc("compute_session_wrapped retry", budget.remaining(), () =>
        supabase.rpc("compute_session_wrapped", { p_session_id: sessionId })
      );
      wrappedReady = retry.outcome === "ok";
    }

    // 0a and 0b do NOT serialize against each other: refresh takes
    // pg_advisory_xact_lock('cross_session_stats:'||club) and compute takes
    // 'wrapped_awards:'||club. The await above was the only ordering. So if
    // the ledger refresh timed out or failed, compute has just snapshotted
    // rivalry/partnership awards from the PRE-refresh ledger — awards that
    // omit the session being closed — into session_wrapped_stats, and no
    // recompute path exists outside fixPlayerRecord. The rows are still
    // written (a missing row replays the intro forever, which is worse), but
    // this close does not claim they are ready, so useSessionClosedWatcher
    // routes players to the club lobby instead of presenting a Wrapped whose
    // cross-session awards are silently one session behind.
    if (wrappedReady && ledger.outcome !== "ok") {
      console.warn(
        `[closeSession] refresh_cross_session_stats ${ledger.outcome} — ` +
          `cross-session awards for ${sessionId} may omit this session; not signalling wrappedReady`
      );
      wrappedReady = false;
    }
  }

  // ── 1. Mark session as inactive ────────────────────────────
  // ORDERING (changed 2026-08-11): the flip and the broadcast now come BEFORE
  // the cleanups, not after. The cleanups below cancel every live match, mark
  // every queue entry "left" and close every court — on a full night that is
  // ~30 postgres_changes events fanned out to ~40 phones. Running them first
  // meant players watched their queue position and their in-progress match
  // evaporate while the session still read ACTIVE and nothing had told them
  // why. That is the "I got kicked out of the queue" report. Announcing the
  // close first makes the teardown legible: every client has already latched
  // onto "session over" before the first row disappears.
  //
  // Wrapped is still computed above, so the invariant the old order existed to
  // protect — rows exist before anyone is sent to /wrapped — is unchanged.
  //
  // The failure mode also improves. Before: cleanups applied but the session
  // left active if the flip failed (a half-torn-down session nobody was told
  // about). Now: session closed but rows possibly stale — invisible, because a
  // closed session's board is unreachable, and joinQueueAction refuses to add
  // anything back.
  // Compare-and-swap: only the claim holder should still see is_active=true.
  // 0 rows means another closer already flipped — do not broadcast or
  // teardown again (those are the winner's job).
  // Release this closer's ended_at claim so a retry is not mislabeled
  // closeInFlight for the next 30 s. The ended_at predicate makes this safe
  // if a stale-claim recoverer has since taken over; is_active=true avoids
  // clearing a claim on a night that already flipped.
  const releaseCloseClaim = async () => {
    try {
      const { error: releaseError } = await supabase
        .from("sessions")
        .update({ ended_at: null })
        .eq("id", sessionId)
        .eq("is_active", true)
        .eq("ended_at", claim.claimedAt);
      if (releaseError) {
        console.error(
          "[closeSession] failed to release the close claim after a flip error:",
          releaseError.message
        );
      }
    } catch (err) {
      console.error("[closeSession] claim release threw after a flip error:", err);
    }
  };

  let flipped: { id: string }[] | null = null;
  let updateError: { message: string } | null = null;
  try {
    const flipResult = await supabase
      .from("sessions")
      .update({
        is_active: false,
        ended_at: new Date().toISOString(),
      })
      .eq("id", sessionId)
      .eq("is_active", true)
      .select("id");
    flipped = flipResult.data;
    updateError = flipResult.error;
  } catch (err) {
    updateError = { message: err instanceof Error ? err.message : String(err) };
  }

  if (updateError) {
    await releaseCloseClaim();
    return { success: false, message: `Failed to close session: ${updateError.message}` };
  }
  if (!flipped || flipped.length === 0) {
    return { success: false, message: "Session is already closed.", alreadyClosed: true };
  }

  // ── 2. Broadcast session_closed + start independent cleanups ─
  // The broadcast is retried once inside the helper and `delivered` is
  // reported back so the organizer's UI can say whether any phone heard it.
  // It stays awaited (not after()) so that result remains truthful. Teardown
  // now runs concurrently: the committed sessions.is_active=false row UPDATE
  // is the guaranteed "session over" signal (useSessionClosedWatcher path 2);
  // the broadcast is the fast path and may land after row events when slow.
  //
  // Cleanups are independent (different tables): cancel lingering matches,
  // mark queue entries "left" (preserving history), and close courts. Direct
  // filtered UPDATEs avoid the SELECT-to-UPDATE gap. 3 serial round trips → 1.
  const runTeardown = async (
    label: string,
    update: PromiseLike<{ error: { message: string } | null; count?: number | null }>
  ): Promise<number | null> => {
    try {
      const result = await update;
      if (result.error) {
        console.error(`[closeSession] teardown ${label} failed:`, result.error.message);
      }
      return result.count ?? null;
    } catch (err) {
      console.error(`[closeSession] teardown ${label} threw:`, err);
      return null;
    }
  };

  const [delivered, [cancelledCount]] = await Promise.all([
    closerPromise.then((closer) => broadcastSessionClosed(sessionId, wrappedReady, closer)),
    Promise.all([
      runTeardown(
        "cancel matches",
        supabase
          .from("matches")
          .update({ status: "cancelled" as const }, { count: "exact" })
          .eq("session_id", sessionId)
          .in("status", ["pending", "in_progress"])
      ),
      runTeardown(
        "mark queue left",
        supabase
          .from("queue_entries")
          .update({ status: "left" as const })
          .eq("session_id", sessionId)
          .in("status", ["waiting", "drafted", "on_deck", "playing"])
      ),
      runTeardown(
        "close courts",
        supabase
          .from("courts")
          .update({ status: "closed" as const })
          .eq("session_id", sessionId)
      ),
    ]),
  ]);

  return {
    success: true,
    message: `Session closed. ${cancelledCount ?? 0} match(es) cancelled, all players removed from queue.`,
    wrappedReady,
    delivered,
  };
}

/**
 * Re-emit `session_closed` for an ALREADY-CLOSED session.
 *
 * The escape hatch for the one failure the close flow cannot self-heal: the
 * broadcast POST failed (both attempts), so the session is closed in the
 * database but nobody's phone was told. Without this the organizer's only
 * remedy is to wait out each player's 20 s status poll — or to walk the gym.
 *
 * Deliberately a SEPARATE action rather than loosening closeSession's
 * `is_active` guard. That guard is what makes closeSession non-repeatable, and
 * re-running it on a closed session would re-run compute_session_wrapped over
 * a *changed* club-wide ledger — which is not idempotent and can silently
 * revoke awards it previously granted (see the cross-session-stats notes in
 * APP_MANIFEST). This action only re-sends a message.
 */
export async function renotifySessionClosed(
  sessionId: string
): Promise<{ success: boolean; message: string }> {
  if (!isValidUUID(sessionId)) return { success: false, message: "Invalid session ID." };

  const userClient = await createServerSupabaseClient();
  const {
    data: { user },
  } = await userClient.auth.getUser();
  if (!user) return { success: false, message: "Not authenticated." };

  // Construct the service client BEFORE the organizer gate, matching
  // closeSession: isSessionOrganizer builds its own service client unguarded,
  // so building ours first keeps this try/catch reachable when the key is
  // missing instead of letting the gate throw out of the action.
  let supabase: ReturnType<typeof createServiceClient>;
  try {
    supabase = createServiceClient();
  } catch (err) {
    return { success: false, message: err instanceof Error ? err.message : String(err) };
  }

  const isOrganizer = await isSessionOrganizer(user.id, sessionId);
  if (!isOrganizer) {
    return { success: false, message: "Not authorized. Organizer access required." };
  }

  const { data: session, error: sessionError } = await supabase
    .from("sessions")
    .select("is_active")
    .eq("id", sessionId)
    .maybeSingle();

  if (sessionError || !session) return { success: false, message: "Session not found." };
  // Only ever announces a fact that is already true.
  if (session.is_active) {
    return { success: false, message: "Session is still open — nothing to re-announce." };
  }

  const { count } = await supabase
    .from("session_wrapped_stats")
    .select("id", { count: "exact", head: true })
    .eq("session_id", sessionId);

  const delivered = await broadcastSessionClosed(sessionId, (count ?? 0) > 0);
  return delivered
    ? { success: true, message: "Players notified." }
    : { success: false, message: "Realtime is unreachable — players will catch up on their own." };
}
