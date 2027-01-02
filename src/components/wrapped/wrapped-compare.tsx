"use client";

// ============================================================
// WrappedCompare — Night's best + "Compare with…", in the story
// ============================================================
// Both actions are public by session id. The owner of this Wrapped
// page (playerId) is player A; the picked participant is player B.
//
// The picker opens IN PLACE (no modal), filters the participant list
// as you type, and replaces itself with one shared table:
//   name A | metric | name B
// The better value is bold + marked, never green/red.
//
// Night's best is the four stored superlatives; a session with no
// stored rows renders nothing, while a failed read says so rather
// than pretending the night was empty.
// ============================================================

import { useCallback, useEffect, useRef, useState } from "react";
import { getNightBoard, getWrappedComparison } from "@/app/actions/wrapped-social";
import styles from "./wrapped-story.module.css";

type NightBoard = NonNullable<Awaited<ReturnType<typeof getNightBoard>>>;
type Comparison = NonNullable<Awaited<ReturnType<typeof getWrappedComparison>>>;

type BoardState = { key: string; value: NightBoard | null };
type ComparisonState = { key: string; selectedId: string; result: Comparison };
type ErrorState = { key: string; message: string };

export function WrappedCompare({ sessionId, playerId }: { sessionId: string; playerId: string }) {
  const key = `${sessionId}\u0000${playerId}`;
  const ownerId = playerId.toLowerCase();
  const [boardState, setBoardState] = useState<BoardState | null>(null);
  const [comparisonState, setComparisonState] = useState<ComparisonState | null>(null);
  const [errorState, setErrorState] = useState<ErrorState | null>(null);
  const [comparingFor, setComparingFor] = useState<string | null>(null);
  const [compareOpen, setCompareOpen] = useState(false);
  const [query, setQuery] = useState("");
  const boardSeq = useRef(0);
  const compareSeq = useRef(0);
  const compareToggleRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    const seq = ++boardSeq.current;
    getNightBoard(sessionId)
      .then((value) => {
        if (seq !== boardSeq.current) return;
        setBoardState({ key, value });
      })
      .catch(() => {
        if (seq !== boardSeq.current) return;
        setBoardState({ key, value: null });
      });
    return () => {
      if (boardSeq.current === seq) boardSeq.current += 1;
      compareSeq.current += 1;
    };
  }, [key, sessionId]);

  const choosePlayer = useCallback(
    async (otherId: string) => {
      const seq = ++compareSeq.current;
      setErrorState(null);
      setComparisonState(null);
      setComparingFor(key);
      try {
        const result = await getWrappedComparison(sessionId, playerId, otherId);
        if (seq !== compareSeq.current) return;
        if (!result) {
          setErrorState({ key, message: "Comparison isn't available for that player." });
          return;
        }
        setComparisonState({ key, selectedId: otherId, result });
        setCompareOpen(false);
        setQuery("");
        // The focused option unmounts with the picker; hand focus to the
        // surviving toggle instead of letting it fall to <body>.
        compareToggleRef.current?.focus();
      } catch {
        if (seq !== compareSeq.current) return;
        setErrorState({ key, message: "Couldn't load the comparison. Try again." });
      } finally {
        if (seq === compareSeq.current) setComparingFor(null);
      }
    },
    [key, playerId, sessionId]
  );

  const board = boardState?.key === key ? boardState.value : undefined;
  const comparison = comparisonState?.key === key ? comparisonState.result : null;
  const selectedId = comparisonState?.key === key ? comparisonState.selectedId : null;
  const errorMessage = errorState?.key === key ? errorState.message : null;
  const comparing = comparingFor === key;

  if (board === undefined) {
    return (
      <section className={styles.compare} aria-label="Night's best and comparison">
        <p className={styles.status} role="status">
          Loading the night&rsquo;s best…
        </p>
      </section>
    );
  }

  if (board === null) {
    return (
      <section className={styles.compare} aria-label="Night's best and comparison">
        <p className={styles.error} role="alert">
          Night&rsquo;s best can&rsquo;t load right now.
        </p>
      </section>
    );
  }

  const others = board.participants.filter((person) => person.playerId.toLowerCase() !== ownerId);
  const hasBest = board.nightBest.length > 0;
  if (!hasBest && others.length === 0) return null;

  const needle = query.trim().toLowerCase();
  const filtered = others.filter((person) => person.displayName.toLowerCase().includes(needle));
  const CompareHeading = hasBest ? "h3" : "h2";

  return (
    <section className={styles.compare} aria-label="Night's best and comparison">
      <p className="sr-only" role="status" aria-live="polite">
        {comparison
          ? `Comparison ready: ${comparison.playerA.displayName} and ${comparison.playerB.displayName}.`
          : ""}
      </p>
      {hasBest && (
        <>
          <p className={styles.eyebrow}>The rest of the night</p>
          <h2 className={styles.title}>Night&rsquo;s best.</h2>
          <div className={styles.bestList}>
            {board.nightBest.map((entry) => (
              <div key={entry.metric} className={styles.bestRow}>
                <div className={styles.bestTop}>
                  <p className={styles.bestLabel}>{entry.label}</p>
                  <p className={styles.bestValue}>{entry.value}</p>
                </div>
                <p className={styles.bestNames}>
                  {entry.names.join(" · ")}
                  {entry.extra > 0 ? ` +${entry.extra}` : ""}
                </p>
              </div>
            ))}
          </div>
        </>
      )}

      {others.length > 0 && (
        <div className={styles.compareBlock}>
          <CompareHeading className={styles.compareHeading}>Compare.</CompareHeading>
          <button
            ref={compareToggleRef}
            type="button"
            className={styles.more}
            aria-expanded={compareOpen}
            aria-controls="wrapped-compare-picker"
            onClick={() => {
              setCompareOpen((open) => !open);
              setErrorState(null);
            }}
          >
            {compareOpen
              ? "Close compare list"
              : comparison
                ? "Compare with someone else"
                : "Compare with…"}
          </button>

          {compareOpen && (
            <div id="wrapped-compare-picker" className={styles.picker}>
              <label className={styles.searchLabel} htmlFor="wrapped-compare-search">
                Search players
              </label>
              <input
                id="wrapped-compare-search"
                className={styles.searchInput}
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search players"
                autoComplete="off"
              />
              {filtered.length === 0 ? (
                <p className={styles.status} role="status">
                  No players match &ldquo;{query.trim()}&rdquo;.
                </p>
              ) : (
                <ul className={styles.optionList} aria-label="Players">
                  {filtered.map((person) => (
                    <li key={person.playerId}>
                      <button
                        type="button"
                        className={styles.optionButton}
                        aria-current={selectedId === person.playerId ? "true" : undefined}
                        onClick={() => {
                          void choosePlayer(person.playerId);
                        }}
                      >
                        {person.displayName}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {comparing && (
            <p className={styles.status} role="status">
              Comparing…
            </p>
          )}
          {errorMessage && (
            <p className={styles.error} role="alert">
              {errorMessage}
            </p>
          )}

          {comparison && (
            <div className={styles.compareResult}>
              <table className={styles.compareTable}>
                <caption className="sr-only">
                  Comparison of {comparison.playerA.displayName} and{" "}
                  {comparison.playerB.displayName}
                </caption>
                <thead>
                  <tr>
                    <th scope="col">{comparison.playerA.displayName}</th>
                    <th scope="col">Metric</th>
                    <th scope="col">{comparison.playerB.displayName}</th>
                  </tr>
                </thead>
                <tbody>
                  {comparison.rows.map((row) => (
                    <tr key={row.key}>
                      <td className={row.better === "a" ? styles.betterValue : undefined}>
                        {row.a}
                        {row.better === "a" && (
                          <>
                            <span className={styles.marker} aria-hidden="true">
                              ▲
                            </span>
                            <span className="sr-only"> better</span>
                          </>
                        )}
                      </td>
                      <th scope="row">{row.label}</th>
                      <td className={row.better === "b" ? styles.betterValue : undefined}>
                        {row.b}
                        {row.better === "b" && (
                          <>
                            <span className={styles.marker} aria-hidden="true">
                              ▲
                            </span>
                            <span className="sr-only"> better</span>
                          </>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className={styles.legend}>Bold and ▲ mark the better value.</p>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
