// ============================================================
// Home Page — Player Login / Profile Setup
// ============================================================
// If already authenticated and in an active session, redirects
// straight to that session dashboard. Otherwise shows the
// name + skill level + PIN entry form.
// ============================================================

import { redirect } from "next/navigation";
import { createServerSupabaseClient } from "@/utils/supabase/server";
import { LoginForm } from "@/components/login-form";
import { safeNext } from "@/lib/safe-next";
import { loginStartPath } from "@/lib/auth-entry";

const AUTH_ERROR_MESSAGES: Record<string, string> = {
  oauth: "Google sign-in didn't complete. Try again, or use your name and PIN below.",
  already_linked:
    "That Google account is already linked to another player. Try signing in with your name and PIN, or use a different Google account.",
};

type SearchParamValue = string | string[] | undefined;

interface HomePageProps {
  searchParams: Promise<{ next?: SearchParamValue; error?: SearchParamValue }>;
}

function firstParam(value: SearchParamValue): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default async function HomePage({ searchParams }: HomePageProps) {
  const { next: rawNextValue, error: rawErrorValue } = await searchParams;
  const rawNext = firstParam(rawNextValue);
  const rawError = firstParam(rawErrorValue);
  // Only internal paths are accepted. Missing or unsafe values are dropped so
  // the login form falls back to its normal post-auth destination. A target of
  // `/` itself is dropped too — redirecting an authenticated player back to
  // this page would be a redirect loop.
  const candidateNext = rawNext ? safeNext(rawNext, "") : "";
  const next =
    candidateNext && candidateNext !== "/" && !candidateNext.startsWith("/?") ? candidateNext : "";
  const authError =
    rawError && Object.prototype.hasOwnProperty.call(AUTH_ERROR_MESSAGES, rawError)
      ? AUTH_ERROR_MESSAGES[rawError]
      : null;

  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (user) {
    // Profileless-but-authed guard: a stale cookie whose profile was deleted
    // (e.g. a merged-away ghost) must NOT be bounced to /play — that page would
    // bounce it right back here, an infinite loop. Instead, fall through to the
    // LoginForm so the user can re-register; signInAnonymously's already-authed
    // path upserts, re-creating the missing profile and breaking the loop.
    const { data: profileExists } = await supabase
      .from("profiles")
      .select("id")
      .eq("id", user.id)
      .maybeSingle();

    if (profileExists) {
      // A validated return target (club invite, join link) beats the default
      // landing so the player finishes what they followed the link for.
      if (next) redirect(loginStartPath(next));

      // Check if the player is actively in a session (queued or playing).
      // session.is_active is filtered so a stale entry in an ended session
      // does not bounce them into the dead-session branch.
      const { data: activeEntry } = await supabase
        .from("queue_entries")
        .select("session_id, sessions!inner(is_active)")
        .eq("player_id", user.id)
        .eq("sessions.is_active", true)
        .in("status", ["waiting", "drafted", "on_deck", "playing"])
        .limit(1)
        .single();

      if (activeEntry) {
        redirect(loginStartPath(`/play/${activeEntry.session_id}`));
      }

      // Has auth + profile but no active session — go to session picker.
      redirect(loginStartPath("/play"));
    }
    // else: authed but profileless → fall through to render the form (recovery).
  }

  return (
    <main className="flex min-h-dvh flex-col items-center justify-start bg-cc-bg px-6 py-8 sm:justify-center">
      <div className="w-full max-w-sm sm:max-w-md space-y-3 text-center">
        {/* Branding */}
        <div className="space-y-1.5">
          <div
            className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl
                          bg-cc-amber text-cc-btn-on-accent ring-4 ring-cc-amber/20"
          >
            <BadmintonRacketIcon className="h-7 w-7" />
          </div>
          <h1 className="truncate text-3xl font-black tracking-tight text-cc-t1">
            Badminton Queue
          </h1>
          <p className="text-sm text-cc-t2 leading-relaxed">
            Create a player profile, then scan your organizer&apos;s session QR to join the queue.
          </p>
        </div>

        {authError && (
          <p
            role="alert"
            className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
          >
            {authError}
          </p>
        )}

        {/* Login Form */}
        <LoginForm next={next || undefined} />
      </div>
    </main>
  );
}

// ─────────────────────────────────────────────────────────────
// Badminton Racket Icon
// ─────────────────────────────────────────────────────────────
// Custom SVG — no Lucide equivalent exists.
// Key proportions that read as "racket, not paddle":
//   • Oval head ≈ 40 % of total height
//   • V-shaped throat section ≈ 18 %
//   • Long narrow handle ≈ 42 %
// A clipPath constrains the string grid to the oval so lines
// don't bleed outside the head outline.
// ─────────────────────────────────────────────────────────────

// ─────────────────────────────────────────────────────────────
// Badminton Racket Icon — 45° Lucide-style line-art
// ─────────────────────────────────────────────────────────────
// Design principles (from .impeccable.md — grounded, confident, gym-smart):
//   • Icons SUGGEST the object — they don't replicate it at small scale
//   • At 28px rendered, a 3×3 string grid = visual noise; a single cross
//     inside the oval reads instantly as "string bed"
//   • Badminton-specific proportions: tall narrow oval (not round like tennis),
//     clear V-throat, long handle with curved butt cap
//   • Entire group rotated 45° CW → head upper-right, handle lower-left
//     = "action pose" read immediately as sports equipment, not household object
//   • strokeWidth 1.5 outer / 1.0 strings — same language as Lucide icons
//   • No clipPath — no ID collision risk when rendered multiple times
// ─────────────────────────────────────────────────────────────

function BadmintonRacketIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      {/* Rotate CW 45°: head → upper-right, handle → lower-left */}
      <g transform="rotate(45, 12, 12)">
        {/* ── Head: tall narrow oval, distinctly badminton not tennis ── */}
        <ellipse cx="12" cy="5.5" rx="3.5" ry="4.5" />

        {/* ── Strings: single cross reads as string bed at icon size ── */}
        {/* At 28px, 9 lines inside an 8px oval = noise; cross = clarity  */}
        <g strokeWidth="1">
          {/* Centre vertical — along racket axis */}
          <line x1="12" y1="1.2" x2="12" y2="9.8" />
          {/* Centre horizontal — across widest point */}
          <line x1="8.7" y1="5.5" x2="15.3" y2="5.5" />
        </g>

        {/* ── Throat: V narrows from head edge to shaft ── */}
        <line x1="9.8" y1="9.8" x2="11.2" y2="13.5" />
        <line x1="14.2" y1="9.8" x2="12.8" y2="13.5" />

        {/* ── Handle: parallel rails, slight outward flare ── */}
        <line x1="11.2" y1="13.5" x2="10.7" y2="21.5" />
        <line x1="12.8" y1="13.5" x2="13.3" y2="21.5" />

        {/* ── Butt cap: curved grip end ── */}
        <path d="M10.7 21.5 Q12 23 13.3 21.5" />
      </g>
    </svg>
  );
}
