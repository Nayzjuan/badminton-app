// ============================================================
// O2 — four-search golden master (read-only equivalence test)
// ============================================================
// The fixture at tests/fixtures/four-search-golden.json was generated from the
// PRE-REFACTOR implementation of findFresherFour / findLessRepeatedFour /
// findLeastRematchFour by scripts/generate-four-search-golden.ts. This test
// rebuilds the exact deterministic scenarios and compares observable output:
//   - exact teamA / teamB player-ID order (split orientation matters)
//   - isMixedLevel, null vs proposal
//   - findFresherFour diagnostics counts
//
// Do NOT regenerate this fixture from the refactored implementation. If a
// future intentional behaviour change alters a result, review and regenerate
// deliberately via the generator script.
// ============================================================

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildFourSearchScenarios,
  runFourSearchScenario,
  type FourSearchGoldenEntry,
  type FourSearchGoldenFixture,
} from "../helpers/four-search-scenarios";

const FIXTURE_PATH = join(process.cwd(), "tests/fixtures/four-search-golden.json");

const expected = JSON.parse(readFileSync(FIXTURE_PATH, "utf8")) as FourSearchGoldenFixture;
const scenarios = buildFourSearchScenarios();
const actual: FourSearchGoldenEntry[] = scenarios.map(runFourSearchScenario);

function outcomes(
  pick: (entry: FourSearchGoldenEntry) => FourSearchGoldenEntry["findFresherFour"]
): FourSearchGoldenEntry["findFresherFour"][] {
  return expected.scenarios.map(pick);
}

describe("four-search golden master — pre-refactor equivalence", () => {
  it("matches the fixture for every deterministic scenario", () => {
    expect(expected.meta.scenarioCount).toBe(expected.scenarios.length);
    expect(scenarios).toHaveLength(expected.scenarios.length);
    expect(actual).toEqual(expected.scenarios);
  });

  it("has unique scenario names and a non-vacuous mix of outcomes", () => {
    const names = expected.scenarios.map((e) => e.name);
    expect(new Set(names).size).toBe(names.length);

    const fresher = outcomes((e) => e.findFresherFour);
    const lessRepeated = outcomes((e) => e.findLessRepeatedFour);
    const leastRematch = outcomes((e) => e.findLeastRematchFour);
    for (const results of [fresher, lessRepeated, leastRematch]) {
      expect(results.some((r) => r !== null)).toBe(true);
      expect(results.some((r) => r === null)).toBe(true);
    }

    const diagnostics = expected.scenarios
      .map((e) => e.findFresherFourDiagnostics)
      .filter((d): d is NonNullable<typeof d> => d !== null);
    expect(diagnostics.some((d) => d.triplesEnumerated > 0)).toBe(true);
    expect(diagnostics.some((d) => d.snakeDraftCalls > 0)).toBe(true);
    expect(diagnostics.every((d) => d.snakeDraftCalls <= d.triplesEnumerated)).toBe(true);
    expect(expected.scenarios.some((e) => e.findFresherFourDiagnostics === null)).toBe(true);
  });

  it("covers the required boundary scenarios explicitly", () => {
    const byName = new Map(expected.scenarios.map((e) => [e.name, e]));
    const get = (name: string): FourSearchGoldenEntry => {
      const entry = byName.get(name);
      if (!entry) throw new Error(`missing golden scenario ${name}`);
      return entry;
    };

    // Common exits / degenerate pools
    for (const name of ["crafted-pool-too-small", "crafted-same-four-only"]) {
      const e = get(name);
      expect(e.findFresherFour).toBeNull();
      expect(e.findLessRepeatedFour).toBeNull();
      expect(e.findLeastRematchFour).toBeNull();
    }

    // L +1 games-ahead accepted; +2 rejected
    const lPlus1 = get("crafted-L-games-ahead-plus1");
    expect(lPlus1.findLessRepeatedFour).not.toBeNull();
    expect(lPlus1.findFresherFour).toBeNull();
    expect(lPlus1.findLeastRematchFour).toBeNull();
    expect(get("crafted-L-games-ahead-over").findLessRepeatedFour).toBeNull();

    // M strict rematch: fewer accepted, equal rejected, zero early exit
    expect(get("crafted-M-strict-fewer").findLeastRematchFour).not.toBeNull();
    expect(get("crafted-M-strict-equal").findLeastRematchFour).toBeNull();
    expect(get("crafted-M-no-rematch").findLeastRematchFour).toBeNull();

    // F wait-slack and overlap boundaries
    expect(get("crafted-F-wait-slack-accepted").findFresherFour).not.toBeNull();
    expect(get("crafted-F-wait-slack-rejected").findFresherFour).toBeNull();
    expect(get("crafted-F-overlap-boundary").findFresherFour).not.toBeNull();

    // L over-cap equality rejects
    expect(get("crafted-L-overcap-equal").findLessRepeatedFour).toBeNull();

    // L/M cost ties are resolved deterministically (fixture pins the winner)
    expect(get("crafted-L-cost-tie").findLessRepeatedFour).not.toBeNull();
    expect(get("crafted-M-cost-tie").findLeastRematchFour).not.toBeNull();

    // Red-Zone served member preserved
    const rz = get("crafted-redzone-served").findLeastRematchFour;
    expect(rz).not.toBeNull();
    expect([...(rz?.teamA ?? []), ...(rz?.teamB ?? [])]).toContain("rz");

    // snakeDraft null / usedCapOverride both produce no proposal
    for (const name of ["crafted-last-partners-all", "crafted-snake-used-cap-override"]) {
      const e = get(name);
      expect(e.findFresherFour).toBeNull();
      expect(e.findLessRepeatedFour).toBeNull();
      expect(e.findLeastRematchFour).toBeNull();
    }
  });
});
