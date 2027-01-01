// ============================================================
// MATCHMAKING_DRAFT_TOTAL_CAP — opt-in draft-mode total pending budget (DTC)
// ============================================================
// DTC-1   flag is explicit-on only (same convention as MATCHMAKING_REMATCH_DEFER)
// DTC-2   default (flag off) planSlots is byte-for-byte the old behaviour
// DTC-3   flag on + draft mode: total pending (published on-deck + drafts + held)
//         is bounded by the dynamic 3/5/6 cap
// DTC-4   flag on never changes auto-publish mode (published-or-held cap already)
// DTC-5   organizer override still bounds UNPUBLISHED drafts independently:
//         one published on-deck match does not consume an override of 1
// DTC-6   the total budget binds before the override when published rows make
//         totalPending >= dynamicCap
// DTC-7   dynamic cap thresholds (24 waiting -> 3, 25 -> 5, 30 -> 6) drive the total budget
// DTC-8   an UNREADY held draft is excluded from draftCount but counts in totalPending
//         (it still reserves players); a ready held draft counts in both
// DTC-9   normal draft-mode override behaviour is unchanged when flag on and pending is empty
// ============================================================
import { describe, it, expect } from "vitest";
import { isDraftTotalCapEnabled, planSlots, type PendingCapRow } from "@/lib/matchmaking-slots";

const row = (over: Partial<PendingCapRow> = {}): PendingCapRow => ({
  is_published: false,
  is_held: false,
  held_ready_at: null,
  ...over,
});

const unpublished = row();
const published = row({ is_published: true });
const heldReady = row({ is_held: true, held_ready_at: "2026-01-01T00:00:00Z" });
const heldUnready = row({ is_held: true, held_ready_at: null });

describe("MATCHMAKING_DRAFT_TOTAL_CAP", () => {
  it("DTC-1: explicit 'on' only", () => {
    expect(isDraftTotalCapEnabled("on")).toBe(true);
    expect(isDraftTotalCapEnabled(" ON ")).toBe(true);
    for (const v of [undefined, "", "off", "false", "0", "1", "true", "yes"]) {
      expect(isDraftTotalCapEnabled(v), String(v)).toBe(false);
    }
  });

  it("DTC-2: default (flag off) is unchanged", () => {
    const pending = [unpublished, published, heldUnready];
    const off = planSlots({
      waitingCount: 10,
      override: null,
      autoPublish: false,
      pendingRows: pending,
    });
    expect(off).toMatchObject({
      dynamicCap: 3,
      effectiveCap: 3,
      draftCount: 1,
      totalPending: 3,
      slotsAvailable: 2,
    });
    const explicitOff = planSlots({
      waitingCount: 10,
      override: null,
      autoPublish: false,
      pendingRows: pending,
      draftTotalCap: false,
    });
    expect(explicitOff).toEqual(off);
  });

  it("DTC-3: flag on + draft mode bounds total pending by dynamic cap", () => {
    // 3 waiting rows: 1 draft, 1 published, 1 unready held => draftCount 1, total 3.
    const on = planSlots({
      waitingCount: 10,
      override: null,
      autoPublish: false,
      pendingRows: [unpublished, published, heldUnready],
      draftTotalCap: true,
    });
    expect(on).toMatchObject({ dynamicCap: 3, draftCount: 1, totalPending: 3, slotsAvailable: 0 });

    // 25 waiting => dynamic 5; 2 published on-deck => 3 slots left.
    const five = planSlots({
      waitingCount: 25,
      override: null,
      autoPublish: false,
      pendingRows: [published, published],
      draftTotalCap: true,
    });
    expect(five).toMatchObject({ dynamicCap: 5, effectiveCap: 5, slotsAvailable: 3 });
  });

  it("DTC-4: flag on is ignored in auto-publish mode", () => {
    const rows = [published, unpublished, heldUnready];
    const off = planSlots({
      waitingCount: 10,
      override: null,
      autoPublish: true,
      pendingRows: rows,
    });
    const on = planSlots({
      waitingCount: 10,
      override: null,
      autoPublish: true,
      pendingRows: rows,
      draftTotalCap: true,
    });
    expect(off.draftCount).toBe(2); // published + held
    expect(on).toEqual(off);
  });

  it("DTC-5: override still bounds unpublished drafts; a published on-deck match does not consume it", () => {
    const on = planSlots({
      waitingCount: 10,
      override: 1,
      autoPublish: false,
      pendingRows: [published], // 1 on-deck, 0 unpublished
      draftTotalCap: true,
    });
    // old naive 'count published against existing cap' would give 0 here.
    expect(on).toMatchObject({
      effectiveCap: 1,
      draftCount: 0,
      totalPending: 1,
      slotsAvailable: 1,
    });

    const override2 = planSlots({
      waitingCount: 10,
      override: 2,
      autoPublish: false,
      pendingRows: [published],
      draftTotalCap: true,
    });
    expect(override2).toMatchObject({
      effectiveCap: 2,
      draftCount: 0,
      totalPending: 1,
      slotsAvailable: 2,
    });
  });

  it("DTC-6: total budget binds before the override when published rows fill the dynamic cap", () => {
    // dynamic 3, override 2, 2 published on-deck => draftSlots 2 but totalSlots 1.
    const r = planSlots({
      waitingCount: 10,
      override: 2,
      autoPublish: false,
      pendingRows: [published, published],
      draftTotalCap: true,
    });
    expect(r).toMatchObject({ effectiveCap: 2, draftCount: 0, totalPending: 2, slotsAvailable: 1 });
  });

  it("DTC-7: dynamic 3/5/6 thresholds drive the total budget", () => {
    const rows4 = [published, published, published, published];
    expect(
      planSlots({
        waitingCount: 24,
        override: null,
        autoPublish: false,
        pendingRows: rows4,
        draftTotalCap: true,
      }).slotsAvailable
    ).toBe(0); // dynamic 3
    expect(
      planSlots({
        waitingCount: 25,
        override: null,
        autoPublish: false,
        pendingRows: rows4,
        draftTotalCap: true,
      }).slotsAvailable
    ).toBe(1); // dynamic 5
    expect(
      planSlots({
        waitingCount: 30,
        override: null,
        autoPublish: false,
        pendingRows: rows4,
        draftTotalCap: true,
      }).slotsAvailable
    ).toBe(2); // dynamic 6
  });

  it("DTC-8: unready held drafts count in totalPending but not draftCount; ready held drafts count in both", () => {
    const unready = planSlots({
      waitingCount: 10,
      override: null,
      autoPublish: false,
      pendingRows: [heldUnready, heldUnready, heldUnready],
      draftTotalCap: true,
    });
    expect(unready).toMatchObject({ draftCount: 0, totalPending: 3, slotsAvailable: 0 });

    const ready = planSlots({
      waitingCount: 10,
      override: null,
      autoPublish: false,
      pendingRows: [heldReady],
      draftTotalCap: true,
    });
    expect(ready).toMatchObject({ draftCount: 1, totalPending: 1, slotsAvailable: 2 });
  });

  it("DTC-9: empty pending pool with flag on keeps normal draft override behaviour", () => {
    const r = planSlots({
      waitingCount: 10,
      override: 2,
      autoPublish: false,
      pendingRows: [],
      draftTotalCap: true,
    });
    expect(r).toMatchObject({
      dynamicCap: 3,
      effectiveCap: 2,
      draftCount: 0,
      totalPending: 0,
      slotsAvailable: 2,
    });
  });
});
