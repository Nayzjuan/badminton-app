// ============================================================
// JoinLinkInvalid — explicit dead-QR / dead-session state
// ============================================================
// Used by /j/[sessionId] and ClubJoinScreen when the session lookup
// cannot bind a live session. Never silently redirect to /play or
// degrade a session link into a club-only join.

import Link from "next/link";
import { QrCode } from "lucide-react";
import { createServerSupabaseClient } from "@/utils/supabase/server";
import { SignOutButton } from "@/components/sign-out-button";

export async function JoinLinkInvalid({ transient = false }: { transient?: boolean } = {}) {
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  return (
    <main className="flex min-h-dvh flex-col items-center justify-start bg-cc-bg px-4 py-8 sm:justify-center">
      <div className="w-full max-w-sm space-y-5 rounded-lg border border-cc-border bg-cc-bg-2 px-4 py-8 text-center">
        <div className="clip-cut-sm mx-auto flex h-12 w-12 items-center justify-center bg-cc-bg-3">
          <QrCode className="h-6 w-6 text-cc-accent" aria-hidden="true" />
        </div>
        <div className="space-y-1.5">
          <h1 className="font-display text-xl font-bold uppercase italic tracking-tight text-cc-t1">
            {transient
              ? "We couldn't check this join link right now"
              : "This join link is no longer active"}
          </h1>
          <p className="text-sm leading-relaxed text-cc-t2">
            {transient
              ? "This is usually temporary. Try again in a moment — if it keeps happening, ask your organizer for a fresh QR code or join link."
              : "The session may have ended, or the organizer may have shared a new link. Ask your organizer for a fresh QR code or join link."}
          </p>
        </div>
        <div className="flex flex-col items-center gap-3 pt-1">
          {transient && (
            <form action="" method="get" className="w-full">
              <button
                type="submit"
                className="flex min-h-11 w-full cursor-pointer items-center justify-center rounded-lg
                           bg-cc-amber px-4 py-3 text-base font-semibold text-cc-btn-on-accent
                           hover:bg-cc-amber/90"
              >
                Try again
              </button>
            </form>
          )}
          <Link
            href="/"
            className={
              transient
                ? "text-xs font-semibold text-cc-accent-text underline underline-offset-2"
                : "flex min-h-11 w-full items-center justify-center rounded-lg bg-cc-amber\n                           px-4 py-3 text-base font-semibold text-cc-btn-on-accent hover:bg-cc-amber/90"
            }
          >
            {user ? "Go home" : "Go to sign in"}
          </Link>
          {user && <SignOutButton variant="text" />}
        </div>
      </div>
    </main>
  );
}
