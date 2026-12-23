/**
 * Chemistry-style recommendations (EXPERIMENTAL): provider-sourced boosts,
 * not verified in-game. Every recommendation is hypothetical; the owned cards
 * are never changed.
 */
import { useEffect, useMemo, useState } from "react";
import { api, errorText } from "../api.js";
import { fmt1, fmt2, STYLE_POLICY_LABEL } from "../lib/format.js";
import { useStore } from "../store.js";
import type {
  ClubCardDto,
  DisplayLineupDto,
  PlayerStylesDto,
  StyleRecommendationDto,
} from "../types.js";
import { displayName } from "./PlayerCard.js";
import { Badge, ChemPips } from "./ui.js";
import { attributeName } from "../lib/labels.js";

const signed = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : "±"}${fmt2(Math.abs(n))}`;
const styleName = (name: string | null, id: number | null) =>
  name ?? (id === null ? "none recorded" : `unknown style #${String(id)}`);

/** Squad summary: equipped vs recommended style for every starter, and the gain from styles alone. */
export function StyleSummaryPanel({
  lineup,
  cards,
}: {
  lineup: DisplayLineupDto;
  cards: Readonly<Record<string, ClubCardDto>>;
}) {
  const summary = lineup.styleSummary;
  if (!summary) return null;
  const optimized = summary.policy === "optimize";
  return (
    <details className="slot-table" open aria-label="Chemistry styles">
      <summary>
        Chemistry styles <Badge tone="warn">experimental</Badge>{" "}
        <Badge tone={optimized ? "warn" : "neutral"}>{STYLE_POLICY_LABEL[summary.policy]}</Badge>
      </summary>
      <p className="small" aria-label="Style summary">
        {summary.changes.length === 0
          ? "No style change would raise any starter's score."
          : `${String(summary.changes.length)} recommended change${summary.changes.length === 1 ? "" : "s"}. `}
        {summary.changes.length > 0 &&
          (optimized
            ? `These scores assume them: with the equipped styles the same XI averages ${fmt2(summary.equippedMean)} (${signed(-summary.meanImprovement)}).`
            : `With them, the same XI at the same chemistry would average ${fmt2(summary.recommendedMean)} (${signed(summary.meanImprovement)}).`)}
      </p>
      <div className="table-wrap">
        <table className="table table-compact">
          <caption className="sr-only">Equipped and recommended chemistry styles</caption>
          <thead>
            <tr>
              <th scope="col">Slot</th>
              <th scope="col">Player</th>
              <th scope="col">Chem</th>
              <th scope="col">Equipped</th>
              <th scope="col" className="num">
                Score
              </th>
              <th scope="col">Recommended</th>
              <th scope="col" className="num">
                Score
              </th>
              <th scope="col" className="num">
                Gain
              </th>
            </tr>
          </thead>
          <tbody>
            {lineup.slots.map((s) => {
              const a = s.chemistryAdjustment;
              const c = cards[String(s.itemId)];
              const eq = a?.equipped;
              const rec = a?.recommended ?? null;
              return (
                <tr key={s.slotId}>
                  <td>{s.slotId}</td>
                  <td>{c ? displayName(c) : `Card ${String(s.itemId)}`}</td>
                  <td>
                    <ChemPips value={s.chemistry} />
                  </td>
                  <td>{eq ? styleName(eq.styleName, eq.styleId) : "—"}</td>
                  <td className="num">{eq ? fmt1(eq.score) : "—"}</td>
                  <td>
                    {rec === null ? (
                      <span className="muted">—</span>
                    ) : !rec.available ? (
                      <span className="muted" title={rec.reason}>
                        none (no checked detail)
                      </span>
                    ) : rec.change ? (
                      <strong>{styleName(rec.styleName, rec.styleId)}</strong>
                    ) : (
                      <span className="muted">keep</span>
                    )}
                  </td>
                  <td className="num">{rec ? fmt1(rec.score) : "—"}</td>
                  <td className="num">{rec?.change ? signed(rec.improvement) : "—"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {summary.unavailable.length > 0 && (
        <p className="muted small">
          No recommendation for {summary.unavailable.length} starter
          {summary.unavailable.length === 1 ? "" : "s"} without checked detailed attributes
          (modified or Evolution cards, or missing metadata); their scores carry no boost.
        </p>
      )}
      <p className="muted small">
        Boosts come from a provider table (not verified in-game). Recommendations assume any
        compatible style can be applied (no prices or inventory) and replace the equipped style;
        styles never stack. Your cards are not changed.
      </p>
    </details>
  );
}

/** The best compatible styles for one card, slot and chemistry, with attribute-level detail. */
export function StyleOptions({ rec, title }: { rec: StyleRecommendationDto; title?: string }) {
  return (
    <section aria-label="Chemistry-style recommendation">
      <h4 className="detail-h small">
        {title ?? `Chemistry styles at ${rec.position}, chemistry ${String(rec.level)}`}{" "}
        <Badge tone="warn">experimental</Badge>
      </h4>
      <p className="small">
        Equipped <strong>{styleName(rec.equipped.styleName, rec.equipped.styleId)}</strong>:{" "}
        {fmt2(rec.equipped.score)} ({fmt2(rec.unadjusted)} without boosts).{" "}
        {rec.best.change ? (
          <>
            Recommended <strong>{rec.best.styleName}</strong>: {fmt2(rec.best.score)} (
            {signed(rec.best.improvement)}).
          </>
        ) : (
          "No change recommended."
        )}
      </p>
      {!rec.available || rec.level === 0 ? (
        <p className="muted small">{rec.reason}</p>
      ) : (
        <div className="table-wrap">
          <table className="table table-compact">
            <caption className="sr-only">
              Top {rec.top.length} of {rec.compatible} compatible styles
            </caption>
            <thead>
              <tr>
                <th scope="col">Style</th>
                <th scope="col" className="num">
                  Score
                </th>
                <th scope="col" className="num">
                  vs equipped
                </th>
                <th scope="col">Boosts (applied → points)</th>
              </tr>
            </thead>
            <tbody>
              {rec.top.map((o) => (
                <tr key={o.styleId}>
                  <th scope="row">
                    {o.styleName} {o.equipped && <Badge>equipped</Badge>}
                    {rec.best.change && rec.best.styleId === o.styleId && (
                      <Badge tone="green">recommended</Badge>
                    )}
                  </th>
                  <td className="num">{fmt2(o.score)}</td>
                  <td className="num">{signed(o.improvement)}</td>
                  <td>
                    <ul className="chips" aria-label={`${o.styleName} boosts`}>
                      {o.boosts
                        .filter((b) => b.applied > 0)
                        .sort((a, b) => b.points - a.points)
                        .map((b) => (
                          <li
                            key={b.attribute}
                            className="chip chip-inferred"
                            title={`${attributeName(b.attribute)}: ${String(b.base)} + ${String(b.boost)} → ${String(b.boosted)} (cap 99); ${b.weight.toFixed(3)} points per attribute point`}
                          >
                            {attributeName(b.attribute)} +{b.applied}
                            {b.applied < b.boost && " (capped)"} → {fmt2(b.points)}
                          </li>
                        ))}
                      {o.boosts.every((b) => b.applied === 0) && (
                        <li className="muted small">no boost scores here</li>
                      )}
                    </ul>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="muted small">
            Top {rec.top.length} of {rec.compatible} compatible styles. Provider table {rec.tableId}
            , not verified in-game; hypothetical, the card is not changed.
          </p>
        </div>
      )}
    </section>
  );
}

/** Player details: style recommendations at any eligible position and chemistry level. */
export function PlayerStyleRecommendations({ card }: { card: ClubCardDto }) {
  const { snapshotId, clubProfileId, settings, status } = useStore();
  const [data, setData] = useState<PlayerStylesDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [position, setPosition] = useState<string | null>(card.bestScore?.position ?? null);
  const [level, setLevel] = useState(3);
  const tableId = status?.chemistryStyles?.id ?? null;

  useEffect(() => {
    if (tableId === null) return;
    let live = true;
    setError(null);
    api
      .styles({
        snapshotId,
        itemId: card.itemId,
        profileId: clubProfileId,
        scoringMode: settings.scoringMode,
        chemistryStylesId: tableId,
      })
      .then(
        (d) => {
          if (live) setData(d);
        },
        (err: unknown) => {
          if (live) setError(errorText(err));
        },
      );
    return () => {
      live = false;
    };
  }, [card.itemId, snapshotId, clubProfileId, settings.scoringMode, tableId]);

  const rec = useMemo(() => {
    const p = data?.positions.find((x) => x.position === position) ?? data?.positions[0];
    return p?.levels.find((l) => l.level === level) ?? null;
  }, [data, position, level]);

  if (tableId === null) return null;
  if (error !== null)
    return <p className="muted small">Style recommendations unavailable: {error}</p>;
  if (!data) return <p className="muted small">Loading style recommendations…</p>;
  if (data.positions.length === 0) return null;
  return (
    <div className="style-recs">
      <div className="row small">
        <label className="field-inline">
          Position{" "}
          <select
            aria-label="Style position"
            value={rec?.position ?? ""}
            onChange={(e) => {
              setPosition(e.target.value);
            }}
          >
            {data.positions.map((p) => (
              <option key={p.position} value={p.position}>
                {p.position}
              </option>
            ))}
          </select>
        </label>
        <label className="field-inline">
          Chemistry{" "}
          <select
            aria-label="Style chemistry level"
            value={level}
            onChange={(e) => {
              setLevel(Number(e.target.value));
            }}
          >
            {[0, 1, 2, 3].map((k) => (
              <option key={k} value={k}>
                {k}
              </option>
            ))}
          </select>
        </label>
      </div>
      {rec && <StyleOptions rec={rec} title="Recommended chemistry style" />}
    </div>
  );
}
