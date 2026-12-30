// ============================================================
// Year Wrapped — /c/[clubSlug]/wrapped/year/[year]
// ============================================================
// Self launch/replay. Sits outside (app)/(full) so the member layouts can
// never re-enter the gate. Auth/membership is enforced explicitly here.
// ============================================================

import { notFound, redirect } from "next/navigation";
import { createServerSupabaseClient } from "@/utils/supabase/server";
import { requireClubMembership } from "@/lib/clubs";
import { safeYearWrappedNext } from "@/lib/auth-entry";
import { ensureYearWrappedData } from "@/lib/year-wrapped-data";
import { YearWrappedShell } from "@/components/year-wrapped/year-wrapped-shell";
import { YearWrappedLaunch } from "@/components/year-wrapped/year-wrapped-launch";

type SearchParamValue = string | string[] | undefined;

interface YearWrappedPageProps {
  params: Promise<{ clubSlug: string; year: string }>;
  searchParams: Promise<{
    launch?: SearchParamValue;
    recap?: SearchParamValue;
    next?: SearchParamValue;
  }>;
}

function first(value: SearchParamValue): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function exitLabelFor(nextPath: string): string {
  let pathname = nextPath;
  try {
    pathname = new URL(nextPath, "https://app.invalid").pathname;
  } catch {
    // Keep the original string.
  }
  if (/^\/play\/[^/]+$/.test(pathname) || /^\/c\/[^/]+\/play\/[^/]+$/.test(pathname)) {
    return "Enter session";
  }
  if (pathname === "/play") return "Back to play";
  if (pathname === "/clubs") return "Back to clubs";
  if (pathname === "/leaderboard") return "Back to leaderboard";
  if (pathname.startsWith("/wrapped/") || /^\/c\/[^/]+\/wrapped\//.test(pathname)) {
    return "View Session Wrapped";
  }
  if (pathname === "/") return "Home";
  return "Continue";
}

export default async function YearWrappedPage({ params, searchParams }: YearWrappedPageProps) {
  const { clubSlug, year: yearParam } = await params;
  const query = await searchParams;
  const year = Number(yearParam);
  if (!Number.isInteger(year) || year < 2000 || year > 3000) notFound();

  const launch = first(query.launch);
  const recap = first(query.recap);
  const nextPath = safeYearWrappedNext(first(query.next), "/play");
  const isLaunch = launch === "1" && recap !== "1";
  const exitLabel = exitLabelFor(nextPath);

  const { userId, club } = await requireClubMembership(clubSlug);
  const supabase = await createServerSupabaseClient();
  const { data: profile } = await supabase
    .from("profiles")
    .select("display_name")
    .eq("id", userId)
    .maybeSingle();
  if (!profile) redirect("/");

  if (isLaunch) {
    return (
      <YearWrappedLaunch
        clubSlug={club.slug}
        clubName={club.name}
        year={year}
        playerName={profile.display_name}
        nextPath={nextPath}
        exitLabel={exitLabel}
      />
    );
  }

  const loaded = await ensureYearWrappedData(club, year, userId, profile.display_name);
  if (!loaded.success) {
    redirect(nextPath);
  }

  return (
    <YearWrappedShell data={loaded.data} autoStart exitHref={nextPath} exitLabel={exitLabel} />
  );
}
