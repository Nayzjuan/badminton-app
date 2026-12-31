"use client";

import { plural } from "@/lib/year-wrapped-honors";
import { buildShareCardModel, shareCardSessionsLine } from "@/lib/year-wrapped-share-card";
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

export function shareCardFootLine(data: YearWrappedData): string {
  return shareCardSessionsLine(data).toUpperCase();
}

function fitText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let next = text;
  while (next.length > 1 && ctx.measureText(`${next}…`).width > maxWidth) {
    next = next.slice(0, -1);
  }
  return `${next}…`;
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
  const inner = w - pad * 2;
  const card = buildShareCardModel(data);
  const name = card.playerName.toUpperCase();
  const { display, mono } = canvasFonts();
  const nameSize = Math.max(22, Math.min(34, 34 * (12 / Math.max(12, name.length))));
  const labelX = pad;
  const valueX = pad + 176;
  const valueMax = inner - 176;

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
  ctx.fillText(fitText(ctx, name, inner - 140), pad, 108);
  ctx.textAlign = "right";
  ctx.font = `600 34px ${mono}`;
  ctx.fillStyle = "#f5a524";
  ctx.fillText(String(card.year), w - pad, 108);
  ctx.textAlign = "left";

  ctx.font = `700 22px ${mono}`;
  ctx.fillStyle = "#f5a524";
  ctx.fillText("YEAR WRAPPED", pad, 158);

  ctx.font = `italic 900 64px ${display}`;
  ctx.fillStyle = "#f5f0e6";
  ctx.fillText(fitText(ctx, card.volumeTitle.toUpperCase(), inner), pad, 230);

  const gamesSize = card.games >= 1000 ? 118 : 148;
  ctx.font = `italic 900 ${gamesSize}px ${display}`;
  ctx.fillText(String(card.games), pad - 6, 372);

  ctx.font = `700 20px ${mono}`;
  ctx.fillStyle = "#f5a524";
  ctx.fillText(card.gamesLabel.toUpperCase(), pad, 412);

  ctx.textAlign = "right";
  ctx.font = `italic 900 64px ${display}`;
  ctx.fillStyle = "#f5f0e6";
  ctx.fillText(card.record, w - pad, 352);
  ctx.font = `700 22px ${mono}`;
  ctx.fillStyle = "#f5a524";
  ctx.fillText(card.winPct, w - pad, 392);
  ctx.textAlign = "left";

  const barTop = 448;
  const barMax = 92;
  const barGap = 14;
  const barWidth = (inner - barGap * 11) / 12;
  for (const month of card.months) {
    const x = pad + (month.month - 1) * (barWidth + barGap);
    const barH = month.games > 0 ? Math.max(10, month.height * barMax) : 4;
    ctx.fillStyle = month.peak ? "#f5f0e6" : month.games > 0 ? "#f5a524" : "rgba(245,240,230,.16)";
    ctx.fillRect(x, barTop + (barMax - barH), barWidth, barH);
    ctx.font = `600 16px ${mono}`;
    ctx.fillStyle = "rgba(245,240,230,.42)";
    ctx.textAlign = "center";
    ctx.fillText(month.letter, x + barWidth / 2, barTop + barMax + 24);
  }
  ctx.textAlign = "left";

  ctx.font = `600 22px ${mono}`;
  ctx.fillStyle = "rgba(245,240,230,.72)";
  ctx.fillText(card.sessionsLine.toUpperCase(), pad, 596);

  ctx.strokeStyle = "rgba(245,240,230,.12)";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(pad, 628);
  ctx.lineTo(w - pad, 628);
  ctx.stroke();

  let y = 678;
  for (const row of card.rows) {
    ctx.font = `700 18px ${mono}`;
    ctx.fillStyle = "#f5a524";
    ctx.fillText(row.label.toUpperCase(), labelX, y);
    ctx.font = `italic 600 32px ${display}`;
    ctx.fillStyle = "#f5f0e6";
    ctx.fillText(fitText(ctx, row.value, valueMax), valueX, y);
    if (row.sub) {
      ctx.font = `500 20px ${mono}`;
      ctx.fillStyle = "rgba(245,240,230,.55)";
      ctx.fillText(fitText(ctx, row.sub, valueMax), valueX, y + 28);
      y += 70;
    } else {
      y += 48;
    }
  }

  if (card.honors.length > 0) {
    if (card.rows.length > 0) y += 8;
    ctx.font = `700 18px ${mono}`;
    ctx.fillStyle = "#f5a524";
    ctx.fillText("HONORS", pad, y);
    y += 40;
    for (const honor of card.honors) {
      if (y > 1228) break;
      ctx.font = `700 20px ${mono}`;
      ctx.fillStyle = "rgba(245,240,230,.86)";
      ctx.fillText(honor.title.toUpperCase(), pad, y);
      if (honor.detail) {
        ctx.textAlign = "right";
        ctx.font = `500 20px ${mono}`;
        ctx.fillStyle = "rgba(245,240,230,.55)";
        ctx.fillText(fitText(ctx, honor.detail, 360), w - pad, y);
        ctx.textAlign = "left";
      }
      y += 36;
    }
  }

  ctx.font = `600 20px ${mono}`;
  ctx.fillStyle = "rgba(245,240,230,.5)";
  ctx.fillText(
    fitText(ctx, (card.clubName || "BADMINTON QUEUE").toUpperCase(), inner - 220),
    pad,
    1284
  );
  ctx.textAlign = "right";
  ctx.fillStyle = "#f5a524";
  ctx.fillText(card.volumeTitle.toUpperCase(), w - pad, 1284);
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
