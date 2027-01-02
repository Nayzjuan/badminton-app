"use client";

// ============================================================
// Session Wrapped share card — 1080×1350 scoreboard PNG
// ============================================================
// A broadcast scoreboard, not a shrunken web page: the night's W–L
// record owns the upper half, four stat columns sit on one rule,
// then up to three awards as a typeset list, signed off by the club.
//
// The model is pure (src/lib/session-wrapped-share-card.ts). This
// file only draws it and hands the blob to the shared share/download
// helpers.
// ============================================================

import type { SessionShareCardModel } from "@/lib/session-wrapped-share-card";
import {
  canvasToBlob,
  downloadBlob,
  fitCanvasText,
  roundedRectPath,
  shareOrDownloadFile,
  slugForFile,
  waitForShareFonts,
  type ShareOutcome,
} from "./share-canvas";

export const SESSION_SHARE_WIDTH = 1080;
export const SESSION_SHARE_HEIGHT = 1350;

const W = SESSION_SHARE_WIDTH;
const H = SESSION_SHARE_HEIGHT;
const PAD = 72;
const INNER = W - PAD * 2;

const BG = "#071222";
const INK = "#f5f0e6";
const AMBER = "#f5a524";

const DISPLAY = '"Barlow Condensed", Impact, "Arial Narrow", sans-serif';
const MONO = '"JetBrains Mono", ui-monospace, monospace';
const BODY = "Inter, system-ui, -apple-system, sans-serif";

const FONT_SPECS = [
  'italic 900 64px "Barlow Condensed"',
  'italic 700 64px "Barlow Condensed"',
  '700 20px "JetBrains Mono"',
  '500 20px "Inter"',
];

function fitDisplaySize(
  ctx: CanvasRenderingContext2D,
  text: string,
  baseSize: number,
  minSize: number,
  maxWidth: number
): number {
  ctx.font = `italic 900 ${baseSize}px ${DISPLAY}`;
  const width = ctx.measureText(text).width;
  if (width <= maxWidth) return baseSize;
  return Math.max(minSize, Math.floor((baseSize * maxWidth) / width));
}

function rule(ctx: CanvasRenderingContext2D, y: number, alpha: number): void {
  ctx.strokeStyle = `rgba(245,240,230,${alpha})`;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(PAD, y);
  ctx.lineTo(W - PAD, y);
  ctx.stroke();
}

/**
 * Draw the card into any 2D context. Exported so a test or preview can
 * draw at any scale; the share output is always 1080×1350.
 */
export function drawSessionShareCard(
  ctx: CanvasRenderingContext2D,
  model: SessionShareCardModel
): void {
  roundedRectPath(ctx, 4, 4, W - 8, H - 8, 64);
  ctx.save();
  ctx.clip();

  ctx.fillStyle = BG;
  ctx.fillRect(0, 0, W, H);

  // Broadcast glow: one warm light from the scoreboard's top-right corner.
  const glow = ctx.createRadialGradient(W * 0.88, 0, 0, W * 0.88, 0, W * 0.86);
  glow.addColorStop(0, "rgba(245,165,36,.28)");
  glow.addColorStop(1, "rgba(245,165,36,0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);

  const lowGlow = ctx.createRadialGradient(W * 0.08, H * 0.98, 0, W * 0.08, H * 0.98, W * 0.62);
  lowGlow.addColorStop(0, "rgba(245,165,36,.08)");
  lowGlow.addColorStop(1, "rgba(245,165,36,0)");
  ctx.fillStyle = lowGlow;
  ctx.fillRect(0, 0, W, H);

  ctx.textBaseline = "alphabetic";

  // ── Masthead ────────────────────────────────────────────────
  ctx.textAlign = "left";
  ctx.font = `700 22px ${MONO}`;
  ctx.fillStyle = AMBER;
  ctx.fillText("SESSION WRAPPED", PAD, 104);

  ctx.textAlign = "right";
  ctx.font = `600 22px ${MONO}`;
  ctx.fillStyle = "rgba(245,240,230,.62)";
  if (model.dateLabel) ctx.fillText(model.dateLabel.toUpperCase(), W - PAD, 104);
  ctx.textAlign = "left";

  ctx.font = `italic 900 72px ${DISPLAY}`;
  ctx.fillStyle = INK;
  ctx.fillText(fitCanvasText(ctx, model.playerName.toUpperCase(), INNER), PAD, 192);

  ctx.font = `600 26px ${MONO}`;
  ctx.fillStyle = AMBER;
  ctx.fillText(fitCanvasText(ctx, model.sessionName.toUpperCase(), INNER), PAD, 246);

  // ── The record (upper half) ─────────────────────────────────
  ctx.font = `700 20px ${MONO}`;
  ctx.fillStyle = "rgba(245,240,230,.55)";
  ctx.fillText("TONIGHT'S RECORD", PAD, 348);

  const recordSize = fitDisplaySize(ctx, model.record, 330, 140, INNER);
  ctx.font = `italic 900 ${recordSize}px ${DISPLAY}`;
  ctx.fillStyle = INK;
  ctx.fillText(model.record, PAD - 6, 650);

  ctx.font = `600 22px ${MONO}`;
  ctx.fillStyle = "rgba(245,240,230,.62)";
  ctx.fillText(model.hasGames ? `${model.games} GAMES PLAYED` : "NO GAMES PLAYED", PAD, 704);

  rule(ctx, 752, 0.14);

  // ── Stat columns ────────────────────────────────────────────
  const stats = [
    { label: "GAMES", value: String(model.games) },
    { label: "WIN RATE", value: model.winPct },
    { label: "RANK", value: model.rank },
    { label: "POINT DIFF", value: model.pointDiff },
  ];
  const colWidth = INNER / 4;
  stats.forEach((stat, index) => {
    const x = PAD + index * colWidth;
    ctx.textAlign = "left";
    ctx.font = `700 17px ${MONO}`;
    ctx.fillStyle = AMBER;
    ctx.fillText(stat.label, x, 802);
    ctx.font = `italic 900 58px ${DISPLAY}`;
    ctx.fillStyle = INK;
    ctx.fillText(fitCanvasText(ctx, stat.value, colWidth - 18), x - 2, 868);
  });

  rule(ctx, 916, 0.14);

  // ── Awards ──────────────────────────────────────────────────
  ctx.font = `700 20px ${MONO}`;
  ctx.fillStyle = AMBER;
  ctx.fillText("AWARDS", PAD, 970);

  let y = 1024;
  if (model.awards.length === 0) {
    ctx.font = `500 28px ${BODY}`;
    ctx.fillStyle = "rgba(245,240,230,.55)";
    ctx.fillText("No awards tonight.", PAD, y);
  } else {
    for (let i = 0; i < Math.min(3, model.awards.length); i++) {
      const award = model.awards[i];
      ctx.textAlign = "left";
      ctx.font = `700 18px ${MONO}`;
      ctx.fillStyle = "rgba(245,165,36,.8)";
      ctx.fillText(String(i + 1).padStart(2, "0"), PAD, y - 2);

      ctx.font = `italic 700 36px ${DISPLAY}`;
      ctx.fillStyle = INK;
      ctx.fillText(fitCanvasText(ctx, award.title.toUpperCase(), INNER - 54), PAD + 54, y);

      if (award.detail) {
        ctx.font = `500 20px ${BODY}`;
        ctx.fillStyle = "rgba(245,240,230,.60)";
        ctx.fillText(fitCanvasText(ctx, award.detail, INNER - 54), PAD + 54, y + 28);
        y += 88;
      } else {
        y += 62;
      }
    }
  }

  rule(ctx, 1262, 0.1);

  // ── Sign-off ────────────────────────────────────────────────
  ctx.textAlign = "left";
  ctx.font = `700 20px ${MONO}`;
  ctx.fillStyle = "rgba(245,240,230,.58)";
  ctx.fillText(
    fitCanvasText(ctx, (model.clubName || "BADMINTON QUEUE").toUpperCase(), INNER - 300),
    PAD,
    1302
  );

  ctx.textAlign = "right";
  ctx.fillStyle = AMBER;
  ctx.font = `700 20px ${MONO}`;
  ctx.fillText("SESSION WRAPPED", W - PAD, 1302);
  ctx.textAlign = "left";

  ctx.restore();

  // Amber frame, drawn after the clipped fill.
  ctx.strokeStyle = "rgba(245,165,36,.72)";
  ctx.lineWidth = 4;
  roundedRectPath(ctx, 4, 4, W - 8, H - 8, 64);
  ctx.stroke();
}

export function sessionShareTitle(model: SessionShareCardModel): string {
  return `${model.playerName}'s Session Wrapped`;
}

export function sessionShareText(model: SessionShareCardModel, url?: string): string {
  const body = model.hasGames
    ? `I played ${model.games} games and went ${model.record} at ${model.sessionName} 🏸`
    : `My Session Wrapped from ${model.sessionName} 🏸`;
  return url ? `${body}\n${url}` : body;
}

export function sessionShareFilename(model: SessionShareCardModel): string {
  return `${slugForFile(model.playerName)}-wrapped.png`;
}

export async function makeSessionShareCardBlob(model: SessionShareCardModel): Promise<Blob | null> {
  await waitForShareFonts(FONT_SPECS);

  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  drawSessionShareCard(ctx, model);
  return await canvasToBlob(canvas);
}

export async function downloadSessionShareCard(
  model: SessionShareCardModel
): Promise<ShareOutcome> {
  const blob = await makeSessionShareCardBlob(model);
  if (!blob) return "error";
  try {
    downloadBlob(blob, sessionShareFilename(model));
    return "downloaded";
  } catch {
    return "error";
  }
}

export async function shareSessionShareCard(
  model: SessionShareCardModel,
  opts: { url?: string } = {}
): Promise<ShareOutcome> {
  const blob = await makeSessionShareCardBlob(model);
  if (!blob) return "error";

  return await shareOrDownloadFile({
    blob,
    filename: sessionShareFilename(model),
    title: sessionShareTitle(model),
    text: sessionShareText(model, opts.url),
  });
}
