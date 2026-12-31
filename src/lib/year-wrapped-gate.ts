import "server-only";

// ============================================================
// Year Wrapped entry gate — server-only
// ============================================================
// Called from entry surfaces (/start, /play, club lobby) and from the root
// full-page-load refresh gate. This function is never called from a server
// layout, because router.refresh() re-renders those and must not interrupt a
// live session; the root client gate invokes it only when a fresh document
// mounts. The claim is written later by a client-mount server action, never by
// this read or a prefetch.
// ============================================================

import { cookies } from "next/headers";
import { createServerSupabaseClient } from "@/utils/supabase/server";
import { yearWrappedLaunchPath } from "@/lib/auth-entry";

export const YEAR_WRAPPED_BYPASS_COOKIE = "yw_bypass";
export const YEAR_WRAPPED_BYPASS_MAX_AGE_SEC = 15 * 60;

type GateRow = { year: number; launched: boolean };

/**
 * Return the launch URL if this club has a published Year Wrapped the player
 * has not launched, otherwise null. Any failure fails open so a session is
 * never blocked by this feature.
 */
export async function maybeYearWrappedLaunch({
  clubId,
  clubSlug,
  nextPath,
}: {
  clubId: string;
  clubSlug: string;
  nextPath: string | null | undefined;
}): Promise<string | null> {
  try {
    const supabase = await createServerSupabaseClient();
    const { data, error } = await supabase.rpc("get_year_wrapped_gate", {
      p_club_id: clubId,
    });
    if (error) {
      console.error("[year-wrapped] gate read failed:", error.message);
      return null;
    }

    const row = (data as GateRow[] | null)?.[0];
    if (!row || row.launched) return null;

    const jar = await cookies();
    if (jar.get(YEAR_WRAPPED_BYPASS_COOKIE)?.value === `${clubSlug}:${row.year}`) {
      return null;
    }

    return yearWrappedLaunchPath(clubSlug, row.year, nextPath);
  } catch (err) {
    console.error("[year-wrapped] gate read threw:", err);
    return null;
  }
}
