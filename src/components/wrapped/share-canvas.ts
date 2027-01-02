"use client";

// ============================================================
// share-canvas — generic helpers for Wrapped PNG cards
// ============================================================
// Copied from the Year Wrapped share module on purpose: PR-02 must not
// refactor Year Wrapped. These are the parts that are not specific to
// any card's layout: font readiness, text fitting, blob export,
// download and native file sharing.
// ============================================================

import { fitShareCardText } from "@/lib/year-wrapped-share-card";

export type ShareOutcome = "shared" | "downloaded" | "cancelled" | "error";

export type ShareFileInput = {
  blob: Blob;
  filename: string;
  title: string;
  text: string;
};

export type ShareFileDeps = {
  /** Test seam. Defaults to globalThis.navigator. */
  navigator?: Pick<Navigator, "share" | "canShare"> | null;
  /** Test seam. Defaults to downloadBlob. */
  download?: (blob: Blob, filename: string) => void;
  /** Test seam. Defaults to `new File(...)`. */
  createFile?: (blob: Blob, filename: string) => File;
};

/** Touch/click download via a temporary object URL anchor. */
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/** A safe filename stem: ASCII letters, digits and single hyphens. */
export function slugForFile(name: string): string {
  const safe = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return safe || "player";
}

/** Wait for the page's web fonts, loading the specific faces we draw with. */
export async function waitForShareFonts(specs: string[] = []): Promise<void> {
  try {
    const fonts = (document as Document & { fonts?: FontFaceSet }).fonts;
    if (!fonts) return;
    await fonts.ready;
    for (const spec of specs) {
      try {
        await fonts.load(spec);
      } catch {
        // A missing face falls back to the canvas font stack.
      }
    }
  } catch {
    // System fonts are an acceptable fallback.
  }
}

/**
 * Fit text to a canvas width with the shared grapheme-safe fitter.
 * Never splits an emoji sequence or a surrogate pair.
 */
export function fitCanvasText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string {
  const measure = (value: string) => ctx.measureText(value).width;
  if (typeof Intl !== "undefined" && typeof Intl.Segmenter === "function") {
    return fitShareCardText(measure, text, maxWidth);
  }

  // Intl.Segmenter is absent in some older webviews. fitShareCardText's own
  // fallback splits by code point, which can cut a ZWJ family emoji or a flag
  // mid-sequence. Keep this wrapper's grapheme promise in that environment
  // with a small cluster-aware fallback; Year Wrapped's module is untouched.
  if (measure(text) <= maxWidth) return text;
  const units = fallbackGraphemeUnits(text);
  while (units.length > 0 && measure(`${units.join("")}…`) > maxWidth) {
    units.pop();
  }
  return units.length > 0 ? `${units.join("")}…` : "…";
}

function fallbackGraphemeUnits(text: string): string[] {
  const units: string[] = [];
  let joinNext = false;
  let regionalOpen = false;

  const isRegional = (cp: number) => cp >= 0x1f1e6 && cp <= 0x1f1ff;
  const isTone = (cp: number) => cp >= 0x1f3fb && cp <= 0x1f3ff;
  const isCombining = (cp: number) =>
    (cp >= 0x0300 && cp <= 0x036f) ||
    (cp >= 0x1ab0 && cp <= 0x1aff) ||
    (cp >= 0x1dc0 && cp <= 0x1dff) ||
    (cp >= 0x20d0 && cp <= 0x20ff) ||
    (cp >= 0xfe20 && cp <= 0xfe2f) ||
    cp === 0x20e3;

  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    const attach =
      joinNext ||
      cp === 0x200d ||
      cp === 0xfe0f ||
      cp === 0x20e3 ||
      isTone(cp) ||
      isCombining(cp) ||
      (isRegional(cp) && regionalOpen);

    if (attach && units.length > 0) {
      units[units.length - 1] += ch;
    } else {
      units.push(ch);
    }

    if (cp === 0x200d) {
      joinNext = true;
    } else if (cp !== 0xfe0f && !isTone(cp) && !isCombining(cp) && cp !== 0x20e3) {
      joinNext = false;
    }

    if (isRegional(cp)) {
      regionalOpen = !regionalOpen;
    } else {
      regionalOpen = false;
    }
  }

  return units;
}

export function roundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export async function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
}

function isAbortError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "name" in err &&
    (err as { name?: unknown }).name === "AbortError"
  );
}

/**
 * Share a PNG natively when the browser can share files. Otherwise,
 * and on any non-cancel share failure, download the image instead.
 * A cancelled share is silent: no download and a "cancelled" outcome.
 */
export async function shareOrDownloadFile(
  input: ShareFileInput,
  deps: ShareFileDeps = {}
): Promise<ShareOutcome> {
  const nav =
    deps.navigator !== undefined
      ? deps.navigator
      : typeof navigator !== "undefined"
        ? navigator
        : null;
  const download = deps.download ?? downloadBlob;

  if (nav && typeof nav.share === "function" && typeof nav.canShare === "function") {
    let file: File | null = null;
    let canShare = false;
    try {
      file = deps.createFile
        ? deps.createFile(input.blob, input.filename)
        : new File([input.blob], input.filename, { type: "image/png" });
      canShare = nav.canShare({ files: [file] });
    } catch {
      canShare = false;
    }

    if (canShare && file) {
      try {
        // URL lives in `text` only. Passing it again as `url` duplicates the
        // link in targets that concatenate both fields.
        await nav.share({
          title: input.title,
          text: input.text,
          files: [file],
        });
        return "shared";
      } catch (err) {
        if (isAbortError(err)) return "cancelled";
        // Any other share failure falls through to a download.
      }
    }
  }

  try {
    download(input.blob, input.filename);
    return "downloaded";
  } catch {
    return "error";
  }
}

/** Copy the canonical link; false means the caller should offer a fallback. */
export async function copyShareText(
  text: string,
  clipboard: Pick<Clipboard, "writeText"> | null | undefined = typeof navigator !== "undefined"
    ? navigator.clipboard
    : undefined
): Promise<boolean> {
  try {
    if (!clipboard) return false;
    await clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
