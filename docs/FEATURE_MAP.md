# Feature map — slice index for review and prompt briefs

This repo’s architecture handbook is `APP_MANIFEST.md` (engineering layers 1–11, via `DOC_INDEX.md`). This file is a **product-feature** index for reviewing and optimizing one slice at a time.

**How to prompt a slice.** Open this map, then open **one** partner document. That brief is the context for the slice: current behaviour, file map, invariants, and shared seams. Do not read `APP_MANIFEST.md` end-to-end. Do not grep the whole tree first. Open a cited source file only when the task is changing that file.

**What a partner document is.** Present-tense description of implemented behaviour, same contract as `docs/MATCHMAKING_ENGINE.md`: sources of truth at the top, symbols not line numbers, `rg` commands not counts, this file does not propose changes. It is a bounded brief, not a code dump. A dump recreates the truncation problem `DOC_INDEX.md` exists to prevent.

**What a partner document is not.** Not a second handbook. Not a changelog. Not a plan. Flag-gated paths describe both the code default and the flag-on behaviour.

**Source of truth for schema:** `src/types/database.ts`. If a partner document and the types disagree, the types win — fix the document.

---

## Slices

| # | Slice | Partner document | Status |
|---|---|---|---|
| 1 | Club, membership, player identity, PIN, OAuth, organizer identity | `docs/slices/CLUB_IDENTITY.md` | Written |
| 2 | Session lifecycle (create, close, scoring, auto-matchmaking / auto-publish toggles, draft cap) | `docs/slices/SESSION_LIFECYCLE.md` | Written |
| 3 | Queue, waiting, pause, checkout | `docs/slices/QUEUE.md` | Written |
| 4 | Matchmaking engine | `docs/MATCHMAKING_ENGINE.md` | Written (existing) |
| 5 | Courts, occupancy, held drafts, publish / Call Next | `docs/slices/COURTS_HELD.md` | Written |
| 6 | Scoring, results, history, Wrapped, leaderboard | `docs/slices/RESULTS.md` | Written |
| 7 | Organizer / player / TV surfaces, kiosk, PWA | `docs/slices/SURFACES.md` | Written |
| 8 | Realtime, broadcast, push | `docs/slices/REALTIME.md` | Written |
| 9 | Digital Twin, sandbox, replay | `docs/slices/DIGITAL_TWIN.md` | Written |

Each partner document is independently reviewed against `src/` before it is treated as ready. Slice 4 already lived at `docs/MATCHMAKING_ENGINE.md`; do not duplicate it under `docs/slices/`.

---

## Shared seams (every slice)

These predicates and columns sit on the boundary of more than one slice. Changing them is never a local edit.

| Seam | Owner slice | Everyone else must treat it as |
|---|---|---|
| `isSessionOrganizer` (`src/app/actions/_shared.ts`) | 1 | The organizer gate. Do not reimplement. Do not import `"use server"` into an RSC page to call it — copy a **local** predicate if a page needs the same three-path check (`src/app/organizer/[sessionId]/page.tsx`). |
| `ensureClubMembership` (`src/lib/clubs.ts`) | 1 | Additive enroll. Failures are a discriminated union; callers that divert must match `reason` by name. Typed passcode (`joinAsCoOrganizer`) and QR (`redeemCoOrganizerInvite`) both enroll before `admit_session_organizer`. |
| `PUBLIC_PROFILE_COLUMNS` / `PUBLIC_SESSION_COLUMNS` (`src/types/database.ts`) | 1 | Browser selects. Never `select("*")` on `profiles` or `sessions` from the anon/authenticated client. |
| `createServiceClient` | — | RLS bypass. Clubs/invites/PIN/passcode/attempts log. Not for ordinary player reads. |
| `sessions.club_id` | 1 + 2 | NOT NULL. Every session belongs to one club. |
| Queue `status` / `is_paused` | 3 | Engine pool (slice 4) and occupancy (slice 5) read these; they do not own the transitions. |
