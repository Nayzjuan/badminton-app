// @vitest-environment happy-dom
// ============================================================
// useMatchup — request keying, stale responses and failure
// ============================================================
// * a roster swap refetches (key = match id + sorted roster ids)
// * an older request that resolves late cannot overwrite a newer roster
// * loading, failed and unavailable states all expose story = null
// * the result is tagged with the key it was fetched for, so the
//   single render before the effect runs never paints the previous
//   match's story against a new roster
// ============================================================

import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor, act } from "@testing-library/react";

vi.mock("@/app/actions/matchup", () => ({ getMyMatchup: vi.fn() }));

import { getMyMatchup } from "@/app/actions/matchup";
import type { MatchupResult } from "@/app/actions/matchup";
import { useMatchup, type MatchupRosterEntry } from "@/hooks/use-matchup";
import type { MatchupData } from "@/lib/matchup-story";

const MATCH_A = "00000000-0000-4000-8000-00000000a001";
const MATCH_B = "00000000-0000-4000-8000-00000000a002";

const ROSTER: MatchupRosterEntry[] = [
  { id: "p2", displayName: "Ana", role: "partner" },
  { id: "o1", displayName: "Marco", role: "opponent" },
  { id: "o2", displayName: "Lee", role: "opponent" },
];

function dataWith(partnerGames: number, partnerWins: number): MatchupData {
  return {
    exact: { games: 0, wins: 0, lastResult: null },
    people: [
      {
        playerId: "p2",
        role: "partner",
        games: partnerGames,
        wins: partnerWins,
        lastResult: "win",
        lastPlayedAt: "2027-01-01T10:00:00Z",
      },
      {
        playerId: "o1",
        role: "opponent",
        games: 0,
        wins: 0,
        lastResult: null,
        lastPlayedAt: null,
      },
      {
        playerId: "o2",
        role: "opponent",
        games: 0,
        wins: 0,
        lastResult: null,
        lastPlayedAt: null,
      },
    ],
  };
}

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
};

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function ready(data: MatchupData): MatchupResult {
  return { status: "ready", data };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("useMatchup", () => {
  it("shows the story built from the ready payload", async () => {
    vi.mocked(getMyMatchup).mockResolvedValue(ready(dataWith(4, 2)));

    const { result } = renderHook(
      (props: { matchId: string | null; roster: MatchupRosterEntry[] }) =>
        useMatchup(props.matchId, props.roster),
      { initialProps: { matchId: MATCH_A, roster: ROSTER } }
    );

    expect(result.current.story).toBeNull();
    await waitFor(() => {
      expect(result.current.story?.primary).toBe("You and Ana: 2 wins in 4.");
    });
    expect(result.current.status).toBe("ready");
    expect(getMyMatchup).toHaveBeenCalledWith(MATCH_A);
  });

  it("does not refetch when the same roster arrives on a new object", async () => {
    vi.mocked(getMyMatchup).mockResolvedValue(ready(dataWith(4, 2)));

    const { result, rerender } = renderHook(
      (props: { matchId: string | null; roster: MatchupRosterEntry[] }) =>
        useMatchup(props.matchId, props.roster),
      { initialProps: { matchId: MATCH_A, roster: ROSTER } }
    );
    await waitFor(() => expect(result.current.story).not.toBeNull());

    rerender({ matchId: MATCH_A, roster: ROSTER.map((person) => ({ ...person })) });
    await act(async () => {
      await Promise.resolve();
    });
    expect(getMyMatchup).toHaveBeenCalledTimes(1);
    expect(result.current.story?.primary).toBe("You and Ana: 2 wins in 4.");
  });

  it("refetches when the roster swaps, even under the same match id", async () => {
    const swapped: MatchupRosterEntry[] = [
      { id: "p2", displayName: "Ana", role: "partner" },
      { id: "o1", displayName: "Marco", role: "opponent" },
      { id: "o3", displayName: "Kai", role: "opponent" },
    ];
    const secondData = dataWith(4, 2);
    secondData.people[2] = {
      playerId: "o3",
      role: "opponent",
      games: 3,
      wins: 2,
      lastResult: "win",
      lastPlayedAt: "2027-01-01T10:00:00Z",
    };
    vi.mocked(getMyMatchup)
      .mockResolvedValueOnce(ready(dataWith(4, 2)))
      .mockResolvedValueOnce(ready(secondData));

    const { result, rerender } = renderHook(
      (props: { matchId: string | null; roster: MatchupRosterEntry[] }) =>
        useMatchup(props.matchId, props.roster),
      { initialProps: { matchId: MATCH_A, roster: ROSTER } }
    );
    await waitFor(() => expect(result.current.story).not.toBeNull());

    rerender({ matchId: MATCH_A, roster: swapped });
    await waitFor(() => {
      expect(getMyMatchup).toHaveBeenCalledTimes(2);
      expect(result.current.story?.primary).toBe("You're 2–1 against Kai.");
    });
  });

  it("refetches when two people swap roles under the same ids and match", async () => {
    const flipped: MatchupRosterEntry[] = [
      { id: "p2", displayName: "Ana", role: "opponent" },
      { id: "o1", displayName: "Marco", role: "partner" },
      { id: "o2", displayName: "Lee", role: "opponent" },
    ];
    const secondData: MatchupData = {
      exact: { games: 0, wins: 0, lastResult: null },
      people: [
        {
          playerId: "p2",
          role: "opponent",
          games: 3,
          wins: 1,
          lastResult: "win",
          lastPlayedAt: "2027-01-01T10:00:00Z",
        },
        {
          playerId: "o1",
          role: "partner",
          games: 4,
          wins: 3,
          lastResult: "win",
          lastPlayedAt: "2027-01-01T10:00:00Z",
        },
        {
          playerId: "o2",
          role: "opponent",
          games: 0,
          wins: 0,
          lastResult: null,
          lastPlayedAt: null,
        },
      ],
    };
    vi.mocked(getMyMatchup)
      .mockResolvedValueOnce(ready(dataWith(4, 2)))
      .mockResolvedValueOnce(ready(secondData));

    const { result, rerender } = renderHook(
      (props: { matchId: string | null; roster: MatchupRosterEntry[] }) =>
        useMatchup(props.matchId, props.roster),
      { initialProps: { matchId: MATCH_A, roster: ROSTER } }
    );
    await waitFor(() => expect(result.current.story?.primary).toBe("You and Ana: 2 wins in 4."));

    rerender({ matchId: MATCH_A, roster: flipped });
    await waitFor(() => {
      expect(getMyMatchup).toHaveBeenCalledTimes(2);
      expect(result.current.story?.primary).toBe("You're 1–2 against Ana.");
    });
    expect(result.current.story?.supporting).toBe("You and Marco: 3 wins in 4.");
  });

  it("drops a stale response from the previous roster", async () => {
    const first = deferred<MatchupResult>();
    const second = deferred<MatchupResult>();
    vi.mocked(getMyMatchup).mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);

    const swapped: MatchupRosterEntry[] = [
      { id: "p2", displayName: "Ana", role: "partner" },
      { id: "o1", displayName: "Marco", role: "opponent" },
      { id: "o3", displayName: "Kai", role: "opponent" },
    ];
    const secondData = dataWith(4, 2);
    secondData.people[2] = {
      playerId: "o3",
      role: "opponent",
      games: 3,
      wins: 2,
      lastResult: "win",
      lastPlayedAt: "2027-01-01T10:00:00Z",
    };

    const { result, rerender } = renderHook(
      (props: { matchId: string | null; roster: MatchupRosterEntry[] }) =>
        useMatchup(props.matchId, props.roster),
      { initialProps: { matchId: MATCH_A, roster: ROSTER } }
    );
    expect(result.current.story).toBeNull();

    rerender({ matchId: MATCH_A, roster: swapped });
    await act(async () => {
      second.resolve(ready(secondData));
      await second.promise;
    });
    await waitFor(() => {
      expect(result.current.story?.primary).toBe("You're 2–1 against Kai.");
    });

    // The first roster's request resolves last: it must be ignored.
    await act(async () => {
      first.resolve(ready(dataWith(4, 2)));
      await first.promise;
    });
    expect(result.current.story?.primary).toBe("You're 2–1 against Kai.");
  });

  it("never paints the previous match's story under a new match id", async () => {
    const first = deferred<MatchupResult>();
    const second = deferred<MatchupResult>();
    vi.mocked(getMyMatchup).mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);

    const { result, rerender } = renderHook(
      (props: { matchId: string | null; roster: MatchupRosterEntry[] }) =>
        useMatchup(props.matchId, props.roster),
      { initialProps: { matchId: MATCH_A, roster: ROSTER } }
    );
    await act(async () => {
      first.resolve(ready(dataWith(4, 2)));
      await first.promise;
    });
    await waitFor(() => expect(result.current.story).not.toBeNull());

    // Immediately after the key changes, before the new effect resolves:
    rerender({ matchId: MATCH_B, roster: ROSTER });
    expect(result.current.story).toBeNull();

    await act(async () => {
      second.resolve({ status: "unavailable" });
      await second.promise;
    });
    expect(result.current.story).toBeNull();
    expect(result.current.status).toBe("unavailable");
  });

  it("renders nothing when the read is unavailable", async () => {
    vi.mocked(getMyMatchup).mockResolvedValue({ status: "unavailable" });
    const { result } = renderHook(
      (props: { matchId: string | null; roster: MatchupRosterEntry[] }) =>
        useMatchup(props.matchId, props.roster),
      { initialProps: { matchId: MATCH_A, roster: ROSTER } }
    );
    await waitFor(() => expect(result.current.status).toBe("unavailable"));
    expect(result.current.story).toBeNull();
  });

  it("renders nothing when the action rejects", async () => {
    vi.mocked(getMyMatchup).mockRejectedValue(new Error("network"));
    const { result } = renderHook(
      (props: { matchId: string | null; roster: MatchupRosterEntry[] }) =>
        useMatchup(props.matchId, props.roster),
      { initialProps: { matchId: MATCH_A, roster: ROSTER } }
    );
    await waitFor(() => expect(result.current.status).toBe("unavailable"));
    expect(result.current.story).toBeNull();
  });

  it("makes no request without a match id", async () => {
    const { result } = renderHook(
      (props: { matchId: string | null; roster: MatchupRosterEntry[] }) =>
        useMatchup(props.matchId, props.roster),
      { initialProps: { matchId: null, roster: ROSTER } }
    );
    expect(getMyMatchup).not.toHaveBeenCalled();
    expect(result.current.story).toBeNull();
    expect(result.current.status).toBe("unavailable");
  });
});
