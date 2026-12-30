// ============================================================
// Year Wrapped — client-facing view types
// ============================================================
// These are pure data shapes; DB rows are mapped to them in
// src/lib/year-wrapped-data.ts. Honor data is split from display
// metadata so copy/icon fixes do not require a snapshot refresh.
// ============================================================

import type { YearWrappedMonth, YearWrappedPerson } from "@/types/database";

export type YearWrappedVolumeTier =
  | "season_starter"
  | "on_the_board"
  | "century_season"
  | "double_century"
  | "iron_court";

export type YearWrappedHonorSlug =
  | "volume"
  | "night_of_year"
  | "longest_night"
  | "best_month"
  | "closest_win"
  | "biggest_blowout";

export type YearWrappedHonor = {
  slug: YearWrappedHonorSlug;
  data: Record<string, unknown>;
};

/** self = the owner is viewing; public = an external share-link viewer. */
export type YearWrappedViewerMode = "self" | "public";

export type YearWrappedStatsView = {
  games: number;
  wins: number;
  losses: number;
  pointsFor: number;
  pointsAgainst: number;
  pointDiff: number;
  winPct: number;
  sessions: number;
  activeMonths: number;
  clubActiveMonths: number;
  clubPlayers: number;
  clubMatches: number;
  longestWinStreak: number;
  streakStart: string | null;
  streakEnd: string | null;
};

export type YearWrappedData = {
  year: number;
  clubSlug: string;
  clubName: string;
  playerId: string;
  playerName: string;
  /** Public shareable URL path (never the self/recap URL). */
  sharePath: string;
  stats: YearWrappedStatsView;
  monthly: YearWrappedMonth[];
  topPartners: YearWrappedPerson[];
  topRivals: YearWrappedPerson[];
  honors: YearWrappedHonor[];
};

export type YearWrappedReplay = {
  year: number;
  clubId: string;
  clubSlug: string;
  clubName: string;
};
