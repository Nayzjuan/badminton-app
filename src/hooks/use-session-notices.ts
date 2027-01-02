"use client";

// ============================================================
// useSessionNotices — persisted live notices + broadcast merges
// ============================================================
// Loads the authoritative active set on mount, on visibility change and on
// browser reconnect. The private session broadcast delivers instant updates;
// callers that can join it pass `receive` to their existing channel handler.
// Expired notices are dropped on a timer even when no realtime event arrives.
// ============================================================

import { useCallback, useEffect, useRef, useState } from "react";
import { getActiveSessionNotices } from "@/app/actions/session-notices";
import {
  filterActiveNotices,
  isNoticeActive,
  type ActiveSessionNotice,
  type SessionNoticeBroadcastPayload,
} from "@/lib/session-notice";

function newestFirst(notices: ActiveSessionNotice[]): ActiveSessionNotice[] {
  return [...notices].sort(
    (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.id.localeCompare(a.id)
  );
}

export function useSessionNotices(sessionId: string): {
  notices: ActiveSessionNotice[];
  refresh: () => Promise<void>;
  receive: (payload: SessionNoticeBroadcastPayload) => void;
} {
  const [notices, setNotices] = useState<ActiveSessionNotice[]>([]);
  const seqRef = useRef(0);
  const overlayRef = useRef(new Map<string, ActiveSessionNotice | null>());

  const refresh = useCallback(async () => {
    const seq = ++seqRef.current;
    // A snapshot answers the query at its own start; broadcasts that arrive
    // while it is in flight are newer and must be layered over it. A null
    // entry is a tombstone so a removed notice cannot come back from the load.
    overlayRef.current = new Map();
    try {
      const result = await getActiveSessionNotices(sessionId);
      if (seq !== seqRef.current) return;
      if (result.success) {
        const now = Date.now();
        const merged = new Map<string, ActiveSessionNotice>();
        for (const notice of filterActiveNotices(result.notices ?? [], now)) {
          merged.set(notice.id, notice);
        }
        for (const [id, overlay] of overlayRef.current) {
          if (overlay === null) {
            merged.delete(id);
          } else if (isNoticeActive(overlay, now)) {
            merged.set(id, overlay);
          }
        }
        overlayRef.current.clear();
        setNotices(newestFirst([...merged.values()]));
      }
    } catch {
      // Keep the last known set. The next focus/online refresh retries.
    }
  }, [sessionId]);

  useEffect(() => {
    // Initial load of the persisted notice set; this is what lets a player who
    // cannot join the private channel still see notices (and refocus retries).
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh();
    function onVisibility() {
      if (document.visibilityState === "visible") void refresh();
    }
    function onOnline() {
      void refresh();
    }
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("online", onOnline);
    return () => {
      seqRef.current += 1;
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("online", onOnline);
    };
  }, [refresh]);

  const receive = useCallback((payload: SessionNoticeBroadcastPayload) => {
    // Keep the newer broadcast alongside any in-flight snapshot instead of
    // discarding the snapshot's other notices.
    if (payload.action === "removed") {
      overlayRef.current.set(payload.id, null);
    } else {
      overlayRef.current.set(payload.notice.id, payload.notice);
    }
    setNotices((prev) => {
      if (payload.action === "removed") {
        return prev.filter((notice) => notice.id !== payload.id);
      }
      if (!isNoticeActive(payload.notice, Date.now())) {
        return prev.filter((notice) => notice.id !== payload.notice.id);
      }
      return newestFirst([
        payload.notice,
        ...prev.filter((notice) => notice.id !== payload.notice.id),
      ]);
    });
  }, []);

  // Drop expired rows without waiting for the next broadcast/refocus.
  useEffect(() => {
    if (notices.length === 0) return;
    const expiries = notices.map((notice) => Date.parse(notice.expiresAt)).filter(Number.isFinite);
    if (expiries.length === 0) return;
    const delay = Math.max(0, Math.min(...expiries) - Date.now()) + 25;
    const timer = window.setTimeout(
      () => {
        setNotices((prev) => {
          const active = filterActiveNotices(prev, Date.now());
          return active.length === prev.length ? prev : newestFirst(active);
        });
      },
      Math.min(delay, 2_147_000_000)
    );
    return () => window.clearTimeout(timer);
  }, [notices]);

  return { notices, refresh, receive };
}
