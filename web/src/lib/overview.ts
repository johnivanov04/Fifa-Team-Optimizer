/**
 * Overview helpers (pure, unit tested): which saved result the Overview
 * leads with, and the first-run checklist.
 */
import type { ResultSummaryDto } from "../types.js";

/**
 * Experimental settings: an enhanced scoring mode or the chemistry-adjusted
 * objective. The application default is baseline scoring with a standard goal.
 */
export function isExperimental(r: Pick<ResultSummaryDto, "scoringMode" | "objective">): boolean {
  return r.scoringMode !== "baseline" || r.objective === "chemistry-adjusted";
}

const hasLineup = (r: ResultSummaryDto) =>
  r.chemistry !== null && (r.status === "optimal" || r.status === "feasible");

export interface OverviewPick {
  /** The result the Overview shows (default settings only), or null when none exists. */
  readonly standard: ResultSummaryDto | null;
  /** The newest result overall, when it used experimental settings (and so is not shown). */
  readonly newerExperimental: ResultSummaryDto | null;
}

/**
 * The newest main result with default (non-experimental) settings and a
 * lineup, preferring the current import. An experimental search never
 * replaces it just because it ran more recently.
 */
export function pickOverviewResult(
  results: readonly ResultSummaryDto[],
  currentSnapshotId: string | null,
): OverviewPick {
  const main = results
    .filter((r) => r.purpose === "main" && hasLineup(r))
    .sort((a, b) => (a.savedAt < b.savedAt ? 1 : a.savedAt > b.savedAt ? -1 : 0));
  const standard = main.filter((r) => !isExperimental(r));
  const pick =
    (currentSnapshotId === null
      ? undefined
      : standard.find((r) => r.snapshotId === currentSnapshotId)) ??
    standard[0] ??
    null;
  const newest = main[0] ?? null;
  const newerExperimental =
    newest !== null && isExperimental(newest) && (pick === null || newest.savedAt > pick.savedAt)
      ? newest
      : null;
  return { standard: pick, newerExperimental };
}

export interface ChecklistStep {
  readonly id: "import" | "complete" | "build" | "save" | "transfers";
  readonly label: string;
  readonly done: boolean;
  readonly optional: boolean;
}

export function checklist(x: {
  readonly hasClub: boolean;
  readonly complete: boolean;
  readonly imported: number;
  readonly expectedTotal: number | null;
  readonly results: number;
  readonly squads: number;
  readonly transferPlans: number;
}): ChecklistStep[] {
  const coverage =
    x.expectedTotal === null
      ? "enter your total card count when importing to confirm"
      : `${String(x.imported)} of ${String(x.expectedTotal)} cards so far`;
  return [
    { id: "import", label: "Import your club", done: x.hasClub, optional: false },
    {
      id: "complete",
      label: `Import every card (${coverage})`,
      done: x.complete,
      optional: false,
    },
    { id: "build", label: "Build your first squad", done: x.results > 0, optional: false },
    { id: "save", label: "Save a squad you like", done: x.squads > 0, optional: false },
    {
      id: "transfers",
      label: "Try a hypothetical transfer plan",
      done: x.transferPlans > 0,
      optional: true,
    },
  ];
}

/** The checklist stays until every required step is done. */
export function checklistDone(steps: readonly ChecklistStep[]): boolean {
  return steps.every((s) => s.done || s.optional);
}
