// ============================================================
// NightRecapView — the public printed results sheet
// ============================================================
// Server-rendered (tokens for light/dark). Masthead = date + club,
// three totals on one line, then a ruled list of names and feats.
// Player names (and award/milestone names) link to that player's
// Session Wrapped; the footer links to the public session leaderboard.
// The PNG/share controls are a small client island.
// ============================================================

import Link from "next/link";
import { AWARD_META } from "@/lib/wrapped-awards";
import { clubWrapped } from "@/lib/club-paths";
import { formatSessionShareDate } from "@/lib/session-wrapped-share-card";
import type { NightRecapData } from "@/lib/night-recap";
import { NightRecapShareActions } from "./night-recap-share";
import styles from "./night-recap.module.css";

function awardTitle(slug: string): string {
  return AWARD_META[slug]?.title ?? slug;
}

export function NightRecapView({ data }: { data: NightRecapData }) {
  const { recap } = data;
  const dateLabel = formatSessionShareDate(data.sessionDate);
  const metaLine = [data.sessionName, dateLabel].filter(Boolean).join(" · ");

  return (
    <main className={styles.page}>
      <article className={styles.sheet} aria-labelledby="night-recap-title">
        <header className={styles.masthead}>
          <div>
            <p className={styles.kicker}>Club Night Recap</p>
            <h1 id="night-recap-title" className={styles.clubName}>
              {data.clubName}
            </h1>
            <p className={styles.sessionLine}>{metaLine}</p>
          </div>
          {!recap.isEmpty && <NightRecapShareActions data={data} />}
        </header>

        {recap.isEmpty ? (
          <section className={styles.empty} aria-labelledby="night-recap-empty">
            <h2 id="night-recap-empty" className={styles.emptyTitle}>
              No completed matches.
            </h2>
            <p className={styles.emptyText}>
              This session closed without a finished game to recap.
            </p>
          </section>
        ) : (
          <>
            <dl className={styles.totals} aria-label="Night totals" role="group">
              <div className={styles.total}>
                <dt className={styles.totalLabel}>Players</dt>
                <dd className={styles.totalValue}>{recap.playerCount}</dd>
              </div>
              <div className={styles.total}>
                <dt className={styles.totalLabel}>Matches</dt>
                <dd className={styles.totalValue}>{recap.matchCount}</dd>
              </div>
              <div className={styles.total}>
                <dt className={styles.totalLabel}>Points</dt>
                <dd className={styles.totalValue}>{recap.totalPoints}</dd>
              </div>
            </dl>

            {recap.widestWin && (
              <section className={styles.section} aria-labelledby="night-recap-widest">
                <h2 id="night-recap-widest" className={styles.sectionLabel}>
                  Widest win
                </h2>
                <div className={styles.widestWin}>
                  <p className={styles.widestNames}>
                    {recap.widestWin.winnerNames.join(" & ") || "—"}
                  </p>
                  <p className={styles.widestScore}>
                    {recap.widestWin.winnerScore}–{recap.widestWin.loserScore}
                  </p>
                  <p className={styles.widestMeta}>
                    by {recap.widestWin.margin} over {recap.widestWin.loserNames.join(" & ") || "—"}
                  </p>
                </div>
              </section>
            )}

            {recap.nightBest.length > 0 && (
              <section className={styles.section} aria-labelledby="night-recap-best">
                <h2 id="night-recap-best" className={styles.sectionLabel}>
                  Night&rsquo;s best
                </h2>
                <div className={styles.bestList}>
                  {recap.nightBest.map((entry) => (
                    <div key={entry.metric} className={styles.bestRow}>
                      <p className={styles.bestLabel}>{entry.label}</p>
                      <p className={styles.bestNames}>
                        {entry.names.join(" · ")}
                        {entry.extra > 0 ? ` +${entry.extra}` : ""}
                      </p>
                      <p className={styles.bestValue}>{entry.value}</p>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {recap.rareAwards.length > 0 && (
              <section className={styles.section} aria-labelledby="night-recap-awards">
                <h2 id="night-recap-awards" className={styles.sectionLabel}>
                  Award highlights
                </h2>
                <ul className={styles.awardList} aria-label="Award highlights" role="list">
                  {recap.rareAwards.map((award) => (
                    <li key={award.slug} className={styles.awardRow}>
                      <span className={styles.awardTitle}>{award.title}</span>
                      <Link
                        href={clubWrapped(data.clubSlug, data.sessionId, award.playerId)}
                        className={styles.awardPlayer}
                      >
                        {award.playerName}
                      </Link>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {recap.milestones.length > 0 && (
              <section className={styles.section} aria-labelledby="night-recap-milestones">
                <h2 id="night-recap-milestones" className={styles.sectionLabel}>
                  Milestones
                </h2>
                <ul className={styles.milestoneList} aria-label="Milestones" role="list">
                  {recap.milestones.map((milestone) => (
                    <li
                      key={`${milestone.slug}-${milestone.playerId}`}
                      className={styles.milestoneRow}
                    >
                      <span className={styles.milestoneTitle}>{milestone.title}</span>
                      <Link
                        href={clubWrapped(data.clubSlug, data.sessionId, milestone.playerId)}
                        className={styles.milestoneName}
                      >
                        {milestone.playerName}
                      </Link>
                      {milestone.alltimeGames !== null && (
                        <span className={styles.milestoneMeta}>
                          {milestone.alltimeGames} all-time games
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              </section>
            )}

            <section className={styles.section} aria-labelledby="night-recap-players">
              <h2 id="night-recap-players" className={styles.sectionLabel}>
                Players
              </h2>
              <ol className={styles.playerList} aria-label="Player results" role="list">
                {recap.players.map((player) => {
                  const titles = player.awards.slice(0, 2).map(awardTitle);
                  const extraAwards = player.awards.length - titles.length;
                  return (
                    <li key={player.playerId} className={styles.playerRow}>
                      <span className={styles.playerRank}>
                        {player.sessionRank !== null ? (
                          <>
                            <span className="sr-only">Rank </span>
                            <span>{player.sessionRank}.</span>
                          </>
                        ) : (
                          <span aria-hidden="true">—</span>
                        )}
                      </span>
                      <div className={styles.playerMain}>
                        <Link
                          href={clubWrapped(data.clubSlug, data.sessionId, player.playerId)}
                          className={styles.playerName}
                        >
                          {player.displayName}
                        </Link>
                        <p className={styles.playerMeta}>
                          {player.gamesPlayed} {player.gamesPlayed === 1 ? "game" : "games"} ·{" "}
                          {player.wins}–{player.losses}
                          {player.gamesPlayed > 0 ? ` · ${Math.round(player.winPct)}%` : ""}
                        </p>
                        {titles.length > 0 && (
                          <p className={styles.playerAwards}>
                            {titles.join(" · ")}
                            {extraAwards > 0 ? ` +${extraAwards}` : ""}
                          </p>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ol>
            </section>
          </>
        )}

        <footer className={styles.footer}>
          <Link href={`/leaderboard/${data.sessionId}`} className={styles.footerLink}>
            Session leaderboard
          </Link>
          <span>Night Recap</span>
        </footer>
      </article>
    </main>
  );
}
