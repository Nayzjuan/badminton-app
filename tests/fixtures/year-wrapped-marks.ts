// ============================================================
// E2E-only Year Wrapped view marker
// ============================================================
// Synthetic QA accounts (bots, sandbox players, the organizer bot) must not
// be interrupted by the Year Wrapped launch gate when the live-deployment E2E
// suite runs. This is test bootstrap, never app runtime. A new E2E test that
// wants to exercise the Wrapped should use an account that is not passed
// through this helper (or delete its view row).
//
// Rows are inserted for every publication, including a scheduled future one,
// so bots are already exempt when the release boundary arrives. Missing-table
// errors are ignored so an E2E run against a pre-migration deployment still
// behaves as it did before the feature.
// ============================================================

import type { SupabaseClient } from "@supabase/supabase-js";

function isMissingTable(message: string): boolean {
  return /does not exist|schema cache|relation .*year_wrapped/i.test(message);
}

export async function markYearWrappedSeenForUser(
  db: SupabaseClient,
  userId: string
): Promise<void> {
  const { data: publications, error: publicationError } = await db
    .from("year_wrapped_publications")
    .select("club_id, year");
  if (publicationError) {
    if (isMissingTable(publicationError.message)) return;
    throw new Error(`[e2e] Could not read year_wrapped_publications: ${publicationError.message}`);
  }
  if (!publications || publications.length === 0) return;

  const rows = publications.map((p) => ({
    player_id: userId,
    club_id: p.club_id as string,
    year: p.year as number,
  }));
  const { error: viewError } = await db
    .from("year_wrapped_views")
    .upsert(rows, { onConflict: "player_id,club_id,year", ignoreDuplicates: true });
  if (viewError && !isMissingTable(viewError.message)) {
    throw new Error(`[e2e] Could not mark Year Wrapped seen for ${userId}: ${viewError.message}`);
  }
}
