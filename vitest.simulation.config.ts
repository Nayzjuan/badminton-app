// ============================================================
// Vitest config — opt-in matchmaking simulations
// ============================================================
// NOT run by unit-tests.yml or integration-tests.yml. These runs drive the real
// server actions against a real (local) Supabase for minutes at a time, so they
// are opt-in only:
//
//   npm run test:simulation                    # all scenarios
//   SIM_ONLY=draft-2c-18p npm run test:simulation
//   SIM_TOTAL_CAP=on npm run test:simulation   # enable MATCHMAKING_DRAFT_TOTAL_CAP
//
// Requires a running local Supabase (`supabase start`) and tests/integration/.env.
// ============================================================
import { defineConfig } from "vitest/config";
import path from "path";

export default defineConfig({
  test: {
    environment: "node",
    globals: true,
    include: ["simulations/**/*.test.ts"],
    setupFiles: ["./tests/integration/setup.ts"],
    globalSetup: ["./tests/integration/global-setup.ts"],
    // A 240-minute simulated session executes hundreds of real DB round trips.
    testTimeout: 1_800_000,
    hookTimeout: 60_000,
    pool: "forks",
    fileParallelism: false,
    reporters: ["verbose"],
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
      "server-only": path.resolve(__dirname, "./tests/setup/server-only-stub.ts"),
    },
  },
});
