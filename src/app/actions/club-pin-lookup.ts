"use server";

// ============================================================
// Club PIN lookup — club owner/admin recovery for a member who is not in
// tonight's queue.
// ============================================================
// This is a SECOND, club-scoped authority. It does not widen
// isPlayerInSessionScope (the queue-scoped PIN path stays as-is).
//
// Order, before any profiles.pin read/write:
//   1. UUID validity
//   2. authenticated caller
//   3. caller is an active owner/admin of the SUPPLIED club
//   4. target is active in the club AND deactivation_kind IS NULL
//   5. hierarchy (self, owner, admin -> plain member)
//   6. Google identity check (fail closed; never reveal a PIN that
//      reconnectPlayer refuses to accept)
//   7. locked limiter + audit RPC (club arm + cross-club actor arm)
//   8. a SECURITY DEFINER RPC whose single statement re-asserts 3-5 and
//      reads / writes the PIN
//
// Every await is inside the action's try/catch: a server action must never
// throw. Uniform authz denial is "Not allowed."
// ============================================================

import { createServiceClient } from "@/utils/supabase/service";
import { getAuthenticatedUser } from "@/app/actions/_shared";
import { getClubRole } from "@/lib/clubs";
import { canManageClubTarget } from "@/lib/club-permissions";
import { isMissingTableError, isRpcNotFound } from "@/lib/rpc-utils";
import { isValidUUID } from "@/lib/validate";
import { generatePin } from "@/lib/pin";
import type { ClubRole, ClubPinLookupKind, SkillLevel } from "@/types/database";
import type {
  ClubPinLookupListResult,
  ClubPinLookupMember,
  ClubPinLookupResult,
} from "@/lib/club-pin-lookup-types";

const DENIED = "Not allowed.";
const UNAVAILABLE = "PIN lookup is not available yet.";
const ACCOUNT_UNVERIFIED = "Could not verify this account. Try again.";
const GOOGLE_MESSAGE = "This player uses Google sign-in. Tell them to tap Continue with Google.";
const NO_PIN_MESSAGE = "This player has no PIN.";
const TOO_MANY_MESSAGE = "Too many PIN lookups. Please wait a few minutes and try again.";
const RESET_FAILED_MESSAGE = "Could not generate a new PIN. Please try again.";

type ServiceClient = ReturnType<typeof createServiceClient>;

type LookupContext = {
  svc: ServiceClient;
  callerId: string;
  actorRole: "owner" | "admin";
};

function denied(): ClubPinLookupResult {
  return { success: false, message: DENIED };
}

function logFailure(tag: string, err: unknown): void {
  console.error(`[club-pin-lookup] ${tag} failed:`, err);
}

/** Re-throw a PostgREST error with its SQL code preserved for classification. */
function dbFailure(message: string, code?: string): Error {
  const err = new Error(message) as Error & { code?: string };
  if (code) err.code = code;
  return err;
}

function isUnavailableError(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  return isMissingTableError(err as { code?: string; message?: string });
}

/**
 * Steps 1-3. Returns null for every authz miss; DB helpers throw and the
 * exported action catches them into the uniform denial.
 */
async function authorizeCaller(clubId: string): Promise<LookupContext | null> {
  const user = await getAuthenticatedUser();
  if (!user) return null;

  const role = await getClubRole(user.id, clubId);
  if (role !== "owner" && role !== "admin") return null;

  return { svc: createServiceClient(), callerId: user.id, actorRole: role };
}

/**
 * Step 4. The target row must be active AND not an admin-restored self-leaver.
 * Returns the target role, or null when the target is not PIN-eligible.
 */
async function loadEligibleTargetRole(
  svc: ServiceClient,
  clubId: string,
  playerId: string
): Promise<ClubRole | null> {
  const { data, error } = await svc
    .from("club_members")
    .select("role")
    .eq("club_id", clubId)
    .eq("player_id", playerId)
    .eq("is_active", true)
    .is("deactivation_kind", null)
    .maybeSingle();
  if (error) throw dbFailure(`club_members target: ${error.message}`, error.code);
  return (data?.role as ClubRole | undefined) ?? null;
}

type GoogleState = "not_google" | "google" | "unverified";

/** Step 6. Missing identity data is NOT "non-Google" here: fail closed. */
async function googleState(svc: ServiceClient, playerId: string): Promise<GoogleState> {
  try {
    const { data, error } = await svc.auth.admin.getUserById(playerId);
    if (error || !data?.user) return "unverified";
    const isGoogle =
      data.user.identities?.some((identity) => identity.provider === "google") ?? false;
    return isGoogle ? "google" : "not_google";
  } catch {
    return "unverified";
  }
}

type LimiterOutcome = "ok" | "limit" | "unavailable" | "denied";

/** Step 7. One locked RPC counts both arms and inserts only when admitted. */
async function recordLookup(
  ctx: LookupContext,
  clubId: string,
  playerId: string,
  kind: ClubPinLookupKind
): Promise<LimiterOutcome> {
  const { data, error } = await ctx.svc.rpc("club_pin_lookup_record_and_check", {
    p_club_id: clubId,
    p_actor_user_id: ctx.callerId,
    p_target_player_id: playerId,
    p_kind: kind,
  });

  if (error) {
    if (isRpcNotFound(error) || isMissingTableError(error)) return "unavailable";
    console.error("[club-pin-lookup] limiter failed:", error.message);
    return "denied";
  }

  const row = Array.isArray(data) ? data[0] : undefined;
  if (!row || row.admitted !== true) return "limit";
  return "ok";
}

function limiterResult(outcome: Exclude<LimiterOutcome, "ok">): ClubPinLookupResult {
  if (outcome === "unavailable") return { success: false, message: UNAVAILABLE };
  if (outcome === "limit") return { success: false, message: TOO_MANY_MESSAGE };
  return denied();
}

function googleOutcomeResult(): ClubPinLookupResult {
  return { success: true, message: GOOGLE_MESSAGE, googleSignIn: true };
}

/**
 * The shared gate for reveal/reset: steps 1-5, then the Google check.
 * Returns either the authorized context or the exact failure result to return.
 */
async function admitMember(
  clubId: string,
  playerId: string
): Promise<{ ok: true; ctx: LookupContext } | { ok: false; result: ClubPinLookupResult }> {
  const ctx = await authorizeCaller(clubId);
  if (!ctx) return { ok: false, result: denied() };

  const targetRole = await loadEligibleTargetRole(ctx.svc, clubId, playerId);
  if (!targetRole) return { ok: false, result: denied() };

  if (ctx.callerId !== playerId && !canManageClubTarget(ctx.actorRole, targetRole)) {
    return { ok: false, result: denied() };
  }

  const google = await googleState(ctx.svc, playerId);
  if (google === "unverified") {
    return { ok: false, result: { success: false, message: ACCOUNT_UNVERIFIED } };
  }
  if (google === "google") {
    const outcome = await recordLookup(ctx, clubId, playerId, "google");
    if (outcome === "ok") return { ok: false, result: googleOutcomeResult() };
    return { ok: false, result: limiterResult(outcome) };
  }

  return { ok: true, ctx };
}

// ── List (permission to show the sheet is separate from the roster data) ──

export async function listClubMembersForPinLookup(
  clubId: string
): Promise<ClubPinLookupListResult> {
  try {
    if (!isValidUUID(clubId)) {
      return { success: false, message: DENIED, members: [] };
    }

    const ctx = await authorizeCaller(clubId);
    if (!ctx) return { success: false, message: DENIED, members: [] };

    const PAGE = 1000;
    const rows: { player_id: string; role: ClubRole }[] = [];
    let offset = 0;

    for (;;) {
      const { data, error } = await ctx.svc
        .from("club_members")
        .select("player_id, role")
        .eq("club_id", clubId)
        .eq("is_active", true)
        .is("deactivation_kind", null)
        .order("id", { ascending: true })
        .range(offset, offset + PAGE - 1);
      if (error) {
        throw dbFailure(`listClubMembersForPinLookup members: ${error.message}`, error.code);
      }

      const page = data ?? [];
      for (const row of page) {
        rows.push({ player_id: row.player_id, role: row.role as ClubRole });
      }
      offset += page.length;
      if (page.length < PAGE) break;
    }

    type ProfileFields = {
      display_name: string;
      skill_level: SkillLevel;
      needs_rename: boolean;
    };
    const profileById = new Map<string, ProfileFields>();
    const ids = Array.from(new Set(rows.map((row) => row.player_id)));

    for (let i = 0; i < ids.length; i += 100) {
      const chunk = ids.slice(i, i + 100);
      const { data, error } = await ctx.svc
        .from("profiles")
        .select("id, display_name, skill_level, needs_rename")
        .in("id", chunk);
      if (error) {
        throw dbFailure(`listClubMembersForPinLookup profiles: ${error.message}`, error.code);
      }
      for (const profile of data ?? []) {
        profileById.set(profile.id, {
          display_name: profile.display_name,
          skill_level: profile.skill_level,
          needs_rename: profile.needs_rename,
        });
      }
    }

    const members: ClubPinLookupMember[] = rows
      .map((row) => {
        const profile = profileById.get(row.player_id);
        return {
          player_id: row.player_id,
          display_name: profile?.display_name ?? "Unknown player",
          role: row.role,
          skill_level: profile?.skill_level ?? "beginner",
          needs_rename: profile?.needs_rename ?? false,
          manageable:
            ctx.callerId === row.player_id || canManageClubTarget(ctx.actorRole, row.role),
        };
      })
      .sort((a, b) => a.display_name.localeCompare(b.display_name));

    return { success: true, message: "OK", members };
  } catch (err) {
    if (isUnavailableError(err)) {
      return { success: false, message: UNAVAILABLE, members: [] };
    }
    logFailure("listClubMembersForPinLookup", err);
    return { success: false, message: DENIED, members: [] };
  }
}

// ── Reveal ───────────────────────────────────────────────────

export async function getClubMemberPin(
  clubId: string,
  playerId: string
): Promise<ClubPinLookupResult> {
  try {
    if (!isValidUUID(clubId) || !isValidUUID(playerId)) return denied();

    const admitted = await admitMember(clubId, playerId);
    if (!admitted.ok) return admitted.result;
    const { ctx } = admitted;

    const outcome = await recordLookup(ctx, clubId, playerId, "reveal");
    if (outcome !== "ok") return limiterResult(outcome);

    const { data, error } = await ctx.svc.rpc("club_pin_lookup_read", {
      p_club_id: clubId,
      p_actor_user_id: ctx.callerId,
      p_player_id: playerId,
    });
    if (error) {
      if (isRpcNotFound(error) || isMissingTableError(error)) {
        return { success: false, message: UNAVAILABLE };
      }
      console.error("[club-pin-lookup] read failed:", error.message);
      return denied();
    }

    const row = Array.isArray(data) ? data[0] : undefined;
    if (!row?.allowed) return denied();
    if (row.pin == null) {
      return { success: true, message: NO_PIN_MESSAGE, pin: undefined };
    }
    return { success: true, message: "OK", pin: row.pin };
  } catch (err) {
    if (isUnavailableError(err)) {
      return { success: false, message: UNAVAILABLE };
    }
    logFailure("getClubMemberPin", err);
    return denied();
  }
}

// ── Reset ────────────────────────────────────────────────────

export async function resetClubMemberPin(
  clubId: string,
  playerId: string
): Promise<ClubPinLookupResult> {
  try {
    if (!isValidUUID(clubId) || !isValidUUID(playerId)) return denied();

    const admitted = await admitMember(clubId, playerId);
    if (!admitted.ok) return admitted.result;
    const { ctx } = admitted;

    const outcome = await recordLookup(ctx, clubId, playerId, "reset");
    if (outcome !== "ok") return limiterResult(outcome);

    // generatePin() can return the current value; a same-PIN "reset" is a
    // fake change. The RPC's `pin IS DISTINCT FROM p_new_pin` arm reports
    // allowed=true + pin=null for that case, so retry (bounded).
    const MAX_ATTEMPTS = 8;
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      const newPin = generatePin();
      const { data, error } = await ctx.svc.rpc("club_pin_lookup_reset", {
        p_club_id: clubId,
        p_actor_user_id: ctx.callerId,
        p_player_id: playerId,
        p_new_pin: newPin,
      });
      if (error) {
        if (isRpcNotFound(error) || isMissingTableError(error)) {
          return { success: false, message: UNAVAILABLE };
        }
        console.error("[club-pin-lookup] reset failed:", error.message);
        return denied();
      }

      const row = Array.isArray(data) ? data[0] : undefined;
      if (!row?.allowed) return denied();
      if (row.pin != null) {
        return { success: true, message: "PIN reset", pin: row.pin };
      }
      // allowed=true, pin=null: the generated value equalled the current PIN.
    }

    return { success: false, message: RESET_FAILED_MESSAGE };
  } catch (err) {
    if (isUnavailableError(err)) {
      return { success: false, message: UNAVAILABLE };
    }
    logFailure("resetClubMemberPin", err);
    return denied();
  }
}
