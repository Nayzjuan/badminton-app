// ============================================================
// Year Wrapped share card — recap model for the DOM card and PNG
// ============================================================
// One structure drives both surfaces so the in-app card and the
// downloaded image cannot drift back into a replica of the opening chapter.
// ============================================================

import {
  buildHonorViews,
  formatMonthName,
  formatPercent,
  formatShortDate,
  formatStreakRange,
  plural,
  volumeTierForGames,
  VOLUME_HONORS,
} from "@/lib/year-wrapped-honors";
import type { YearWrappedData, YearWrappedHonor } from "@/lib/year-wrapped-types";
import type { YearWrappedPerson } from "@/types/database";

const MONTH_LETTERS = ["J", "F", "M", "A", "M", "J", "J", "A", "S", "O", "N", "D"] as const;

export type ShareCardRow = {
  label: string;
  value: string;
  sub: string | null;
};

export type ShareCardHonorChip = {
  slug: string;
  title: string;
  detail: string;
};

export type ShareCardMonthBar = {
  month: number;
  letter: string;
  games: number;
  height: number;
  peak: boolean;
};

export type ShareCardModel = {
  playerName: string;
  year: number;
  clubName: string;
  mark: string;
  volumeTitle: string;
  games: number;
  gamesLabel: string;
  record: string;
  winPct: string;
  sessionsLine: string;
  rows: ShareCardRow[];
  honors: ShareCardHonorChip[];
  months: ShareCardMonthBar[];
};

function asNum(value: unknown, fallback = 0): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) {
    return Number(value);
  }
  return fallback;
}

function asStr(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function personRow(label: string, person: YearWrappedPerson | undefined): ShareCardRow | null {
  if (!person) return null;
  return {
    label,
    value: person.name,
    sub: `${person.games} ${plural(person.games, "game")} · ${person.wins}–${person.losses}`,
  };
}

function compactHonorDetail(honor: YearWrappedHonor): string {
  const data = honor.data ?? {};
  if (honor.slug === "night_of_year") {
    const date = formatShortDate(asStr(data.date));
    const record = `${asNum(data.wins)}–${asNum(data.losses)}`;
    return date ? `${record} · ${date}` : record;
  }
  if (honor.slug === "longest_night") {
    const games = asNum(data.games);
    const date = formatShortDate(asStr(data.date));
    const count = `${games} ${plural(games, "game")}`;
    return date ? `${count} · ${date}` : count;
  }
  if (honor.slug === "best_month") {
    const month = formatMonthName(asNum(data.month));
    const pct = formatPercent(asNum(data.win_pct));
    return month ? `${month} · ${pct}` : pct;
  }
  if (honor.slug === "closest_win" || honor.slug === "biggest_blowout") {
    return `${asNum(data.points_for)}–${asNum(data.points_against)}`;
  }
  return "";
}

function volumeTitleFor(data: YearWrappedData): string {
  const volume = buildHonorViews(data.honors ?? []).find((h) => h.slug === "volume");
  if (volume) return volume.title;
  if (data.stats.games > 0) return VOLUME_HONORS[volumeTierForGames(data.stats.games)].title;
  return `${data.year} Wrapped`;
}

export function graphemeUnits(text: string): string[] {
  if (typeof Intl !== "undefined" && "Segmenter" in Intl) {
    return [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)].map(
      (part) => part.segment
    );
  }
  return [...text];
}

export function fitShareCardText(
  measure: (text: string) => number,
  text: string,
  maxWidth: number
): string {
  if (measure(text) <= maxWidth) return text;
  const units = graphemeUnits(text);
  while (units.length > 0 && measure(`${units.join("")}…`) > maxWidth) {
    units.pop();
  }
  return units.length > 0 ? `${units.join("")}…` : "…";
}

export function shareCardSessionsLine(data: YearWrappedData): string {
  const sessions = data.stats.sessions;
  const active = data.stats.activeMonths;
  const clubMonths = data.stats.clubActiveMonths;
  const monthBit =
    active > 0 && clubMonths > active
      ? `${active} of ${clubMonths} ${plural(clubMonths, "month")}`
      : `${active} ${plural(active, "month")}`;
  return `${sessions} ${plural(sessions, "session")} · ${monthBit}`;
}

export function buildShareCardModel(data: YearWrappedData): ShareCardModel {
  const monthly = Array.isArray(data.monthly) ? data.monthly : [];
  const honors = Array.isArray(data.honors) ? data.honors : [];
  const partners = Array.isArray(data.topPartners) ? data.topPartners : [];
  const rivals = Array.isArray(data.topRivals) ? data.topRivals : [];
  const { stats } = data;

  const maxGames = Math.max(0, ...monthly.map((m) => m.games));
  const peak = monthly.reduce((best, m) => (m.games > best.games ? m : best), {
    month: 0,
    games: 0,
  });

  const rows: ShareCardRow[] = [];
  if (peak.games > 0) {
    rows.push({
      label: "Busiest",
      value: `${formatMonthName(peak.month)} · ${peak.games}`,
      sub: null,
    });
  }
  if (stats.longestWinStreak > 0) {
    rows.push({
      label: "Streak",
      value: `${stats.longestWinStreak} ${plural(stats.longestWinStreak, "win")}`,
      sub: formatStreakRange(stats.streakStart, stats.streakEnd) || null,
    });
  }
  const partner = personRow("Partner", partners[0]);
  if (partner) rows.push(partner);
  const rival = personRow("Rival", rivals[0]);
  if (rival) rows.push(rival);

  return {
    playerName: data.playerName,
    year: data.year,
    clubName: data.clubName,
    mark: "Year Wrapped",
    volumeTitle: volumeTitleFor(data),
    games: stats.games,
    gamesLabel: `${plural(stats.games, "game")} played`,
    record: `${stats.wins}–${stats.losses}`,
    winPct: formatPercent(stats.winPct),
    sessionsLine: shareCardSessionsLine(data),
    rows,
    honors: buildHonorViews(honors)
      .filter((view) => view.slug !== "volume")
      .map((view) => {
        const source = honors.find((h) => h.slug === view.slug);
        return {
          slug: view.slug,
          title: view.title,
          detail: source ? compactHonorDetail(source) : "",
        };
      }),
    months: Array.from({ length: 12 }, (_, i) => {
      const month = i + 1;
      const games = monthly.find((m) => m.month === month)?.games ?? 0;
      return {
        month,
        letter: MONTH_LETTERS[i],
        games,
        height: maxGames > 0 ? games / maxGames : 0,
        peak: peak.games > 0 && month === peak.month,
      };
    }),
  };
}
