// ============================================================
// Public Year Wrapped share — /c/[clubSlug]/wrapped/year/[year]/[playerId]
// ============================================================
// Public, read-only, club-scoped. No claim and no requester state. Mirrors
// the existing public Session Wrapped contract; the data read is the same
// snapshot the player saw, not a live recomputation.
// ============================================================

import { notFound } from "next/navigation";
import { getPublicYearWrappedData } from "@/lib/year-wrapped-data";
import { YearWrappedShell } from "@/components/year-wrapped/year-wrapped-shell";

interface YearWrappedSharePageProps {
  params: Promise<{ clubSlug: string; year: string; playerId: string }>;
}

export default async function YearWrappedSharePage({ params }: YearWrappedSharePageProps) {
  const { clubSlug, year: yearParam, playerId } = await params;
  const year = Number(yearParam);
  const data = await getPublicYearWrappedData(clubSlug, year, playerId);
  if (!data) notFound();

  return (
    <YearWrappedShell
      data={data}
      autoStart
      viewerMode="public"
      exitHref="/"
      exitLabel="Open Badminton Queue"
    />
  );
}
