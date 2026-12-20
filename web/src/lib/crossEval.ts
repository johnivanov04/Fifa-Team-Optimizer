/**
 * Cross-evaluation of recommended XIs under several scoring modes (pure; unit
 * tested). Row r is the XI the optimizer recommended in mode r; column c is
 * that XI evaluated under mode c. Each column is ONE scoring model, so values
 * are compared only down a column; values in different columns are on
 * different scales (the enhanced modes add detailed and PlayStyle points).
 */
import type { LineupMetricsDto, ScoringMode } from "../types.js";

export interface CrossCell {
  readonly metrics: LineupMetricsDto | null;
  readonly error: string | null;
  /** Best objective in this column (ties all marked). */
  readonly bestInColumn: boolean;
  /** Objective minus the column's best (≤ 0); null when not evaluated. */
  readonly gapToBest: number | null;
}

export interface CrossMatrix {
  readonly rows: readonly ScoringMode[];
  readonly columns: readonly ScoringMode[];
  /** cells[row][column] */
  readonly cells: readonly (readonly CrossCell[])[];
  /** Rows whose XI is identical (same items in the same slots). */
  readonly identicalRows: readonly (readonly [ScoringMode, ScoringMode])[];
}

const EPS = 1e-9;

export function crossMatrix(
  rows: readonly { readonly mode: ScoringMode; readonly slotKey: string }[],
  columns: readonly ScoringMode[],
  value: (
    row: ScoringMode,
    column: ScoringMode,
  ) => {
    metrics: LineupMetricsDto | null;
    error: string | null;
  },
): CrossMatrix {
  const raw = rows.map((r) => columns.map((c) => value(r.mode, c)));
  const best = columns.map((_, ci) => {
    let m = -Infinity;
    for (const row of raw) {
      const v = row[ci]?.metrics?.objective;
      if (v !== undefined && v > m) m = v;
    }
    return m;
  });
  const cells = raw.map((row) =>
    row.map((cell, ci) => {
      const v = cell.metrics?.objective;
      const b = best[ci] ?? -Infinity;
      return {
        ...cell,
        bestInColumn: v !== undefined && Number.isFinite(b) && v >= b - EPS,
        gapToBest: v !== undefined && Number.isFinite(b) ? v - b : null,
      };
    }),
  );
  const identicalRows: [ScoringMode, ScoringMode][] = [];
  rows.forEach((a, i) => {
    rows.slice(i + 1).forEach((b) => {
      if (a.slotKey === b.slotKey) identicalRows.push([a.mode, b.mode]);
    });
  });
  return { rows: rows.map((r) => r.mode), columns, cells, identicalRows };
}

/** Order-independent key of an XI's slot assignment. */
export function slotKey(slots: readonly { slotId: string; itemId: number }[]): string {
  return [...slots]
    .map((s) => `${s.slotId}=${String(s.itemId)}`)
    .sort()
    .join(",");
}
