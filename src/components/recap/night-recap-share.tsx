"use client";

// ============================================================
// Night Recap share — 1080×1350 results card + share controls
// ============================================================
// Reuses PR-02's generic share-canvas helpers (font readiness, text
// fitting, blob export, native file share / download / copy). The card
// is a compact results sheet: masthead, three totals, widest win, the
// two headline night-best lines and up to two rare awards.
// ============================================================

import { useState } from "react";
import { clubRecap } from "@/lib/club-paths";
import { formatSessionShareDate } from "@/lib/session-wrapped-share-card";
import type { NightRecapData } from "@/lib/night-recap";
import {
  canvasToBlob,
  copyShareText,
  downloadBlob,
  fitCanvasText,
  roundedRectPath,
  shareOrDownloadFile,
  slugForFile,
  waitForShareFonts,
  type ShareOutcome,
} from "@/components/wrapped/share-canvas";
import styles from "./night-recap.module.css";

export const NIGHT_RECAP_WIDTH = 1080;
export const NIGHT_RECAP_HEIGHT = 1350;

const W = NIGHT_RECAP_WIDTH;
const H = NIGHT_RECAP_HEIGHT;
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

function rule(ctx: CanvasRenderingContext2D, y: number, alpha = 0.14): void {
  ctx.strokeStyle = `rgba(245,240,230,${alpha})`;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(PAD, y);
  ctx.lineTo(W - PAD, y);
  ctx.stroke();
}

export function drawNightRecapCard(ctx: CanvasRenderingContext2D, data: NightRecapData): void {
  const { recap } = data;
  const dateLabel = formatSessionShareDate(data.sessionDate);

  roundedRectPath(ctx, 4, 4, W - 8, H - 8, 64);
  ctx.save();
  ctx.clip();

  ctx.fillStyle = BG;
  ctx.fillRect(0, 0, W, H);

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
  ctx.fillText("NIGHT RECAP", PAD, 104);

  ctx.textAlign = "right";
  ctx.font = `600 22px ${MONO}`;
  ctx.fillStyle = "rgba(245,240,230,.62)";
  if (dateLabel) ctx.fillText(dateLabel.toUpperCase(), W - PAD, 104);
  ctx.textAlign = "left";

  ctx.font = `italic 900 72px ${DISPLAY}`;
  ctx.fillStyle = INK;
  ctx.fillText(fitCanvasText(ctx, (data.clubName || "Badminton").toUpperCase(), INNER), PAD, 192);

  ctx.font = `600 26px ${MONO}`;
  ctx.fillStyle = AMBER;
  ctx.fillText(fitCanvasText(ctx, (data.sessionName || "Night").toUpperCase(), INNER), PAD, 246);

  // ── Three totals on one line ────────────────────────────────
  const totals = [
    { label: "PLAYERS", value: recap.playerCount },
    { label: "MATCHES", value: recap.matchCount },
    { label: "POINTS", value: recap.totalPoints },
  ];
  const colWidth = INNER / 3;
  totals.forEach((total, index) => {
    const x = PAD + index * colWidth;
    ctx.textAlign = "left";
    ctx.font = `700 18px ${MONO}`;
    ctx.fillStyle = AMBER;
    ctx.fillText(total.label, x, 340);
    ctx.font = `italic 900 84px ${DISPLAY}`;
    ctx.fillStyle = INK;
    ctx.fillText(String(total.value), x, 430);
  });
  rule(ctx, 480);

  // ── Widest win ──────────────────────────────────────────────
  ctx.textAlign = "left";
  ctx.font = `700 20px ${MONO}`;
  ctx.fillStyle = AMBER;
  ctx.fillText("WIDEST WIN", PAD, 535);

  if (recap.widestWin) {
    const names =
      recap.widestWin.winnerNames.length > 0 ? recap.widestWin.winnerNames.join(" & ") : "—";
    ctx.font = `italic 800 40px ${DISPLAY}`;
    ctx.fillStyle = INK;
    ctx.fillText(fitCanvasText(ctx, names.toUpperCase(), INNER - 240), PAD, 595);

    ctx.font = `italic 900 100px ${DISPLAY}`;
    ctx.fillStyle = INK;
    ctx.fillText(`${recap.widestWin.winnerScore}–${recap.widestWin.loserScore}`, PAD, 705);

    ctx.textAlign = "right";
    ctx.font = `700 22px ${MONO}`;
    ctx.fillStyle = AMBER;
    ctx.fillText(`BY ${recap.widestWin.margin}`, W - PAD, 705);
    ctx.textAlign = "left";
  } else {
    ctx.font = `500 30px ${BODY}`;
    ctx.fillStyle = "rgba(245,240,230,.55)";
    ctx.fillText("No margin to report.", PAD, 600);
  }

  // ── Night's best (two headline lines) ───────────────────────
  let y = 810;
  ctx.font = `700 20px ${MONO}`;
  ctx.fillStyle = AMBER;
  ctx.fillText("NIGHT'S BEST", PAD, y);
  const best = recap.nightBest.slice(0, 2);
  if (best.length === 0) {
    ctx.font = `500 28px ${BODY}`;
    ctx.fillStyle = "rgba(245,240,230,.55)";
    ctx.fillText("No superlatives yet.", PAD, y + 54);
    y += 84;
  } else {
    y += 58;
    for (const entry of best) {
      const names = `${entry.names.join(", ")}${entry.extra > 0 ? ` +${entry.extra}` : ""}`;
      ctx.textAlign = "left";
      ctx.font = `700 20px ${MONO}`;
      ctx.fillStyle = "rgba(245,240,230,.58)";
      ctx.fillText(entry.label.toUpperCase(), PAD, y);
      ctx.textAlign = "right";
      ctx.font = `italic 900 46px ${DISPLAY}`;
      ctx.fillStyle = INK;
      ctx.fillText(fitCanvasText(ctx, entry.value, 280), W - PAD, y);
      ctx.textAlign = "left";
      ctx.font = `italic 700 30px ${DISPLAY}`;
      ctx.fillStyle = INK;
      ctx.fillText(fitCanvasText(ctx, names.toUpperCase(), INNER), PAD, y + 36);
      y += 88;
    }
  }

  // ── Rare awards ─────────────────────────────────────────────
  const awards = recap.rareAwards.slice(0, 2);
  if (awards.length > 0) {
    ctx.font = `700 20px ${MONO}`;
    ctx.fillStyle = AMBER;
    ctx.fillText("AWARD HIGHLIGHTS", PAD, y + 24);
    awards.forEach((award, index) => {
      const line = `${award.title} — ${award.playerName}`;
      ctx.font = `italic 700 32px ${DISPLAY}`;
      ctx.fillStyle = INK;
      ctx.fillText(fitCanvasText(ctx, line.toUpperCase(), INNER), PAD, y + 70 + index * 44);
    });
  }

  // ── Sign-off ────────────────────────────────────────────────
  rule(ctx, 1262, 0.1);
  ctx.textAlign = "left";
  ctx.font = `700 20px ${MONO}`;
  ctx.fillStyle = "rgba(245,240,230,.58)";
  ctx.fillText(
    fitCanvasText(ctx, (data.clubName || "BADMINTON QUEUE").toUpperCase(), INNER - 300),
    PAD,
    1302
  );
  ctx.textAlign = "right";
  ctx.fillStyle = AMBER;
  ctx.font = `700 20px ${MONO}`;
  ctx.fillText("NIGHT RECAP", W - PAD, 1302);
  ctx.textAlign = "left";

  ctx.restore();

  ctx.strokeStyle = "rgba(245,165,36,.72)";
  ctx.lineWidth = 4;
  roundedRectPath(ctx, 4, 4, W - 8, H - 8, 64);
  ctx.stroke();
}

export function nightRecapShareTitle(data: NightRecapData): string {
  return `${data.clubName} — Night Recap`;
}

export function nightRecapShareText(data: NightRecapData, url?: string): string {
  const players = `${data.recap.playerCount} ${data.recap.playerCount === 1 ? "player" : "players"}`;
  const matches = `${data.recap.matchCount} ${data.recap.matchCount === 1 ? "match" : "matches"}`;
  const body = `Last night at ${data.clubName}: ${players}, ${matches}, ${data.recap.totalPoints} points. 🏸`;
  return url ? `${body}\n${url}` : body;
}

export function nightRecapFilename(data: NightRecapData): string {
  return `${slugForFile(data.clubSlug)}-${slugForFile(data.sessionName)}-recap.png`;
}

export async function makeNightRecapCardBlob(data: NightRecapData): Promise<Blob | null> {
  await waitForShareFonts(FONT_SPECS);
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  drawNightRecapCard(ctx, data);
  return await canvasToBlob(canvas);
}

export async function downloadNightRecapCard(data: NightRecapData): Promise<ShareOutcome> {
  const blob = await makeNightRecapCardBlob(data);
  if (!blob) return "error";
  try {
    downloadBlob(blob, nightRecapFilename(data));
    return "downloaded";
  } catch {
    return "error";
  }
}

export async function shareNightRecapCard(
  data: NightRecapData,
  opts: { url?: string } = {}
): Promise<ShareOutcome> {
  const blob = await makeNightRecapCardBlob(data);
  if (!blob) return "error";
  return await shareOrDownloadFile({
    blob,
    filename: nightRecapFilename(data),
    title: nightRecapShareTitle(data),
    text: nightRecapShareText(data, opts.url),
  });
}

export function NightRecapShareActions({ data }: { data: NightRecapData }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "status" | "error"; text: string } | null>(null);

  const recapPath = clubRecap(data.clubSlug, data.sessionId);
  const recapUrl = () => `${window.location.origin}${recapPath}`;

  async function handleShare() {
    if (busy) return;
    setBusy(true);
    setMessage(null);
    try {
      const outcome = await shareNightRecapCard(data, { url: recapUrl() });
      if (outcome === "downloaded") {
        setMessage({ kind: "status", text: "Image saved." });
      } else if (outcome === "error") {
        setMessage({ kind: "error", text: "Couldn't build the card. Try again." });
      }
    } catch {
      setMessage({ kind: "error", text: "Couldn't build the card. Try again." });
    } finally {
      setBusy(false);
    }
  }

  async function handleSave() {
    if (busy) return;
    setBusy(true);
    setMessage(null);
    try {
      const outcome = await downloadNightRecapCard(data);
      if (outcome === "downloaded") {
        setMessage({ kind: "status", text: "Image saved." });
      } else {
        setMessage({ kind: "error", text: "Couldn't build the card. Try again." });
      }
    } catch {
      setMessage({ kind: "error", text: "Couldn't build the card. Try again." });
    } finally {
      setBusy(false);
    }
  }

  async function handleCopy() {
    const ok = await copyShareText(recapUrl());
    setMessage(
      ok
        ? { kind: "status", text: "Link copied." }
        : { kind: "error", text: "Couldn't copy the link." }
    );
  }

  return (
    <div className={styles.shareActions}>
      <button
        type="button"
        className={styles.sharePrimary}
        aria-disabled={busy}
        aria-busy={busy}
        onClick={() => void handleShare()}
      >
        {busy ? "Preparing…" : "Share night recap"}
      </button>
      <button
        type="button"
        className={styles.shareSecondary}
        aria-disabled={busy}
        onClick={() => void handleSave()}
      >
        Save image
      </button>
      <button type="button" className={styles.shareSecondary} onClick={() => void handleCopy()}>
        Copy link
      </button>
      {message && (
        <p
          className={`${styles.shareMessage} ${message.kind === "error" ? styles.shareError : ""}`}
          role={message.kind === "error" ? "alert" : "status"}
          aria-live={message.kind === "error" ? undefined : "polite"}
        >
          {message.text}
        </p>
      )}
    </div>
  );
}
