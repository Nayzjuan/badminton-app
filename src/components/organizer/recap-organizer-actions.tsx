"use client";

// Organizer header actions for a closed session's recap.
// "Share night recap" uses the native share sheet with the public link
// (or copies it as a fallback); "Preview" opens the public recap page.
// Buttons use the organizer cc-* tokens; a cancelled share is silent.

import { useState } from "react";
import Link from "next/link";
import { Eye, Share2 } from "lucide-react";
import { clubRecap } from "@/lib/club-paths";
import { copyShareText } from "@/components/wrapped/share-canvas";

const BUTTON =
  "inline-flex min-h-[44px] items-center justify-center gap-2 clip-cut-sm px-4 " +
  "font-command text-[10px] font-bold uppercase tracking-[0.12em] transition-colors " +
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cc-amber";

function isAbortError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "name" in err &&
    (err as { name?: unknown }).name === "AbortError"
  );
}

export function RecapOrganizerActions({
  sessionId,
  clubSlug,
  sessionName,
}: {
  sessionId: string;
  clubSlug: string;
  sessionName: string;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{
    kind: "status" | "error";
    text: string;
  } | null>(null);

  const recapPath = clubRecap(clubSlug, sessionId);

  async function handleShare() {
    if (busy) return;
    setBusy(true);
    setMessage(null);
    try {
      const url = `${window.location.origin}${recapPath}`;
      const title = `${sessionName} — Night recap`;
      const text = `Last night's badminton recap: ${sessionName}`;

      if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
        try {
          await navigator.share({ title, text, url });
          return;
        } catch (err) {
          if (isAbortError(err)) return;
          // A rejected/unsupported share falls through to copying the link.
        }
      }

      const ok = await copyShareText(url);
      setMessage(
        ok
          ? { kind: "status", text: "Recap link copied." }
          : {
              kind: "error",
              text: "Couldn't copy the recap link. Open Preview to copy it.",
            }
      );
    } catch {
      setMessage({ kind: "error", text: "Couldn't share the recap link. Try again." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      <button
        type="button"
        aria-disabled={busy}
        onClick={() => void handleShare()}
        className={`${BUTTON} bg-cc-amber text-cc-btn-on-accent hover:brightness-110 ${
          busy ? "opacity-60" : ""
        }`}
      >
        <Share2 className="h-4 w-4" aria-hidden="true" />
        {busy ? "Sharing…" : "Share night recap"}
      </button>
      <Link
        href={recapPath}
        className={`${BUTTON} border border-cc-border bg-cc-bg-2 text-cc-t1 hover:border-cc-amber hover:text-cc-amber`}
      >
        <Eye className="h-4 w-4" aria-hidden="true" />
        Preview
      </Link>
      {message && (
        <p
          role={message.kind === "error" ? "alert" : "status"}
          className={`basis-full text-right font-command text-[10px] uppercase tracking-[0.1em] ${
            message.kind === "error" ? "text-cc-red" : "text-cc-t3"
          }`}
        >
          {message.text}
        </p>
      )}
    </div>
  );
}
