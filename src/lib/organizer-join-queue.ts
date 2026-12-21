// ============================================================
// Organizer Join Queue CTA — idle-only predicate
// ============================================================
// Match Control's queue list is v_queue_full_with_wait_time, which is
// waiting / drafted / on_deck only. A playing organizer drops off that
// list while still on the court roster, so "not in the queue array" is
// not "idle". Hide the banner unless both sources agree they can join.
// ============================================================

export function shouldShowOrganizerJoinQueue(input: {
  organizerPlayerId: string | undefined;
  hasJoinHandler: boolean;
  /** player_ids currently in the Match Control queue list. */
  queuePlayerIds: readonly string[];
  /** player_ids on any pending (draft/on-deck) or in_progress roster. */
  rosterPlayerIds: readonly string[];
  /**
   * Single-source membership from the organizer's own `queue_entries` row across
   * ALL statuses — including `playing`, which the Match Control view omits.
   * Optional: callers that only have the view keep the original behaviour.
   */
  organizerHasQueueEntry?: boolean;
}): boolean {
  const id = input.organizerPlayerId;
  if (!id || !input.hasJoinHandler) return false;
  if (input.organizerHasQueueEntry) return false;
  if (input.queuePlayerIds.includes(id)) return false;
  if (input.rosterPlayerIds.includes(id)) return false;
  return true;
}

/** Flatten active-match rosters for shouldShowOrganizerJoinQueue. */
export function rosterPlayerIdsFromMatches(
  matches: readonly { players: readonly { player_id: string }[] }[]
): string[] {
  const ids: string[] = [];
  for (const match of matches) {
    for (const player of match.players) {
      ids.push(player.player_id);
    }
  }
  return ids;
}
