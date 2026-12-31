// ============================================================
// Public Year Wrapped share — /c/[clubSlug]/wrapped/year/[year]/[playerId]
// ============================================================
// Public, read-only, club-scoped. No claim. Guests and non-members have no
// in-app exit, so a pasted link cannot send them through login or launch.
// The data read is the same snapshot the player saw, not a live recomputation.
// ============================================================

import { notFound } from "next/navigation";
import { getPublicYearWrappedData, yearWrappedPublicExit } from "@/lib/year-wrapped-data";
import { YearWrappedShell } from "@/components/year-wrapped/year-wrapped-shell";

interface YearWrappedSharePageProps {
  params: Promise<{ clubSlug: string; year: string; playerId: string }>;
}

export default async function YearWrappedSharePage({ params }: YearWrappedSharePageProps) {
  const { clubSlug, year: yearParam, playerId } = await params;
  const year = Number(yearParam);
  const data = await getPublicYearWrappedData(clubSlug, year, playerId);
  if (!data) notFound();

  const exit = await yearWrappedPublicExit(clubSlug);

  return (
    <YearWrappedShell
      data={data}
      autoStart
      viewerMode="public"
      exitHref={exit?.href}
      exitLabel={exit?.label}
    />
  );
}
