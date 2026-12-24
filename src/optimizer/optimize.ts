/**
 * Lineup optimization: request validation, pool filtering, infeasibility
 * pre-checks, branch-and-bound per formation × manager, alternatives, and
 * results recalculated with the Phase 3 chemistry engine and validator.
 */
import { calculateChemistry } from "../chemistry/engine.js";
import { validateFormation } from "../chemistry/formations.js";
import type {
  ChemistryRuleset,
  Formation,
  Manager,
  ProfileRule,
  StartingLineup,
} from "../chemistry/types.js";
import { validateLineup } from "../chemistry/validate.js";
import { adjustedModeScore, scorePlayer } from "../scoring/engine.js";
import { CHEMISTRY_LEVELS, type ChemistryLevel } from "../scoring/chemistryStyles.js";
import {
  policyScore,
  recommendStyles,
  type StyleRecommendation,
} from "../scoring/styleRecommendations.js";
import { SCORING_POSITIONS, type ScoringPosition } from "../scoring/types.js";
import {
  branchAndBound,
  compile,
  EPS,
  type CompiledProblem,
  type SearchSolution,
  setChemistry,
  spendKey,
  spendOf,
} from "./search.js";
import { localSearch } from "./heuristic.js";
import { slotStyleAdjustment, summarizeStyles } from "./styleSummary.js";
import { solveWithHighs, type HighsInstance } from "./highs.js";
import type {
  AlternativeComparison,
  OptimalityStatus,
  OptimizeRequest,
  OptimizerCard,
  RecommendedLineup,
  SearchStats,
  SlotChemistryAdjustment,
  SlotResult,
  OptimizationResult,
  SolverUsed,
} from "./types.js";

export const DEFAULT_CHEMISTRY_WEIGHT = 5;
export const LEXICOGRAPHIC_WEIGHT = 1000; // one chemistry point outweighs any mean-score difference (≤ 100)
const DEFAULT_TIME_MS = 20_000;
const DEFAULT_MAX_NODES = 50_000_000;
const SCORING: ReadonlySet<string> = new Set(SCORING_POSITIONS);

function contributions(card: OptimizerCard, ruleset: ChemistryRuleset) {
  const p = card.chemistry.profile;
  if (p.classification === "custom-boost") {
    const c = p.contributions;
    return {
      club: c.club,
      nation: c.nation,
      league: c.league,
      every: 0,
      full: c.fullChemistryInPosition,
    };
  }
  const rule: ProfileRule =
    p.classification === "unknown" || p.classification === "standard"
      ? ruleset.profiles.standard
      : ruleset.profiles[p.classification];
  const every = rule.league.mode === "every-league";
  return {
    club: rule.club,
    nation: rule.nation,
    league: every ? 0 : rule.league.amount,
    every: every ? rule.league.amount : 0,
    full: rule.fullChemistryInPosition,
  };
}

function objectiveWeight(req: OptimizeRequest): {
  wc: number;
  description: string;
  w: number | null;
} {
  switch (req.objective.mode) {
    case "quality":
      return { wc: 0, w: 0, description: "maximum positional quality (chemistry weight 0)" };
    case "chemistry-first":
      return {
        wc: LEXICOGRAPHIC_WEIGHT,
        w: null,
        description: `chemistry first, then positional quality (objective = mean + ${String(LEXICOGRAPHIC_WEIGHT)} × chemistry)`,
      };
    case "chemistry-adjusted":
      return {
        wc: 0,
        w: 0,
        description:
          req.stylePolicy === "optimize"
            ? "mean chemistry-adjusted positional score with each player's best compatible chemistry style (EXPERIMENTAL: hypothetical styles, assuming every compatible consumable is available; provider boosts at each player's chemistry, not verified in-game; no separate chemistry term)"
            : "mean chemistry-adjusted positional score (EXPERIMENTAL: provider chemistry-style boosts at each player's chemistry, not verified in-game; no separate chemistry term)",
      };
    case "balanced": {
      const w = req.objective.chemistryWeight ?? DEFAULT_CHEMISTRY_WEIGHT;
      return {
        wc: w / 33,
        w,
        description: `mean positional score + ${String(w)} × chemistry / 33`,
      };
    }
  }
}

function loanUsable(card: OptimizerCard, req: OptimizeRequest): boolean {
  if (!card.loan) return true;
  if ((req.loanPolicy ?? "exclude") === "exclude") return false;
  const { matchesRemaining: m, expiresAtEpochSeconds: t } = card.loan;
  if (m !== null) return m > 0;
  if (t !== null) return t > req.nowEpochSeconds;
  return false;
}

/** Maximum bipartite matching size (Kuhn), for feasibility pre-checks. */
function matchingSize(slots: number, candidates: readonly (readonly number[])[]): number {
  const owner = new Map<number, number>();
  const tryAssign = (s: number, seen: Set<number>): boolean => {
    for (const c of candidates[s] ?? []) {
      if (seen.has(c)) continue;
      seen.add(c);
      const o = owner.get(c);
      if (o === undefined || tryAssign(o, seen)) {
        owner.set(c, s);
        return true;
      }
    }
    return false;
  };
  let size = 0;
  for (let s = 0; s < slots; s++) if (tryAssign(s, new Set())) size++;
  return size;
}

export function optimizeLineups(req: OptimizeRequest): OptimizationResult {
  const started = Date.now();
  const problems: string[] = [];
  const warnings: string[] = [];
  const minChem = req.minChemistry ?? 0;
  const count = req.count ?? 5;
  const minDiff = req.minDifferentPlayers ?? 1;
  const locked = req.lockedItems ?? [];
  const excluded = new Set(req.excludedItems ?? []);
  const posLocks = req.positionLocks ?? [];
  const byId = new Map(req.cards.map((c) => [c.itemId, c]));
  const club = {
    observed: req.club?.observed ?? req.cards.length,
    expectedTotal: req.club?.expectedTotal ?? null,
    complete: req.club?.expectedTotal != null && req.club.observed >= req.club.expectedTotal,
  };
  if (!club.complete) {
    warnings.push(
      `The club data is incomplete (${String(club.observed)}${club.expectedTotal === null ? "" : ` of ${String(club.expectedTotal)}`} cards); results are the best among these cards only.`,
    );
  }

  // --- request validation -----------------------------------------------------------
  if (!Number.isInteger(minChem) || minChem < 0 || minChem > 33)
    problems.push("Minimum chemistry must be an integer from 0 to 33.");
  if (!Number.isInteger(count) || count < 1)
    problems.push("Number of lineups must be a positive integer.");
  if (!Number.isInteger(minDiff) || minDiff < 1 || minDiff > 11)
    problems.push("Minimum different players must be 1-11.");
  const w = req.objective.chemistryWeight;
  if (w !== undefined && (!Number.isFinite(w) || w < 0))
    problems.push("Chemistry weight must be a non-negative number.");
  const adjusted = req.objective.mode === "chemistry-adjusted";
  if (adjusted) {
    // Boosted scores already reward chemistry; a chemistry term would count it twice.
    if (w !== undefined && w !== 0)
      problems.push(
        "The chemistry-adjusted objective has no chemistry weight (chemistry acts through the boosts); use --min-chemistry for a chemistry requirement.",
      );
    if (req.scoreSource === "rating")
      problems.push("The chemistry-adjusted objective needs positional scores, not ratings.");
    const tables = new Set(req.cards.flatMap((c) => c.scoring.chemistryStyle?.tableId ?? []));
    if (tables.size === 0)
      problems.push(
        "The chemistry-adjusted objective needs a local chemistry-style table; none is attached to the cards.",
      );
    if (tables.size > 1)
      problems.push("The cards carry different chemistry-style tables; use one table.");
    if (req.chemistryStyles && tables.size === 1 && !tables.has(req.chemistryStyles.id))
      problems.push(
        `The style table ${req.chemistryStyles.id} is not the one the cards carry (${[...tables].join(", ")}).`,
      );
    if (req.stylePolicy === "optimize" && !req.chemistryStyles)
      problems.push("Optimizing chemistry styles needs the chemistry-style table.");
  } else if ((req.stylePolicy ?? "equipped") !== "equipped") {
    problems.push("Optimizing chemistry styles applies only to the chemistry-adjusted objective.");
  }
  // Transfers (Phase 7A).
  const market = req.cards.filter((c) => c.purchase !== undefined);
  if (market.length > 0 && req.budget === undefined)
    problems.push("Market candidates need a budget.");
  for (const c of market) {
    const price = c.purchase?.price ?? NaN;
    if (!Number.isInteger(price) || price <= 0)
      problems.push(
        `Market candidate ${String(c.itemId)} needs a positive whole price in coins (an unknown price is never 0).`,
      );
    const quoted = c.purchase?.quoted;
    if (quoted !== undefined && (!Number.isInteger(quoted) || quoted <= 0 || quoted > price))
      problems.push(
        `Market candidate ${String(c.itemId)} has an invalid quoted price (it must be a positive whole number no larger than the budgeted price).`,
      );
    if (c.itemId >= 0)
      problems.push(
        `Market candidate ${String(c.itemId)} must use a negative solver key, never an item ID.`,
      );
  }
  for (const c of req.cards)
    if (c.purchase === undefined && c.itemId < 0)
      problems.push(`Owned card ${String(c.itemId)} has a negative item ID.`);
  if (req.budget !== undefined) {
    const { coins, maxPurchases } = req.budget;
    if (!Number.isInteger(coins) || coins < 0)
      problems.push("The budget must be a whole, non-negative number of coins.");
    if (!Number.isInteger(maxPurchases) || maxPurchases < 0 || maxPurchases > 11)
      problems.push("Maximum purchases must be an integer from 0 to 11.");
  }
  if (req.spendFloor !== undefined) {
    if (req.budget === undefined) problems.push("A spend floor needs a budget.");
    if (!Number.isFinite(req.spendFloor)) problems.push("The spend floor must be a number.");
    if (count !== 1) problems.push("A spend floor returns one lineup (count 1).");
  }
  if (req.formations.length === 0) problems.push("No formation selected.");
  const solverChoice = req.solver ?? "auto";
  if (solverChoice === "highs" && req.highs === undefined) {
    problems.push('Solver "highs" requested but the HiGHS runtime was not loaded.');
  }
  for (const f of req.formations) {
    const fp = validateFormation(f);
    if (fp.length > 0) problems.push(`Formation ${f.id} is invalid: ${fp.join("; ")}.`);
  }
  for (const id of [...locked, ...posLocks.map((l) => l.itemId)]) {
    if (!byId.has(id)) problems.push(`Locked item ${String(id)} is not in the club.`);
    if (excluded.has(id)) problems.push(`Item ${String(id)} is both locked and excluded.`);
  }
  for (const id of excluded)
    if (!byId.has(id)) warnings.push(`Excluded item ${String(id)} is not in the club.`);
  const lockedAll = [...new Set([...locked, ...posLocks.map((l) => l.itemId)])];
  if (lockedAll.length > 11) problems.push("More than 11 cards are locked.");
  const slotLocks = new Map<string, number>();
  for (const l of posLocks) {
    const prev = slotLocks.get(l.slotId);
    if (prev !== undefined && prev !== l.itemId)
      problems.push(`Slot ${l.slotId} is locked to two different items.`);
    slotLocks.set(l.slotId, l.itemId);
  }
  const lockedAssets = new Map<number, number>();
  for (const id of lockedAll) {
    const c = byId.get(id);
    if (!c) continue;
    const other = lockedAssets.get(c.assetId);
    if (other !== undefined)
      problems.push(
        `Locked items ${String(other)} and ${String(id)} are versions of the same player.`,
      );
    lockedAssets.set(c.assetId, id);
  }

  // --- pool ---------------------------------------------------------------------------
  let excludedLoans = 0;
  let excludedStrict = 0;
  const pool: OptimizerCard[] = [];
  for (const c of req.cards) {
    if (excluded.has(c.itemId)) continue;
    if (!loanUsable(c, req)) {
      excludedLoans++;
      if (lockedAll.includes(c.itemId))
        problems.push(
          `Locked item ${String(c.itemId)} is a loan card not allowed by the loan policy.`,
        );
      continue;
    }
    if (req.strictChemistry === true && c.chemistry.profile.classification === "unknown") {
      excludedStrict++;
      if (lockedAll.includes(c.itemId))
        problems.push(
          `Locked item ${String(c.itemId)} has no declared chemistry classification (strict mode).`,
        );
      continue;
    }
    pool.push(c);
  }
  const poolInfo = {
    total: req.cards.length,
    usable: pool.length,
    excludedLoans,
    excludedUser: [...excluded].filter((id) => byId.has(id)).length,
    excludedStrict,
  };
  if (problems.length > 0) {
    return {
      status: "invalid-request",
      solver: null,
      cancelled: false,
      upperBound: null,
      gap: null,
      lineups: [],
      searches: [],
      runtimeMs: Date.now() - started,
      problems,
      warnings,
      pool: poolInfo,
      club,
    };
  }

  const { wc, description } = objectiveWeight(req);
  const managers = req.managers ?? [null];
  const scoreSource = req.scoreSource ?? "baseline";
  const scoreCache = new Map<string, number | null>();
  const scoreFor = (card: OptimizerCard, position: string): number | null => {
    if (!card.chemistry.eligiblePositions.includes(position)) return null;
    const k = `${String(card.itemId)}|${position}`;
    if (scoreCache.has(k)) return scoreCache.get(k) ?? null;
    let v: number | null = null;
    if (scoreSource === "rating") v = card.rating;
    else if (SCORING.has(position)) {
      const s = scorePlayer(card.scoring, position as ScoringPosition, req.scoringProfile);
      v = scoreSource === "baseline" ? s.baselineScore : s.enrichedScore;
    }
    scoreCache.set(k, v);
    return v;
  };
  const scoringMode = scoreSource === "rating" ? "baseline" : scoreSource;
  const levelCache = new Map<string, readonly number[] | null>();
  const policy = req.stylePolicy ?? "equipped";
  const recCache = new Map<string, StyleRecommendation | null>();
  /** Style recommendation for a card, position and chemistry (null without a table or score). */
  const recommendationFor = (
    card: OptimizerCard,
    position: string,
    level: ChemistryLevel,
  ): StyleRecommendation | null => {
    const table = req.chemistryStyles;
    if (!table || scoreFor(card, position) === null || !SCORING.has(position)) return null;
    const k = `${String(card.itemId)}|${position}|${String(level)}`;
    const hit = recCache.get(k);
    if (hit !== undefined) return hit;
    const v = recommendStyles(
      card.scoring,
      position as ScoringPosition,
      req.scoringProfile,
      scoringMode,
      level,
      table,
    );
    recCache.set(k, v);
    return v;
  };
  /**
   * Scores at chemistry 0-3 (chemistry-adjusted objective); [0] equals scoreFor.
   * "equipped": the card's own style (Phase 4C, unchanged). "optimize": the
   * best compatible style at each level, which is exact because a style
   * changes only its own card's score and never its chemistry.
   */
  const levelsFor = (card: OptimizerCard, position: string): readonly number[] | null => {
    if (scoreFor(card, position) === null || !SCORING.has(position)) return null;
    const k = `${String(card.itemId)}|${position}`;
    const hit = levelCache.get(k);
    if (hit !== undefined) return hit;
    const v = CHEMISTRY_LEVELS.map((level) => {
      const equipped = () =>
        adjustedModeScore(
          scorePlayer(card.scoring, position as ScoringPosition, req.scoringProfile, {
            chemistryLevel: level,
          }),
          scoringMode,
        ) ?? NaN;
      if (policy === "equipped") return equipped();
      return policyScore(recommendationFor(card, position, level), "optimize") ?? equipped();
    });
    levelCache.set(k, v);
    return v;
  };

  const searches: SearchStats[] = [];
  const found: {
    formation: Formation;
    manager: Manager | null;
    problem: CompiledProblem;
    sol: SearchSolution;
    complete: boolean;
  }[] = [];
  // Keep a small reserve of the end-to-end budget for verification and explanations.
  const requestedBudget = req.limits?.timeMs ?? DEFAULT_TIME_MS;
  const totalBudget = requestedBudget - Math.min(150, requestedBudget * 0.05);
  const maxNodes = req.limits?.maxNodes ?? DEFAULT_MAX_NODES;
  const combos = req.formations.flatMap((formation) =>
    managers.map((manager) => ({ formation, manager })),
  );
  const indexOfItem = new Map(pool.map((c, i) => [c.itemId, i]));
  /** Per search: the best lineup (or infeasibility) was proven. */
  const firstProvenAll: boolean[] = [];

  combos.forEach(({ formation, manager }, comboIndex) => {
    const t0 = Date.now();
    const problem = compile({
      formation,
      cards: pool.map((c) => ({
        itemId: c.itemId,
        assetId: c.assetId,
        clubId: c.chemistry.clubId,
        leagueId: c.chemistry.leagueId,
        nationId: c.chemistry.nationId,
        contributions: contributions(c, req.ruleset),
        ...(c.purchase ? { cost: c.purchase.price } : {}),
        scoreFor: (pos) => scoreFor(c, pos),
        ...(adjusted ? { levelsFor: (pos: string) => levelsFor(c, pos) } : {}),
      })),
      adjusted,
      ruleset: req.ruleset,
      affiliations: req.affiliations ?? [],
      manager,
    });
    const compileMs = Date.now() - t0;
    const stat = (
      partial: Omit<
        SearchStats,
        "formationId" | "manager" | "candidates" | "runtimeMs" | "compileMs"
      >,
    ): SearchStats => ({
      formationId: formation.id,
      manager,
      candidates: new Set(problem.candidates.flat()).size,
      runtimeMs: Date.now() - t0,
      compileMs,
      ...partial,
    });

    // Pre-checks.
    const reasons: string[] = [];
    const positionLocks = new Map<number, number>();
    for (const l of posLocks) {
      const si = formation.slots.findIndex((s) => s.id === l.slotId);
      const ci = indexOfItem.get(l.itemId);
      if (si < 0) reasons.push(`slot ${l.slotId} does not exist in ${formation.id}`);
      else if (ci === undefined || Number.isNaN(problem.score[ci]?.[si] ?? NaN)) {
        reasons.push(
          `item ${String(l.itemId)} is not eligible for ${l.slotId} (${formation.slots[si]?.position ?? "?"})`,
        );
      } else positionLocks.set(si, ci);
    }
    const lockedCards = locked.flatMap((id) => {
      const ci = indexOfItem.get(id);
      return ci === undefined ? [] : [ci];
    });
    for (const ci of lockedCards) {
      if (!problem.slots.some((_, si) => !Number.isNaN(problem.score[ci]?.[si] ?? NaN))) {
        reasons.push(
          `locked item ${String(problem.cards[ci]?.itemId)} is not eligible for any ${formation.id} slot`,
        );
      }
    }
    const effective = problem.candidates.map((list, si) => {
      const lockedCi = positionLocks.get(si);
      return lockedCi === undefined
        ? list.filter((ci) => ![...positionLocks.values()].includes(ci))
        : [lockedCi];
    });
    problem.slots.forEach((s, si) => {
      if ((effective[si]?.length ?? 0) === 0)
        reasons.push(`no eligible card for ${s.id} (${s.position})`);
    });
    if (
      reasons.length === 0 &&
      matchingSize(problem.slots.length, effective) < problem.slots.length
    ) {
      reasons.push("not enough distinct eligible cards to fill every slot at once");
    }
    if (reasons.length > 0) {
      problems.push(`${formation.id}: infeasible — ${reasons.join("; ")}.`);
      firstProvenAll.push(true);
      searches.push(
        stat({
          solver: "branch-and-bound",
          buildMs: 0,
          firstFeasibleMs: null,
          fallbackReason: null,
          nodes: 0,
          termination: "precheck",
          status: "infeasible",
          bestObjective: null,
          upperBound: null,
        }),
      );
      return;
    }

    const deadline = t0 + (totalBudget - (Date.now() - started)) / (combos.length - comboIndex);
    const common = {
      wc,
      minChemistry: minChem,
      lockedCards,
      positionLocks,
      minDifferent: minDiff,
      ...(req.budget ? { budget: req.budget } : {}),
      ...(req.spendFloor !== undefined ? { spendFloor: req.spendFloor } : {}),
    };
    const heuristicStart = (forbidden: Set<number>[]) => {
      const sol = localSearch(problem, {
        ...common,
        forbidden,
        deadline: Math.min(deadline, Date.now() + Math.max(100, (deadline - Date.now()) * 0.1)),
      });
      // The spend pass starts only from a lineup that reaches the floor.
      return sol && req.spendFloor !== undefined && sol.objective < req.spendFloor ? null : sol;
    };
    interface Acc {
      used: SolverUsed;
      nodes: number;
      complete: boolean;
      upper: number | null;
      bestObjective: number | null;
      firstFeasibleMs: number | null;
      buildMs: number;
      cancelled: boolean;
      firstProven: boolean;
      failed: string | null;
    }
    const fresh = (used: SolverUsed): Acc => ({
      used,
      nodes: 0,
      complete: true,
      upper: null,
      bestObjective: null,
      firstFeasibleMs: null,
      buildMs: 0,
      cancelled: false,
      firstProven: false,
      failed: null,
    });
    const verified = (sol: SearchSolution, forbidden: readonly Set<number>[]): boolean => {
      const ids = new Set(sol.assignment);
      if (ids.size !== problem.slots.length) return false;
      if (new Set(sol.assignment.map((ci) => problem.cards[ci]?.assetId)).size !== ids.size)
        return false;
      if (sol.assignment.some((ci, si) => Number.isNaN(problem.score[ci]?.[si] ?? NaN)))
        return false;
      for (const [si, ci] of positionLocks) if (sol.assignment[si] !== ci) return false;
      for (const ci of lockedCards) if (!ids.has(ci)) return false;
      if (forbidden.some((f) => sol.assignment.filter((ci) => !f.has(ci)).length < minDiff))
        return false;
      if (req.budget) {
        const spend = spendOf(problem, sol.assignment);
        if (spend.coins > req.budget.coins || spend.purchases > req.budget.maxPurchases)
          return false;
      }
      if (req.spendFloor !== undefined && sol.objective < req.spendFloor) return false;
      return setChemistry(problem, sol.assignment).total >= minChem;
    };

    const runHighs = (highs: HighsInstance): { acc: Acc; entries: (typeof found)[number][] } => {
      const acc = fresh("highs");
      const forbidden: Set<number>[] = [];
      const entries: (typeof found)[number][] = [];
      for (let k = 0; k < count; k++) {
        const initial = heuristicStart(forbidden);
        if (k === 0 && initial) acc.firstFeasibleMs = Date.now() - t0;
        const out = solveWithHighs(highs, problem, {
          ...common,
          forbidden,
          deadline,
          initial,
          ...(req.signal ? { signal: req.signal } : {}),
          ...(req.shouldStop ? { shouldStop: req.shouldStop } : {}),
          onProgress: (n, inc, spend) =>
            req.onProgress?.({
              formationId: formation.id,
              nodes: acc.nodes + n,
              elapsedMs: Date.now() - started,
              incumbent: req.spendFloor === undefined ? inc : null,
              ...(req.spendFloor === undefined ? {} : { spend }),
            }),
        });
        acc.buildMs += out.buildMs;
        acc.nodes += out.nodes;
        if (out.termination === "solver-error") {
          acc.failed = `HiGHS failed (${out.message ?? "unknown error"})`;
          return { acc, entries };
        }
        if (k === 0) {
          acc.upper = out.upperBound;
          if (acc.firstFeasibleMs === null && out.firstFeasibleMs !== null) {
            acc.firstFeasibleMs = Date.now() - t0 - out.solveMs + out.firstFeasibleMs;
          }
        }
        if (out.termination === "cancelled") acc.cancelled = true;
        if (out.infeasible) {
          if (k === 0) acc.firstProven = true;
          break;
        }
        const best = out.best;
        const proven =
          out.proven &&
          best !== null &&
          (out.upperBound === null || out.upperBound - best.objective <= 1e-6);
        if (!proven) acc.complete = false;
        if (k === 0) acc.firstProven = proven;
        if (!best) break;
        if (!verified(best, forbidden)) {
          acc.failed = "a HiGHS solution failed independent verification";
          return { acc, entries };
        }
        acc.bestObjective ??= best.objective;
        entries.push({ formation, manager, problem, sol: best, complete: proven });
        forbidden.push(new Set(best.assignment));
        if (!proven) break;
      }
      return { acc, entries };
    };

    const runBranchAndBound = (): { acc: Acc; entries: (typeof found)[number][] } => {
      const acc = fresh("branch-and-bound");
      const forbidden: Set<number>[] = [];
      const entries: (typeof found)[number][] = [];
      // One pass for the k best distinct lineups when alternatives need only differ
      // by one player; otherwise one exact search per alternative with diversity
      // constraints against the earlier ones.
      const rounds = minDiff === 1 ? 1 : count;
      for (let k = 0; k < rounds; k++) {
        const initial = heuristicStart(forbidden);
        if (k === 0 && initial) acc.firstFeasibleMs = Date.now() - t0;
        const out = branchAndBound(problem, {
          ...common,
          initial,
          keep: minDiff === 1 ? count : 1,
          forbidden,
          deadline,
          maxNodes: Math.max(0, maxNodes - acc.nodes),
          ...(req.signal ? { signal: req.signal } : {}),
          ...(req.shouldStop ? { shouldStop: req.shouldStop } : {}),
          onProgress: (n, inc, spend) =>
            req.onProgress?.({
              formationId: formation.id,
              nodes: acc.nodes + n,
              elapsedMs: Date.now() - started,
              incumbent: req.spendFloor === undefined ? inc : null,
              ...(req.spendFloor === undefined ? {} : { spend }),
            }),
        });
        acc.nodes += out.nodes;
        if (k === 0) {
          acc.upper = out.upperBound;
          if (acc.firstFeasibleMs === null && out.best) acc.firstFeasibleMs = Date.now() - t0;
          acc.firstProven = out.termination === "completed";
        }
        if (out.termination === "cancelled") acc.cancelled = true;
        if (out.termination !== "completed") acc.complete = false;
        if (out.solutions.length === 0) break;
        acc.bestObjective ??= out.solutions[0]?.objective ?? null;
        for (const sol of out.solutions) {
          entries.push({
            formation,
            manager,
            problem,
            sol,
            complete: out.termination === "completed",
          });
          forbidden.push(new Set(sol.assignment));
        }
        if (out.termination !== "completed") break;
      }
      return { acc, entries };
    };

    // auto: HiGHS when loaded, except for the pure positional objective, where
    // branch-and-bound proves optimality as fast or faster (Phase 5B benchmarks).
    const pureQuality = wc === 0 && minChem === 0 && !adjusted;
    const wantHighs =
      solverChoice === "highs" ||
      (solverChoice === "auto" && req.highs !== undefined && !pureQuality);
    let run = wantHighs && req.highs ? runHighs(req.highs) : runBranchAndBound();
    let fallbackReason: string | null = null;
    if (run.acc.failed !== null) {
      fallbackReason = run.acc.failed;
      warnings.push(`${formation.id}: ${fallbackReason}; used branch-and-bound instead.`);
      run = runBranchAndBound();
    }
    found.push(...run.entries);
    const { acc } = run;
    const { bestObjective, complete, nodes } = acc;

    const status: OptimalityStatus =
      bestObjective === null
        ? complete
          ? "infeasible"
          : "no-solution-before-limit"
        : complete
          ? "optimal"
          : "feasible";
    if (bestObjective === null && complete) {
      problems.push(
        `${formation.id}: no lineup satisfies the constraints (minimum chemistry ${String(minChem)}).`,
      );
    }
    firstProvenAll.push(acc.firstProven);
    searches.push(
      stat({
        solver: acc.used,
        buildMs: acc.buildMs,
        firstFeasibleMs: acc.firstFeasibleMs,
        fallbackReason,
        nodes,
        termination: acc.cancelled
          ? "cancelled"
          : complete
            ? "completed"
            : acc.used === "branch-and-bound" && nodes >= maxNodes
              ? "node-limit"
              : "time-limit",
        status,
        bestObjective,
        upperBound: acc.upper,
      }),
    );
  });

  // --- merge, diversify, recalc ---------------------------------------------------
  const key = (f: (typeof found)[number]) =>
    f.sol.assignment.map((ci) => f.problem.cards[ci]?.itemId ?? 0).sort((a, b) => a - b);
  // Objective first. Exact numerical ties (≤ EPS) keep solve order, which is
  // deterministic and lists proven alternatives before any found at a limit;
  // within one search that order already breaks ties by item IDs.
  const order = new Map(found.map((f, i) => [f, i]));
  // Spend pass: the cheapest lineup over the floor first (any formation or manager).
  const spendRank = (f: (typeof found)[number]) =>
    req.spendFloor === undefined ? 0 : spendKey(spendOf(f.problem, f.sol.assignment));
  const sorted = [...found].sort((a, b) =>
    spendRank(a) !== spendRank(b)
      ? spendRank(a) - spendRank(b)
      : Math.abs(a.sol.objective - b.sol.objective) > EPS
        ? b.sol.objective - a.sol.objective
        : (order.get(a) ?? 0) - (order.get(b) ?? 0),
  );
  const accepted: typeof found = [];
  for (const f of sorted) {
    const ids = new Set(key(f));
    const sameFormationDupe = accepted.some(
      (a) =>
        a.formation.id === f.formation.id &&
        [...ids].filter((id) => !key(a).includes(id)).length < minDiff,
    );
    if (sameFormationDupe) continue;
    accepted.push(f);
    if (accepted.length >= count) break;
  }
  const allComplete = searches.every(
    (s) => s.termination === "completed" || s.termination === "precheck",
  );
  const everyFirstProven = firstProvenAll.every(Boolean);
  const lineups = accepted.map((f, i) =>
    buildLineup(
      f,
      i + 1,
      accepted[0],
      req,
      wc,
      description,
      scoreFor,
      pool,
      f.complete && everyFirstProven,
      adjusted ? levelsFor : null,
      adjusted ? recommendationFor : null,
    ),
  );
  if (found.length < count && allComplete && found.length > 0) {
    warnings.push(
      `Only ${String(found.length)} distinct lineup(s) satisfy the constraints; none were invented to reach ${String(count)}.`,
    );
  }
  const status: OptimalityStatus =
    lineups.length > 0
      ? allComplete
        ? "optimal"
        : "feasible"
      : allComplete
        ? "infeasible"
        : "no-solution-before-limit";
  const solversUsed = new Set(
    searches.filter((x) => x.termination !== "precheck").map((x) => x.solver),
  );
  const bounds = searches.filter((x) => x.termination !== "precheck").map((x) => x.upperBound);
  const known = bounds.filter((b): b is number => b !== null);
  const upperBound = known.length > 0 && known.length === bounds.length ? Math.max(...known) : null;
  const bestObj = lineups[0]?.objective ?? null;
  return {
    status,
    solver:
      solversUsed.size === 0
        ? null
        : solversUsed.size === 1
          ? ([...solversUsed][0] ?? null)
          : "mixed",
    cancelled: searches.some((x) => x.termination === "cancelled"),
    upperBound,
    gap: upperBound !== null && bestObj !== null ? Math.max(0, upperBound - bestObj) : null,
    lineups,
    searches,
    runtimeMs: Date.now() - started,
    problems,
    warnings,
    pool: poolInfo,
    club,
  };
}

function toLineup(formation: Formation, cards: readonly OptimizerCard[]): StartingLineup {
  return {
    formation,
    assignments: formation.slots.map((s, i) => ({
      slotId: s.id,
      card: at(cards, i).chemistry,
    })),
    substitutes: [],
    reserves: [],
  };
}

function buildLineup(
  f: {
    formation: Formation;
    manager: Manager | null;
    problem: CompiledProblem;
    sol: SearchSolution;
  },
  rank: number,
  best: typeof f | undefined,
  req: OptimizeRequest,
  wc: number,
  description: string,
  scoreFor: (c: OptimizerCard, pos: string) => number | null,
  pool: readonly OptimizerCard[],
  complete: boolean,
  levelsFor: ((c: OptimizerCard, pos: string) => readonly number[] | null) | null,
  recommendationFor:
    ((c: OptimizerCard, pos: string, level: ChemistryLevel) => StyleRecommendation | null) | null,
): RecommendedLineup {
  const { formation, manager, sol } = f;
  const source = req.scoreSource ?? "baseline";
  const scoringMode = source === "rating" ? "baseline" : source;
  const cards = sol.assignment.map((ci) => at(pool, ci));
  const lineup = toLineup(formation, cards);
  const options = { ruleset: req.ruleset, manager, affiliations: req.affiliations ?? [] };
  const chem = calculateChemistry(lineup, options);
  if (chem.total !== sol.chemistry) {
    throw new Error(
      `Internal error: solver chemistry ${String(sol.chemistry)} ≠ engine ${String(chem.total)} for ${formation.id}.`,
    );
  }
  const nSlots = formation.slots.length;
  /** A card's score in a position at a chemistry level (the plain score without levels). */
  const scoreAtLevel = (c: OptimizerCard, pos: string, level: number): number | null =>
    levelsFor ? (levelsFor(c, pos)?.[level] ?? null) : scoreFor(c, pos);
  // Each starter at the chemistry the Phase 3 ENGINE gives it (independent of the solver).
  const scores = cards.map(
    (c, i) =>
      scoreAtLevel(c, formation.slots[i]?.position ?? "", chem.players[i]?.points ?? 0) ?? 0,
  );
  const mean = scores.reduce((a, b) => a + b, 0) / nSlots;
  const objectiveOf = (m: number, ch: number) => m + wc * ch;
  const objective = objectiveOf(mean, chem.total);
  if (Math.abs(objective - sol.objective) > 1e-6) {
    throw new Error(
      `Internal error: solver objective ${String(sol.objective)} ≠ recalculated ${String(objective)} for ${formation.id}.`,
    );
  }
  /** Mean score of a lineup with every starter at its engine chemistry. */
  const meanOf = (xs: readonly OptimizerCard[], c: ReturnType<typeof calculateChemistry>) =>
    xs.reduce(
      (n, x, j) =>
        n + (scoreAtLevel(x, formation.slots[j]?.position ?? "", c.players[j]?.points ?? 0) ?? 0),
      0,
    ) / nSlots;
  const validation = validateLineup(lineup, {
    loanPolicy: (req.loanPolicy ?? "exclude") === "exclude" ? "disallow" : "allow-active",
    nowEpochSeconds: req.nowEpochSeconds,
  });
  const minChem = req.minChemistry ?? 0;
  const lockedIds = new Set([
    ...(req.lockedItems ?? []),
    ...(req.positionLocks ?? []).map((l) => l.itemId),
  ]);
  const inLineup = new Set(cards.map((c) => c.itemId));
  const assetsInLineup = new Set(cards.map((c) => c.assetId));

  const slots: SlotResult[] = formation.slots.map((slot, i) => {
    const card = at(cards, i);
    const s = scores[i] ?? 0;
    const pc = chem.players[i];
    const level = pc?.points ?? 0;
    // Ranked against every eligible card at the same chemistry level.
    const eligibleScores = pool.flatMap((c) => {
      const v = scoreAtLevel(c, slot.position, level);
      return v === null ? [] : [v];
    });
    const positionalRank = 1 + eligibleScores.filter((v) => v > s + EPS).length;
    // Strongest positional alternative not already in the XI, with squad effects recalculated.
    let alternative: AlternativeComparison | null = null;
    // Owned alternatives only: a market candidate is a purchase, not a swap.
    const alt = pool
      .filter(
        (c) =>
          c.purchase === undefined &&
          !inLineup.has(c.itemId) &&
          !(assetsInLineup.has(c.assetId) && c.assetId !== card.assetId),
      )
      .map((c) => ({ c, v: scoreFor(c, slot.position) }))
      .filter((x): x is { c: OptimizerCard; v: number } => x.v !== null)
      .sort((a, b) => b.v - a.v || a.c.itemId - b.c.itemId)[0];
    if (alt) {
      const swapped = cards.map((c, j) => (j === i ? alt.c : c));
      const swappedChem = calculateChemistry(toLineup(formation, swapped), options);
      const sChem = swappedChem.total;
      // With levels, every starter's score follows its new chemistry.
      const sMean = levelsFor ? meanOf(swapped, swappedChem) : mean + (alt.v - s) / nSlots;
      const violates: string[] = [];
      if (sChem < minChem)
        violates.push(`chemistry ${String(sChem)} below the minimum ${String(minChem)}`);
      if (lockedIds.has(card.itemId)) violates.push("the current card is locked");
      const dObj = objectiveOf(sMean, sChem) - objective;
      alternative = {
        itemId: alt.c.itemId,
        positionalScore: alt.v,
        deltaMeanScore: sMean - mean,
        deltaChemistry: sChem - chem.total,
        deltaObjective: dObj,
        violates,
        summary:
          `Best positional alternative ${String(alt.c.itemId)} (${alt.v.toFixed(1)} vs ${s.toFixed(1)}): ` +
          `swapping changes mean score ${signed(sMean - mean)}, chemistry ${signed(sChem - chem.total, 0)}, ` +
          `objective ${signed(dObj)}${violates.length > 0 ? ` and would violate: ${violates.join(", ")}` : ""}.`,
      };
    }
    const links = pc
      ? `club ×${String(pc.club.count)}, league ×${String(pc.league.count)}, nation ×${String(pc.nation.count)}`
      : "";
    let chemistryAdjustment: SlotChemistryAdjustment | null = null;
    if (levelsFor && SCORING.has(slot.position)) {
      const lv = Math.min(3, Math.max(0, level)) as ChemistryLevel;
      chemistryAdjustment = slotStyleAdjustment({
        card: card.scoring,
        position: slot.position as ScoringPosition,
        profile: req.scoringProfile,
        mode: scoringMode,
        level: lv,
        policy: req.stylePolicy ?? "equipped",
        score: s,
        unadjusted: scoreFor(card, slot.position) ?? 0,
        recommendation: recommendationFor?.(card, slot.position, lv) ?? null,
        ...(req.chemistryStyles ? { table: req.chemistryStyles } : {}),
      });
    }
    const why =
      (chemistryAdjustment
        ? `Chemistry-adjusted score ${s.toFixed(1)} (${chemistryAdjustment.unadjusted.toFixed(1)} unadjusted, ${signed(chemistryAdjustment.delta)} from ${chemistryAdjustment.applied ? (chemistryAdjustment.styleName ?? "its style") : "no boost"} at chemistry ${String(level)}; ` +
          `#${String(positionalRank)} of ${String(eligibleScores.length)} eligible for ${slot.position} at that chemistry); `
        : `Positional score ${s.toFixed(1)} (#${String(positionalRank)} of ${String(eligibleScores.length)} eligible for ${slot.position}); `) +
      `chemistry ${String(pc?.points ?? 0)}/3${pc?.special ? ` (${pc.special})` : ` (${links})`}.` +
      (alternative && alternative.deltaObjective < 0 && alternative.positionalScore > s
        ? " Chosen over a higher-scoring card because the swap would lower the overall objective."
        : "");
    return {
      slotId: slot.id,
      position: slot.position,
      itemId: card.itemId,
      rating: card.rating,
      positionalScore: s,
      positionalRank,
      chemistry: pc?.points ?? 0,
      classification: card.chemistry.profile.classification,
      loan: card.loan !== null,
      coverageRatio: SCORING.has(slot.position)
        ? scorePlayer(card.scoring, slot.position as ScoringPosition, req.scoringProfile).coverage
            .ratio
        : 0,
      why,
      alternative,
      chemistryAdjustment,
    };
  });

  const bestIds = best ? best.sol.assignment.map((ci) => pool[ci]?.itemId) : [];
  const notes: string[] = [];
  if (rank > 1 && best && best.sol.objective - sol.objective < 1) {
    notes.push(
      `Within ${(best.sol.objective - sol.objective).toFixed(2)} objective points of #1: practically uncertain given subjective weights.`,
    );
  }
  if (formation.verification !== "verified")
    notes.push(`Formation layout is ${formation.verification}, not verified in-game.`);
  return {
    rank,
    formation: {
      id: formation.id,
      verification: formation.verification,
      notes: formation.notes ?? null,
    },
    manager,
    slots,
    meanPositionalScore: mean,
    chemistry: chem.total,
    objective,
    objectiveDescription: description,
    profileId: req.scoringProfile.id,
    profileVersion: req.scoringProfile.version,
    scoreSource: req.scoreSource ?? "baseline",
    chemistryStyleTableId: levelsFor
      ? (cards.find((c) => c.scoring.chemistryStyle)?.scoring.chemistryStyle?.tableId ?? null)
      : null,
    ...(levelsFor
      ? {
          stylePolicy: req.stylePolicy ?? "equipped",
          styleSummary: req.chemistryStyles
            ? summarizeStyles(req.stylePolicy ?? "equipped", slots)
            : null,
        }
      : {}),
    ...(req.budget
      ? {
          spend: {
            coins: cards.reduce((n, c) => n + (c.purchase?.price ?? 0), 0),
            purchases: cards.filter((c) => c.purchase !== undefined).length,
          },
        }
      : {}),
    optimality: complete ? "optimal" : "feasible",
    chemistryProvisional: chem.provisional,
    chemistryAssumptions: chem.assumptions,
    validation,
    differentPlayersFromBest: cards.filter((c) => !bestIds.includes(c.itemId)).length,
    notes,
  };
}

function signed(n: number, digits = 2): string {
  return `${n >= 0 ? "+" : ""}${n.toFixed(digits)}`;
}

function at<T>(xs: readonly T[], i: number): T {
  const v = xs[i];
  if (v === undefined) throw new Error(`Internal error: index ${String(i)} out of range.`);
  return v;
}
