// ============================================================
// Session Wrapped share card — pure recap model
// ============================================================
// One structure drives the in-app scoreboard card and the 1080×1350
// PNG, so the two cannot drift. No DOM, no canvas, no window here.
//
// The night's date is the SESSION's local date (Asia/Manila). A
// session created at 00:30 Manila is still the same night, not the
// previous UTC day.
// ============================================================

import { AWARD_META, renderSubtitle, topAwardsByRarity } from "@/lib/wrapped-awards";

export type SessionShareCardAward = {
  slug: string;
  title: string;
  detail: string;
};

export type SessionShareCardInput = {
  playerName: string;
  sessionName: string;
  /** Session created_at (ISO). Printed as the local Manila date. */
  sessionDate: string | null;
  clubName: string | null;
  games: number;
  wins: number;
  losses: number;
  pointDiff: number;
  winPct: number;
  sessionRank: number | null;
  earnedAwards: string[];
  awardData: Record<string, Record<string, unknown>>;
};

export type SessionShareCardModel = {
  playerName: string;
  sessionName: string;
  dateLabel: string;
  clubName: string;
  games: number;
  wins: number;
  losses: number;
  record: string;
  winPct: string;
  rank: string;
  pointDiff: string;
  hasGames: boolean;
  awards: SessionShareCardAward[];
};

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

/** Asia/Manila is UTC+8 all year (no DST), so a fixed offset is exact. */
const MANILA_OFFSET_MS = 8 * 60 * 60 * 1000;

export function formatSessionShareDate(iso: string | null): string {
  if (!iso) return "";
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return "";
  const manila = new Date(parsed.getTime() + MANILA_OFFSET_MS);
  const day = manila.getUTCDate();
  const month = manila.getUTCMonth();
  const year = manila.getUTCFullYear();
  return `${day} ${MONTHS[month]} ${year}`;
}

function finite(value: unknown, fallback = 0): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function awardTitle(slug: string): string {
  const meta = AWARD_META[slug];
  if (meta) return meta.title;
  // Unknown slug from a future award: keep it readable rather than dropping
  // the player's hard-earned award.
  return slug
    .split("_")
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function signedPointDiff(value: number): string {
  if (value > 0) return `+${value}`;
  return String(value);
}

export function buildSessionShareCardModel(input: SessionShareCardInput): SessionShareCardModel {
  const games = Math.max(0, finite(input.games));
  const wins = Math.max(0, finite(input.wins));
  const losses = Math.max(0, finite(input.losses));
  const pointDiff = finite(input.pointDiff);
  const winPct = finite(input.winPct);
  const rankValue =
    input.sessionRank === null || input.sessionRank === undefined
      ? null
      : finite(input.sessionRank, NaN);

  const sessionName = (input.sessionName ?? "").trim() || "Badminton night";
  const playerName = (input.playerName ?? "").trim() || "Player";
  const clubName = (input.clubName ?? "").trim();
  const earned = Array.isArray(input.earnedAwards) ? input.earnedAwards : [];
  const awardData = input.awardData ?? {};

  const awards = topAwardsByRarity(earned, 3).map((slug) => ({
    slug,
    title: awardTitle(slug),
    detail: renderSubtitle(slug, awardData[slug] ?? {}),
  }));

  return {
    playerName,
    sessionName,
    dateLabel: formatSessionShareDate(input.sessionDate),
    clubName,
    games,
    wins,
    losses,
    record: `${wins}–${losses}`,
    winPct: games > 0 ? `${Math.round(winPct)}%` : "—",
    rank: rankValue !== null && Number.isFinite(rankValue) ? `#${rankValue}` : "—",
    pointDiff: signedPointDiff(pointDiff),
    hasGames: games > 0,
    awards,
  };
}
