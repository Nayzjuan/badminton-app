"use server";

// ============================================================
// Live organizer notices — session-scoped send/remove/read
// ============================================================
// All reads/writes use the service client after an explicit auth gate.
// session_notices has RLS enabled with no client policies and no client
// table grants, so the browser can never read or write it directly.
// ============================================================

import { after } from "next/server";
import { createServerSupabaseClient } from "@/utils/supabase/server";
import { createServiceClient } from "@/utils/supabase/service";
import { isSessionOrganizer } from "@/app/actions/_shared";
import { canReadSession } from "@/lib/session-access";
import { isValidUUID } from "@/lib/validate";
import { broadcastSessionNotice } from "@/lib/broadcast";
import {
  SESSION_NOTICE_ACTIVE_LIMIT,
  SESSION_NOTICE_RATE_LIMIT_MS,
  isAllowedNoticeDuration,
  validateNoticeBody,
  type ActiveSessionNotice,
  type SessionNoticeDurationMinutes,
} from "@/lib/session-notice";

export type SendSessionNoticeResult = {
  success: boolean;
  message?: string;
  error?: string;
  notice?: ActiveSessionNotice;
};

export type RemoveSessionNoticeResult = {
  success: boolean;
  message?: string;
  error?: string;
};

export type GetActiveSessionNoticesResult = {
  success: boolean;
  notices?: ActiveSessionNotice[];
  error?: string;
};

export async function sendSessionNotice(
  sessionId: string,
  rawBody: string,
  expiresInMinutes: SessionNoticeDurationMinutes = 15
): Promise<SendSessionNoticeResult> {
  if (!isValidUUID(sessionId)) {
    return { success: false, error: "Invalid session ID." };
  }
  const validation = validateNoticeBody(rawBody);
  if (!validation.ok) return { success: false, error: validation.error };
  if (!isAllowedNoticeDuration(expiresInMinutes)) {
    return { success: false, error: "Choose 15 minutes, 1 hour, or until close." };
  }

  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { success: false, error: "Not authenticated." };

  if (!(await isSessionOrganizer(user.id, sessionId))) {
    return { success: false, error: "Not authorized. Organizer access required." };
  }

  const svc = createServiceClient();

  // isSessionActive() fails open on a read error. Sending must fail closed.
  const { data: session, error: sessionError } = await svc
    .from("sessions")
    .select("is_active")
    .eq("id", sessionId)
    .maybeSingle();
  if (sessionError) {
    return { success: false, error: "Couldn't check the session. Try again." };
  }
  if (!session || session.is_active !== true) {
    return { success: false, error: "This session has ended." };
  }

  const now = new Date();
  const nowIso = now.toISOString();
  const [activeRes, latestRes] = await Promise.all([
    svc
      .from("session_notices")
      .select("id")
      .eq("session_id", sessionId)
      .is("removed_at", null)
      .gt("expires_at", nowIso),
    svc
      .from("session_notices")
      .select("created_at")
      .eq("session_id", sessionId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);
  if (activeRes.error || latestRes.error) {
    return { success: false, error: "Couldn't check active notices. Try again." };
  }

  const activeCount = activeRes.data?.length ?? 0;
  if (activeCount >= SESSION_NOTICE_ACTIVE_LIMIT) {
    return {
      success: false,
      error: "Three notices are already live. Remove one first.",
    };
  }
  if (latestRes.data) {
    const ageMs = now.getTime() - Date.parse(latestRes.data.created_at);
    if (Number.isFinite(ageMs) && ageMs < SESSION_NOTICE_RATE_LIMIT_MS) {
      return { success: false, error: "Give it a few seconds before sending another notice." };
    }
  }

  const expiresAt = new Date(now.getTime() + expiresInMinutes * 60_000).toISOString();
  const { data: row, error: insertError } = await svc
    .from("session_notices")
    .insert({
      session_id: sessionId,
      body: validation.body,
      created_by: user.id,
      expires_at: expiresAt,
    })
    .select("id, body, created_at, expires_at")
    .single();
  if (insertError || !row) {
    const message = insertError?.message ?? "";
    if (message.includes("session_notice_cap")) {
      return { success: false, error: "Three notices are already live. Remove one first." };
    }
    if (message.includes("session_notice_cooldown")) {
      return { success: false, error: "Give it a few seconds before sending another notice." };
    }
    return { success: false, error: "Couldn't send the notice. Try again." };
  }

  const notice: ActiveSessionNotice = {
    id: row.id,
    body: row.body,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
  };
  after(() =>
    broadcastSessionNotice(sessionId, {
      action: "sent",
      notice,
    })
  );
  return { success: true, message: "Notice sent.", notice };
}

export async function removeSessionNotice(
  sessionId: string,
  noticeId: string
): Promise<RemoveSessionNoticeResult> {
  if (!isValidUUID(sessionId) || !isValidUUID(noticeId)) {
    return { success: false, error: "Invalid session or notice ID." };
  }

  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { success: false, error: "Not authenticated." };

  if (!(await isSessionOrganizer(user.id, sessionId))) {
    return { success: false, error: "Not authorized. Organizer access required." };
  }

  const svc = createServiceClient();
  const { data: row, error } = await svc
    .from("session_notices")
    .update({ removed_at: new Date().toISOString() })
    .eq("id", noticeId)
    .eq("session_id", sessionId)
    .is("removed_at", null)
    .select("id")
    .maybeSingle();
  if (error) {
    return { success: false, error: "Couldn't remove the notice. Try again." };
  }
  if (!row) return { success: false, error: "Notice not found." };

  after(() =>
    broadcastSessionNotice(sessionId, {
      action: "removed",
      id: noticeId,
    })
  );
  return { success: true, message: "Notice removed." };
}

export async function getActiveSessionNotices(
  sessionId: string
): Promise<GetActiveSessionNoticesResult> {
  if (!isValidUUID(sessionId)) {
    return { success: false, error: "Invalid session ID." };
  }

  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { success: false, error: "Not authenticated." };
  if (!(await canReadSession(user.id, sessionId))) {
    return { success: false, error: "Not authorized." };
  }

  const svc = createServiceClient();
  const { data: session, error: sessionError } = await svc
    .from("sessions")
    .select("is_active")
    .eq("id", sessionId)
    .maybeSingle();
  if (sessionError) {
    return { success: false, error: "Couldn't load notices. Try again." };
  }
  // A closed session hides all notices even if a row's expires_at is future.
  if (!session || session.is_active !== true) {
    return { success: true, notices: [] };
  }

  const { data, error } = await svc
    .from("session_notices")
    .select("id, body, created_at, expires_at")
    .eq("session_id", sessionId)
    .is("removed_at", null)
    .gt("expires_at", new Date().toISOString())
    .order("created_at", { ascending: false });
  if (error || !data) {
    return { success: false, error: "Couldn't load notices. Try again." };
  }

  return {
    success: true,
    notices: data.map((row) => ({
      id: row.id,
      body: row.body,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
    })),
  };
}
