# Matchmaking simulations (opt-in)

Slow, real-database simulations of full sessions. They are NOT part of unit or
integration CI.

```bash
# local Supabase must be running (`supabase start`); tests/integration/.env is required
npm run test:simulation

# one scenario family
SIM_ONLY=draft-2c-18p npm run test:simulation

# only some seeds (comma-separated)
SIM_SEEDS=1101,1102 npm run test:simulation

# enable MATCHMAKING_DRAFT_TOTAL_CAP for the draft scenarios (paired comparison)
SIM_TOTAL_CAP=on SIM_OUT_DIR=/tmp/sim-results/on npm run test:simulation

# results are written as JSON per config/seed
SIM_OUT_DIR=/tmp/sim-results/off npm run test:simulation
```

## What it does

`draft-cap-fairness.test.ts` drives the real server actions (`toggleAutoMatchmaking`,
`toggleAutoPublish`, `runEngineForSession`, `publishAllDraftMatchesAction`,
`callNextMatch`, `endMatchAction`) against a local Supabase for a 240-minute
session. It advances a simulated clock by shifting the stored timestamps.

Production-shaped settings (per the 2026-09-01 → 2026-12-19 production review):

- `MATCHMAKING_REMATCH_DEFER=on` by default (production has had it on since 2026-12-23).
- Draft mode (`auto_publish=false`) for the production scenarios — 24 of 25 real sessions.
- 2 courts / 18 players (15 of 25 real sessions were 2-court, 15–19 players) and
  4 courts / 35–38 players.
- Realistic organizer delay: a free court waits 0.4–2.8 simulated minutes before
  the organizer publishes drafts / taps Call Next.
- 3 seeds per family; arrivals are staggered like a real night, skills shuffled
  independently of arrival order, game durations 12–20 min.

`MATCHMAKING_DRAFT_TOTAL_CAP=on` is the opt-in #4 experiment: in draft mode, the
engine may not create a new pending match when the TOTAL pending count
(published on-deck + unpublished drafts + held) has reached the engine's own
dynamic cap (3/5/6 by waiting-pool size), while keeping the organizer's
`max_auto_drafts_override` ceiling for the unpublished-draft cap.

Metrics per run: matches, games min/avg/max/σ, wait p50/p90/max, first-game max
wait, consecutive-opponent rate (repo `scripts/replay/metrics.ts`), rematch
matches/pairs, court idle minutes, court fill-delay p50/p90/max, engine event
counts, pool sizes. See the JSON output.

A run also fails if Call Next reports the court unavailable or stuck, or if one
court goes 30 or more simulated minutes without a start while another court
starts a match in that gap.
