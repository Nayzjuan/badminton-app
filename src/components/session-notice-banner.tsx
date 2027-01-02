"use client";

// ============================================================
// SessionNoticeBanner — the latest live organizer notice
// ============================================================
// Full-width strip above the player tabs. Dismissal is intentionally local
// component state in PlayerDashboard (until reload); it is not persisted.
// ============================================================

import { Megaphone, X } from "lucide-react";
import { formatNoticeAge, type ActiveSessionNotice } from "@/lib/session-notice";

export function SessionNoticeBanner({
  notice,
  onDismiss,
}: {
  notice: ActiveSessionNotice;
  onDismiss: (id: string) => void;
}) {
  // eslint-disable-next-line react-hooks/purity
  const age = formatNoticeAge(notice.createdAt, Date.now());

  return (
    <div
      role="status"
      aria-live="polite"
      className="flex w-full items-start gap-3 border-y border-amber-500/50 bg-amber-300 px-4 py-2.5 text-amber-950 dark:bg-amber-400 dark:text-amber-950"
    >
      <Megaphone className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p className="break-words text-sm font-bold leading-snug">{notice.body}</p>
        <p className="mt-0.5 font-command text-[10px] font-bold uppercase tracking-[0.12em] text-amber-900/80">
          {age}
        </p>
      </div>
      <button
        type="button"
        onClick={() => onDismiss(notice.id)}
        aria-label="Dismiss notice"
        className="-my-1 grid h-11 w-11 shrink-0 place-items-center rounded-full text-amber-950/80
          transition-colors hover:bg-amber-950/10 hover:text-amber-950
          focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-950"
      >
        <X className="h-4 w-4" aria-hidden="true" />
      </button>
    </div>
  );
}
