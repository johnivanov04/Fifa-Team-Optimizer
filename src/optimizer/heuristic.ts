/**
 * Fast local search that supplies a starting incumbent to the exact search.
 * Its result is only a lower bound: it is never reported as optimal on its own.
 *
 * Seeds: one lineup per sizeable league / nation / club (assignment with a
 * bonus for that group) plus the pure positional optimum. Each seed is
 * improved by single-card replacements and two-slot swaps until no move
 * improves the objective.
 *
 * Transfers: a lineup over the budget (coins or purchases) is never returned;
 * while climbing, overspending is penalized, and one seed uses owned cards only.
 */
import {
  assignmentValue,
  maxAssignmentWithRows,
  spendOf,
  type CompiledProblem,
  type SearchSolution,
  type TransferBudget,
} from "./search.js";

export interface HeuristicConstraints {
  readonly wc: number;
  readonly minChemistry: number;
  readonly lockedCards: readonly number[];
  readonly positionLocks: ReadonlyMap<number, number>;
  readonly forbidden: readonly ReadonlySet<number>[];
  readonly minDifferent: number;
  readonly deadline: number;
  readonly budget?: TransferBudget;
}

export function localSearch(p: CompiledProblem, c: HeuristicConstraints): SearchSolution | null {
  const n = p.slots.length;
  const budget = c.budget;
  /** Coins and purchases over the budget (0 when within it). */
  const overspend = (a: readonly number[]): number => {
    if (!budget) return 0;
    const s = spendOf(p, a);
    return (
      Math.max(0, s.coins - budget.coins) / Math.max(1, budget.coins) +
      Math.max(0, s.purchases - budget.maxPurchases)
    );
  };
  const evaluate = (a: readonly number[]): SearchSolution | null => {
    if (a.some((ci) => ci < 0)) return null;
    if (new Set(a).size !== n) return null;
    if (new Set(a.map((ci) => p.cards[ci]?.assetId)).size !== n) return null;
    for (const [si, ci] of c.positionLocks) if (a[si] !== ci) return null;
    for (const ci of c.lockedCards) if (!a.includes(ci)) return null;
    if (c.forbidden.some((f) => a.filter((ci) => !f.has(ci)).length < c.minDifferent)) return null;
    if (overspend(a) > 0) return null;
    const v = assignmentValue(p, a, c.wc);
    if (v.chemistry < c.minChemistry || Number.isNaN(v.scoreSum)) return null;
    return { assignment: [...a], ...v };
  };
  // Soft objective used while climbing: infeasible chemistry is penalized, not rejected.
  const soft = (a: readonly number[]): number => {
    if (new Set(a).size !== n || new Set(a.map((ci) => p.cards[ci]?.assetId)).size !== n)
      return -Infinity;
    const v = assignmentValue(p, a, c.wc);
    if (Number.isNaN(v.scoreSum)) return -Infinity;
    const shortfall = Math.max(0, c.minChemistry - v.chemistry);
    return v.objective - 100 * shortfall - 1000 * overspend(a);
  };

  // Seeds, most promising first: the positional optimum, then one lineup built
  // around each league / nation / club, largest groups first. Each seed is
  // improved as soon as it is built, so a short deadline still yields a lineup.
  const groups: { key: "club" | "league" | "nation"; id: number; size: number }[] = [];
  for (const key of ["league", "nation", "club"] as const) {
    const counts = new Map<number, number>();
    for (const card of p.cards)
      if (card[key] >= 0) counts.set(card[key], (counts.get(card[key]) ?? 0) + 1);
    for (const [id, size] of counts) if (size >= 3) groups.push({ key, id, size });
  }
  groups.sort((a, b) => b.size - a.size || a.key.localeCompare(b.key) || a.id - b.id);
  const rows = p.slots.map((_, si) => {
    const locked = c.positionLocks.get(si);
    return locked === undefined ? (p.candidates[si] ?? []) : [locked];
  });
  const seedFor = (bonus: (ci: number) => number): number[] | null =>
    maxAssignmentWithRows(rows, (si, ci) => (p.score[ci]?.[si] ?? NaN) + bonus(ci));
  const seedMakers: (() => number[] | null)[] = [
    () => seedFor(() => 0),
    // Transfers: the owned cards alone (spends nothing, so always within budget).
    ...(budget ? [() => seedFor((ci) => (p.cards[ci]?.market === true ? -1000 : 0))] : []),
    ...groups.map((g) => () => seedFor((ci) => (p.cards[ci]?.[g.key] === g.id ? 50 : 0))),
  ];

  let best: SearchSolution | null = null;
  for (const [index, make] of seedMakers.entries()) {
    if (index > 0 && Date.now() > c.deadline) break; // always try the first seed
    const seed = make();
    if (!seed) continue;
    const a = [...seed];
    let current = soft(a);
    let improved = true;
    let passes = 0;
    while (improved && (passes++ === 0 || Date.now() <= c.deadline)) {
      improved = false;
      // Single-card replacements.
      for (let si = 0; si < n; si++) {
        if (c.positionLocks.has(si)) continue;
        const keep = a[si] ?? -1;
        for (const ci of p.candidates[si] ?? []) {
          if (ci === keep || a.includes(ci)) continue;
          a[si] = ci;
          const v = soft(a);
          if (v > current + 1e-12) {
            current = v;
            improved = true;
            break;
          }
          a[si] = keep;
        }
      }
      // Two-slot swaps.
      for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) {
          if (c.positionLocks.has(i) || c.positionLocks.has(j)) continue;
          const ai = a[i] ?? -1;
          const aj = a[j] ?? -1;
          if (Number.isNaN(p.score[ai]?.[j] ?? NaN) || Number.isNaN(p.score[aj]?.[i] ?? NaN))
            continue;
          a[i] = aj;
          a[j] = ai;
          const v = soft(a);
          if (v > current + 1e-12) {
            current = v;
            improved = true;
          } else {
            a[i] = ai;
            a[j] = aj;
          }
        }
      }
    }
    const sol = evaluate(a);
    if (sol && (!best || sol.objective > best.objective)) best = sol;
  }
  return best;
}
