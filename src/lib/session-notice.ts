// ============================================================
// session-notice — pure validation, activity and presentation helpers
// ============================================================

export const SESSION_NOTICE_MAX_LENGTH = 280;
export const SESSION_NOTICE_ACTIVE_LIMIT = 3;
export const SESSION_NOTICE_RATE_LIMIT_MS = 10_000;
export const SESSION_NOTICE_DURATIONS_MINUTES = [15, 60, 720] as const;
export type SessionNoticeDurationMinutes = (typeof SESSION_NOTICE_DURATIONS_MINUTES)[number];

/** The only fields players, TV and the composer see for a notice. */
export type ActiveSessionNotice = {
  id: string;
  body: string;
  createdAt: string;
  expiresAt: string;
};

/** Broadcast payload on the existing private session-events channel. */
export type SessionNoticeBroadcastPayload =
  | { action: "sent"; notice: ActiveSessionNotice }
  | { action: "removed"; id: string };

export type NoticeBodyValidation = { ok: true; body: string } | { ok: false; error: string };

/**
 * Plain-text normalization: strip C0/C1 controls (newlines are handled
 * separately), turn tabs into spaces, collapse line breaks to a single space
 * and trim. Never returns markup or multiple lines.
 */
export function sanitizeNoticeBody(input: string): string {
  const normalized = (typeof input === "string" ? input : "")
    .normalize("NFC")
    .replace(/\r\n?/g, "\n")
    .replace(/\t+/g, " ");
  return normalized
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\uFEFF]/g, "")
    .replace(/[ \u00A0]*\n+[ \u00A0]*/g, " ")
    .replace(/[ \u00A0]{2,}/g, " ")
    .trim();
}

/** Counts Unicode code points, matching Postgres char_length for emoji. */
export function noticeCharacterCount(body: string): number {
  return Array.from(body).length;
}

export function validateNoticeBody(raw: string): NoticeBodyValidation {
  const body = sanitizeNoticeBody(raw);
  if (!body) return { ok: false, error: "Write a notice first." };
  if (noticeCharacterCount(body) > SESSION_NOTICE_MAX_LENGTH) {
    return { ok: false, error: "Keep notices to 280 characters or fewer." };
  }
  return { ok: true, body };
}

export function isAllowedNoticeDuration(minutes: number): minutes is SessionNoticeDurationMinutes {
  return (SESSION_NOTICE_DURATIONS_MINUTES as readonly number[]).includes(minutes);
}

export function isNoticeActive(
  notice: { expiresAt: string; removedAt?: string | null },
  nowMs: number
): boolean {
  if (notice.removedAt) return false;
  const expiresMs = Date.parse(notice.expiresAt);
  return Number.isFinite(expiresMs) && expiresMs > nowMs;
}

export function filterActiveNotices<T extends { expiresAt: string; removedAt?: string | null }>(
  notices: ReadonlyArray<T>,
  nowMs: number
): T[] {
  return notices.filter((notice) => isNoticeActive(notice, nowMs));
}

export function formatNoticeAge(createdAt: string, nowMs: number): string {
  const createdMs = Date.parse(createdAt);
  if (!Number.isFinite(createdMs)) return "";
  const seconds = Math.max(0, Math.floor((nowMs - createdMs) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}
