// ============================================================
// session-access — who may read a session's derived data
// ============================================================
// Server-only. True for the session creator, a session organizer, a player
// with a queue row in the session (any status), or an active member of the
// session's club. Any read error fails closed.
// ============================================================

import "server-only";

import { createServiceClient } from "@/utils/supabase/service";
import { isValidUUID } from "@/lib/validate";

export async function canReadSession(userId: string, sessionId: string): Promise<boolean> {
  if (!isValidUUID(userId) || !isValidUUID(sessionId)) return false;

  const userKey = userId.toLowerCase();
  const sessionKey = sessionId.toLowerCase();

  try {
    const db = createServiceClient();
    const { data: session, error: sessionError } = await db
      .from("sessions")
      .select("created_by, club_id")
      .eq("id", sessionKey)
      .maybeSingle();
    if (sessionError || !session) return false;
    if ((session.created_by ?? "").toLowerCase() === userKey) return true;

    const [organizerRes, queueRes, memberRes] = await Promise.all([
      db
        .from("session_organizers")
        .select("id")
        .eq("session_id", sessionKey)
        .eq("user_id", userKey)
        .maybeSingle(),
      db
        .from("queue_entries")
        .select("id")
        .eq("session_id", sessionKey)
        .eq("player_id", userKey)
        .limit(1)
        .maybeSingle(),
      session.club_id
        ? db
            .from("club_members")
            .select("id")
            .eq("club_id", session.club_id)
            .eq("player_id", userKey)
            .eq("is_active", true)
            .limit(1)
            .maybeSingle()
        : Promise.resolve({ data: null, error: null }),
    ]);

    if (organizerRes.error || queueRes.error || memberRes.error) return false;
    return Boolean(organizerRes.data || queueRes.data || memberRes.data);
  } catch {
    return false;
  }
}
