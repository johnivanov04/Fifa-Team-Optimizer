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
import { scorePlayer } from "../scoring/engine.js";
import { SCORING_POSITIONS, type ScoringPosition } from "../scoring/types.js";
import {
  branchAndBound,
  compile,
  EPS,
  type CompiledProblem,
  type SearchSolution,
} from "./search.js";
import { localSearch } from "./heuristic.js";
import type {
  AlternativeComparison,
  OptimalityStatus,
  OptimizeRequest,
  OptimizerCard,
  RecommendedLineup,
  SearchStats,
  SlotResult,
  OptimizationResult,
} from "./types.js";

export const DEFAULT_CHEMISTRY_WEIGHT = 5;
const LEXICOGRAPHIC_WEIGHT = 1000; // one chemistry point outweighs any mean-score difference (≤ 100)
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
  if (req.formations.length === 0) problems.push("No formation selected.");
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
    else if (SCORING.has(position))
      v = scorePlayer(card.scoring, position as ScoringPosition, req.scoringProfile).baselineScore;
    scoreCache.set(k, v);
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
  const totalBudget = req.limits?.timeMs ?? DEFAULT_TIME_MS;
  const maxNodes = req.limits?.maxNodes ?? DEFAULT_MAX_NODES;
  const combos = req.formations.flatMap((formation) =>
    managers.map((manager) => ({ formation, manager })),
  );
  const indexOfItem = new Map(pool.map((c, i) => [c.itemId, i]));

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
        scoreFor: (pos) => scoreFor(c, pos),
      })),
      ruleset: req.ruleset,
      affiliations: req.affiliations ?? [],
      manager,
    });
    const stat = (
      partial: Omit<SearchStats, "formationId" | "manager" | "candidates" | "runtimeMs">,
    ): SearchStats => ({
      formationId: formation.id,
      manager,
      candidates: new Set(problem.candidates.flat()).size,
      runtimeMs: Date.now() - t0,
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
      searches.push(
        stat({
          nodes: 0,
          termination: "precheck",
          status: "infeasible",
          bestObjective: null,
          upperBound: null,
        }),
      );
      return;
    }

    const forbidden: Set<number>[] = [];
    let nodes = 0;
    let complete = true;
    let upper: number | null = null;
    const deadline = t0 + (totalBudget - (Date.now() - started)) / (combos.length - comboIndex);
    let bestObjective: number | null = null;
    // One pass for the k best distinct lineups when alternatives need only differ
    // by one player; otherwise one exact search per alternative with diversity
    // constraints against the earlier ones.
    const rounds = minDiff === 1 ? 1 : count;
    for (let k = 0; k < rounds; k++) {
      const heuristicDeadline = Math.min(
        deadline,
        Date.now() + Math.max(50, (deadline - Date.now()) * 0.05),
      );
      const initial = localSearch(problem, {
        wc,
        minChemistry: minChem,
        lockedCards,
        positionLocks,
        forbidden,
        minDifferent: minDiff,
        deadline: heuristicDeadline,
      });
      const out = branchAndBound(problem, {
        initial,
        keep: minDiff === 1 ? count : 1,
        wc,
        minChemistry: minChem,
        lockedCards,
        positionLocks,
        forbidden,
        minDifferent: minDiff,
        deadline,
        maxNodes: Math.max(0, maxNodes - nodes),
        onProgress: (n, inc) =>
          req.onProgress?.({
            formationId: formation.id,
            nodes: nodes + n,
            elapsedMs: Date.now() - started,
            incumbent: inc,
          }),
      });
      nodes += out.nodes;
      if (k === 0) upper = out.upperBound;
      if (out.termination !== "completed") complete = false;
      if (out.solutions.length === 0) break;
      bestObjective ??= out.solutions[0]?.objective ?? null;
      for (const sol of out.solutions) {
        found.push({ formation, manager, problem, sol, complete: out.termination === "completed" });
        forbidden.push(new Set(sol.assignment));
      }
      if (out.termination !== "completed") break;
    }
    const status: OptimalityStatus =
      bestObjective === null
        ? complete
          ? "infeasible"
          : "no-solution-before-limit"
        : complete
          ? "optimal"
          : "feasible";
    if (bestObjective === null && complete)
      problems.push(
        `${formation.id}: no lineup satisfies the constraints (minimum chemistry ${String(minChem)}).`,
      );
    searches.push(
      stat({
        nodes,
        termination: complete ? "completed" : nodes >= maxNodes ? "node-limit" : "time-limit",
        status,
        bestObjective,
        upperBound: upper,
      }),
    );
  });

  // --- merge, diversify, recalc ---------------------------------------------------
  const key = (f: (typeof found)[number]) =>
    f.sol.assignment.map((ci) => f.problem.cards[ci]?.itemId ?? 0).sort((a, b) => a - b);
  const sorted = [...found].sort(
    (a, b) =>
      b.sol.objective - a.sol.objective ||
      key(a).join(",").localeCompare(key(b).join(",")) ||
      a.formation.id.localeCompare(b.formation.id),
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
  const lineups = accepted.map((f, i) =>
    buildLineup(f, i + 1, accepted[0], req, wc, description, scoreFor, pool, allComplete),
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
  return {
    status,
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
): RecommendedLineup {
  const { formation, manager, sol } = f;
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
  const scores = cards.map((c, i) => scoreFor(c, formation.slots[i]?.position ?? "") ?? 0);
  const mean = scores.reduce((a, b) => a + b, 0) / nSlots;
  const objectiveOf = (m: number, ch: number) => m + wc * ch;
  const objective = objectiveOf(mean, chem.total);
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
    const eligibleScores = pool.flatMap((c) => {
      const v = scoreFor(c, slot.position);
      return v === null ? [] : [v];
    });
    const positionalRank = 1 + eligibleScores.filter((v) => v > s + EPS).length;
    const pc = chem.players[i];
    // Strongest positional alternative not already in the XI, with squad effects recalculated.
    let alternative: AlternativeComparison | null = null;
    const alt = pool
      .filter(
        (c) =>
          !inLineup.has(c.itemId) && !(assetsInLineup.has(c.assetId) && c.assetId !== card.assetId),
      )
      .map((c) => ({ c, v: scoreFor(c, slot.position) }))
      .filter((x): x is { c: OptimizerCard; v: number } => x.v !== null)
      .sort((a, b) => b.v - a.v || a.c.itemId - b.c.itemId)[0];
    if (alt) {
      const swapped = cards.map((c, j) => (j === i ? alt.c : c));
      const sChem = calculateChemistry(toLineup(formation, swapped), options).total;
      const sMean = mean + (alt.v - s) / nSlots;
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
    const why =
      `Positional score ${s.toFixed(1)} (#${String(positionalRank)} of ${String(eligibleScores.length)} eligible for ${slot.position}); ` +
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
