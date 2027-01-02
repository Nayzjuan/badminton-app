"use server";

// ============================================================
// Matchup — server action for the player-facing F-01 story
// ============================================================
// The caller never supplies a player id. Authentication comes
// first, then ONE read confirms the caller has a roster seat on
// a PUBLISHED match. Only after that is the personal history RPC
// called; its service-role-only function is the only reader.
//
// Every refusal and every error returns the same { status:
// "unavailable" } shape, so an unpublished match, a missing seat
// and a database failure are indistinguishable to the client.
// ============================================================

import { getAuthenticatedUser } from "@/app/actions/_shared";
import { createServiceClient } from "@/utils/supabase/service";
import { isValidUUID } from "@/lib/validate";
import type { MatchupData } from "@/lib/matchup-story";

export type MatchupResult = { status: "ready"; data: MatchupData } | { status: "unavailable" };

const UNAVAILABLE: MatchupResult = { status: "unavailable" };

export async function getMyMatchup(matchId: string): Promise<MatchupResult> {
  try {
    if (!isValidUUID(matchId)) return UNAVAILABLE;

    const user = await getAuthenticatedUser();
    if (!user) return UNAVAILABLE;

    const db = createServiceClient();

    // Authorize before reading any history: the caller's own seat on a
    // published match. Both conditions are bound to the same row, so an
    // unpublished draft is refused exactly like a match the caller is not in.
    const { data: seat, error: seatError } = await db
      .from("match_players")
      .select("match_id, matches!inner(is_published)")
      .eq("match_id", matchId)
      .eq("player_id", user.id)
      .eq("matches.is_published", true)
      .maybeSingle();

    if (seatError || !seat) return UNAVAILABLE;

    const { data, error } = await db.rpc("get_player_matchup", {
      p_match_id: matchId,
      p_player_id: user.id,
    });

    if (error || !data) return UNAVAILABLE;

    // The RPC's own shape is the contract; a malformed payload is a failed
    // read, not an empty history. Never let it become "first meeting" copy.
    if (typeof data !== "object" || !Array.isArray(data.people)) {
      return UNAVAILABLE;
    }

    return { status: "ready", data: data as MatchupData };
  } catch {
    return UNAVAILABLE;
  }
}
