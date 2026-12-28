"use server";

// ============================================================
// Profile Server Actions
// ============================================================
// Skill override and PIN management for player profiles.
//
// Auth model (enforced on every action):
//   1. getAuthenticatedUser()   — must be logged in
//   2. isSessionOrganizer()     — CALLER must organize the given session
//   3. isPlayerInSessionScope() — the TARGET userId must belong to that
//      session (its queue) or its club. Gate 2 alone proves only that the
//      caller organizes SOME session; the mutation target is a caller-supplied
//      userId against the global profiles table, so without gate 3 an organizer
//      of any session could read/overwrite any player's PIN — an account-
//      takeover primitive (PIN + name drives reconnect identity migration).
//
// The `sessionId` parameter is required by all four actions so both gates can
// be verified before the service-role read/write executes.
// ============================================================

import { createServiceClient } from "@/utils/supabase/service";
import {
  getAuthenticatedUser,
  isSessionOrganizer,
  isPlayerInSessionScope,
} from "@/app/actions/_shared";
import { generatePin } from "@/lib/pin";
import type { SkillLevel } from "@/types/database";

type OrganizerScopeGuard = { ok: true } | { ok: false; message: string };

/**
 * Run the organizer gate and the target-scope gate together, but process them
 * in the original order so error precedence and rejection behaviour are
 * unchanged: a rejected/missing organizer check wins; a rejected scope read is
 * only surfaced after the organizer check passed.
 */
async function checkOrganizerAndScope(
  sessionId: string,
  targetUserId: string,
  callerId: string
): Promise<OrganizerScopeGuard> {
  const [organizer, scope] = await Promise.allSettled([
    isSessionOrganizer(callerId, sessionId),
    isPlayerInSessionScope(targetUserId, sessionId),
  ]);

  if (organizer.status === "rejected") throw organizer.reason;
  if (!organizer.value) return { ok: false, message: "Organizer access required." };
  if (scope.status === "rejected") throw scope.reason;
  if (!scope.value) return { ok: false, message: "Player is not part of this session." };
  return { ok: true };
}

// ── Skill Override ────────────────────────────────────────────

export type UpdateSkillResult = {
  success: boolean;
  message: string;
};

export async function updatePlayerSkill(
  sessionId: string,
  userId: string,
  newSkill: SkillLevel
): Promise<UpdateSkillResult> {
  const user = await getAuthenticatedUser();
  if (!user) return { success: false, message: "Not authenticated." };

  const guard = await checkOrganizerAndScope(sessionId, userId, user.id);
  if (!guard.ok) return { success: false, message: guard.message };

  let supabase: ReturnType<typeof createServiceClient>;
  try {
    supabase = createServiceClient();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { success: false, message: msg };
  }

  const { error } = await supabase
    .from("profiles")
    .update({ skill_level: newSkill })
    .eq("id", userId);

  if (error) {
    console.error("[updatePlayerSkill] failed:", error.message);
    return { success: false, message: error.message };
  }

  return { success: true, message: `Skill updated to ${newSkill}` };
}

// ── PIN Management ────────────────────────────────────────────

export type PinResult = {
  success: boolean;
  message: string;
  pin?: string;
};

/** Get a player's PIN — organizer of the given session only. */
export async function getPlayerPin(sessionId: string, userId: string): Promise<PinResult> {
  const user = await getAuthenticatedUser();
  if (!user) return { success: false, message: "Not authenticated." };

  const guard = await checkOrganizerAndScope(sessionId, userId, user.id);
  if (!guard.ok) return { success: false, message: guard.message };

  const supabase = createServiceClient();
  const { data, error } = await supabase.from("profiles").select("pin").eq("id", userId).single();

  if (error || !data) {
    return { success: false, message: error?.message ?? "Player not found." };
  }

  return { success: true, message: "OK", pin: data.pin ?? undefined };
}

/** Reset a player's PIN to a new cryptographically random 4-digit value. */
export async function resetPlayerPin(sessionId: string, userId: string): Promise<PinResult> {
  const user = await getAuthenticatedUser();
  if (!user) return { success: false, message: "Not authenticated." };

  const guard = await checkOrganizerAndScope(sessionId, userId, user.id);
  if (!guard.ok) return { success: false, message: guard.message };

  // Shared crypto-random generator (rejection-sampled, 1000–9999).
  const newPin = generatePin();

  const supabase = createServiceClient();
  const { error } = await supabase.from("profiles").update({ pin: newPin }).eq("id", userId);

  if (error) {
    return { success: false, message: error.message };
  }

  return { success: true, message: "PIN reset", pin: newPin };
}

/** Set a player's PIN to a specific value — organizer of the given session only. */
export async function updatePlayerPin(
  sessionId: string,
  userId: string,
  newPin: string
): Promise<PinResult> {
  // Must be exactly 4 digits and not trivially guessable "0000".
  if (!/^\d{4}$/.test(newPin) || newPin === "0000") {
    return { success: false, message: "PIN must be 4 digits and cannot be 0000." };
  }

  const user = await getAuthenticatedUser();
  if (!user) return { success: false, message: "Not authenticated." };

  const guard = await checkOrganizerAndScope(sessionId, userId, user.id);
  if (!guard.ok) return { success: false, message: guard.message };

  const supabase = createServiceClient();
  const { error } = await supabase.from("profiles").update({ pin: newPin }).eq("id", userId);

  if (error) {
    return { success: false, message: error.message };
  }

  return { success: true, message: "PIN updated", pin: newPin };
}
