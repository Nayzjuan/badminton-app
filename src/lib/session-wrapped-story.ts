// ============================================================
// Session Wrapped story — pure chapter selection
// ============================================================
// The story has at most five chapters. An empty chapter is never
// rendered:
//   night    always (record + session name)
//   numbers  always (win rate, points, difference, rank)
//   awards   only when at least one award was earned
//   people   only when award_data carries a partner or nemesis
//   matches  only when at least one match exists
//
// The night's record, awards and people are read from the stored
// stats snapshot; nothing here re-fetches or mutates.
// ============================================================

import { sortAwardsByRarity } from "@/lib/wrapped-awards";

export type SessionStoryChapterId = "night" | "numbers" | "awards" | "people" | "matches";

export type SessionStoryChapter = {
  id: SessionStoryChapterId;
  label: string;
};

export const SESSION_STORY_CHAPTER_LABELS: Record<SessionStoryChapterId, string> = {
  night: "The night",
  numbers: "The numbers",
  awards: "The awards",
  people: "The people",
  matches: "Every match",
};

/** Partner carried by the loyal_partner award_data entry. */
export type SessionStoryPartner = {
  name: string;
  /** Games played together tonight (null when the snapshot omitted it). */
  games: number | null;
};

/** Nemesis carried by the my_nemesis award_data entry. */
export type SessionStoryNemesis = {
  name: string;
  /** Losses to them tonight (null when the snapshot omitted it). */
  losses: number | null;
};

export type SessionStoryInput = {
  games: number;
  wins: number;
  losses: number;
  pointsFor: number;
  pointsAgainst: number;
  pointDiff: number;
  winPct: number;
  sessionRank: number | null;
  earnedAwards: string[];
  awardData: Record<string, Record<string, unknown>>;
  matchCount: number;
};

export type SessionStoryModel = {
  chapters: SessionStoryChapter[];
  /** Every earned award, rarest first. */
  awards: string[];
  /** The first three awards — the rest stay reachable through "See all". */
  topAwards: string[];
  partner: SessionStoryPartner | null;
  nemesis: SessionStoryNemesis | null;
  hasGames: boolean;
  hasAwards: boolean;
  hasPeople: boolean;
  hasMatches: boolean;
};

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function numberOrNull(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function finite(value: unknown, fallback = 0): number {
  const parsed = numberOrNull(value);
  return parsed === null ? fallback : parsed;
}

/** Direct award_data entry if it carries the field, else the first entry that does. */
function awardEntryWith(
  awardData: Record<string, Record<string, unknown>>,
  preferredSlug: string,
  field: "partner_name" | "nemesis_name"
): { slug: string; data: Record<string, unknown> } | null {
  const direct = awardData[preferredSlug];
  if (direct && text(direct[field])) {
    return { slug: preferredSlug, data: direct };
  }
  for (const [slug, data] of Object.entries(awardData)) {
    if (data && text(data[field])) return { slug, data };
  }
  return null;
}

function readPartner(
  awardData: Record<string, Record<string, unknown>>
): SessionStoryPartner | null {
  const entry = awardEntryWith(awardData, "loyal_partner", "partner_name");
  if (!entry) return null;
  const name = text(entry.data.partner_name);
  if (!name) return null;
  return {
    name,
    games: numberOrNull(entry.data.shared_games),
  };
}

function readNemesis(
  awardData: Record<string, Record<string, unknown>>
): SessionStoryNemesis | null {
  const entry = awardEntryWith(awardData, "my_nemesis", "nemesis_name");
  if (!entry) return null;
  const name = text(entry.data.nemesis_name);
  if (!name) return null;
  return {
    name,
    losses: numberOrNull(entry.data.loss_count),
  };
}

export function buildSessionStory(input: SessionStoryInput): SessionStoryModel {
  const awardData = input.awardData ?? {};
  const earned = Array.isArray(input.earnedAwards) ? input.earnedAwards : [];
  const awards = sortAwardsByRarity(earned);
  const partner = readPartner(awardData);
  const nemesis = readNemesis(awardData);
  const hasPeople = partner !== null || nemesis !== null;
  const hasMatches = finite(input.matchCount) > 0;

  const chapters: SessionStoryChapter[] = [
    { id: "night", label: SESSION_STORY_CHAPTER_LABELS.night },
    { id: "numbers", label: SESSION_STORY_CHAPTER_LABELS.numbers },
  ];

  if (awards.length > 0) {
    chapters.push({ id: "awards", label: SESSION_STORY_CHAPTER_LABELS.awards });
  }
  if (hasPeople) {
    chapters.push({ id: "people", label: SESSION_STORY_CHAPTER_LABELS.people });
  }
  if (hasMatches) {
    chapters.push({ id: "matches", label: SESSION_STORY_CHAPTER_LABELS.matches });
  }

  return {
    chapters,
    awards,
    topAwards: awards.slice(0, 3),
    partner,
    nemesis,
    hasGames: finite(input.games) > 0,
    hasAwards: awards.length > 0,
    hasPeople,
    hasMatches,
  };
}
