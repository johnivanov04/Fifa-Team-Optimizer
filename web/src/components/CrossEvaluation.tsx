/**
 * 3×3 cross-evaluation: every XI recommended by a scoring mode, re-scored by
 * the server under every scoring mode (the same evaluation the optimizer and
 * manual edits use). Values are compared only within a column.
 */
import { useEffect, useMemo, useState } from "react";
import { api, errorText } from "../api.js";
import { crossMatrix, slotKey } from "../lib/crossEval.js";
import { fmt2, fmt3, SCORING_MODE_LABEL } from "../lib/format.js";
import type {
  ClubCardDto,
  LineupMetricsDto,
  ResultRecordDto,
  ScoringMode,
  ScoringModeDto,
} from "../types.js";
import { displayName } from "./PlayerCard.js";
import { Badge, Banner, Spinner } from "./ui.js";

interface Row {
  readonly mode: ScoringMode;
  readonly label: string;
  readonly record: ResultRecordDto;
}

type Values = Readonly<
  Record<string, { metrics: LineupMetricsDto | null; error: string | null } | undefined>
>;

const key = (row: ScoringMode, col: ScoringMode) => `${row}|${col}`;

export function CrossEvaluation({
  runs,
  modes,
  cards,
}: {
  runs: readonly Row[];
  modes: readonly ScoringModeDto[];
  cards: Readonly<Record<string, ClubCardDto>>;
}) {
  const [values, setValues] = useState<Values>({});
  const [loading, setLoading] = useState(false);
  const columns = useMemo(() => modes.map((m) => m.id), [modes]);

  useEffect(() => {
    const status = { live: true };
    setLoading(true);
    setValues({});
    void (async () => {
      const out: Record<string, { metrics: LineupMetricsDto | null; error: string | null }> = {};
      for (const r of runs) {
        const l = r.record.lineups[0]?.original;
        if (!l) continue;
        for (const col of columns) {
          try {
            const metrics = await api.evaluate({
              snapshotId: r.record.snapshotId,
              formationId: l.formation.id,
              slots: l.slots.map((s) => ({ slotId: s.slotId, itemId: s.itemId })),
              manager: l.manager,
              profileId: r.record.profile.id,
              objective: r.record.settings.objective,
              chemistryWeight: r.record.settings.chemistryWeight,
              scoringMode: col,
              ...(r.record.scoring.chemistryStyles
                ? {
                    chemistryStylesId: r.record.scoring.chemistryStyles.id,
                    stylePolicy: r.record.scoring.stylePolicy ?? "equipped",
                  }
                : {}),
            });
            out[key(r.mode, col)] = { metrics, error: null };
          } catch (err) {
            out[key(r.mode, col)] = { metrics: null, error: errorText(err) };
          }
        }
      }
      if (status.live) {
        setValues(out);
        setLoading(false);
      }
    })();
    return () => {
      status.live = false;
    };
  }, [runs, columns]);

  const matrix = useMemo(
    () =>
      crossMatrix(
        runs.map((r) => ({
          mode: r.mode,
          slotKey: slotKey(r.record.lineups[0]?.original.slots ?? []),
        })),
        columns,
        (row, col) => values[key(row, col)] ?? { metrics: null, error: null },
      ),
    [runs, columns, values],
  );
  const references = [
    ...new Set(
      runs.flatMap((r) => (r.record.scoring.reference ? [r.record.scoring.reference.id] : [])),
    ),
  ];
  const label = (m: ScoringMode) => SCORING_MODE_LABEL[m];

  return (
    <section className="pair" aria-label="Cross-evaluation of scoring modes">
      <h3 className="detail-h">Every recommended XI under every scoring mode</h3>
      <Banner tone="info" title="Compare down a column, not across">
        Each column is one scoring model. Raw objective values from different scoring modes are not
        directly comparable: the enhanced modes add detailed-attribute and PlayStyle points that
        baseline does not have. Within a column, the highest value is that mode&apos;s best XI.
        {references.length > 0 && (
          <> Enhanced columns use scoring reference {references.join(", ")}.</>
        )}
      </Banner>
      {loading ? (
        <Spinner label="Scoring each XI under each mode…" />
      ) : (
        <div className="table-wrap">
          <table className="table cross-matrix">
            <caption className="sr-only">
              Objective of each recommended XI (rows) under each scoring mode (columns)
            </caption>
            <thead>
              <tr>
                <th scope="col">XI recommended by</th>
                {matrix.columns.map((c) => (
                  <th key={c} scope="col" className="num">
                    Scored as {label(c)}
                  </th>
                ))}
                <th scope="col" className="num">
                  Chemistry
                </th>
              </tr>
            </thead>
            <tbody>
              {matrix.rows.map((row, ri) => {
                const rec = runs[ri]?.record;
                const chem = rec?.lineups[0]?.original.chemistry;
                return (
                  <tr key={row}>
                    <th scope="row">{label(row)}</th>
                    {matrix.columns.map((col, ci) => {
                      const cell = matrix.cells[ri]?.[ci];
                      if (!cell?.metrics)
                        return (
                          <td key={col} className="num muted" title={cell?.error ?? undefined}>
                            {cell?.error ? "unavailable" : "—"}
                          </td>
                        );
                      return (
                        <td
                          key={col}
                          className={`num${row === col ? " diag" : ""}`}
                          aria-label={`${label(row)} XI scored as ${label(col)}: objective ${fmt3(cell.metrics.objective)}${cell.bestInColumn ? ", best in column" : ""}`}
                        >
                          <strong>{fmt3(cell.metrics.objective)}</strong>{" "}
                          {cell.bestInColumn ? (
                            <Badge tone="green">best</Badge>
                          ) : (
                            <span className="muted small">{fmt3(cell.gapToBest ?? 0)}</span>
                          )}
                          <div className="muted small">
                            avg {fmt2(cell.metrics.meanPositionalScore)}
                          </div>
                        </td>
                      );
                    })}
                    <td className="num">{chem === undefined ? "—" : `${String(chem)}/33`}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <ul className="plain-list muted small">
        <li>
          Diagonal cells are each mode&apos;s own recommendation; a negative number is the gap to
          the best XI in that column.
        </li>
        {matrix.identicalRows.map(([a, b]) => (
          <li key={`${a}-${b}`}>
            {label(a)} and {label(b)} recommend the same XI.
          </li>
        ))}
        {columns.includes("enhanced-experimental") && (
          <li>
            {label("enhanced-experimental")} relies on inferred PlayStyle mappings that have not
            been verified in-game.
          </li>
        )}
      </ul>
      <DifferingPlayers runs={runs} cards={cards} />
    </section>
  );
}

function DifferingPlayers({
  runs,
  cards,
}: {
  runs: readonly Row[];
  cards: Readonly<Record<string, ClubCardDto>>;
}) {
  const base = runs.find((r) => r.mode === "baseline")?.record.lineups[0]?.original;
  if (!base) return null;
  const baseIds = new Set(base.slots.map((s) => s.itemId));
  const name = (id: number) => {
    const c = cards[String(id)];
    return c ? displayName(c) : `Card ${String(id)}`;
  };
  return (
    <ul className="plain-list small">
      {runs
        .filter((r) => r.mode !== "baseline")
        .map((r) => {
          const l = r.record.lineups[0]?.original;
          if (!l) return null;
          const entering = l.slots.filter((s) => !baseIds.has(s.itemId)).map((s) => name(s.itemId));
          return (
            <li key={r.mode}>
              {SCORING_MODE_LABEL[r.mode]} vs baseline:{" "}
              {entering.length === 0
                ? "same players"
                : `${String(entering.length)} different player${entering.length === 1 ? "" : "s"} (${entering.join(", ")})`}
            </li>
          );
        })}
    </ul>
  );
}
