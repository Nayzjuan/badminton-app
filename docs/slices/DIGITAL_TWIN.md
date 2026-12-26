# How Digital Twin, sandbox, and replay work

Present-tense description of implemented behaviour. **Twin:** `digital-twin/`. **UI previews:** `src/app/sandbox/`. **Replay:** `scripts/replay/`, `scripts/replay-sessions.ts`. **Production algorithm:** `docs/MATCHMAKING_ENGINE.md` — do not duplicate it here. Index: `docs/FEATURE_MAP.md`.

This file does not propose changes. It describes the code on this tree.

---

## 1. Three tools

```mermaid
flowchart LR
  Prod[matchmaking-core.ts] --> Replay[replaySession]
  Prod -. extract reads .-> Twin[extract.ts → manifest.json]
  Twin --> Docs["/engine pages"]
  Mock[runMockEngine] --> TwinUI["twin /sandbox"]
  Fixtures[src/app/sandbox] --> ProdUI[real React components]
```

| Tool | Runs | Uses production `composeEngineProposal`? |
|---|---|---|
| Digital Twin `/engine` | Astro static docs | No — describes it |
| Twin `/sandbox` | In-browser demo | **No** — `runMockEngine` (greedy 4-pack) |
| `src/app/sandbox/*` | Next.js preview routes | No engine |
| `replaySession` | Node CLI | **Yes** |

---

## 2. Digital Twin

Astro 5 app in `digital-twin/`. Extract (`digital-twin/scripts/extract.ts`) reads host `src/` (types, constants, actions, migrations, coverage) and writes `digital-twin/src/data/manifest.json` only. Watch: `watch.ts`. Tokens: `sync-design-tokens.ts` (can also edit `APP_MANIFEST.md` prose — a write outside the twin).

Dev: `cd digital-twin && npm run extract && npm run dev` (port 4321). Separate Vercel project from the app.

`/engine` narrates `runEngineInternal` from the manifest. `/sandbox` (`SandboxRoot.tsx`, `runMockEngine` in `digital-twin/src/sandbox/engine/mockMatchmaking.ts`) is **not** the production algorithm.

`marketing-site/` aliases the twin sandbox UI.

---

## 3. Next.js `/sandbox/*`

Ten `"use client"` pages under `src/app/sandbox/` (courtside chrome, held-draft card, organizer header, …). Real components + fixture props. Fake session UUIDs. **No** `NODE_ENV` / `notFound()` guard in those pages or in `src/middleware.ts` — they are reachable if the deploy includes the folder.

These are not `sessions.is_hidden` (E2E infra sessions, slice 2).

---

## 4. Replay

`npx tsx scripts/replay-sessions.ts` → `replay/fetch.ts` + `replay/simulate.ts` + `replay/metrics.ts`. `--refresh` re-reads prod **SELECT-only** into `.replay-cache/` (gitignored). `npm run test:freshness-gate` → `scripts/replay-freshness-gate.ts`.

`replaySession` imports `composeEngineProposal` / `scoreAndSortPool` / `isRedZonePlayer` from `matchmaking-core.ts` and derive helpers from `matchmaking-db.ts` / `matchmaking-slots.ts`. In-memory after the fixture loads.

Documented simplifications (`simulate.ts` header): **no held drafts**; empty rejection memory; default instant compose when a court frees (`draftQueue: false`). `draftQueue: true` is the production-shaped path used by freshness work.

**Not replay:** `scripts/simulate-engine.ts` mutates a hardcoded live `SESSION_ID`. Treat as an ops script, not this harness.

---

## 5. File map

```
rg --files digital-twin/scripts digital-twin/src/sandbox scripts/replay src/app/sandbox
rg -l 'replaySession|runMockEngine|composeEngineProposal' digital-twin scripts tests
```

**Tests:** `tests/unit/freshness-replay-harness.test.ts`, `freshness-gate-predicates.test.ts`, `least-rematch-fallback.test.ts`. Twin extract/Astro is not covered under `tests/`.

---

## 6. Invariants

1. Twin extract writes `manifest.json`, not the production database.
2. Twin sandbox is a mock engine. Replay is the production composer. Do not conflate them.
3. `replay/simulate.ts` has no Supabase client. `replay/fetch.ts` is SELECT + local cache.
4. `scripts/simulate-engine.ts` **does** write prod — keep it off the “safe replay” path.
5. Replay does not measure held-draft / cross-court behaviour (simplification in `simulate.ts`).

---

## 7. Shared seams

Replay **imports** slice 4 modules. Changing `composeEngineProposal` changes replay numbers. Twin `/engine` will lag until `extract` is re-run. Next.js `/sandbox/*` will lag until someone updates fixtures.
