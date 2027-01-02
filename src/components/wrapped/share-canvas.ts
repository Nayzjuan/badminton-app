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

  // Intl.Segmenter is absent in some older webviews, and guessing a boundary
  // by code point can cut a ZWJ family, a tag flag, Indic/Thai marks or Hangul
  // jamo mid-cluster. Do not guess: show the text whole when it fits, and only
  // the ellipsis when it does not. That is the one fallback that can never
  // split a grapheme. The full fitter above is still the normal path.
  if (measure(text) <= maxWidth) return text;
  return "…";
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
