"use client";

import {
  buildHonorViews,
  plural,
  volumeTierForGames,
  VOLUME_HONORS,
} from "@/lib/year-wrapped-honors";
import type { YearWrappedData } from "@/lib/year-wrapped-types";

export type ShareOutcome = "shared" | "downloaded" | "cancelled" | "error";

function roundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function slugForFile(name: string): string {
  const safe = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return safe || "player";
}

function volumeTitleFor(data: YearWrappedData): string {
  const volume = buildHonorViews(data.honors).find((h) => h.slug === "volume");
  if (volume) return volume.title;
  if (data.stats.games === 0) return "";
  return VOLUME_HONORS[volumeTierForGames(data.stats.games)].title;
}

export function shareCardFootLine(data: YearWrappedData): string {
  return `${data.stats.sessions} ${plural(data.stats.sessions, "session")} · ${data.stats.activeMonths} ${plural(data.stats.activeMonths, "month")}`.toUpperCase();
}

export function shareTextFor(
  data: YearWrappedData,
  opts?: { publicView?: boolean; url?: string }
): string {
  const line = opts?.publicView
    ? data.stats.games > 0
      ? `${data.playerName} played ${data.stats.games} ${plural(data.stats.games, "game")} in ${data.year}. 🏸`
      : `${data.playerName}’s ${data.year} Year Wrapped. 🏸`
    : data.stats.games > 0
      ? `I played ${data.stats.games} ${plural(data.stats.games, "game")} in ${data.year}. 🏸`
      : `Here's my ${data.year} Year Wrapped. 🏸`;
  return opts?.url ? `${line}\n${opts.url}` : line;
}

function canvasFonts(): { display: string; mono: string } {
  const hero = document.querySelector<HTMLElement>(".yw-root .hero-number");
  const mark = document.querySelector<HTMLElement>(".yw-root .app-mark");
  return {
    display: hero
      ? getComputedStyle(hero).fontFamily
      : '"Barlow Condensed", Impact, "Arial Narrow", sans-serif',
    mono: mark ? getComputedStyle(mark).fontFamily : '"JetBrains Mono", monospace',
  };
}

export async function makeShareCardBlob(data: YearWrappedData): Promise<Blob | null> {
  try {
    await document.fonts.ready;
  } catch {
    // Fall through with system fonts.
  }

  const w = 1080;
  const h = 1350;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  const pad = 72;
  const name = data.playerName.toUpperCase();
  const volumeTitle = volumeTitleFor(data);
  const { display, mono } = canvasFonts();
  const nameSize = Math.max(22, Math.min(34, 34 * (12 / Math.max(12, name.length))));

  roundedRectPath(ctx, 4, 4, w - 8, h - 8, 64);
  ctx.save();
  ctx.clip();

  ctx.fillStyle = "#071222";
  ctx.fillRect(0, 0, w, h);

  const glow = ctx.createRadialGradient(w * 0.84, h * 0.04, 0, w * 0.84, h * 0.04, w * 0.9);
  glow.addColorStop(0, "rgba(245,165,36,.32)");
  glow.addColorStop(1, "rgba(245,165,36,0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, w, h);

  const lowGlow = ctx.createRadialGradient(w * 0.1, h * 0.95, 0, w * 0.1, h * 0.95, w * 0.7);
  lowGlow.addColorStop(0, "rgba(245,165,36,.09)");
  lowGlow.addColorStop(1, "rgba(245,165,36,0)");
  ctx.fillStyle = lowGlow;
  ctx.fillRect(0, 0, w, h);

  ctx.strokeStyle = "rgba(245,240,230,.08)";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(w * 0.56, 0);
  ctx.lineTo(w * 0.96, h);
  ctx.moveTo(w * 0.08, h * 0.72);
  ctx.lineTo(w * 0.72, 0);
  ctx.stroke();

  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";
  ctx.font = `600 ${nameSize}px ${mono}`;
  ctx.fillStyle = "rgba(245,240,230,.86)";
  ctx.fillText(name, pad, 122);
  ctx.textAlign = "right";
  ctx.font = `600 34px ${mono}`;
  ctx.fillStyle = "#f5a524";
  ctx.fillText(String(data.year), w - pad, 122);
  ctx.textAlign = "left";

  ctx.font = `700 30px ${mono}`;
  ctx.fillStyle = "#f5a524";
  ctx.fillText("YEAR WRAPPED", pad, 196);

  const gamesSize = data.stats.games >= 1000 ? 300 : 410;
  ctx.font = `italic 900 ${gamesSize}px ${display}`;
  ctx.fillStyle = "#f5f0e6";
  ctx.fillText(String(data.stats.games), 56, 590);

  ctx.font = `700 34px ${mono}`;
  ctx.fillStyle = "#f5a524";
  ctx.fillText("GAMES PLAYED", pad, 660);

  const activeMonthSet = new Set(
    data.monthly.filter((m) => m.games > 0).map((m) => Number(m.month))
  );
  for (let i = 0; i < 12; i++) {
    ctx.fillStyle = activeMonthSet.has(i + 1) ? "#f5a524" : "rgba(245,240,230,.15)";
    ctx.fillRect(pad + i * 60, 712, 46, 4);
  }

  ctx.font = `600 34px ${mono}`;
  ctx.fillStyle = "#f5f0e6";
  const record = `${data.stats.wins}–${data.stats.losses}`;
  ctx.fillText(record, pad, 820);
  const recordWidth = ctx.measureText(record).width;
  ctx.fillStyle = "rgba(245,240,230,.45)";
  ctx.beginPath();
  ctx.arc(pad + recordWidth + 28, 808, 4, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#f5a524";
  ctx.fillText(`${data.stats.winPct.toFixed(1)}%`, pad + recordWidth + 58, 820);

  ctx.font = `600 26px ${mono}`;
  ctx.fillStyle = "rgba(245,240,230,.74)";
  ctx.fillText(shareCardFootLine(data), pad, 1248);
  ctx.textAlign = "right";
  ctx.fillStyle = "#f5a524";
  ctx.fillText((volumeTitle || `${data.year} WRAPPED`).toUpperCase(), w - pad, 1248);
  ctx.restore();

  ctx.strokeStyle = "rgba(245,165,36,.72)";
  ctx.lineWidth = 4;
  roundedRectPath(ctx, 4, 4, w - 8, h - 8, 64);
  ctx.stroke();

  return await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function filenameFor(data: YearWrappedData): string {
  return `${slugForFile(data.playerName)}-${data.year}-wrapped.png`;
}

export async function downloadYearCard(data: YearWrappedData): Promise<ShareOutcome> {
  const blob = await makeShareCardBlob(data);
  if (!blob) return "error";
  downloadBlob(blob, filenameFor(data));
  return "downloaded";
}

export async function shareYearWrapped(
  data: YearWrappedData,
  opts?: { publicView?: boolean; url?: string }
): Promise<ShareOutcome> {
  const blob = await makeShareCardBlob(data);
  if (!blob) return "error";

  const filename = filenameFor(data);
  const title = `${data.playerName}'s ${data.year} Wrapped`;
  const text = shareTextFor(data, opts);

  if (
    typeof navigator !== "undefined" &&
    typeof navigator.canShare === "function" &&
    typeof navigator.share === "function"
  ) {
    const file = new File([blob], filename, { type: "image/png" });
    if (navigator.canShare({ files: [file] })) {
      try {
        // URL lives in `text` only. Passing it again as `url` duplicates the
        // link in targets that concatenate both fields.
        await navigator.share({ title, text, files: [file] });
        return "shared";
      } catch (err) {
        if (err && typeof err === "object" && "name" in err && err.name === "AbortError") {
          return "cancelled";
        }
      }
    }
  }

  downloadBlob(blob, filename);
  return "downloaded";
}

export async function copyYearLink(url: string): Promise<boolean> {
  try {
    if (!navigator.clipboard) return false;
    await navigator.clipboard.writeText(url);
    return true;
  } catch {
    return false;
  }
}
