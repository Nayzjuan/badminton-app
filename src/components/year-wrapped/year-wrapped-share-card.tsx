import { buildShareCardModel } from "@/lib/year-wrapped-share-card";
import type { YearWrappedData } from "@/lib/year-wrapped-types";

export function YearWrappedShareCard({ data }: { data: YearWrappedData }) {
  const card = buildShareCardModel(data);
  const summary = [
    `${card.playerName} ${card.year} Year Wrapped`,
    `${card.games} ${card.gamesLabel}`,
    card.record,
    card.winPct,
    card.sessionsLine,
    ...card.rows.map((row) =>
      row.sub ? `${row.label} ${row.value}, ${row.sub}` : `${row.label} ${row.value}`
    ),
    ...card.honors.map((honor) => (honor.detail ? `${honor.title} ${honor.detail}` : honor.title)),
  ].join(". ");

  return (
    <article className="share-card" data-reveal aria-label={summary}>
      <header className="share-card-top">
        <span>{card.playerName}</span>
        <span>{card.year}</span>
      </header>
      <p className="share-card-mark">{card.mark}</p>
      <p className="share-card-volume">{card.volumeTitle}</p>

      <div className="share-card-hero">
        <div>
          <div className="share-card-number">{card.games}</div>
          <div className="share-card-games">{card.gamesLabel}</div>
        </div>
        <div className="share-card-hero-record">
          <div className="share-card-wl">{card.record}</div>
          <div className="share-card-pct">{card.winPct}</div>
        </div>
      </div>

      <div className="share-card-bars" aria-hidden="true">
        {card.months.map((month) => {
          const pct = month.games > 0 ? Math.max(14, Math.round(month.height * 100)) : 6;
          const state = month.peak ? " is-on is-peak" : month.games > 0 ? " is-on" : "";
          return (
            <span key={month.month} className={`share-card-bar${state}`}>
              <span className="share-card-bar-track">
                <i style={{ height: `${pct}%` }} />
              </span>
              <b>{month.letter}</b>
            </span>
          );
        })}
      </div>

      <p className="share-card-span">{card.sessionsLine}</p>

      {card.rows.length > 0 ? (
        <dl className="share-card-rows">
          {card.rows.map((row) => (
            <div key={row.label}>
              <dt>{row.label}</dt>
              <dd>
                <strong>{row.value}</strong>
                {row.sub ? <span>{row.sub}</span> : null}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}

      {card.honors.length > 0 ? (
        <ul className="share-card-honors">
          {card.honors.map((honor) => (
            <li key={honor.slug}>
              <b>{honor.title}</b>
              {honor.detail ? <span>{honor.detail}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </article>
  );
}
