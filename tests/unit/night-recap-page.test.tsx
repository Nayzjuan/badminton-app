// @vitest-environment happy-dom
// ============================================================
// Night Recap route — metadata/noindex, 404 on refusal, public data
// ============================================================

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

vi.mock("@/lib/night-recap-data", () => ({ loadNightRecap: vi.fn() }));
vi.mock("next/navigation", () => ({
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
}));
vi.mock("@/components/recap/night-recap-view", () => ({
  NightRecapView: ({ data }: { data: { clubName: string } }) => (
    <div data-testid="recap-view">{data.clubName}</div>
  ),
}));

import { loadNightRecap } from "@/lib/night-recap-data";
import { notFound } from "next/navigation";
import ClubNightRecapPage, { metadata } from "@/app/c/[clubSlug]/recap/[sessionId]/page";
import type { NightRecapData } from "@/lib/night-recap";

const DATA: NightRecapData = {
  sessionId: "session-1",
  sessionName: "Friday Night",
  clubSlug: "chillax",
  clubName: "Chillax",
  sessionDate: "2027-01-02T12:00:00Z",
  endedAt: "2027-01-02T15:00:00Z",
  recap: {
    isEmpty: true,
    players: [],
    playerCount: 0,
    matchCount: 0,
    totalPoints: 0,
    widestWin: null,
    nightBest: [],
    rareAwards: [],
    milestones: [],
  },
};

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => cleanup());

describe("Night Recap route", () => {
  it("exports metadata with robots noindex", () => {
    expect(metadata.title).toBe("Night Recap");
    expect(metadata.robots).toEqual({ index: false, follow: false });
  });

  it("404s when the session is not closed, belongs to another club or is missing", async () => {
    vi.mocked(loadNightRecap).mockResolvedValue(null);
    await expect(
      ClubNightRecapPage({
        params: Promise.resolve({ clubSlug: "chillax", sessionId: "session-1" }),
      })
    ).rejects.toThrow("NEXT_NOT_FOUND");
    expect(loadNightRecap).toHaveBeenCalledWith("session-1", "chillax");
    expect(notFound).toHaveBeenCalledTimes(1);
  });

  it("renders the loader's recap data", async () => {
    vi.mocked(loadNightRecap).mockResolvedValue(DATA);
    const element = await ClubNightRecapPage({
      params: Promise.resolve({ clubSlug: "chillax", sessionId: "session-1" }),
    });
    render(element);
    expect(screen.getByTestId("recap-view")).toHaveTextContent("Chillax");
    expect(notFound).not.toHaveBeenCalled();
  });
});
