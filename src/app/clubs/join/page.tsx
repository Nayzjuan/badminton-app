// ============================================================
// Accept club invite — /clubs/join?invite=<token>
// ============================================================

import Link from "next/link";
import { redirect } from "next/navigation";
import { createServerSupabaseClient } from "@/utils/supabase/server";
import { JoinClubPanel } from "@/components/clubs/join-club-panel";
import { SignOutButton } from "@/components/sign-out-button";

type SearchParamValue = string | string[] | undefined;

export default async function JoinClubPage({
  searchParams,
}: {
  searchParams: Promise<{ invite?: SearchParamValue }>;
}) {
  const { invite: rawInvite } = await searchParams;
  // Repeated query params arrive as an array; take the first string.
  const invite = Array.isArray(rawInvite) ? rawInvite[0] : rawInvite;

  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const returnPath = `/clubs/join?invite=${invite ?? ""}`;
  // Preserve the invite through login so the player lands back here.
  if (!user) redirect(`/?next=${encodeURIComponent(returnPath)}`);

  // A stale cookie whose profile was removed cannot redeem an invite (the
  // membership row references profiles). Route through the root recovery form
  // — it can recreate the profile — with the invite still preserved.
  const { data: profile } = await supabase
    .from("profiles")
    .select("id")
    .eq("id", user.id)
    .maybeSingle();
  if (!profile) redirect(`/?next=${encodeURIComponent(returnPath)}`);

  return (
    <div className="min-h-dvh bg-cc-bg">
      <div className="mx-auto flex max-w-md flex-col px-4 py-12">
        {invite ? (
          <JoinClubPanel token={invite} />
        ) : (
          <div className="clip-cut border border-cc-border bg-cc-bg-2 px-6 py-10 text-center">
            <p className="font-command text-sm font-semibold uppercase tracking-wide text-cc-t1">
              No invite token
            </p>
            <p className="mt-1 text-xs text-cc-t3">This page needs a valid invite link.</p>
            <Link
              href="/clubs"
              className="mt-4 inline-block text-xs font-semibold text-cc-accent-text underline underline-offset-2"
            >
              Go to your clubs
            </Link>
          </div>
        )}

        <div className="mt-6 flex justify-center">
          <SignOutButton variant="text" />
        </div>
      </div>
    </div>
  );
}
