// ============================================================
// share-canvas + Session Wrapped share helpers
// ============================================================
// The parts that are not the drawing itself:
//   * grapheme-safe text fitting (long names, emoji sequences, CJK)
//   * native file share when canShare allows it
//   * a cancelled share is silent (no download, no error)
//   * a failed share falls back to a download
//   * copy-link success/failure
// ============================================================

import { describe, it, expect, vi } from "vitest";
import {
  copyShareText,
  fitCanvasText,
  shareOrDownloadFile,
  type ShareFileDeps,
} from "@/components/wrapped/share-canvas";
import {
  sessionShareFilename,
  sessionShareText,
  sessionShareTitle,
} from "@/components/wrapped/session-wrapped-share";
import { buildSessionShareCardModel } from "@/lib/session-wrapped-share-card";

const graphemes = (value: string): string[] =>
  [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(value)].map(
    (part) => part.segment
  );

function fakeCtx(): CanvasRenderingContext2D {
  return {
    measureText: (value: string) => ({ width: graphemes(value).length * 10 }),
  } as unknown as CanvasRenderingContext2D;
}

const BLOB = new Blob(["png-bytes"], { type: "image/png" });

function input(overrides: Partial<Parameters<typeof shareOrDownloadFile>[0]> = {}) {
  return {
    blob: BLOB,
    filename: "miggy-wrapped.png",
    title: "Miggy's Session Wrapped",
    text: "I played 8 games and went 5–3 at Friday Night 🏸\nhttps://example.test/wrapped/s/p",
    ...overrides,
  };
}

function fileFactory() {
  return vi.fn((_blob: Blob, filename: string) => ({ name: filename }) as unknown as File);
}

describe("fitCanvasText — grapheme-safe fitting", () => {
  it("truncates a long ASCII name with an ellipsis at the width limit", () => {
    const out = fitCanvasText(fakeCtx(), "Maximilian Alexander Ross", 110);
    expect(out.endsWith("…")).toBe(true);
    expect(graphemes(out).length * 10).toBeLessThanOrEqual(110);
    expect(out).toBe(`${"Maximilian Alexander Ross".slice(0, 10)}…`);
  });

  it("does not cut an emoji grapheme (ZWJ family) in half", () => {
    const family = "👨‍👩‍👧‍👦";
    const out = fitCanvasText(fakeCtx(), family.repeat(3), 20);
    expect(out).toBe(`${family}…`);
    expect(graphemes(out)).toEqual([family, "…"]);
  });

  it("fits CJK names by grapheme, not code unit", () => {
    const out = fitCanvasText(fakeCtx(), "王小明亚历山大罗斯", 40);
    expect(out).toBe("王小明…");
    expect(graphemes(out).length * 10).toBeLessThanOrEqual(40);
  });

  it("never splits a cluster when Intl.Segmenter is unavailable", () => {
    const Segmenter = Intl.Segmenter;
    // Simulate an older webview without Intl.Segmenter.
    delete (Intl as { Segmenter?: unknown }).Segmenter;
    try {
      const family = "👨‍👩‍👧‍👦";
      const width = (value: string) =>
        [...value].reduce((total, ch) => total + (ch === "\u200D" ? 0 : ch === "…" ? 10 : 20), 0);
      const ctx = {
        measureText: (value: string) => ({ width: width(value) }),
      } as unknown as CanvasRenderingContext2D;

      expect("Segmenter" in Intl).toBe(false);
      // Whole text when it fits; otherwise only the ellipsis. No guessing a
      // boundary by code point, so no dangling ZWJ / tag / combining mark.
      expect(fitCanvasText(ctx, family, 80)).toBe(family);
      expect(fitCanvasText(ctx, family, 70)).toBe("…");
      expect(fitCanvasText(ctx, `${family}王小明`, 100)).toBe("…");
      const england = "🏴󠁧󠁢󠁥󠁮󠁧󠁿"; // tag sequence, 7 code points
      expect(fitCanvasText(ctx, `${england}X`, 20)).toBe("…");
      expect(fitCanvasText(ctx, "हिंदी", 20)).toBe("…"); // Devanagari marks
      expect(fitCanvasText(ctx, "か\u3099", 20)).toBe("…"); // combining dakuten
      expect(fitCanvasText(ctx, "Miggy", 100)).toBe("Miggy");
    } finally {
      (Intl as { Segmenter?: unknown }).Segmenter = Segmenter;
    }
  });

  it("leaves text that already fits untouched", () => {
    expect(fitCanvasText(fakeCtx(), "Miggy", 100)).toBe("Miggy");
  });
});

describe("shareOrDownloadFile — native share and fallbacks", () => {
  it("shares a file natively when canShare allows it and puts the URL in text only", async () => {
    const share = vi.fn().mockResolvedValue(undefined);
    const canShare = vi.fn().mockReturnValue(true);
    const download = vi.fn();
    const createFile = fileFactory();

    const outcome = await shareOrDownloadFile(input(), {
      navigator: { share, canShare } as unknown as ShareFileDeps["navigator"],
      download,
      createFile,
    });

    expect(outcome).toBe("shared");
    expect(download).not.toHaveBeenCalled();
    expect(createFile).toHaveBeenCalledWith(BLOB, "miggy-wrapped.png");
    const calledWith = share.mock.calls[0][0] as Record<string, unknown>;
    expect(calledWith).toMatchObject({
      title: "Miggy's Session Wrapped",
      text: input().text,
    });
    expect(Array.isArray(calledWith.files)).toBe(true);
    expect(calledWith).not.toHaveProperty("url");
  });

  it("is silent on a cancelled share: no download, outcome cancelled", async () => {
    const aborted = Object.assign(new Error("cancelled"), { name: "AbortError" });
    const share = vi.fn().mockRejectedValue(aborted);
    const canShare = vi.fn().mockReturnValue(true);
    const download = vi.fn();

    const outcome = await shareOrDownloadFile(input(), {
      navigator: { share, canShare } as unknown as ShareFileDeps["navigator"],
      download,
      createFile: fileFactory(),
    });

    expect(outcome).toBe("cancelled");
    expect(download).not.toHaveBeenCalled();
  });

  it("falls back to a download when the native share fails", async () => {
    const failed = Object.assign(new Error("blocked"), { name: "NotAllowedError" });
    const share = vi.fn().mockRejectedValue(failed);
    const canShare = vi.fn().mockReturnValue(true);
    const download = vi.fn();

    const outcome = await shareOrDownloadFile(input(), {
      navigator: { share, canShare } as unknown as ShareFileDeps["navigator"],
      download,
      createFile: fileFactory(),
    });

    expect(outcome).toBe("downloaded");
    expect(download).toHaveBeenCalledWith(BLOB, "miggy-wrapped.png");
  });

  it("downloads when navigator.share is missing", async () => {
    const download = vi.fn();
    const outcome = await shareOrDownloadFile(input(), {
      navigator: null,
      download,
      createFile: fileFactory(),
    });
    expect(outcome).toBe("downloaded");
    expect(download).toHaveBeenCalledTimes(1);
  });

  it("downloads when canShare refuses files", async () => {
    const share = vi.fn();
    const canShare = vi.fn().mockReturnValue(false);
    const download = vi.fn();

    const outcome = await shareOrDownloadFile(input(), {
      navigator: { share, canShare } as unknown as ShareFileDeps["navigator"],
      download,
      createFile: fileFactory(),
    });

    expect(outcome).toBe("downloaded");
    expect(share).not.toHaveBeenCalled();
    expect(download).toHaveBeenCalledTimes(1);
  });

  it("downloads when building the File throws", async () => {
    const share = vi.fn();
    const canShare = vi.fn().mockReturnValue(true);
    const download = vi.fn();
    const createFile = vi.fn(() => {
      throw new Error("File unsupported");
    });

    const outcome = await shareOrDownloadFile(input(), {
      navigator: { share, canShare } as unknown as ShareFileDeps["navigator"],
      download,
      createFile,
    });

    expect(outcome).toBe("downloaded");
    expect(share).not.toHaveBeenCalled();
    expect(download).toHaveBeenCalledTimes(1);
  });

  it("reports an error when the download itself throws", async () => {
    const download = vi.fn(() => {
      throw new Error("blob URL unavailable");
    });
    const outcome = await shareOrDownloadFile(input(), {
      navigator: null,
      download,
    });
    expect(outcome).toBe("error");
  });
});

describe("copyShareText", () => {
  it("writes the canonical link and reports success", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    expect(await copyShareText("https://example.test/wrapped/s/p", { writeText })).toBe(true);
    expect(writeText).toHaveBeenCalledWith("https://example.test/wrapped/s/p");
  });

  it("reports failure when the clipboard is missing or rejects", async () => {
    expect(await copyShareText("x", null)).toBe(false);
    const writeText = vi.fn().mockRejectedValue(new Error("denied"));
    expect(await copyShareText("x", { writeText })).toBe(false);
  });
});

describe("session share copy", () => {
  const card = buildSessionShareCardModel({
    playerName: "Miggy",
    sessionName: "Friday Night",
    sessionDate: "2027-01-02T12:00:00Z",
    clubName: "Chillax",
    games: 8,
    wins: 5,
    losses: 3,
    pointDiff: 28,
    winPct: 62.5,
    sessionRank: 3,
    earnedAwards: [],
    awardData: {},
  });

  it("names the file and title from the player and session", () => {
    expect(sessionShareTitle(card)).toBe("Miggy's Session Wrapped");
    expect(sessionShareFilename(card)).toBe("miggy-wrapped.png");
  });

  it("includes the record and the canonical URL in the share text", () => {
    const url = "https://example.test/wrapped/s/p";
    expect(sessionShareText(card, url)).toBe(
      `I played 8 games and went 5–3 at Friday Night 🏸\n${url}`
    );
    expect(sessionShareText(card, url)).not.toContain("?recap=1");
  });

  it("falls back to a neutral line for a zero-game player", () => {
    const empty = { ...card, hasGames: false, games: 0 };
    expect(sessionShareText(empty)).toBe("My Session Wrapped from Friday Night 🏸");
  });

  it("uses a safe ASCII filename for CJK or emoji-only names", () => {
    const cjk = { ...card, playerName: "王小明", sessionName: "星期五夜" };
    expect(sessionShareFilename(cjk)).toBe("player-wrapped.png");
  });
});
