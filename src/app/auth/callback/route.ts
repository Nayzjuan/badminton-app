// ============================================================
// /auth/callback — OAuth (PKCE) redirect handler
// ============================================================
// Completes the Google handoff started by signInWithGoogle / linkWithGoogle:
//   • error_code=identity_already_exists + intent=link → stash the guest
//     id, send them through a fresh Google sign-in, then merge guest play
//     onto the keeper (merge_guest_play_into_profile — keeper name stays).
//   • intent=link (success) → upgrade of the current anonymous user.
//     exchange + NO-OP on the profile (display_name preserved).
//   • else (fresh sign-in) → exchange, then finalise the OAuth stub.
//     requiresRename → /rename?next=.
// ============================================================

import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { createServerSupabaseClient } from "@/utils/supabase/server";
import { ensureOAuthProfile, oauthPostLoginPath } from "@/lib/oauth-provision";
import { ensureClubMembership } from "@/lib/clubs";
import { safeNext } from "@/lib/safe-next";
import { mergeGuestPlayIntoKeeper } from "@/lib/oauth-guest-merge";
import { loginStartPath } from "@/lib/auth-entry";
import {
  OAUTH_MERGE_COOKIE,
  OAUTH_MERGE_MAX_AGE_SEC,
  createMergeToken,
  readMergeToken,
} from "@/lib/oauth-merge";

export const dynamic = "force-dynamic";

function clearMergeCookie(res: NextResponse): NextResponse {
  res.cookies.set({ name: OAUTH_MERGE_COOKIE, value: "", path: "/", maxAge: 0 });
  return res;
}

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const origin = url.origin;
  const code = url.searchParams.get("code");
  const errorCode = url.searchParams.get("error_code");
  const intent = url.searchParams.get("intent");
  const mergeRequested = url.searchParams.get("merge") === "1";
  const rawNext = url.searchParams.get("next");
  const next = safeNext(rawNext);
  // Preserve an explicit, safe return target across OAuth failures so a
  // QR/invite scan doesn't lose its context. The default fallback (`/clubs`)
  // is intentionally not forwarded.
  const preservedNext = rawNext ? safeNext(rawNext, "") : "";
  const clubSlug = url.searchParams.get("club");

  const redirectRootError = (error: string): NextResponse => {
    const params = new URLSearchParams({ error });
    if (preservedNext) params.set("next", preservedNext);
    return NextResponse.redirect(`${origin}/?${params.toString()}`);
  };
  const redirectWithError = (path: string, error: string): NextResponse => {
    const dest = new URL(path, origin);
    dest.searchParams.set("error", error);
    return NextResponse.redirect(dest.toString());
  };

  if (errorCode === "identity_already_exists") {
    if (intent === "link") {
      const supabase = await createServerSupabaseClient();
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (user) {
        const res = NextResponse.redirect(
          `${origin}/auth/continue-google?next=${encodeURIComponent(next)}`
        );
        res.cookies.set({
          name: OAUTH_MERGE_COOKIE,
          value: createMergeToken(user.id),
          httpOnly: true,
          secure: process.env.NODE_ENV === "production",
          sameSite: "lax",
          path: "/",
          maxAge: OAUTH_MERGE_MAX_AGE_SEC,
        });
        return res;
      }
    }
    return intent === "link" && preservedNext
      ? redirectWithError(preservedNext, "already_linked")
      : redirectRootError("already_linked");
  }

  if (url.searchParams.get("error") || !code) {
    return redirectRootError("oauth");
  }

  const supabase = await createServerSupabaseClient();
  const { error } = await supabase.auth.exchangeCodeForSession(code);
  if (error) {
    return redirectRootError("oauth");
  }

  if (intent === "link" && !mergeRequested) {
    // Linking is an in-session account upgrade, not a fresh login entry.
    // It must return straight to the already-safe next target (the live
    // session) without ever entering the Year Wrapped gate.
    return NextResponse.redirect(`${origin}${next}`);
  }

  let requiresRename = false;
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (user) {
    const provisioned = await ensureOAuthProfile(user.id, {
      full_name: user.user_metadata?.full_name ?? null,
      name: user.user_metadata?.name ?? null,
      email: user.email ?? user.user_metadata?.email ?? null,
    });
    requiresRename = provisioned.requiresRename;
    if (clubSlug) await ensureClubMembership(clubSlug, user.id);

    const jar = await cookies();
    const guestId = readMergeToken(jar.get(OAUTH_MERGE_COOKIE)?.value);
    if (guestId && guestId !== user.id) {
      await mergeGuestPlayIntoKeeper(guestId, user.id);
    }
  }

  // continue-google marks its second OAuth hop with merge=1 after an
  // identity_already_exists link collision. That hop is still an in-session
  // account link: return to the original destination after the guest merge.
  const dest =
    mergeRequested || intent === "link"
      ? next
      : oauthPostLoginPath(loginStartPath(next), requiresRename);
  return clearMergeCookie(NextResponse.redirect(`${origin}${dest}`));
}
