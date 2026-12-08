/**
 * Best-chemistry claims, scoped (pure; unit tested). Only results with the
 * same chemistry scope are combined: same snapshot, formation(s), locks,
 * exclusions, loan and strict settings, manager and declared classifications.
 */
import type { ResultSummaryDto } from "../types.js";

export interface BestChemistry {
  readonly best: number | null;
  /** A completed search established that no higher chemistry exists in this scope. */
  readonly proven: boolean;
  /** A completed search proved that 33/33 is impossible in this scope. */
  readonly fullInfeasible: boolean;
  readonly runs: number;
}

export function bestChemistry(results: readonly ResultSummaryDto[], scope: string): BestChemistry {
  const inScope = results.filter((r) => r.chemistryScope === scope);
  let best: number | null = null;
  for (const r of inScope)
    if (r.chemistry !== null && (best === null || r.chemistry > best)) best = r.chemistry;
  const proven = inScope.some(
    (r) =>
      r.status === "optimal" &&
      r.chemistry !== null &&
      r.chemistry === best &&
      (r.objective === "chemistry-first" || r.chemistry === 33),
  );
  const fullInfeasible = inScope.some((r) => r.minChemistry === 33 && r.status === "infeasible");
  return { best, proven, fullInfeasible, runs: inScope.length };
}
