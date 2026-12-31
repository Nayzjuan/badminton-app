// ============================================================
// Month helpers — Manila-calendar month math + labels
// ============================================================
// Pure, side-effect-free utilities shared by the monthly leaderboard
// server action (labels) and the useLeaderboard hook (default month).
// The "current month" is always computed in CLUB_TIMEZONE (Asia/Manila),
// never the runtime/browser timezone, so it matches the DB's month
// definition (get_monthly_leaderboard / get_leaderboard_months).
// ============================================================

import { CLUB_TIMEZONE } from "@/lib/constants";

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

/** A 1-based calendar month in the club timezone. */
export type YearMonth = { year: number; month: number };

/** "June 2026". `month` is 1-based; out-of-range months render "?". */
export function formatMonthLabel(year: number, month: number): string {
  const name = MONTH_NAMES[month - 1] ?? "?";
  return `${name} ${year}`;
}

/**
 * The current calendar month in CLUB_TIMEZONE (Asia/Manila), regardless of the
 * runtime/browser timezone. Returns a 1-based month. `now` is injectable for tests.
 */
export function getCurrentManilaMonth(now: Date = new Date()): YearMonth {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: CLUB_TIMEZONE,
    year: "numeric",
    month: "numeric",
  }).formatToParts(now);
  const year = Number(parts.find((p) => p.type === "year")?.value);
  const month = Number(parts.find((p) => p.type === "month")?.value);
  return { year, month };
}

/** True when the given year/month is the current Manila month. */
export function isCurrentManilaMonth(year: number, month: number, now: Date = new Date()): boolean {
  const cur = getCurrentManilaMonth(now);
  return cur.year === year && cur.month === month;
}

/**
 * The current calendar year in CLUB_TIMEZONE. `now` is injectable for tests.
 */
export function getCurrentManilaYear(now: Date = new Date()): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: CLUB_TIMEZONE,
    year: "numeric",
  }).formatToParts(now);
  return Number(parts.find((p) => p.type === "year")?.value);
}

/** True when the given year is the current Manila calendar year. */
export function isCurrentManilaYear(year: number, now: Date = new Date()): boolean {
  return getCurrentManilaYear(now) === year;
}

function getTimeZoneOffsetMs(date: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const value = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((part) => part.type === type)?.value);
  const asUtc = Date.UTC(
    value("year"),
    value("month") - 1,
    value("day"),
    value("hour"),
    value("minute"),
    value("second")
  );
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

/**
 * The next January 1 00:00 in CLUB_TIMEZONE, as an epoch millisecond value.
 * The annual leaderboard uses this to arm its year-rollover check without a
 * deploy or a server schedule.
 */
export function getNextManilaYearStartMs(now: Date = new Date()): number {
  const year = getCurrentManilaYear(now);
  const utcMidnight = Date.UTC(year + 1, 0, 1, 0, 0, 0);
  const offset = getTimeZoneOffsetMs(new Date(utcMidnight), CLUB_TIMEZONE);
  return utcMidnight - offset;
}

/** Milliseconds until the next Manila January 1. */
export function msUntilNextManilaYear(now: Date = new Date()): number {
  return Math.max(0, getNextManilaYearStartMs(now) - now.getTime());
}
