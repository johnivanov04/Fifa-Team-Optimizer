/**
 * Rendering for `optimize`. Pure.
 */
import type { OwnedPlayer } from "../domain/player.js";
import type { OptimizationResult, RecommendedLineup } from "../optimizer/types.js";
import { cardLabel } from "./scoringReport.js";

export const OPTIMIZE_NOTE =
  "Lineups are optimal only under this application's heuristic positional scores and FC 27 chemistry\n" +
  "rules as implemented, for the cards in this snapshot. They are not proven best in-game.";

const STATUS: Record<OptimizationResult["status"], string> = {
  optimal: "PROVEN OPTIMAL (search completed)",
  feasible: "FEASIBLE, NOT PROVEN OPTIMAL (search stopped at a limit)",
  infeasible: "INFEASIBLE (search completed; no lineup satisfies the constraints)",
  "no-solution-before-limit": "NO LINEUP FOUND BEFORE THE LIMIT (feasibility unknown)",
  "invalid-request": "INVALID REQUEST",
};

function lineupText(
  l: RecommendedLineup,
  owned: ReadonlyMap<number, OwnedPlayer>,
  explain: boolean,
): string[] {
  const m = l.manager;
  const lines = [
    `#${String(l.rank)}  ${l.formation.id} (layout ${l.formation.verification})  ` +
      `${l.optimality === "optimal" ? "optimal" : "feasible"}  manager: ${m ? `nation ${String(m.nationId)}, league ${String(m.leagueId)}` : "none"}`,
    `    Mean positional ${l.meanPositionalScore.toFixed(2)}  ·  chemistry ${String(l.chemistry)}/33${l.chemistryProvisional ? " (provisional)" : ""}  ·  objective ${l.objective.toFixed(3)}  [${l.objectiveDescription}; profile ${l.profileId}, ${l.scoreSource} scores]`,
    `    Slot  Pos  Item ID          Card                                 Score  #pos Chem Class         Loan`,
  ];
  for (const s of l.slots) {
    lines.push(
      `    ${s.slotId.padEnd(5)} ${s.position.padEnd(4)} ${String(s.itemId).padEnd(16)} ${cardLabel(owned.get(s.itemId), s.itemId).padEnd(36)} ${s.positionalScore.toFixed(1).padStart(5)} ${String(s.positionalRank).padStart(4)} ${String(s.chemistry).padStart(4)} ${s.classification.padEnd(13)} ${s.loan ? "loan" : ""}`,
    );
  }
  if (explain) {
    lines.push("    Why:");
    for (const s of l.slots) {
      lines.push(`      ${s.slotId}: ${s.why}`);
      if (s.alternative) lines.push(`        ${s.alternative.summary}`);
    }
  }
  if (l.differentPlayersFromBest > 0)
    lines.push(`    Differs from #1 in ${String(l.differentPlayersFromBest)} player(s).`);
  for (const n of l.notes) lines.push(`    Note: ${n}`);
  return lines;
}

export function formatOptimization(
  r: OptimizationResult,
  owned: ReadonlyMap<number, OwnedPlayer>,
  explain: boolean,
): string {
  const lines = [
    `Lineup optimization: ${STATUS[r.status]}${r.cancelled ? " — CANCELLED" : ""}`,
    `Solver: ${r.solver ?? "none"}` +
      (r.upperBound !== null && r.gap !== null
        ? `  ·  best possible objective ≤ ${r.upperBound.toFixed(3)} (gap ≤ ${r.gap.toFixed(3)})`
        : ""),
    "",
  ];
  lines.push(
    `Pool: ${String(r.pool.usable)} of ${String(r.pool.total)} cards usable` +
      ` (excluded: ${String(r.pool.excludedLoans)} loans, ${String(r.pool.excludedUser)} by you, ${String(r.pool.excludedStrict)} undeclared in strict mode).`,
  );
  lines.push(
    `Club data: ${String(r.club.observed)}${r.club.expectedTotal === null ? "" : ` of ${String(r.club.expectedTotal)}`} cards${r.club.complete ? " (complete)" : " — INCOMPLETE: best among these cards only"}.`,
    "",
  );
  for (const l of r.lineups) lines.push(...lineupText(l, owned, explain), "");
  lines.push("Searches");
  for (const s of r.searches) {
    const gap =
      s.bestObjective !== null && s.upperBound !== null && s.status === "feasible"
        ? `  bound ${s.upperBound.toFixed(3)} (gap ≤ ${(s.upperBound - s.bestObjective).toFixed(3)})`
        : "";
    lines.push(
      `  ${s.formationId.padEnd(12)} ${s.solver.padEnd(16)} ${s.status.padEnd(25)} ${s.termination.padEnd(10)} ${String(s.nodes).padStart(10)} nodes ${String(s.runtimeMs).padStart(7)} ms` +
        `  first lineup ${s.firstFeasibleMs === null ? "–" : `${String(s.firstFeasibleMs)} ms`}  candidates ${String(s.candidates)}${gap}` +
        (s.fallbackReason ? `  (fallback: ${s.fallbackReason})` : ""),
    );
  }
  lines.push(`Total runtime ${String(r.runtimeMs)} ms.`);
  if (r.problems.length > 0) lines.push("", "Problems", ...r.problems.map((p) => `  - ${p}`));
  if (r.warnings.length > 0) lines.push("", "Warnings", ...r.warnings.map((w) => `  - ${w}`));
  const assumptions = [...new Set(r.lineups.flatMap((l) => l.chemistryAssumptions))];
  if (assumptions.length > 0)
    lines.push("", "Chemistry assumptions", ...assumptions.map((a) => `  - ${a}`));
  lines.push("", OPTIMIZE_NOTE);
  return lines.join("\n") + "\n";
}
