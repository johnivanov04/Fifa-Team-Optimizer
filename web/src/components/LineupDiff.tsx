/**
 * Side-by-side comparison of two lineups: shared players, players entering
 * and leaving, chemistry and (only when comparable) score and objective
 * differences, a slot-by-slot table, and the quality/chemistry trade-off.
 */
import { useMemo } from "react";
import { compareLineups, type CompareSide } from "../lib/compare.js";
import { fmt1, fmt2, fmt3, signed } from "../lib/format.js";
import type { ClubCardDto } from "../types.js";
import { Pitch } from "./Pitch.js";
import { displayName } from "./PlayerCard.js";
import { Banner, Stat } from "./ui.js";

export function LineupDiff({
  a,
  b,
  cards,
}: {
  a: CompareSide;
  b: CompareSide;
  cards: Readonly<Record<string, ClubCardDto>>;
}) {
  const c = useMemo(() => compareLineups(a, b), [a, b]);
  const name = (id: number) => {
    const card = cards[String(id)];
    return card ? `${displayName(card)} (${String(card.rating)})` : `Card ${String(id)}`;
  };
  const changedA = new Set(c.leaving);
  const changedB = new Set(c.entering);
  return (
    <div className="diff">
      <div className="diff-stats">
        <Stat
          label="Shared players"
          value={`${String(c.shared.length)}/11`}
          hint={`${String(c.entering.length)} change${c.entering.length === 1 ? "" : "s"}`}
        />
        <Stat
          label={`Chemistry (${b.label} vs ${a.label})`}
          tone="green"
          value={signed(c.chemistryDelta, 0)}
          hint={`${String(a.lineup.chemistry)} → ${String(b.lineup.chemistry)}`}
        />
        <Stat
          label="Avg positional score"
          tone="blue"
          value={c.scoreDelta === null ? "Not comparable" : signed(c.scoreDelta)}
          hint={
            c.scoreDelta === null
              ? "Different tactical profiles"
              : `${fmt2(a.lineup.meanPositionalScore)} → ${fmt2(b.lineup.meanPositionalScore)}`
          }
        />
        <Stat
          label="Objective"
          tone="gold"
          value={c.objectiveDelta === null ? "Not comparable" : signed(c.objectiveDelta, 3)}
          hint={
            c.objectiveDelta === null
              ? "Different model or objective"
              : `${fmt3(a.lineup.objective)} → ${fmt3(b.lineup.objective)}`
          }
        />
      </div>
      <Banner tone="info" title="Trade-off">
        {c.tradeoff}
      </Banner>
      <div className="diff-pitches">
        <div>
          <h3 className="diff-title">{a.label}</h3>
          <Pitch
            lineup={a.lineup}
            cards={cards}
            onOpen={() => undefined}
            label={`${a.label} lineup`}
            highlight={changedA}
            compact
          />
        </div>
        <div>
          <h3 className="diff-title">{b.label}</h3>
          <Pitch
            lineup={b.lineup}
            cards={cards}
            onOpen={() => undefined}
            label={`${b.label} lineup`}
            highlight={changedB}
            compact
          />
        </div>
      </div>
      <div className="grid-2">
        <div>
          <h3 className="detail-h">Entering {b.label}</h3>
          {c.entering.length === 0 ? (
            <p className="muted">None: same players.</p>
          ) : (
            <ul className="plain-list">
              {c.entering.map((id) => (
                <li key={id}>{name(id)}</li>
              ))}
            </ul>
          )}
        </div>
        <div>
          <h3 className="detail-h">Leaving {a.label}</h3>
          {c.leaving.length === 0 ? (
            <p className="muted">None.</p>
          ) : (
            <ul className="plain-list">
              {c.leaving.map((id) => (
                <li key={id}>{name(id)}</li>
              ))}
            </ul>
          )}
        </div>
      </div>
      <details className="slot-table" open>
        <summary>Position by position</summary>
        <div className="table-wrap">
          <table className="table table-compact">
            <caption className="sr-only">Position-by-position comparison</caption>
            <thead>
              <tr>
                <th scope="col">Slot</th>
                <th scope="col">{a.label}</th>
                <th scope="col">{b.label}</th>
                <th scope="col" className="num">
                  Score Δ
                </th>
                <th scope="col" className="num">
                  Chem Δ
                </th>
              </tr>
            </thead>
            <tbody>
              {c.slots.map((s) => (
                <tr key={s.slotId} className={s.same ? undefined : "row-edited"}>
                  <td>
                    {s.slotId} <span className="muted small">{s.position}</span>
                  </td>
                  <td>
                    {s.a ? name(s.a.itemId) : "—"}
                    {s.a && <span className="muted small"> {fmt1(s.a.score)}</span>}
                  </td>
                  <td>
                    {s.same ? <span className="muted">same</span> : s.b ? name(s.b.itemId) : "—"}
                    {s.b && !s.same && <span className="muted small"> {fmt1(s.b.score)}</span>}
                  </td>
                  <td className="num">
                    {s.a && s.b && c.scoresComparable ? signed(s.b.score - s.a.score, 1) : "—"}
                  </td>
                  <td className="num">
                    {s.a && s.b ? signed(s.b.chemistry - s.a.chemistry, 0) : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
      {!c.sameFormation && (
        <p className="muted small">
          Different formations: slots are matched by slot name where possible.
        </p>
      )}
    </div>
  );
}
