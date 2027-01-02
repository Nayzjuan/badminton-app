// ============================================================
// Badminton App — TypeScript Interfaces
// Auto-generated from the Supabase PostgreSQL schema (v2).
//
// IMPORTANT: All row types use `type` (not `interface`).
// TypeScript 5.9 treats `interface` as "open" (mergeable),
// which prevents them from satisfying Record<string, unknown>
// in generic constraints — breaking the Supabase client's
// Schema generic. `type` aliases are sealed and work correctly.
// ============================================================

// Provenance value-types live in the pure logic module (single source of
// truth shared by the RPC payloads, the UI, and the unit tests).
import type {
  MatchCreatedMethod,
  MatchClassification,
  MatchEventType,
  MatchPhase,
  MatchEventActorType,
  MatchMovement,
} from "@/lib/match-provenance";
import type { MatchupData } from "@/lib/matchup-story";

export type {
  MatchCreatedMethod,
  MatchClassification,
  MatchEventType,
  MatchPhase,
  MatchEventActorType,
  MatchMovement,
};

// ------------------------------------------------------------
// Enums (mirror the PostgreSQL custom types)
// ------------------------------------------------------------

export type SkillLevel =
  | "beginner"
  | "lower_intermediate"
  | "intermediate"
  | "upper_intermediate"
  | "lower_advanced"
  | "advanced";

/** Ordered array for UI dropdowns and display. Index = numeric level (0-based). */
export const SKILL_LEVELS: { value: SkillLevel; label: string; numeric: number }[] = [
  { value: "beginner", label: "Beginner", numeric: 1 },
  { value: "lower_intermediate", label: "Lower Intermediate", numeric: 2 },
  { value: "intermediate", label: "Intermediate", numeric: 3 },
  { value: "upper_intermediate", label: "Upper Intermediate", numeric: 4 },
  { value: "lower_advanced", label: "Lower Advanced", numeric: 5 },
  { value: "advanced", label: "Advanced", numeric: 6 },
];

/** Convert a SkillLevel enum to its numeric value (1–7). */
export function skillLevelToInt(level: SkillLevel): number {
  const entry = SKILL_LEVELS.find((s) => s.value === level);
  return entry?.numeric ?? 1;
}

export type CourtStatus = "available" | "in_use" | "closed";

export type QueueStatus = "waiting" | "on_deck" | "playing" | "left" | "drafted";

export type MatchStatus = "pending" | "in_progress" | "completed" | "cancelled";

/**
 * @deprecated LEGACY input-only enum. The `matches.origin` COLUMN is dropped by
 * migration 20260617000001. This type survives ONLY because the create RPCs
 * still accept a `p_origin` argument that they map to `created_method`
 * (auto→auto, manual→manual; held drafts hard-set 'held' regardless).
 *
 * Provenance now lives in created_method (immutable birth) + modification_count
 * + the generated final_classification. The old sticky "WHERE origin='auto'"
 * guard is GONE — composition changes now increment modification_count on auto,
 * manual, AND held matches (so manual_modified is trackable). The "modified"
 * value no longer exists as a birth state. Do NOT use this for new analytics.
 */
export type MatchOrigin = "auto" | "manual" | "modified";

export type ScoringFormat = "single" | "best_of_3" | "best_of_5";

export type Team = "a" | "b";

/** club_members.role / club_invites.role — tenancy roles within a club */
export type ClubRole = "owner" | "admin" | "member";

// ------------------------------------------------------------
// Table Row Types  (type aliases — NOT interfaces)
// ------------------------------------------------------------

/** profiles table */
export type Profile = {
  id: string; // uuid — references auth.users
  display_name: string;
  skill_level: SkillLevel;
  pin: string | null; // 4-digit reconnect PIN
  /**
   * VIP tag label shown as a floating badge (e.g. "DEV", "MVP").
   * Set directly in the Supabase dashboard. null = no tag.
   */
  vip_tag: string | null;
  /**
   * VIP theme key that controls the visual treatment (neon/holo).
   * Must match a key in VIP_THEMES from @/lib/vip-config.
   */
  vip_theme: string | null;
  /**
   * Duplicate-name resolution (Scope A). true = this profile is a flagged
   * duplicate that must be renamed at the next login/join before proceeding.
   */
  needs_rename: boolean;
  /**
   * The exact display_name this profile collided on. Persisted so R1 ("cannot
   * reuse the duplicated name") holds even after the canonical sibling is
   * merged/renamed away. null when not flagged.
   */
  collided_name: string | null;
  /** When the duplicate flag was set. null when not flagged. */
  flagged_at: string | null;
  /**
   * First-run Google name confirmation. true = provision assigned a unique
   * derived name that the player has not yet kept-or-changed on /rename.
   * Distinct from needs_rename (which forbids keeping collided_name).
   */
  needs_name_confirm: boolean;
  created_at: string; // ISO 8601 timestamptz
  updated_at: string;
};

/**
 * profiles columns safe to bulk-select for players OTHER than the caller
 * (queue/match participants, teammates, opponents, etc.) — excludes `pin`.
 * profiles RLS SELECT is broadly permissive (leaderboard.ts and the Wrapped
 * share page both read arbitrary profiles unauthenticated by design), so the
 * column list — not the row policy — is what keeps another player's 4-digit
 * reconnect PIN out of the browser response. Use with `pin: null` when
 * constructing a `Profile` object so consumers keep a stable shape.
 */
export const PUBLIC_PROFILE_COLUMNS =
  "id, display_name, skill_level, vip_tag, vip_theme, needs_rename, collided_name, flagged_at, needs_name_confirm, created_at, updated_at" as const;

/**
 * Every `sessions` column except `organizer_passcode` and
 * `co_organizer_invite_token` — the browser/anon-key client's column
 * privilege was locked down to this same set (see
 * 20260701000010_column_lockdown_fix_table_grants.sql and
 * 20260918000000_co_organizer_invite_token.sql), so a bare `select("*")`
 * now throws `permission denied for table sessions`. Use this whenever
 * the caller doesn't need to display those secrets.
 */
export const PUBLIC_SESSION_COLUMNS =
  "id, name, created_by, club_id, scoring, is_active, is_auto_matchmaking_on, court_time_limit_minutes, max_auto_drafts_override, auto_publish, is_hidden, created_at, ended_at" as const;

/** player_renames audit table — append-only record of name changes. */
export type PlayerRename = {
  id: string;
  player_id: string;
  old_name: string | null;
  new_name: string;
  reason:
    | "duplicate_flag"
    | "organizer_manual"
    | "self_reconnect"
    | "data_fix_merge"
    | "oauth_confirm"
    | "self_chosen";
  actor_user_id: string | null;
  session_id: string | null;
  created_at: string;
};

/** sessions table */
export type Session = {
  id: string;
  name: string;
  created_by: string; // uuid — references profiles.id
  club_id: string; // uuid — references clubs.id (owning tenant). NOT NULL post Phase-0 migration.
  organizer_passcode: string | null;
  scoring: ScoringFormat;
  is_active: boolean;
  is_auto_matchmaking_on: boolean; // organizer toggle — auto-fill courts on match completion
  court_time_limit_minutes: number | null; // per-session court time cap; null = no limit
  /** Organizer cap on auto-draft generation. null = dynamic (3/5/6 by pool size). 1–5 = ceiling. */
  max_auto_drafts_override: number | null;
  /** Auto-publish mode: when true, engine-generated matches skip the draft gate
   *  and go straight to On Deck (is_published=true). false = manual review. */
  auto_publish: boolean;
  /**
   * Infrastructure sessions (the E2E sandbox, staging) that must never appear
   * in a human-facing session list. NOT access control — the row is still
   * readable by id, which is how the e2e suite drives it.
   */
  is_hidden: boolean;
  /**
   * High-entropy QR admit secret for co-organizers. Distinct from
   * organizer_passcode (typed join) and from the session UUID (player /j/).
   * Column SELECT is revoked from anon/authenticated — only the service
   * role reads it. null on rows minted before the column existed, until
   * an organizer opens the QR (lazy mint).
   */
  co_organizer_invite_token: string | null;
  created_at: string;
  ended_at: string | null;
};

/** Head-to-head record for an exact 2v2 team pairing */
export type H2HRecord = {
  alltime_a: number;
  alltime_b: number;
  session_a: number;
  session_b: number;
};

/** session_organizers table */
export type SessionOrganizer = {
  id: string;
  session_id: string;
  user_id: string;
  granted_at: string;
};

export type SessionNotificationKind =
  | "player_left"
  | "player_checked_out"
  | "player_paused_long"
  | "score_correction";

export type SessionNotificationStatus = "unread" | "read" | "resolved" | "superseded";

export type SessionNotificationPayload = {
  playerName: string;
  cancelledDraft?: boolean;
  actorName?: string | null;
  bucket?: number;
  interrupt?: boolean;
  proposedScoreA?: number;
  proposedScoreB?: number;
  teamANames?: string[];
  teamBNames?: string[];
};

/** session_notifications table (migration 20260818000000) */
export type SessionNotification = {
  id: string;
  session_id: string;
  kind: SessionNotificationKind;
  status: SessionNotificationStatus;
  subject_player_id: string;
  match_id: string | null;
  payload: SessionNotificationPayload;
  resolved_by: string | null;
  resolved_at: string | null;
  created_at: string;
};

export type SessionNotificationInsert = Pick<
  SessionNotification,
  "session_id" | "kind" | "subject_player_id"
> &
  Partial<
    Pick<SessionNotification, "status" | "match_id" | "payload" | "resolved_by" | "resolved_at">
  >;

export type SessionNotificationUpdate = Partial<
  Pick<SessionNotification, "status" | "resolved_by" | "resolved_at" | "payload">
>;

/** session_notices table (migration 20270103010000) */
export type SessionNotice = {
  id: string;
  session_id: string;
  body: string;
  created_by: string | null;
  created_at: string;
  expires_at: string;
  removed_at: string | null;
};

export type SessionNoticeInsert = Pick<SessionNotice, "session_id" | "body" | "expires_at"> &
  Partial<Pick<SessionNotice, "created_by" | "removed_at">>;

export type SessionNoticeUpdate = Partial<
  Pick<SessionNotice, "body" | "expires_at" | "removed_at">
>;

/** courts table */
export type Court = {
  id: string;
  session_id: string;
  name: string;
  status: CourtStatus;
  /** Increments when status changes. Owned by the courts trigger; clients do not write it. */
  status_version: number;
  created_at: string;
};

/** queue_entries table */
export type QueueEntry = {
  id: string;
  session_id: string;
  player_id: string;
  joined_at: string;
  games_played: number;
  status: QueueStatus;
  position: number | null;
  /** Soft-pause: player stays visible but is excluded from matchmaking. */
  is_paused: boolean;
  /** When the organizer paused this row. Null when not paused. */
  paused_at: string | null;
  /** "I'm ready" for the current on-deck call; cleared by DB trigger when the
   *  row leaves on_deck or is paused. */
  ready_at: string | null;
  created_at: string;
};

/** matches table */
export type Match = {
  id: string;
  session_id: string;
  court_id: string | null;
  status: MatchStatus;
  team_a_score: number | null;
  team_b_score: number | null;
  is_mixed_level: boolean;
  sort_order: number | null;
  /** How the match was originally created. Immutable — never overwritten. */
  created_method: MatchCreatedMethod;
  /** Count of composition changes (roster/team) net of undos. 0 = clean. */
  modification_count: number;
  /** Generated 6-value ultimate label (created_method × modified?). Read-only. */
  final_classification: MatchClassification;
  /** True for rows backfilled at the audit cutover (no event trail; floored count). */
  provenance_backfilled: boolean;
  /**
   * Draft Mode — false until the organizer explicitly publishes.
   * Auto-engine matches start as false (drafts hidden from players/TV).
   * Manual matches are inserted with true (bypass draft review).
   */
  is_published: boolean;
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
  // ── Cross-Court Diversity Drafting (held drafts) — migration 20260607000000 ──
  /** Pulled (still-playing) bodies. `[]` = normal draft; exactly one element = held cross-court draft (app write contract). `is_held` itself is generated from any non-empty array. */
  pulled_player_ids: string[];
  /** Source match the pulled body was playing on at hold creation (source must be in_progress then); remains set after the source completes/cancels so readiness can be derived, and is cleared by ON DELETE SET NULL if the source is deleted. */
  pulled_from_match_id: string | null;
  /** Stamped when the held draft first becomes ready; null while Holding/Resting. Current writers stamp now; promotion also requires the stamp to be due (<= now). */
  held_ready_at: string | null;
  /** GENERATED ALWAYS AS (cardinality(pulled_player_ids) > 0). Read-only — never write. */
  is_held: boolean;
};

/** match_games table (for multi-set scoring) */
export type MatchGame = {
  id: string;
  match_id: string;
  game_number: number;
  team_a_score: number;
  team_b_score: number;
  completed_at: string;
};

/** match_players table */
export type MatchPlayer = {
  id: string;
  match_id: string;
  player_id: string;
  team: Team;
};

/**
 * match_events table — append-only audit log of how a match was made and every
 * composition change it underwent. Written only by SECURITY DEFINER RPCs +
 * best-effort server-action logging; never updated or deleted.
 */
export type MatchEvent = {
  id: string;
  /** Live FK — null after the match row is deleted (snapshot preserves the id). */
  match_id: string | null;
  session_id: string | null;
  match_id_snapshot: string;
  session_id_snapshot: string;
  /** Per-match monotonic order (1,2,3,…). */
  seq: number;
  event_type: MatchEventType;
  /** Match status at the moment of the event. */
  phase: MatchPhase;
  actor_type: MatchEventActorType;
  actor_id: string | null;
  /** display_name snapshotted at write time (durable against profile merges/renames). */
  actor_name: string | null;
  /** Ties the two legs of a cross-match action (on-deck pull / cross-match draft swap). */
  correlation_id: string | null;
  /** For undo events — the event this reverses. */
  reverses_event_id: string | null;
  /** Granular player movements (RosterSwapMovement[] | TeamFlipMovement[]). */
  movements: MatchMovement[];
  /** Event-specific extras (created roster/method, score deltas, secondary_match_id). */
  payload: Record<string, unknown> | null;
  created_at: string;
};

// ------------------------------------------------------------
// View Types (enriched / computed)
// ------------------------------------------------------------

/** v_queue_with_wait_time view */
export type QueueWithWaitTime = QueueEntry & {
  display_name: string;
  skill_level: SkillLevel;
  skill_level_int: number;
  wait_minutes: number;
  is_bottleneck: boolean;
};

/** v_queue_full_with_wait_time view — organizer/player display layer.
 *  Includes waiting + drafted + on_deck rows (excludes playing/left).
 *  Adds status_priority for sort: on_deck=0, drafted=1, waiting=2.
 *  `paused_at` (20260817) and `ready_at` (20270103) are trailing view columns. */
export type QueueFullWithWaitTime = QueueWithWaitTime & {
  status_priority: number;
};

/** Individual game score object (inside v_match_history.game_scores) */
export type GameScore = {
  game_number: number;
  team_a_score: number;
  team_b_score: number;
};

/** v_match_history view */
export type MatchHistory = {
  player_id: string;
  session_id: string;
  match_id: string;
  court_id: string | null;
  court_name: string | null;
  team: Team;
  team_a_score: number | null;
  team_b_score: number | null;
  match_status: MatchStatus;
  completed_at: string | null;
  /** Provenance, as exposed by the rebuilt v_match_history (migration 2). */
  created_method: MatchCreatedMethod;
  modification_count: number;
  final_classification: MatchClassification;
  game_scores: GameScore[] | null;
  teammates: string[] | null;
  opponents: string[] | null;
  /** Resolved via sessions.club_id (migration: 20260701000001_leaderboard_club_scoping). */
  club_id: string;
};

/** v_recent_pairings view */
export type RecentPairing = {
  player_a: string;
  player_b: string;
  session_id: string;
  completed_at: string;
  relationship: "teammate" | "opponent";
};

// ------------------------------------------------------------
// Insert / Update Types
// (Omit auto-generated fields for create operations)
// ------------------------------------------------------------

export type ProfileInsert = Pick<Profile, "id" | "display_name"> &
  Partial<Pick<Profile, "skill_level" | "pin">>;

export type ProfileUpdate = Partial<
  Pick<
    Profile,
    | "display_name"
    | "skill_level"
    | "pin"
    | "vip_tag"
    | "vip_theme"
    | "needs_rename"
    | "collided_name"
    | "flagged_at"
    | "needs_name_confirm"
  >
>;

export type SessionInsert = Pick<Session, "name" | "created_by"> &
  // club_id stays optional at the type level because the DB column still has a
  // legacy default; createSession itself requires and always passes an explicit
  // club_id (validated by isClubAdmin).
  Partial<
    Pick<
      Session,
      | "organizer_passcode"
      | "co_organizer_invite_token"
      | "scoring"
      | "is_auto_matchmaking_on"
      | "club_id"
    >
  >;

export type SessionUpdate = Partial<
  Pick<
    Session,
    | "name"
    | "organizer_passcode"
    | "co_organizer_invite_token"
    | "scoring"
    | "is_active"
    | "is_auto_matchmaking_on"
    | "court_time_limit_minutes"
    | "max_auto_drafts_override"
    | "auto_publish"
    | "ended_at"
    | "created_by"
  >
>;

export type CourtInsert = Pick<Court, "session_id" | "name"> & Partial<Pick<Court, "status">>;

export type CourtUpdate = Partial<Pick<Court, "name" | "status">>;

export type QueueEntryInsert = Pick<QueueEntry, "session_id" | "player_id"> &
  Partial<Pick<QueueEntry, "status" | "joined_at" | "games_played" | "position">>;

export type QueueEntryUpdate = Partial<
  Pick<
    QueueEntry,
    | "status"
    | "joined_at"
    | "games_played"
    | "position"
    | "player_id"
    | "is_paused"
    | "paused_at"
    | "ready_at"
  >
>;

export type MatchInsert = Pick<Match, "session_id"> &
  Partial<
    Pick<
      Match,
      "court_id" | "status" | "started_at" | "is_mixed_level" | "created_method" | "is_published"
    >
  >;

export type MatchUpdate = Partial<
  Pick<
    Match,
    | "court_id"
    | "status"
    | "team_a_score"
    | "team_b_score"
    | "is_mixed_level"
    | "sort_order"
    | "started_at"
    | "completed_at"
    | "created_method"
    | "created_at" // test seeding only — history order for diversity lookback
    | "modification_count" // prod maintains this via record_match_event; allowed here for test seeding
    | "is_published"
    // final_classification is GENERATED — never written directly.
    // Cross-court held drafts: readiness stamp + downgrade-clear (is_held is GENERATED, never written).
    | "pulled_player_ids"
    | "pulled_from_match_id"
    | "held_ready_at"
  >
>;

export type MatchGameInsert = Pick<
  MatchGame,
  "match_id" | "game_number" | "team_a_score" | "team_b_score"
>;

export type MatchGameUpdate = Partial<Pick<MatchGame, "team_a_score" | "team_b_score">>;

export type MatchPlayerInsert = Pick<MatchPlayer, "match_id" | "player_id" | "team">;

/** session_wrapped_stats table */
export type SessionWrappedStats = {
  id: string;
  session_id: string;
  player_id: string;
  computed_at: string;
  games_played: number;
  wins: number;
  losses: number;
  points_for: number;
  points_against: number;
  point_diff: number; // GENERATED ALWAYS AS (points_for - points_against)
  win_pct: number;
  win_streak: number;
  session_rank: number | null;
  earned_awards: string[];
  award_data: Record<string, Record<string, unknown>>;
  intro_dismissed_at: string | null;
  /** Small payload written at session close, read by next session's RPC.
   *  Shape: { ended_on_win_streak: number, session_win_pct: number, session_id: string } */
  carry_forward: Record<string, unknown>;
};

export type SessionWrappedStatsInsert = Omit<
  SessionWrappedStats,
  "id" | "point_diff" | "computed_at" | "intro_dismissed_at" | "carry_forward"
> &
  Partial<Pick<SessionWrappedStats, "computed_at" | "intro_dismissed_at" | "carry_forward">>;

export type SessionWrappedStatsUpdate = Partial<
  Omit<SessionWrappedStats, "id" | "session_id" | "player_id" | "point_diff">
>;

/** 2026+ Year Wrapped — immutable per-player/club/year snapshot. */
export type YearWrappedMonth = {
  month: number;
  games: number;
  wins: number;
  losses: number;
  points_for: number;
  points_against: number;
  win_pct: number;
};

export type YearWrappedPerson = {
  player_id: string;
  name: string;
  games: number;
  wins: number;
  losses: number;
  win_pct: number;
  sessions: number;
};

export type YearWrappedStats = {
  player_id: string;
  club_id: string;
  year: number;
  computed_at: string;
  games_played: number;
  wins: number;
  losses: number;
  points_for: number;
  points_against: number;
  point_diff: number;
  win_pct: number;
  sessions_played: number;
  active_months: number;
  club_active_months: number;
  club_players: number;
  club_matches: number;
  longest_win_streak: number;
  streak_start: string | null;
  streak_end: string | null;
  monthly: YearWrappedMonth[];
  top_partners: YearWrappedPerson[];
  top_rivals: YearWrappedPerson[];
  earned_honors: string[];
  honor_data: Record<string, Record<string, unknown>>;
};

export type YearWrappedStatsInsert = Omit<YearWrappedStats, "point_diff" | "computed_at"> &
  Partial<Pick<YearWrappedStats, "computed_at">>;

export type YearWrappedPublication = {
  club_id: string;
  year: number;
  published_at: string;
};

export type YearWrappedView = {
  player_id: string;
  club_id: string;
  year: number;
  launched_at: string;
};

/** player_rivalries table — running all-time H2H ledger between players (directional) */
export type PlayerRivalry = {
  club_id: string; // uuid — references clubs.id (tenant scope); part of the PK
  player_id: string;
  rival_id: string;
  wins_vs: number;
  losses_vs: number;
  sessions_faced: number;
  last_session_id: string | null;
  last_faced_at: string | null;
  updated_at: string;
};

/** player_partnerships table — running all-time partnership ledger between players (directional) */
export type PlayerPartnership = {
  club_id: string; // uuid — references clubs.id (tenant scope); part of the PK
  player_id: string;
  partner_id: string;
  games_together: number;
  wins_together: number;
  losses_together: number;
  sessions_together: number;
  last_session_id: string | null;
  last_played_at: string | null;
  updated_at: string;
};

/** identity_migrations table — audit log of every old → new UUID reconnect */
export type IdentityMigration = {
  id: string;
  old_id: string;
  new_id: string;
  display_name: string;
  migrated_at: string;
};

/**
 * queue_status_events table — append-only audit of every queue_entries.status
 * transition, written by the `trg_log_queue_status_change` DB trigger (migration
 * 20260815000000). Answers "what changed this player's status, and when?" for the
 * "why did <player> disappear from Match Control?" class of incident.
 *
 * `actor_uid` is best-effort (the request JWT's sub) — NULL for every service-role
 * caller, which is the engine and all server actions, so it is a hint only;
 * correlate `changed_at` with server logs for real attribution. Service-role only
 * (RLS on, no policies).
 */
export type QueueStatusEvent = {
  id: string;
  session_id: string;
  player_id: string;
  old_status: string | null;
  new_status: string;
  actor_uid: string | null;
  changed_at: string;
};

/**
 * engine_events table — append-only matchmaking trial log (migration
 * 20261223000000). Written by `recordEngineEvent` under the service role so a
 * rematch deferral, least-rematch replacement, escape hold, rematch-fallback
 * commit, or late seat is still queryable the morning after. RLS on, no
 * policies. session_id / match_id are plain uuids (a deferral has no match).
 * rematch_deferred.payload.holdSkipReason is HoldSkipReason (engine-events.ts).
 */
export type EngineEventKind =
  | "engine_run"
  | "least_rematch_refresh"
  | "escape_hold"
  | "rematch_deferred"
  | "rematch_fallback_committed"
  | "late_seat";

export type EngineEventPayload = Record<string, unknown>;

export type EngineEvent = {
  id: string;
  session_id: string;
  kind: EngineEventKind;
  match_id: string | null;
  payload: EngineEventPayload;
  created_at: string;
};

export type EngineEventInsert = Pick<EngineEvent, "session_id" | "kind"> &
  Partial<Pick<EngineEvent, "id" | "match_id" | "payload" | "created_at">>;

/**
 * co_organizer_join_attempts table — append-only credential-guessing log used by
 * the rate limiters (service-role only: RLS on, no policies, no grants).
 *
 * Despite the name it now covers two scopes (20260721210000):
 *   scope='cojoin'    → keys on `user_id`  (caller is authenticated), subject null
 *   scope='reconnect' → keys on `subject`  (normalized display_name being
 *                       attacked), user_id null — the caller is anonymous and
 *                       can mint identities freely, so a caller-keyed limit
 *                       would be worthless.
 * Hence both `user_id` and `subject` are nullable: exactly one is set per row.
 */
export type CoOrganizerJoinAttempt = {
  id: string;
  scope: "cojoin" | "reconnect";
  user_id: string | null;
  subject: string | null;
  ip: string | null;
  succeeded: boolean;
  attempted_at: string;
};

/** push_subscriptions table */
export type PushSubscription = {
  id: string;
  user_id: string;
  endpoint: string;
  p256dh: string;
  auth_key: string;
  user_agent: string | null;
  created_at: string;
  updated_at: string;
};

export type PushSubscriptionInsert = Pick<
  PushSubscription,
  "user_id" | "endpoint" | "p256dh" | "auth_key"
> &
  Partial<Pick<PushSubscription, "user_agent">>;

export type PushSubscriptionUpdate = Partial<
  Pick<PushSubscription, "p256dh" | "auth_key" | "user_agent">
>;

// ------------------------------------------------------------
// Multi-tenancy (Phase 0 foundation)
// ------------------------------------------------------------

/** clubs table — tenant root. slug is the URL identifier under /c/[slug]. */
export type Club = {
  id: string;
  name: string;
  slug: string;
  created_by: string; // uuid — references profiles.id
  is_active: boolean;
  created_at: string;
};

export type ClubInsert = Pick<Club, "name" | "slug" | "created_by"> &
  Partial<Pick<Club, "id" | "is_active">>;

export type ClubUpdate = Partial<Pick<Club, "name" | "slug" | "is_active">>;

/** club_invites table — one-time invite tokens for joining a club. */
export type ClubInvite = {
  id: string;
  club_id: string;
  token: string;
  role: ClubRole;
  created_by: string | null;
  consumed_by: string | null;
  consumed_at: string | null;
  expires_at: string | null;
  created_at: string;
};

export type ClubInviteInsert = Pick<ClubInvite, "club_id" | "token"> &
  Partial<Pick<ClubInvite, "role" | "created_by" | "expires_at">>;

export type ClubInviteUpdate = Partial<Pick<ClubInvite, "consumed_by" | "consumed_at">>;

/** club_members table — membership + role of a player within a club. */
export type ClubMember = {
  id: string;
  club_id: string;
  player_id: string;
  role: ClubRole;
  is_active: boolean;
  invited_by: string | null;
  joined_at: string;
  /** `'self'` = leaveClub; `'admin'` = removeMember. NULL while active (or after restore). */
  deactivation_kind: string | null;
};

export type ClubMemberInsert = Pick<ClubMember, "club_id" | "player_id"> &
  Partial<Pick<ClubMember, "role" | "is_active" | "invited_by">>;

export type ClubMemberUpdate = Partial<
  Pick<ClubMember, "role" | "is_active" | "deactivation_kind">
>;

/** One-row gate for refresh_alltime_leaderboard() — not queried from the app client. */
export type LeaderboardRefreshState = {
  id: boolean;
  last_refreshed_at: string;
};

/**
 * club_milestones — append-only ledger of one-time, club-wide "firsts"
 * (currently just 'first_to_100_games'). UNIQUE (club_id, milestone) is the
 * concurrency-safety mechanism: claiming one is a single atomic
 * `INSERT ... ON CONFLICT DO NOTHING` inside compute_session_wrapped().
 * RLS is enabled with zero policies (deny-all to anon/authenticated;
 * service-role bypasses) — the app never reads this table directly; it's
 * consumed purely inside the RPC and surfaced to players via
 * session_wrapped_stats.
 */
export type ClubMilestone = {
  id: string;
  club_id: string;
  milestone: string;
  player_id: string;
  session_id: string | null;
  achieved_at: string;
};

// ------------------------------------------------------------
// Supabase Database Type
// (Required shape for createClient<Database>)
//
// Requirements for @supabase/supabase-js v2 + TypeScript 5.9:
//   1. All Row/Insert/Update types must be `type` aliases (not
//      `interface`) so they satisfy Record<string, unknown>.
//   2. Every table and view entry must include Relationships: [].
//   3. Tables that are append-only use Record<string, never>
//      for Update (not `never` directly).
//   4. The schema must have CompositeTypes for completeness.
// ------------------------------------------------------------

export type Database = {
  public: {
    Tables: {
      profiles: {
        Row: Profile;
        Insert: ProfileInsert;
        Update: ProfileUpdate;
        Relationships: [];
      };
      sessions: {
        Row: Session;
        Insert: SessionInsert;
        Update: SessionUpdate;
        Relationships: [];
      };
      session_organizers: {
        Row: SessionOrganizer;
        Insert: Pick<SessionOrganizer, "session_id" | "user_id">;
        Update: Record<string, never>;
        Relationships: [];
      };
      session_notifications: {
        Row: SessionNotification;
        Insert: SessionNotificationInsert;
        Update: SessionNotificationUpdate;
        Relationships: [];
      };
      session_notices: {
        Row: SessionNotice;
        Insert: SessionNoticeInsert;
        Update: SessionNoticeUpdate;
        Relationships: [];
      };
      courts: {
        Row: Court;
        Insert: CourtInsert;
        Update: CourtUpdate;
        Relationships: [];
      };
      queue_entries: {
        Row: QueueEntry;
        Insert: QueueEntryInsert;
        Update: QueueEntryUpdate;
        Relationships: [];
      };
      matches: {
        Row: Match;
        Insert: MatchInsert;
        Update: MatchUpdate;
        Relationships: [];
      };
      match_games: {
        Row: MatchGame;
        Insert: MatchGameInsert;
        Update: MatchGameUpdate;
        Relationships: [];
      };
      match_players: {
        Row: MatchPlayer;
        Insert: MatchPlayerInsert;
        Update: Partial<Pick<MatchPlayer, "player_id">>;
        Relationships: [];
      };
      match_events: {
        Row: MatchEvent;
        // Append-only: writes go through record_match_event RPC, never direct.
        Insert: never;
        Update: never;
        Relationships: [];
      };
      push_subscriptions: {
        Row: PushSubscription;
        Insert: PushSubscriptionInsert;
        Update: PushSubscriptionUpdate;
        Relationships: [];
      };
      session_wrapped_stats: {
        Row: SessionWrappedStats;
        Insert: SessionWrappedStatsInsert;
        Update: SessionWrappedStatsUpdate;
        Relationships: [];
      };
      year_wrapped_publications: {
        Row: YearWrappedPublication;
        Insert: Pick<YearWrappedPublication, "club_id" | "year"> &
          Partial<Pick<YearWrappedPublication, "published_at">>;
        Update: Partial<Pick<YearWrappedPublication, "published_at">>;
        Relationships: [];
      };
      year_wrapped_stats: {
        Row: YearWrappedStats;
        Insert: YearWrappedStatsInsert;
        Update: Partial<Omit<YearWrappedStats, "player_id" | "club_id" | "year" | "point_diff">>;
        Relationships: [];
      };
      year_wrapped_views: {
        Row: YearWrappedView;
        Insert: Pick<YearWrappedView, "player_id" | "club_id" | "year"> &
          Partial<Pick<YearWrappedView, "launched_at">>;
        Update: Partial<Pick<YearWrappedView, "launched_at">>;
        Relationships: [];
      };
      player_rivalries: {
        Row: PlayerRivalry;
        Insert: Omit<PlayerRivalry, "updated_at"> & Partial<Pick<PlayerRivalry, "updated_at">>;
        Update: Partial<Omit<PlayerRivalry, "club_id" | "player_id" | "rival_id">>;
        Relationships: [];
      };
      player_partnerships: {
        Row: PlayerPartnership;
        Insert: Omit<PlayerPartnership, "updated_at"> &
          Partial<Pick<PlayerPartnership, "updated_at">>;
        Update: Partial<Omit<PlayerPartnership, "club_id" | "player_id" | "partner_id">>;
        Relationships: [];
      };
      identity_migrations: {
        Row: IdentityMigration;
        Insert: Omit<IdentityMigration, "id" | "migrated_at">;
        Update: Record<string, never>; // append-only, no updates allowed
        Relationships: [];
      };
      queue_status_events: {
        Row: QueueStatusEvent;
        // Written only by the trg_log_queue_status_change trigger, never the app.
        Insert: Omit<QueueStatusEvent, "id" | "changed_at">;
        Update: Record<string, never>; // append-only audit log
        Relationships: [];
      };
      engine_events: {
        Row: EngineEvent;
        // Written by recordEngineEvent (service_role). Append-only: no UPDATE.
        Insert: EngineEventInsert;
        Update: Record<string, never>;
        Relationships: [];
      };
      co_organizer_join_attempts: {
        Row: CoOrganizerJoinAttempt;
        // Nothing in the app inserts directly — the limiter RPCs own the write
        // so the insert and the count share one transaction. `scope` has a
        // 'cojoin' default; `user_id`/`subject` are per-scope (see the Row type).
        Insert: Partial<
          Pick<CoOrganizerJoinAttempt, "scope" | "user_id" | "subject" | "ip" | "succeeded">
        >;
        // Only `succeeded` is mutable: the rate limiter records an attempt
        // pessimistically as a failure, then flips this once the passcode is
        // confirmed correct so legitimate joins don't burn the window.
        Update: Partial<Pick<CoOrganizerJoinAttempt, "succeeded">>;
        Relationships: [];
      };
      player_renames: {
        Row: PlayerRename;
        Insert: Pick<PlayerRename, "player_id" | "new_name"> &
          Partial<Pick<PlayerRename, "old_name" | "reason" | "actor_user_id" | "session_id">>;
        Update: Record<string, never>; // append-only audit log
        Relationships: [];
      };
      clubs: {
        Row: Club;
        Insert: ClubInsert;
        Update: ClubUpdate;
        Relationships: [];
      };
      club_invites: {
        Row: ClubInvite;
        Insert: ClubInviteInsert;
        Update: ClubInviteUpdate;
        Relationships: [];
      };
      club_members: {
        Row: ClubMember;
        Insert: ClubMemberInsert;
        Update: ClubMemberUpdate;
        Relationships: [];
      };
      club_milestones: {
        Row: ClubMilestone;
        Insert: Pick<ClubMilestone, "club_id" | "milestone" | "player_id"> &
          Partial<Pick<ClubMilestone, "session_id" | "achieved_at">>;
        Update: Record<string, never>; // append-only ledger, no updates
        Relationships: [];
      };
      leaderboard_refresh_state: {
        Row: LeaderboardRefreshState;
        Insert: LeaderboardRefreshState;
        Update: Partial<Pick<LeaderboardRefreshState, "last_refreshed_at">>;
        Relationships: [];
      };
    };
    Views: {
      v_queue_with_wait_time: {
        Row: QueueWithWaitTime;
        Relationships: [];
      };
      v_queue_full_with_wait_time: {
        Row: QueueFullWithWaitTime;
        Relationships: [];
      };
      v_match_history: {
        Row: MatchHistory;
        Relationships: [];
      };
      v_recent_pairings: {
        Row: RecentPairing;
        Relationships: [];
      };
      v_session_leaderboard: {
        Row: {
          player_id: string;
          session_id: string;
          club_id: string;
          display_name: string;
          games_played: number;
          wins: number;
          losses: number;
          points_for: number;
          points_against: number;
          point_diff: number;
          win_pct: number;
        };
        Relationships: [];
      };
      v_alltime_leaderboard_mat: {
        Row: {
          player_id: string;
          club_id: string;
          display_name: string;
          games_played: number;
          wins: number;
          losses: number;
          points_for: number;
          points_against: number;
          point_diff: number;
          win_pct: number;
        };
        Relationships: [];
      };
    };
    Functions: {
      /**
       * Visibility predicate behind the `profiles_select` RLS policy
       * (20260723200000): true when the caller shares an active club with the
       * target, or the target is queued in / has played in / organizes /
       * created a session the caller can reach. Returns false — never NULL —
       * for an unknown or NULL id.
       *
       * EXECUTE is granted to `authenticated` and `service_role` only; it is
       * revoked from PUBLIC/anon so it cannot be used as an anonymous
       * membership oracle over /rest/v1/rpc. Declared here so tests can assert
       * that revoke; application code never calls it directly — the policy does.
       */
      can_read_profile: {
        Args: { p_profile_id: string | null };
        Returns: boolean;
      };
      /**
       * Atomic, fail-closed rate-limit gate for joinAsCoOrganizer: records the
       * attempt and returns the in-window verdict in one transaction.
       * Service-role only (EXECUTE revoked from PUBLIC/anon/authenticated).
       */
      /**
       * Atomic, fail-closed rate-limit gate for reconnectPlayer's PIN oracle:
       * records the attempt and returns the in-window verdict in one
       * transaction. Keyed on the display_name being attacked (the caller is
       * anonymous). Service-role only.
       */
      reconnect_record_and_check: {
        Args: {
          p_subject: string;
          p_ip: string | null;
          p_window_min: number;
          p_subject_max: number;
          p_ip_max: number;
          /**
           * Scope-wide failure count that trips the spray alert. ADVISORY —
           * it sets `spray_suspected` and never denies (20260721230000).
           */
          p_spray_alert_at: number;
        };
        Returns: {
          /**
           * NULL when the caller was already over a limit: an over-limit attempt
           * is rejected WITHOUT being recorded, so the window can actually drain
           * (20260721220000). Only read this after checking the flags below.
           */
          attempt_id: string | null;
          over_subject_limit: boolean;
          over_ip_limit: boolean;
          /** Detection signal for horizontal spray. NOT a denial. */
          spray_suspected: boolean;
        }[];
      };
      /** Flips a pessimistically-logged attempt to succeeded. Service-role only. */
      auth_attempt_mark_succeeded: {
        Args: { p_attempt_id: string };
        Returns: void;
      };
      cojoin_record_and_check: {
        Args: {
          p_user_id: string;
          p_ip: string | null;
          p_window_min: number;
          p_user_max: number;
          p_ip_max: number;
        };
        /** `attempt_id` is NULL when already over a limit — see the note above. */
        Returns: {
          attempt_id: string | null;
          over_user_limit: boolean;
          over_ip_limit: boolean;
        }[];
      };
      /** Lock a live session and insert session_organizers. Service-role only. */
      admit_session_organizer: {
        Args: { p_session_id: string; p_user_id: string };
        Returns: boolean;
      };
      rejoin_queue: {
        Args: { p_session_id: string };
        Returns: void;
      };
      skill_level_to_int: {
        Args: { lvl: SkillLevel };
        Returns: number;
      };
      /** SERVICE ROLE ONLY as of 20260722010001. Both params default to NULL,
       *  so `{}` returns every player in every club — that is why it lost
       *  anon/authenticated EXECUTE. Browser callers use
       *  get_session_player_streaks instead. */
      get_player_streaks: {
        Args: { p_session_id?: string | null; p_club_id?: string | null };
        Returns: { player_id: string; win_streak: number }[];
      };
      /** Browser-callable, session-scoped half of get_player_streaks
       *  (20260722010000). p_session_id is MANDATORY and the function gates
       *  itself on session_access_level(), so a caller without access to the
       *  session receives zero rows. Granted to authenticated + service_role;
       *  never to anon. */
      get_session_player_streaks: {
        Args: { p_session_id: string };
        Returns: { player_id: string; win_streak: number }[];
      };
      get_alltime_snapshot_before: {
        Args: { p_cutoff: string; p_club_id?: string | null };
        Returns: {
          player_id: string;
          display_name: string;
          games_played: number;
          wins: number;
          losses: number;
          points_for: number;
          points_against: number;
          point_diff: number;
          win_pct: number;
        }[];
      };
      // Monthly leaderboard (migration 20260626000000). Live aggregation of one
      // Manila-month slice of completed matches. SECURITY INVOKER, public-read.
      get_monthly_leaderboard: {
        Args: { p_year: number; p_month: number; p_club_id?: string | null };
        Returns: {
          player_id: string;
          display_name: string;
          games_played: number;
          wins: number;
          losses: number;
          points_for: number;
          points_against: number;
          point_diff: number;
          win_pct: number;
          vip_tag: string | null;
          vip_theme: string | null;
        }[];
      };
      // Annual leaderboard (migration 20261231000005). Live Manila-calendar-
      // year aggregate over completed, non-hidden matches. Service-role-only;
      // the server action authorizes and resolves p_club_ids before calling.
      get_year_leaderboard: {
        Args: { p_year: number; p_club_ids: string[] };
        Returns: {
          player_id: string;
          display_name: string;
          games_played: number;
          wins: number;
          losses: number;
          points_for: number;
          points_against: number;
          point_diff: number;
        }[];
      };
      // Years with completed matches in the caller's club scope, unioned with
      // the current Manila year. Service-role-only like get_year_leaderboard.
      get_leaderboard_years: {
        Args: { p_club_ids: string[] };
        Returns: { year: number }[];
      };
      // Months selectable in the monthly picker — distinct Manila-months with
      // completed matches, plus the current month (always present), newest first.
      get_leaderboard_months: {
        Args: { p_club_id?: string | null };
        Returns: { year: number; month: number }[];
      };
      refresh_alltime_leaderboard: {
        Args: Record<string, never>;
        Returns: void;
      };
      requeue_finished_players: {
        Args: { p_session_id: string; p_player_ids: string[]; p_drafted_ids: string[] };
        Returns: void;
      };
      /**
       * Derives queue_status from physical roster membership:
       * in_progress → playing; unpublished pending → drafted;
       * published pending → on_deck; else waiting. Service-role only.
       */
      queue_status_after_roster_change: {
        Args: { p_session_id: string; p_player_id: string };
        Returns: QueueStatus;
      };
      apply_queue_status_after_roster_change: {
        Args: { p_session_id: string; p_player_ids: string[] };
        Returns: void;
      };
      // Per-session completed-match counts via GROUP BY (cap-safe: one row per
      // session, not per match). Used by the organizer hub.
      count_completed_matches_by_session: {
        Args: { p_session_ids: string[] };
        Returns: { session_id: string; cnt: number }[];
      };
      reorder_on_deck_matches: {
        Args: { p_session_id: string; p_match_ids: string[] };
        Returns: void;
      };
      rename_player_identity: {
        Args: { p_user_id: string; p_new_name: string };
        // jsonb: { success: true, new_name } | { success: false, error }
        Returns: {
          success: boolean;
          new_name?: string;
          error?: "profile_not_found" | "reused_dup_name" | "name_taken";
        };
      };
      merge_guest_play_into_profile: {
        Args: { p_guest_id: string; p_keeper_id: string };
        Returns: {
          success: boolean;
          error?: "same_user" | "guest_not_found" | "keeper_not_found" | "guest_is_organizer";
        };
      };
      swap_player_in_match: {
        Args: {
          p_match_id: string;
          p_out_player_id: string;
          p_in_player_id: string;
          p_session_id: string;
          p_team: "a" | "b";
          /** Optional — DB default true; pass false when swapping inside an unpublished draft. */
          p_is_published?: boolean;
          p_actor_id?: string | null;
          p_actor_name?: string | null;
          p_is_undo?: boolean;
          p_reverses_event_id?: string | null;
        };
        Returns: void;
      };
      swap_match_players: {
        Args: {
          p_a_match_id: string;
          p_a_player_id: string;
          p_b_match_id: string;
          p_b_player_id: string;
          p_actor_id?: string | null;
          p_actor_name?: string | null;
        };
        Returns: void;
      };
      create_match_with_players: {
        Args: {
          p_session_id: string;
          p_court_id: string | null;
          p_status: MatchStatus;
          p_is_mixed_level: boolean;
          p_started_at: string | null;
          p_is_on_deck: boolean;
          p_team_a_ids: string[];
          p_team_b_ids: string[];
          /** Optional — DB default 'auto' is used when omitted. */
          p_origin?: MatchOrigin;
          /** Optional — DB default false. Pass false (or omit) for engine drafts;
           *  queue_entries update is suppressed until publishMatchAction fires. */
          p_is_published?: boolean;
          /** Optional — organizer profile id for the 'created' audit event (manual matches). */
          p_actor_id?: string | null;
          /** Optional — organizer display_name snapshot for the audit event. */
          p_actor_name?: string | null;
        };
        Returns: string; // UUID of the new match
      };
      compute_session_wrapped: {
        Args: { p_session_id: string };
        Returns: void;
      };
      refresh_cross_session_stats: {
        Args: { p_session_id: string };
        Returns: void;
      };
      /** Slug of the club a player should land in cold (last session attended →
       *  last joined → null). SECURITY DEFINER; service-role only. */
      get_primary_club_slug: {
        Args: { p_user_id: string };
        Returns: string | null;
      };
      get_h2h_record: {
        Args: {
          p_team_a: string[];
          p_team_b: string[];
          p_session_id: string;
          /** Club-scopes both the all-time and session counters — required
           *  since matches/match_players carry no club_id of their own. */
          p_club_id: string;
        };
        Returns: {
          alltime_a: number;
          alltime_b: number;
          session_a: number;
          session_b: number;
        }[];
      };
      /** F-01 personal matchup history for a match's other three players.
       *  SECURITY DEFINER, service-role only; the action checks auth,
       *  the published match and the caller's roster seat first. */
      get_player_matchup: {
        Args: {
          p_match_id: string;
          p_player_id: string;
        };
        Returns: MatchupData | null;
      };
      // Public share-link leaderboard (migration 20260702000003). SECURITY
      // DEFINER with a mandatory p_session_id — replaces direct anon/authenticated
      // access to v_session_leaderboard so the view can't be dumped unfiltered.
      get_session_leaderboard_public: {
        Args: { p_session_id: string };
        Returns: {
          player_id: string;
          session_id: string;
          club_id: string;
          display_name: string;
          games_played: number;
          wins: number;
          losses: number;
          points_for: number;
          points_against: number;
          point_diff: number;
          win_pct: number;
          vip_tag: string | null;
          vip_theme: string | null;
        }[];
      };
      // ── Wave 2 atomicity RPCs (migration 20260429000000) ────────
      toggle_auto_matchmaking: {
        Args: { p_session_id: string };
        /** Returns the NEW value of is_auto_matchmaking_on, or null if the session doesn't exist. */
        Returns: boolean | null;
      };
      migrate_player_identity: {
        Args: { p_old_user_id: string; p_new_user_id: string };
        /** Returns true when the old user is the primary organizer of an active session
         *  (server action must NOT delete their auth user). */
        Returns: boolean;
      };
      // ── QR-code join lookup (migration 20260502093938) ───────────
      lookup_active_session: {
        Args: { p_session_id: string };
        /** Returns at most one row.  Empty when the session does not exist
         *  or is no longer active.  Used by the QR-join flow so anonymous
         *  visitors can resolve a session (and its owning club slug) without
         *  needing direct SELECT on the underlying `sessions` table (which
         *  would expose organizer_passcode and created_by).
         *  `club_slug` is null if the session's club_id has no clubs row
         *  (defensive — non-null in practice post Phase-0). */
        Returns: { id: string; name: string; is_active: boolean; club_slug: string | null }[];
      };
      // ── Draft-mode atomicity RPCs ─────────────────────────────────
      revert_match_to_active: {
        Args: { p_match_id: string; p_session_id: string };
        Returns: void;
      };
      clear_on_deck_match_atomic: {
        Args: { p_match_id: string; p_session_id: string };
        Returns: string[];
      };
      // Organizer-initiated publish. Returns 'SUCCESS' | 'NOT_ORGANIZER' |
      // 'NOT_FOUND' | 'NOT_PENDING' | 'ALREADY_PUBLISHED' | 'HELD_NOT_READY' |
      // 'HAS_LEFT_PLAYERS' | 'CONFLICT'. HELD_NOT_READY (20260816000000) means a
      // cross-court hold whose held_ready_at is still null — both HOLDING and
      // RESTING — retryable on its own, unlike the two roster codes after it. It
      // checks only the null stamp, not due time (promotion enforces due).
      // auto_publish_match has no such code because the engine only calls it
      // once held_ready_at is stamped.
      publish_match: {
        Args: { p_match_id: string; p_session_id: string; p_user_id: string };
        Returns: string;
      };
      // Engine-initiated publish (no organizer). Auto-publish mode uses this to
      // publish a HELD draft the moment it becomes ready. Keeps left/conflict
      // guards. Returns 'SUCCESS' | 'HAS_LEFT_PLAYERS' | 'CONFLICT' |
      // 'NOT_PENDING' | 'ALREADY_PUBLISHED' | 'NOT_FOUND'.
      auto_publish_match: {
        Args: { p_match_id: string; p_session_id: string };
        Returns: string;
      };
      publish_all_drafts: {
        Args: { p_session_id: string; p_user_id: string };
        Returns: {
          success: boolean;
          error?: string;
          published_count?: number;
          skipped_count?: number;
        };
      };
      resolve_score_correction: {
        Args: {
          p_notification_id: string;
          p_actor_id: string;
          p_score_a: number;
          p_score_b: number;
        };
        Returns: {
          success: boolean;
          error?: string;
          alreadyResolved?: boolean;
          actorName?: string | null;
          oldScoreA?: number | null;
          oldScoreB?: number | null;
          sessionId?: string;
          matchId?: string;
        };
      };
      checkout_player_cleanup_drafts: {
        Args: { p_session_id: string; p_player_id: string };
        // Returns the drafts it cancelled (dropped below 4 players). Was
        // typed `void` here but the DB function is RETURNS TABLE(cancelled_match_id uuid);
        // corrected so checkoutPlayer can audit each cancelled draft.
        Returns: { cancelled_match_id: string }[];
      };
      // ── Match provenance audit (migration 20260617000000) ──
      // Standalone calls (best-effort lifecycle events) compute seq WITHOUT the
      // match row lock — acceptable for non-counting score/revert/cancel events.
      record_match_event: {
        Args: {
          p_match_id: string;
          p_session_id: string;
          p_event_type: MatchEventType;
          p_phase: MatchPhase;
          p_actor_type: MatchEventActorType;
          p_actor_id: string | null;
          p_actor_name: string | null;
          p_movements?: unknown;
          p_payload?: unknown;
          p_correlation_id?: string | null;
          p_reverses_event_id?: string | null;
        };
        Returns: string; // new event id
      };
      complete_match_with_score: {
        Args: {
          p_match_id: string;
          p_session_id: string;
          p_score_a: number;
          p_score_b: number;
          p_actor_type: MatchEventActorType;
          p_actor_id: string;
          p_actor_name: string | null;
          p_via: "organizer_end" | "player_submit";
        };
        Returns: {
          success: boolean;
          status?: string;
          event_id?: string;
          seconds_since_start?: number | null;
          error?: string;
        };
      };
      release_court_if_idle: {
        Args: {
          p_session_id: string;
          p_court_id: string;
          p_status_version: number;
        };
        Returns: boolean;
      };
      start_match_on_court: {
        Args: {
          p_match_id: string;
          p_session_id: string;
          p_court_id: string;
          p_trigger: "call_next" | "after_score" | "after_cancel";
          p_actor_type: MatchEventActorType;
          p_actor_id: string | null;
          p_actor_name: string | null;
          p_trigger_match_id: string | null;
          p_trigger_actor_id: string | null;
          p_trigger_actor_name: string | null;
        };
        Returns: {
          success: boolean;
          match_id?: string;
          event_id?: string;
          code?: string;
          error?: string;
        };
      };
      join_queue: {
        Args: { p_session_id: string; p_player_id: string };
        Returns: { success: boolean; error?: string; action?: string; games_played?: number };
      };
      remove_player_from_queue_organizer: {
        Args: { p_session_id: string; p_player_id: string };
        Returns: string[];
      };
      // ── Historical match roster correction (migration 20260522000000) ──
      fix_record_swap_player: {
        Args: {
          p_match_id: string;
          p_out_player_id: string;
          p_in_player_id: string;
          p_session_id: string;
          p_actor_id?: string | null;
          p_actor_name?: string | null;
        };
        Returns: void;
      };
      // ── Live match player swap (migration 20260601000000) ──
      swap_player_in_active_match: {
        Args: {
          p_match_id: string;
          p_out_player_id: string;
          p_in_player_id: string;
          p_session_id: string;
          p_team: string;
          p_actor_id?: string | null;
          p_actor_name?: string | null;
          /** When true, records an 'undo' event (decrements) instead of 'roster_swap'. */
          p_is_undo?: boolean;
          p_reverses_event_id?: string | null;
        };
        Returns: void;
      };
      swap_teams_in_active_match: {
        Args: {
          p_match_id: string;
          p_player_a_id: string;
          p_player_b_id: string;
          p_actor_id?: string | null;
          p_actor_name?: string | null;
          p_is_undo?: boolean;
          p_reverses_event_id?: string | null;
          /**
           * Added by 20260723000001. When supplied, the RPC refuses a match that
           * belongs to a different session. Every caller must pass it.
           *
           * ⚠ APPLY 20260723000001 BEFORE DEPLOYING THIS CODE. The `DEFAULT NULL`
           * in the SQL only makes the OLD-code → NEW-function direction safe.
           * PostgREST resolves an RPC by the set of argument NAMES in the body,
           * so this code calling the pre-migration 7-arg function answers
           * PGRST202 and every team flip (and every team_swap undo) fails until
           * the migration lands. Optional in the type because the parameter is
           * optional in the signature — not because the order is free.
           */
          p_session_id?: string | null;
        };
        Returns: void;
      };
      swap_active_from_ondeck: {
        Args: {
          p_active_match_id: string;
          p_out_player_id: string;
          p_ondeck_player_id: string;
          p_ondeck_match_id: string;
          p_fill_player_id: string;
          p_session_id: string;
          p_actor_id?: string | null;
          p_actor_name?: string | null;
        };
        Returns: { o_out_team: string; o_ondeck_team: string }[];
      };
      undo_swap_active_from_ondeck: {
        Args: {
          p_active_match_id: string;
          p_out_player_id: string;
          p_ondeck_player_id: string;
          p_ondeck_match_id: string;
          p_fill_player_id: string;
          p_session_id: string;
          p_out_team: string;
          p_ondeck_team: string;
          p_actor_id?: string | null;
          p_actor_name?: string | null;
        };
        Returns: void;
      };
      // ── Draft cap override (migration 20260602000000) ──
      clear_all_unpublished_drafts: {
        Args: { p_session_id: string };
        Returns: string[]; // array of player UUIDs returned to 'waiting'
      };
      // ── Cross-Court Diversity Drafting (migration 20260607000000) ──
      create_held_cross_court_match: {
        Args: {
          p_session_id: string;
          p_is_mixed_level: boolean;
          p_team_a_ids: string[];
          p_team_b_ids: string[];
          p_pulled_player_id: string;
          p_pulled_from_match_id: string;
          /** Optional — DB default 'auto' (sets legacy origin; created_method is always 'held'). */
          p_origin?: MatchOrigin;
          p_actor_id?: string | null;
          p_actor_name?: string | null;
        };
        /** UUID of the new held draft, or NULL on any TOCTOU/reservation guard (graceful slot-skip). */
        Returns: string;
      };
      // ── Atomic club member owner-guard (migration 20260702000000) ──
      // Per-club advisory-lock guard against the TOCTOU race in leaveClub /
      // removeMember / changeMemberRole. service_role-only; actor
      // authorization stays in src/app/actions/clubs.ts.
      club_member_deactivate: {
        // p_expected_role (optional): the target role the app validated against;
        // the RPC re-checks it under the advisory lock → reason 'role_changed'.
        Args: { p_club_id: string; p_member_id: string; p_expected_role?: string | null };
        Returns: { success: boolean; reason: "ok" | "not_found" | "only_owner" | "role_changed" };
      };
      club_member_set_role: {
        Args: {
          p_club_id: string;
          p_member_id: string;
          p_new_role: string;
          p_expected_role?: string | null;
        };
        Returns: {
          success: boolean;
          reason: "ok" | "no_change" | "not_found" | "only_owner" | "invalid_role" | "role_changed";
        };
      };
      // ── Year Wrapped (20261231000000/01) ───────────────────────────────
      get_year_wrapped_gate: {
        Args: { p_club_id: string };
        Returns: { year: number; launched: boolean }[];
      };
      ensure_year_wrapped: {
        Args: { p_club_id: string; p_year: number; p_player_id: string };
        Returns: YearWrappedStats[];
      };
      claim_year_wrapped_launch: {
        Args: { p_club_id: string; p_year: number; p_player_id: string };
        Returns: boolean;
      };
      compute_year_wrapped: {
        Args: { p_club_id: string; p_year: number };
        Returns: number;
      };
      get_year_wrapped_replays: {
        Args: Record<string, never>;
        Returns: { year: number; club_id: string; club_slug: string; club_name: string }[];
      };
    };
    Enums: {
      skill_level: SkillLevel;
      court_status: CourtStatus;
      queue_status: QueueStatus;
      match_status: MatchStatus;
      scoring_format: ScoringFormat;
      match_origin: MatchOrigin;
    };
    CompositeTypes: {
      [_ in never]: never;
    };
  };
};
