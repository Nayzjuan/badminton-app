"use server";

// ============================================================
// Year Wrapped — client-mount launch action
// ============================================================
// The prep screen calls this after it actually mounts. Nothing here runs on
// the server render or a prefetch:
//   1. ensure the snapshot exists (insert-only, set-based on first call)
//   2. claim the launch row
//   3. return the UI data
// A claim returning false means the row already existed (another tab, or a
// refresh); it is not an error and does not bounce the user.
//
// Every failure after validation sets (best effort) the short-lived bypass
// cookie. The client can then offer Continue to session without the guard
// bouncing it straight back into this page.
// ============================================================

import { cookies } from "next/headers";
import { createServerSupabaseClient } from "@/utils/supabase/server";
import { createServiceClient } from "@/utils/supabase/service";
import { getClubBySlug, getPrimaryClubSlug, resolveSessionClubSlug } from "@/lib/clubs";
import {
  clubSlugFromPath,
  isYearWrappedRefreshPath,
  safeYearWrappedNext,
  sessionIdFromPlayPath,
} from "@/lib/auth-entry";
import { ensureYearWrappedData } from "@/lib/year-wrapped-data";
import {
  maybeYearWrappedLaunch,
  YEAR_WRAPPED_BYPASS_COOKIE,
  YEAR_WRAPPED_BYPASS_MAX_AGE_SEC,
} from "@/lib/year-wrapped-gate";
import type { YearWrappedData } from "@/lib/year-wrapped-types";

export type PrepareYearWrappedLaunchResult =
  | { success: true; data: YearWrappedData; alreadyClaimed: boolean }
  | { success: false; error: string };

async function setBypassCookie(clubSlug: string, year: number): Promise<void> {
  const jar = await cookies();
  jar.set({
    name: YEAR_WRAPPED_BYPASS_COOKIE,
    value: `${clubSlug}:${year}`,
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: YEAR_WRAPPED_BYPASS_MAX_AGE_SEC,
  });
}

export async function prepareYearWrappedLaunch(input: {
  clubSlug: string;
  year: number;
}): Promise<PrepareYearWrappedLaunchResult> {
  if (
    !Number.isInteger(input.year) ||
    input.year < 2000 ||
    input.year > 3000 ||
    typeof input.clubSlug !== "string" ||
    !input.clubSlug.trim()
  ) {
    return { success: false, error: "Invalid Year Wrapped launch." };
  }

  const clubSlug = input.clubSlug.trim();
  const year = input.year;

  const fail = async (error: string, cause?: unknown): Promise<PrepareYearWrappedLaunchResult> => {
    if (cause) console.error("[year-wrapped] launch failed:", cause);
    try {
      await setBypassCookie(clubSlug, year);
    } catch (cookieError) {
      console.error("[year-wrapped] failed to set bypass cookie:", cookieError);
    }
    return { success: false, error };
  };

  try {
    const supabase = await createServerSupabaseClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      return fail("Sign in again to open your Year Wrapped.");
    }

    const club = await getClubBySlug(clubSlug);
    if (!club) {
      return fail("That club could not be found.");
    }

    const { data: profile, error: profileError } = await supabase
      .from("profiles")
      .select("display_name")
      .eq("id", user.id)
      .maybeSingle();
    if (profileError) {
      return fail("Your profile could not be loaded. Please try again.", profileError);
    }
    if (!profile) {
      return fail("Your profile is not ready yet.");
    }

    const ensured = await ensureYearWrappedData(club, year, user.id, profile.display_name);
    if (!ensured.success) {
      return fail(ensured.error);
    }

    // Launch writes are service-role RPCs; the only player id passed is the
    // authenticated caller's.
    const service = createServiceClient();
    const { data: claimed, error: claimError } = await service.rpc("claim_year_wrapped_launch", {
      p_club_id: club.id,
      p_year: year,
      p_player_id: user.id,
    });
    if (claimError) {
      return fail(
        "Couldn't save your launch just now. Please try again, or continue to your session.",
        claimError
      );
    }

    return {
      success: true,
      data: ensured.data,
      alreadyClaimed: claimed === false,
    };
  } catch (err) {
    return fail("Something went wrong while opening your Year Wrapped. Please try again.", err);
  }
}

/**
 * Full-document-load check used by the root refresh gate. It only reads the
 * gate and returns the launch URL; the server action that ensures/claims runs
 * later from the launch screen. Returns null for entry/join/auth/login/TV/
 * sandbox/Wrapped/offline paths, unauthenticated or incomplete profiles, and
 * any lookup failure.
 */
export async function getYearWrappedRefreshRedirect(input: {
  next: string;
}): Promise<string | null> {
  if (typeof input?.next !== "string" || !isYearWrappedRefreshPath(input.next)) {
    return null;
  }

  const next = safeYearWrappedNext(input.next, "");
  if (!next) return null;

  try {
    const supabase = await createServerSupabaseClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return null;

    const { data: profile } = await supabase
      .from("profiles")
      .select("id, needs_rename, needs_name_confirm")
      .eq("id", user.id)
      .maybeSingle();
    if (!profile || profile.needs_rename || profile.needs_name_confirm) return null;

    let clubSlug = clubSlugFromPath(next);
    if (!clubSlug) {
      const sessionId = sessionIdFromPlayPath(next);
      if (sessionId) clubSlug = await resolveSessionClubSlug(sessionId);
    }
    if (!clubSlug) clubSlug = await getPrimaryClubSlug(user.id);
    if (!clubSlug) return null;

    const club = await getClubBySlug(clubSlug);
    if (!club) return null;

    return await maybeYearWrappedLaunch({
      clubId: club.id,
      clubSlug: club.slug,
      nextPath: next,
    });
  } catch (err) {
    console.error("[year-wrapped] refresh gate failed:", err);
    return null;
  }
}

/**
 * Client transport failure fallback: the prep component calls this only after
 * prepareYearWrappedLaunch itself rejected (for example a dropped connection),
 * so no server action was able to set the bypass cookie. Once this succeeds,
 * Continue to session is safe from a redirect loop.
 */
export async function setYearWrappedBypass(input: {
  clubSlug: string;
  year: number;
}): Promise<{ success: boolean }> {
  if (
    typeof input.clubSlug !== "string" ||
    !input.clubSlug.trim() ||
    !Number.isInteger(input.year) ||
    input.year < 2000 ||
    input.year > 3000
  ) {
    return { success: false };
  }

  try {
    const supabase = await createServerSupabaseClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return { success: false };
    await setBypassCookie(input.clubSlug.trim(), input.year);
    return { success: true };
  } catch (err) {
    console.error("[year-wrapped] bypass fallback failed:", err);
    return { success: false };
  }
}
