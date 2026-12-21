// ============================================================
// shouldShowOrganizerJoinQueue — idle-only Join Queue CTA
// ============================================================
// Match Control used "not in v_queue_full_with_wait_time" as idle.
// That view omits `playing`, so an organizer on court saw Join Queue.
//
//   OJQ-H1  waiting / drafted / on_deck ids hide the CTA
//   OJQ-H2  roster ids hide it even when the queue list is empty (playing)
//   OJQ-H3  neither set shows it (genuinely idle)
//   OJQ-H4  missing organizerPlayerId / join handler never shows it
//   OJQ-H5  the organizer's own non-left queue row (incl. playing) hides it
// ============================================================

import { describe, it, expect } from "vitest";
import {
  shouldShowOrganizerJoinQueue,
  rosterPlayerIdsFromMatches,
} from "@/lib/organizer-join-queue";

const ORG = "org-1";

function show(over: Partial<Parameters<typeof shouldShowOrganizerJoinQueue>[0]> = {}) {
  return shouldShowOrganizerJoinQueue({
    organizerPlayerId: ORG,
    hasJoinHandler: true,
    queuePlayerIds: [],
    rosterPlayerIds: [],
    ...over,
  });
}

describe("shouldShowOrganizerJoinQueue", () => {
  it("OJQ-H1: a visible queue id (waiting / drafted / on_deck) hides the CTA", () => {
    expect(show({ queuePlayerIds: [ORG] })).toBe(false);
    expect(show({ queuePlayerIds: ["p2", ORG, "p3"] })).toBe(false);
  });

  it("OJQ-H2: a live-roster id hides the CTA when the queue list is empty (playing)", () => {
    expect(show({ queuePlayerIds: [], rosterPlayerIds: [ORG] })).toBe(false);
    expect(show({ queuePlayerIds: ["p2"], rosterPlayerIds: ["p2", ORG] })).toBe(false);
  });

  it("OJQ-H3: not in the list and not on any roster shows the CTA", () => {
    expect(show()).toBe(true);
    expect(show({ queuePlayerIds: ["p2"], rosterPlayerIds: ["p3"] })).toBe(true);
  });

  it("OJQ-H4: missing organizer id or join handler never shows the CTA", () => {
    expect(show({ organizerPlayerId: undefined })).toBe(false);
    expect(show({ hasJoinHandler: false })).toBe(false);
  });

  it("OJQ-H5: the organizer's own non-left queue entry hides the CTA even when the view omits them", () => {
    // `playing` rows are absent from v_queue_full_with_wait_time; the
    // single-source read of queue_entries still says "participating".
    expect(show({ organizerHasQueueEntry: true })).toBe(false);
    expect(show({ organizerHasQueueEntry: true, queuePlayerIds: ["p2"] })).toBe(false);
    expect(show({ organizerHasQueueEntry: false })).toBe(true);
  });
});

describe("rosterPlayerIdsFromMatches", () => {
  it("flattens every pending and in-progress seat", () => {
    expect(
      rosterPlayerIdsFromMatches([
        { players: [{ player_id: "a" }, { player_id: "b" }] },
        { players: [{ player_id: "c" }] },
      ])
    ).toEqual(["a", "b", "c"]);
  });
});
