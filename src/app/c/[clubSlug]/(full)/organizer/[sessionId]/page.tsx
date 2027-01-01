// ============================================================
// Club Organizer Dashboard — /c/[clubSlug]/organizer/[sessionId]
// ============================================================
// Club-scoped version of /organizer/[sessionId]. Membership is enforced by
// the (full) layout. This page additionally:
//   - cross-checks the session belongs to THIS club (404 otherwise), and
//   - scopes the session switcher to the SAME club (blueprint §3.4).
// ============================================================

import { redirect, notFound } from "next/navigation";
import { createServerSupabaseClient } from "@/utils/supabase/server";
import { getClubBySlug, getRequestUser } from "@/lib/clubs";
import { OrganizerDashboard } from "@/components/organizer/organizer-dashboard";
import { SessionRecap } from "@/components/organizer/session-recap";
import { PUBLIC_PROFILE_COLUMNS, PUBLIC_SESSION_COLUMNS } from "@/types/database";
import { isDraftTotalCapEnabled, isRematchDeferEnabled } from "@/lib/matchmaking-slots";

interface PageProps {
  params: Promise<{ clubSlug: string; sessionId: string }>;
}

export default async function ClubOrganizerDashboardPage({ params }: PageProps) {
  const { clubSlug, sessionId } = await params;
  const supabase = await createServerSupabaseClient();

  // Deduped with the (full) layout's requireClubMembership() getUser via cache().
  const user = await getRequestUser();
  if (!user) redirect("/");

  // Explicit column lists — OrganizerDashboard never displays this player's
  // own PIN or any session's organizer_passcode, and the browser client's
  // column privilege on profiles/sessions no longer includes them
  // (20260701000010_column_lockdown_fix_table_grants.sql).
  const { data: profileRow } = await supabase
    .from("profiles")
    .select(PUBLIC_PROFILE_COLUMNS)
    .eq("id", user.id)
    .single();
  if (!profileRow) redirect("/");
  const profile = { ...profileRow, pin: null };

  const club = await getClubBySlug(clubSlug);
  if (!club) notFound();

  const { data: sessionRow } = await supabase
    .from("sessions")
    .select(PUBLIC_SESSION_COLUMNS)
    .eq("id", sessionId)
    .single();
  if (!sessionRow) notFound();
  if (sessionRow.club_id !== club.id) notFound(); // session belongs to another club
  const session = { ...sessionRow, organizer_passcode: null, co_organizer_invite_token: null };

  // Ended session → no live command center (the dashboard is a LIVE control
  // surface; a stale board would look joinable). Instead of bouncing to the
  // lobby, show a read-only recap of the session's completed/cancelled matches
  // — reachable by tapping a "Past Sessions" card.
  if (!session.is_active) {
    return (
      <SessionRecap
        sessionId={session.id}
        sessionName={session.name}
        endedAt={session.ended_at}
        clubSlug={clubSlug}
      />
    );
  }

  // Session switcher — only OTHER active sessions in THIS club (slug stays put).
  const { data: otherSessionsData } = await supabase
    .from("sessions")
    .select(PUBLIC_SESSION_COLUMNS)
    .eq("is_active", true)
    .eq("club_id", club.id)
    .eq("is_hidden", false)
    .neq("id", sessionId)
    .order("created_at", { ascending: false });

  const otherSessions = (otherSessionsData ?? []).map((s) => ({
    ...s,
    organizer_passcode: null,
    co_organizer_invite_token: null,
  }));

  // Task 3's flag is server-only env (explicit `on`; unset = off). Read it here
  // and hand the boolean to the client shell so the one-tap "Publish & start on
  // Court N" action is offered only when the flag is on.
  return (
    <OrganizerDashboard
      profile={profile}
      session={session}
      otherSessions={otherSessions}
      rematchDeferEnabled={isRematchDeferEnabled()}
      draftTotalCapEnabled={isDraftTotalCapEnabled()}
    />
  );
}
