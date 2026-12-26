# How organizer, player, TV, and PWA surfaces work

Present-tense description of implemented behaviour. **Path builders:** `src/lib/club-paths.ts`. **Club layouts:** `src/app/c/[clubSlug]/`. **Dashboards:** `src/components/organizer/organizer-dashboard.tsx`, `src/components/player/player-dashboard.tsx`. **TV:** `src/app/tv/[sessionId]/tv-board.tsx`, `src/hooks/use-tv-board.ts`, `src/app/actions/tv.ts` (`getTvData`). **PWA:** `src/app/manifest.ts`, `public/sw.js`, `src/components/serwist-register.tsx`. Routing/membership gates: `docs/slices/CLUB_IDENTITY.md`. Realtime wiring: `docs/slices/REALTIME.md`. Index: `docs/FEATURE_MAP.md`.

This file does not propose changes. It describes the code on this tree. Business rules of queue, engine, score, and close live in those slices — this file is **shell and chrome**.

---

## 1. Route tree

Canonical night is `/c/[clubSlug]/…`.

| Group | Routes | Gate / chrome |
|---|---|---|
| Root `/c/[slug]` | 404 on unknown slug | No auth |
| `(full)` | `play/[sessionId]`, `organizer` hub, `organizer/[sessionId]` | Membership + rename; dashboards have their own headers. Multi-club members still get a slim sticky `ClubSwitcher`. |
| `(app)` | lobby, `admin`, `leaderboard` | Membership + rename + `ClubChromeNav` / switcher |
| Public | `join`, `tv/[sessionId]`, `wrapped/[sessionId]/[playerId]` | No membership |

Legacy `/play/[sessionId]` and `/organizer/[sessionId]` are Next `redirect()` shims to `clubPlay` / `clubOrganizer` (slice 1). Share URLs: `/j/[sessionId]`, `/o/[token]`.

TV exists twice: public `/tv/[sessionId]` (printed links) and `/c/[slug]/tv/[sessionId]` (in-app; session must belong to that club). Wrapped is the same split: public `/wrapped/[sessionId]/[playerId]` and `/c/[slug]/wrapped/...`.

There is **no** `kiosk` route and **no** Fullscreen API usage in `src/`. The dedicated display is `TvBoard` (`h-screen w-screen`).

---

## 2. Organizer dashboard

`OrganizerDashboard` + `useOrganizerDashboard` / `useOrganizerData` / `useSwapState`. Tabs: `courts | queue | monitor | history | leaderboard`.

Live board server page: `src/app/c/[clubSlug]/(full)/organizer/[sessionId]/page.tsx` — closed night → recap, not the command center. Hub: `OrganizerEntry` on `/c/[slug]/organizer`.

Children (chrome, not rules): `OrganizerSessionHeader` (TV link), `OnDeckPanel`, `ActiveCourts`, `QueueControl`, `WaitTimeMonitor`, `MatchHistoryPanel`, `LeaderboardPage` (`organizer-panel`), `SwapSheet`, share dialogs, `courtside-chrome`.

**Font seam.** `src/app/organizer/layout.tsx` loads Chakra Petch (`--font-chakra`, `font-command`) for **legacy** `/organizer/*`. Club `(full)` organizer does **not** wrap that layout — `font-command` falls back to Inter (`globals.css`).

---

## 3. Player dashboard

`PlayerDashboard` + `useQueue` / `usePlayerMatch` / `useSessionData` / `useMatchAlerts`. Tabs: `status | courts | waitlist | leaderboard`. Mobile-first `md:max-w-md`. Ended session: server page sends them to Wrapped or lobby.

Children: `MyStatusTab`, `LiveCourtsTab`, `WaitlistTab`, `ScoreInputCard`, `MatchAlertPresence`, `NotificationEnrollment`, `InstallPrompt`.

`/play` (no session) is history + session picker, not `PlayerDashboard`.

---

## 4. TV

`TvBoard` + `useTvBoard`; SSR seed `getTvData`. Read-only match rows: `in_progress` and **published `pending`** (`TvMatch.status` is `"in_progress" | "pending"` — not queue `on_deck`). No mutations. Theme toggle + `LiveClock`.

---

## 5. PWA

| Piece | Where |
|---|---|
| Manifest | `src/app/manifest.ts` — `display: standalone`, `start_url: /play` |
| SW | `public/sw.js` via `SerwistRegister`. Precache `/offline`. Network-only Supabase / POST / `/_next/data`. Kill: `NEXT_PUBLIC_KILL_SW`, `?clear_sw=1` |
| Offline page | `src/app/offline/page.tsx` — static; no queue |
| Nav | `PwaNavBar` — root layout `pb-12`; hidden on some paths (Wrapped) |
| Install / iOS push | `install-detection.ts`, `InstallPrompt`, `NotificationEnrollment` |

Root fonts: Inter, Barlow Condensed, JetBrains Mono (`src/app/layout.tsx`).

---

## 6. File map

```
rg --files src/app/c src/app/tv src/app/play src/app/organizer src/components/organizer src/components/player
rg -l 'OrganizerDashboard|PlayerDashboard|TvBoard|PwaNavBar|SerwistRegister' src tests
```

**Tests:** `tests/unit/use-organizer-dashboard.test.ts`, `organizer-entry.test.tsx`, `courtside-chrome.test.tsx`, `install-detection.test.ts`, `use-club-slug.test.ts`. No dedicated `tv-board.tsx` / `player-dashboard.tsx` unit files.

Sandbox UI previews (`src/app/sandbox/*`) are slice 9.

---

## 7. Invariants

1. Club `(full)` dashboards are member-gated; TV and join are not.
2. Closed sessions do not render the live organizer command center.
3. TV is display-only. Do not add mutations there.
4. SW must never cache Supabase responses or POST bodies.
5. `start_url` is `/play`, which then resolves the player’s primary club (slice 1).

---

## 8. Shared seams

Layouts call `requireClubMembership` / `enforceRenameGateForUser` (slice 1). Dashboards subscribe via slice 8. Actions they invoke belong to slices 2–6.
