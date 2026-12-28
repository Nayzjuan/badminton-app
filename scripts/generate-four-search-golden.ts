#!/usr/bin/env -S npx tsx
/**
 * Generate / verify the four-search golden fixture (O2 risk mitigation).
 *
 *   npx tsx scripts/generate-four-search-golden.ts
 *   npx tsx scripts/generate-four-search-golden.ts --check
 *
 * The fixture in tests/fixtures/four-search-golden.json was generated from the
 * PRE-REFACTOR implementation of findFresherFour / findLessRepeatedFour /
 * findLeastRematchFour. `--check` re-runs the same scenarios through the current
 * code and exits non-zero if any observable output differs — no file writes.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { format, resolveConfig } from "prettier";
import {
  buildFourSearchGoldenFixture,
  buildFourSearchScenarios,
} from "../tests/helpers/four-search-scenarios";

const FIXTURE_PATH = join(process.cwd(), "tests/fixtures/four-search-golden.json");

async function main(): Promise<void> {
  const fixture = buildFourSearchGoldenFixture();
  const prettierConfig = (await resolveConfig(FIXTURE_PATH)) ?? {};
  const serialized = await format(JSON.stringify(fixture), {
    ...prettierConfig,
    parser: "json",
  });
  const scenarioCount = buildFourSearchScenarios().length;

  if (process.argv.includes("--check")) {
    let existing = "";
    try {
      existing = readFileSync(FIXTURE_PATH, "utf8");
    } catch (err) {
      console.error(`four-search golden: cannot read ${FIXTURE_PATH}:`, err);
      process.exitCode = 1;
      return;
    }
    if (existing !== serialized) {
      console.error(
        `four-search golden: MISMATCH — current outputs differ from the pre-refactor fixture (${FIXTURE_PATH})`
      );
      process.exitCode = 1;
      return;
    }
    console.log(`four-search golden: OK — ${scenarioCount} scenarios match the fixture`);
  } else {
    writeFileSync(FIXTURE_PATH, serialized);
    console.log(`four-search golden: wrote ${scenarioCount} scenarios to ${FIXTURE_PATH}`);
  }
}

void main();
