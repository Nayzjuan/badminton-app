// ============================================================
// Club Night Recap — /c/[clubSlug]/recap/[sessionId]
// ============================================================
// PUBLIC by link: this route sits outside the (app) and (full) route
// groups on purpose, because those require club membership. Only the
// club root layout's slug → club 404 applies; loadNightRecap does the
// session↔club cross-check and refuses open/in-flight sessions.
// The recap is a read of stored rows (no writes, closeSession untouched).
// ============================================================

import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { loadNightRecap } from "@/lib/night-recap-data";
import { NightRecapView } from "@/components/recap/night-recap-view";

export const metadata: Metadata = {
  title: "Night Recap",
  description: "Players, matches, points and the standout feats from a club badminton night.",
  robots: { index: false, follow: false },
};

interface PageProps {
  params: Promise<{ clubSlug: string; sessionId: string }>;
}

export default async function ClubNightRecapPage({ params }: PageProps) {
  const { clubSlug, sessionId } = await params;
  const data = await loadNightRecap(sessionId, clubSlug);
  if (!data) notFound();
  return <NightRecapView data={data} />;
}
