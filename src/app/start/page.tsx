// ============================================================
// /start — post-authentication entry handoff
// ============================================================
// Login forms, OAuth callbacks, QR/invite/co-organizer finalizers, and the
// authenticated home page all land here with the destination in `next`.
// This page is a redirector only. It is the entry-point gate after login/QR;
// a root client component separately runs the read gate on full document
// mounts (not on router.refresh()) so an active in-app tab can also surface
// Wrapped without being interrupted by in-app refreshes.
// ============================================================

import { redirect } from "next/navigation";
import { createServerSupabaseClient } from "@/utils/supabase/server";
import { getClubBySlug, getPrimaryClubSlug, resolveSessionClubSlug } from "@/lib/clubs";
import { enforceRenameGate } from "@/lib/rename-gate";
import {
  clubSlugFromPath,
  isAuthJoinPath,
  safeYearWrappedNext,
  sessionIdFromPlayPath,
} from "@/lib/auth-entry";
import { maybeYearWrappedLaunch } from "@/lib/year-wrapped-gate";

type SearchParamValue = string | string[] | undefined;

interface StartPageProps {
  searchParams: Promise<{ next?: SearchParamValue }>;
}

function firstParam(value: SearchParamValue): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default async function StartPage({ searchParams }: StartPageProps) {
  const { next: rawNextValue } = await searchParams;
  const next = safeYearWrappedNext(firstParam(rawNextValue), "/play");

  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    // Direct visit without a session: send the login page the real target,
    // not /start itself (which would be a loop after login).
    redirect(`/?next=${encodeURIComponent(next)}`);
  }

  const { data: profile } = await supabase
    .from("profiles")
    .select("id, needs_rename, needs_name_confirm")
    .eq("id", user.id)
    .maybeSingle();

  // Stale cookie whose profile was deleted: the home page renders the
  // recovery form instead of looping through /start.
  if (!profile) redirect("/");

  await enforceRenameGate(profile, `/start?next=${encodeURIComponent(next)}`);

  // A join/invite/co-organizer target must finish its write before any
  // Wrapped. Its finalizer sends the browser back through /start after.
  if (isAuthJoinPath(next)) redirect(next);

  let clubSlug = clubSlugFromPath(next);
  if (!clubSlug) {
    const sessionId = sessionIdFromPlayPath(next);
    if (sessionId) clubSlug = await resolveSessionClubSlug(sessionId);
  }
  if (!clubSlug) clubSlug = await getPrimaryClubSlug(user.id);

  if (clubSlug) {
    const club = await getClubBySlug(clubSlug);
    if (club) {
      const gate = await maybeYearWrappedLaunch({
        clubId: club.id,
        clubSlug: club.slug,
        nextPath: next,
      });
      if (gate) redirect(gate);
    }
  }

  redirect(next);
}
