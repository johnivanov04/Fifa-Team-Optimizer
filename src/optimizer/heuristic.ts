/**
 * Fast local search that supplies a starting incumbent to the exact search.
 * Its result is only a lower bound: it is never reported as optimal on its own.
 *
 * Seeds: one lineup per sizeable league / nation / club (assignment with a
 * bonus for that group) plus the pure positional optimum. Each seed is
 * improved by single-card replacements and two-slot swaps until no move
 * improves the objective.
 */
import {
  maxAssignmentWithRows,
  setChemistry,
  type CompiledProblem,
  type SearchSolution,
} from "./search.js";

export interface HeuristicConstraints {
  readonly wc: number;
  readonly minChemistry: number;
  readonly lockedCards: readonly number[];
  readonly positionLocks: ReadonlyMap<number, number>;
  readonly forbidden: readonly ReadonlySet<number>[];
  readonly minDifferent: number;
  readonly deadline: number;
}

export function localSearch(p: CompiledProblem, c: HeuristicConstraints): SearchSolution | null {
  const n = p.slots.length;
  const evaluate = (a: readonly number[]): SearchSolution | null => {
    if (a.some((ci) => ci < 0)) return null;
    if (new Set(a).size !== n) return null;
    if (new Set(a.map((ci) => p.cards[ci]?.assetId)).size !== n) return null;
    for (const [si, ci] of c.positionLocks) if (a[si] !== ci) return null;
    for (const ci of c.lockedCards) if (!a.includes(ci)) return null;
    if (c.forbidden.some((f) => a.filter((ci) => !f.has(ci)).length < c.minDifferent)) return null;
    const chem = setChemistry(p, a).total;
    if (chem < c.minChemistry) return null;
    const scoreSum = a.reduce((sum, ci, si) => sum + (p.score[ci]?.[si] ?? NaN), 0);
    if (Number.isNaN(scoreSum)) return null;
    return { assignment: [...a], objective: scoreSum / n + c.wc * chem, scoreSum, chemistry: chem };
  };
  // Soft objective used while climbing: infeasible chemistry is penalized, not rejected.
  const soft = (a: readonly number[]): number => {
    if (new Set(a).size !== n || new Set(a.map((ci) => p.cards[ci]?.assetId)).size !== n)
      return -Infinity;
    const chem = setChemistry(p, a).total;
    const scoreSum = a.reduce((sum, ci, si) => sum + (p.score[ci]?.[si] ?? NaN), 0);
    if (Number.isNaN(scoreSum)) return -Infinity;
    const shortfall = Math.max(0, c.minChemistry - chem);
    return scoreSum / n + c.wc * chem - 100 * shortfall;
  };

  // Seeds.
  const groups: { key: "club" | "league" | "nation"; id: number }[] = [];
  for (const key of ["league", "nation", "club"] as const) {
    const counts = new Map<number, number>();
    for (const card of p.cards)
      if (card[key] >= 0) counts.set(card[key], (counts.get(card[key]) ?? 0) + 1);
    for (const [id, cnt] of counts) if (cnt >= 3) groups.push({ key, id });
  }
  const seeds: number[][] = [];
  const seedFor = (bonus: (ci: number) => number) => {
    const rows = p.slots.map((_, si) => {
      const locked = c.positionLocks.get(si);
      return locked === undefined ? (p.candidates[si] ?? []) : [locked];
    });
    const a = maxAssignmentWithRows(rows, (si, ci) => (p.score[ci]?.[si] ?? NaN) + bonus(ci));
    if (a) seeds.push(a);
  };
  seedFor(() => 0);
  for (const g of groups) {
    if (Date.now() > c.deadline) break;
    seedFor((ci) => (p.cards[ci]?.[g.key] === g.id ? 50 : 0));
  }

  let best: SearchSolution | null = null;
  for (const seed of seeds) {
    if (Date.now() > c.deadline) break;
    const a = [...seed];
    let current = soft(a);
    let improved = true;
    while (improved && Date.now() <= c.deadline) {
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
