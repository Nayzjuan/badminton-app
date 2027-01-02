"use client";

// ============================================================
// SessionNoticeComposer — live notice popover in the header
// ============================================================

import { useEffect, useRef, useState } from "react";
import { Megaphone } from "lucide-react";
import { useSessionNotices } from "@/hooks/use-session-notices";
import {
  SESSION_NOTICE_MAX_LENGTH,
  formatNoticeAge,
  noticeCharacterCount,
  sanitizeNoticeBody,
  validateNoticeBody,
  type ActiveSessionNotice,
  type SessionNoticeDurationMinutes,
  type SessionNoticeBroadcastPayload,
} from "@/lib/session-notice";
import { removeSessionNotice, sendSessionNotice } from "@/app/actions/session-notices";

const FIELD =
  "w-full rounded-lg border border-cc-border bg-cc-bg-3 px-3 py-2 text-sm text-cc-t1 " +
  "placeholder:text-cc-t3 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cc-amber";

const PRIMARY =
  "inline-flex min-h-[44px] w-full items-center justify-center gap-2 clip-cut-sm px-4 " +
  "font-command text-[10px] font-bold uppercase tracking-[0.12em] transition-colors " +
  "bg-cc-amber text-cc-btn-on-accent hover:brightness-110 " +
  "disabled:cursor-not-allowed disabled:opacity-50 " +
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cc-amber";

export function SessionNoticeComposerControl({
  sessionId,
  isClosed,
  notices,
  refresh,
  receive,
}: {
  sessionId: string;
  isClosed: boolean;
  notices: ActiveSessionNotice[];
  refresh: () => Promise<void>;
  receive: (payload: SessionNoticeBroadcastPayload) => void;
}) {
  const [open, setOpen] = useState(false);
  const [body, setBody] = useState("");
  const [duration, setDuration] = useState<SessionNoticeDurationMinutes>(15);
  const [pending, setPending] = useState(false);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open || isClosed) return;
    function onPointerDown(event: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, isClosed]);

  if (isClosed) return null;

  const cleaned = sanitizeNoticeBody(body);
  const charCount = noticeCharacterCount(cleaned);
  const tooLong = charCount > SESSION_NOTICE_MAX_LENGTH;
  const canSend = cleaned.length > 0 && !tooLong && !pending;

  function toggleOpen() {
    const next = !open;
    setOpen(next);
    if (next) {
      setError(null);
      setStatus(null);
      void refresh();
    }
  }

  async function handleSend(event: React.FormEvent) {
    event.preventDefault();
    if (!canSend) return;
    const validation = validateNoticeBody(body);
    if (!validation.ok) {
      setError(validation.error);
      return;
    }
    setPending(true);
    setError(null);
    setStatus(null);
    try {
      const result = await sendSessionNotice(sessionId, validation.body, duration);
      if (!result.success) {
        setError(result.error ?? "Couldn't send the notice. Try again.");
        return;
      }
      if (result.notice) receive({ action: "sent", notice: result.notice });
      setBody("");
      setStatus("Notice sent.");
    } catch {
      setError("Couldn't send the notice. Try again.");
    } finally {
      setPending(false);
    }
  }

  async function handleRemove(id: string) {
    if (removingId) return;
    setRemovingId(id);
    setError(null);
    setStatus(null);
    try {
      const result = await removeSessionNotice(sessionId, id);
      if (!result.success) {
        setError(result.error ?? "Couldn't remove the notice. Try again.");
        return;
      }
      receive({ action: "removed", id });
      setStatus("Notice removed.");
    } catch {
      setError("Couldn't remove the notice. Try again.");
    } finally {
      setRemovingId(null);
    }
  }

  return (
    <div className="relative" ref={rootRef}>
      <button
        type="button"
        data-testid="session-notice-composer-button"
        onClick={toggleOpen}
        aria-expanded={open}
        aria-label="Live notices"
        className="relative inline-flex h-11 w-11 items-center justify-center rounded-lg
          text-cc-t2 transition-colors hover:bg-cc-bg-3 hover:text-cc-t1"
      >
        <Megaphone className="h-4 w-4" aria-hidden="true" />
        {notices.length > 0 && (
          <span
            aria-hidden="true"
            className="absolute right-2 top-2 h-1.5 w-1.5 rounded-full bg-cc-amber"
          />
        )}
      </button>

      {open && (
        <div
          data-testid="session-notice-composer-panel"
          className="absolute right-0 top-full z-50 mt-1.5 w-[min(22rem,calc(100vw-1.5rem))]
            max-h-[calc(100dvh-4.5rem)] overflow-y-auto overflow-x-hidden rounded-xl border border-cc-border bg-cc-bg-2 shadow-xl
            animate-in fade-in slide-in-from-top-1 duration-150"
        >
          <div className="border-b border-cc-border bg-cc-bg-3 px-3 py-2">
            <p className="font-command text-[9px] font-bold uppercase tracking-[0.22em] text-cc-t3">
              Live notice
            </p>
            <p className="mt-1 text-xs text-cc-t2">Shown to players and the TV.</p>
          </div>

          <form onSubmit={(event) => void handleSend(event)} className="space-y-2.5 px-3 py-3">
            <textarea
              aria-label="Notice message"
              rows={3}
              value={body}
              onChange={(event) => {
                setBody(event.target.value);
                if (error) setError(null);
              }}
              placeholder="Court 2 closing early…"
              className={`${FIELD} resize-none`}
            />
            {charCount > SESSION_NOTICE_MAX_LENGTH - 40 && (
              <p
                className={`text-right font-command text-[10px] font-bold tabular-nums ${
                  tooLong ? "text-cc-red" : "text-cc-t3"
                }`}
              >
                {charCount}/{SESSION_NOTICE_MAX_LENGTH}
              </p>
            )}

            <div className="flex items-end gap-2">
              <label className="min-w-0 flex-1">
                <span className="mb-1 block font-command text-[9px] font-bold uppercase tracking-[0.14em] text-cc-t3">
                  Duration
                </span>
                <select
                  aria-label="Notice duration"
                  value={duration}
                  onChange={(event) =>
                    setDuration(Number(event.target.value) as SessionNoticeDurationMinutes)
                  }
                  className={FIELD}
                >
                  <option value={15}>15 min</option>
                  <option value={60}>1 hour</option>
                  <option value={720}>Until close</option>
                </select>
              </label>
            </div>

            {error && (
              <p role="alert" className="text-xs font-semibold leading-snug text-cc-red">
                {error}
              </p>
            )}
            {status && (
              <p role="status" className="text-xs font-medium text-cc-t3">
                {status}
              </p>
            )}

            <button type="submit" disabled={!canSend} className={PRIMARY}>
              {pending ? "Sending…" : "Send to everyone"}
            </button>
          </form>

          <div className="border-t border-cc-border bg-cc-bg-3 px-3 py-2">
            <p className="font-command text-[9px] font-bold uppercase tracking-[0.18em] text-cc-t3">
              Active now
            </p>
            {notices.length === 0 ? (
              <p className="mt-2 text-xs text-cc-t3">No live notices.</p>
            ) : (
              <ul className="mt-1 divide-y divide-cc-border" aria-label="Active notices">
                {notices.map((notice) => (
                  <li key={notice.id} className="flex items-start gap-2 py-2">
                    <div className="min-w-0 flex-1">
                      <p className="break-words text-sm leading-snug text-cc-t1">{notice.body}</p>
                      <p className="mt-0.5 text-[10px] text-cc-t3">
                        {formatNoticeAge(notice.createdAt, Date.now())}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleRemove(notice.id)}
                      disabled={removingId !== null}
                      aria-label={`Remove notice: ${notice.body}`}
                      className="min-h-[44px] shrink-0 px-2 font-command text-[10px] font-bold uppercase tracking-[0.08em] text-cc-red
                        transition-colors hover:text-cc-t1 disabled:opacity-50
                        focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cc-amber"
                    >
                      {removingId === notice.id ? "Removing…" : "Remove"}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export function SessionNoticeComposer({
  sessionId,
  isClosed,
}: {
  sessionId: string;
  isClosed: boolean;
}) {
  const { notices, refresh, receive } = useSessionNotices(sessionId);
  return (
    <SessionNoticeComposerControl
      sessionId={sessionId}
      isClosed={isClosed}
      notices={notices}
      refresh={refresh}
      receive={receive}
    />
  );
}
