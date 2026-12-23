/**
 * Budget-constrained transfer optimization (Phase 7A, audited in 7A-B). See
 * docs/transfer-optimization.md for the formulation.
 *
 * The owned club plus a pool of market candidates (OptimizerCard with a
 * `purchase` price) go through the ordinary lineup optimizer with a budget,
 * in up to three stages that share ONE time limit:
 *
 *   1. owned-only: the best XI of owned cards alone (same configuration);
 *   2. maximize:   the best objective v₁ with Σ budgeted price ≤ budget and
 *                  at most `maxPurchases` purchases (owned cards cost nothing);
 *   3. cheapest:   among lineups with objective ≥ v* − TRANSFER_TIE (v* the
 *                  best objective known), the cheapest: budgeted coins, then
 *                  purchases. Skipped when the best plan buys nothing.
 *
 * Known feasible lineups (the owned-only XI, and in a frontier the previous
 * budget's plan) are always candidates too, so a search that stops at its
 * limit can never recommend a plan worse than one already known. Each stage
 * has its own proof status. Every plan is checked independently of the
 * solvers. Optimality always means "within the supplied candidate pool",
 * never the whole transfer market. Displaced starters stay in the club:
 * nothing is sold, and the owned snapshot is never changed.
 */
import { calculateChemistry } from "../chemistry/engine.js";
import type { Formation } from "../chemistry/types.js";
import {
  DEFAULT_CHEMISTRY_WEIGHT,
  LEXICOGRAPHIC_WEIGHT,
  optimizeLineups,
} from "../optimizer/optimize.js";
import type {
  OptimalityStatus,
  OptimizationResult,
  OptimizeRequest,
  OptimizerCard,
  RecommendedLineup,
} from "../optimizer/types.js";
import type { ChemistryLevel } from "../scoring/chemistryStyles.js";
import { spendKey } from "../optimizer/search.js";
import { scaledPrice } from "./market.js";
import { adjustedModeScore, scorePlayer } from "../scoring/engine.js";
import { policyScore, recommendStyles } from "../scoring/styleRecommendations.js";
import { SCORING_POSITIONS, type ScoringPosition } from "../scoring/types.js";

/**
 * Objective values this close count as equal and the cheaper plan is preferred.
 * Far above the solver tolerances (HiGHS: mip_rel_gap 0, mip_abs_gap 1e-7)
 * and far below any score difference that matters (scores are shown to 0.001).
 */
export const TRANSFER_TIE = 1e-6;

/** Shortest search any stage is given, even when the shared limit is nearly used. */
export const MIN_STAGE_MS = 500;

/** Search stages, for progress reports. */
export type TransferStage = "owned-only" | "maximize" | "cheapest";

/** Budgets of the default frontier, in coins. */
export const FRONTIER_BUDGETS = [
  0, 25_000, 50_000, 100_000, 150_000, 250_000, 500_000, 1_000_000,
] as const;

/** The optimizer configuration a plan is computed under (everything except cards and budget). */
export type TransferConfig = Omit<
  OptimizeRequest,
  "cards" | "budget" | "spendFloor" | "count" | "minDifferentPlayers"
>;

export interface TransferBudgetInput {
  readonly coins: number;
  readonly maxPurchases: number;
}

export interface PlanPurchase {
  /** Solver key (negative) of the candidate; map it back with the candidate list. */
  readonly key: number;
  readonly slotId: string;
  readonly position: string;
  /** The quoted (observed) price. */
  readonly price: number;
  /** The price counted against the budget: the quote plus any safety buffer, rounded up. */
  readonly budgeted: number;
  readonly positionalScore: number;
  readonly chemistry: number;
  readonly style: PurchaseStyle;
}

/**
 * Which chemistry style a purchase's score assumes. No consumable is ever
 * included in a price or in the budget.
 *  - not-used: the objective does not use chemistry styles;
 *  - listing: the listing records a style (scored with it);
 *  - unknown: the listing records none (scored with no style: no boosts);
 *  - hypothetical: the "optimize styles" policy's best compatible style,
 *    which assumes the consumable is available; its cost is not in the budget.
 */
export interface PurchaseStyle {
  readonly basis: "not-used" | "listing" | "unknown" | "hypothetical";
  readonly listingStyleId: number | null;
  /** The style behind the score (null: none). */
  readonly styleId: number | null;
  readonly styleName: string | null;
}

export interface PlanSlotChange {
  readonly slotId: string;
  readonly position: string;
  readonly before: {
    readonly itemId: number;
    readonly positionalScore: number;
    readonly chemistry: number;
  } | null;
  readonly after: {
    readonly itemId: number;
    readonly positionalScore: number;
    readonly chemistry: number;
    readonly purchased: boolean;
  };
  readonly scoreChange: number | null;
}

export interface PlanCheck {
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
}

/** One search stage: its result status and where its time went. */
export interface PhaseStats {
  readonly status: OptimalityStatus;
  /** The time this stage was allowed (its share of the shared limit). */
  readonly limitMs: number;
  /** Wall-clock time of the whole stage, including the optimizer's own verification. */
  readonly wallMs: number;
  /** The optimizer's reported runtime (compilation, model build, search). */
  readonly runtimeMs: number;
  /** Problem compilation (scores and chemistry contributions). */
  readonly compileMs: number;
  /** HiGHS model construction (0 for branch-and-bound). */
  readonly buildMs: number;
  readonly solver: OptimizationResult["solver"];
  readonly upperBound: number | null;
  readonly gap: number | null;
}

export interface TransferPlan {
  /**
   * "optimal": the objective is proven best AND no cheaper plan reaches it
   * (within the supplied candidates). "feasible": a validated plan, with at
   * least one stage unproven (see `proof`). Others: no plan.
   */
  readonly status: OptimalityStatus;
  /** Proof status of each stage of the lexicographic optimization. */
  readonly proof: {
    /** Stage 2: no plan within the budget has a higher objective (beyond TRANSFER_TIE). */
    readonly objective: "proven" | "not-proven";
    /** Stage 3: no cheaper plan (coins, then purchases) reaches this objective. */
    readonly cheapest: "proven" | "not-proven" | "nothing-bought";
  };
  /** Where the recommended lineup came from. */
  readonly source: "search" | "owned-only fallback" | "smaller-budget fallback";
  readonly budget: TransferBudgetInput & { readonly priceBuffer: number };
  /** Best known owned-only XI under the same configuration (null if none exists). */
  readonly original: RecommendedLineup | null;
  readonly originalStatus: OptimalityStatus;
  /** Set when the comparison XI is not the owned-only search's own result. */
  readonly originalNote: string | null;
  /** The recommended XI (may equal the original: spending nothing). */
  readonly proposed: RecommendedLineup | null;
  readonly purchases: readonly PlanPurchase[];
  /** Owned starters of the original XI who no longer start (they stay in the club). */
  readonly displaced: readonly number[];
  /** Owned cards (from the bench) who start in the proposed XI but not in the original. */
  readonly promoted: readonly number[];
  /** Owned starters who start in both XIs but in a different slot. */
  readonly moved: readonly {
    readonly itemId: number;
    readonly from: string;
    readonly to: string;
  }[];
  readonly slots: readonly PlanSlotChange[];
  readonly spend: {
    /** Quoted coins of the purchases. */
    readonly coins: number;
    /** Budgeted coins (quotes plus buffer, rounded up): what the budget limit applies to. */
    readonly budgeted: number;
    readonly purchases: number;
    /** Budget minus budgeted coins. */
    readonly remaining: number;
  };
  readonly change: {
    readonly objective: number | null;
    readonly meanPositionalScore: number | null;
    readonly chemistry: number | null;
    /** Average efficiency: objective change × 10,000 / quoted coins spent (null when nothing is spent). */
    readonly averagePer10k: number | null;
  };
  /** Stages run by this call (owned-only is null when its result was reused). */
  readonly phases: {
    readonly ownedOnly: PhaseStats | null;
    readonly maximize: PhaseStats | null;
    readonly cheapest: PhaseStats | null;
  };
  readonly timing: {
    /** Independent checks of the candidate lineups. */
    readonly validationMs: number;
    /** Wall-clock time of this call. */
    readonly totalMs: number;
    /** The shared limit this call was given. */
    readonly limitMs: number;
  };
  readonly cancelled: boolean;
  readonly checks: readonly PlanCheck[];
  readonly problems: readonly string[];
  readonly warnings: readonly string[];
}

const SCORING: ReadonlySet<string> = new Set(SCORING_POSITIONS);

function wcOf(config: TransferConfig): number {
  switch (config.objective.mode) {
    case "quality":
    case "chemistry-adjusted":
      return 0;
    case "chemistry-first":
      return LEXICOGRAPHIC_WEIGHT;
    case "balanced":
      return (config.objective.chemistryWeight ?? DEFAULT_CHEMISTRY_WEIGHT) / 33;
  }
}

const phase = (r: OptimizationResult, limitMs: number, wallMs: number): PhaseStats => ({
  status: r.status,
  limitMs,
  wallMs,
  runtimeMs: r.runtimeMs,
  compileMs: r.searches.reduce((n, x) => n + (x.compileMs ?? 0), 0),
  buildMs: r.searches.reduce((n, x) => n + x.buildMs, 0),
  solver: r.solver,
  upperBound: r.upperBound,
  gap: r.gap,
});

/** Runs one optimizer stage with its own limit, timing it. */
function stage(
  config: TransferConfig,
  limitMs: number,
  req: Pick<OptimizeRequest, "cards" | "budget" | "spendFloor">,
): { result: OptimizationResult; stats: PhaseStats } {
  const t = Date.now();
  const result = optimizeLineups({
    ...config,
    ...req,
    limits: { ...config.limits, timeMs: limitMs },
    count: 1,
  });
  return { result, stats: phase(result, limitMs, Date.now() - t) };
}

/**
 * The best owned-only XI under `config` (the plan's "original"). It carries a
 * zero spend, so it can be checked and offered as a transfer plan (buy nothing).
 */
export function originalLineup(config: TransferConfig, owned: readonly OptimizerCard[]) {
  return optimizeLineups({
    ...config,
    cards: owned,
    budget: { coins: 0, maxPurchases: 0 },
    count: 1,
  });
}

/**
 * The independent checks of one lineup: recomputed from the cards with the
 * chemistry and scoring engines, not taken from the solver.
 */
export function checkPlan(
  lineup: RecommendedLineup,
  config: TransferConfig,
  cards: ReadonlyMap<number, OptimizerCard>,
  budget: TransferBudgetInput,
  formation: Formation,
): PlanCheck[] {
  const checks: PlanCheck[] = [];
  const add = (name: string, ok: boolean, detail: string) => checks.push({ name, ok, detail });
  const xi = lineup.slots.map((s) => cards.get(s.itemId));
  if (xi.some((c) => c === undefined)) {
    add("cards", false, "a starter is neither owned nor a supplied candidate");
    return checks;
  }
  const starters = xi.filter((c): c is OptimizerCard => c !== undefined);
  const starter = (i: number): OptimizerCard => {
    const c = starters[i];
    if (!c) throw new RangeError(`No starter at ${String(i)}.`);
    return c;
  };
  const bought = starters.filter((c) => c.purchase !== undefined);
  const coins = bought.reduce((n, c) => n + (c.purchase?.price ?? 0), 0);
  add("budget", coins <= budget.coins, `${String(coins)} of ${String(budget.coins)} coins`);
  add(
    "purchases",
    bought.length <= budget.maxPurchases,
    `${String(bought.length)} of at most ${String(budget.maxPurchases)}`,
  );
  add(
    "reported spend",
    lineup.spend?.coins === coins && lineup.spend.purchases === bought.length,
    `reported ${String(lineup.spend?.coins)} coins / ${String(lineup.spend?.purchases)} purchases`,
  );
  const assets = new Set(starters.map((c) => c.assetId));
  add("one version per player", assets.size === starters.length, `${String(assets.size)} players`);
  const slotsOk = formation.slots.every(
    (slot, i) =>
      lineup.slots[i]?.slotId === slot.id &&
      starters[i]?.chemistry.eligiblePositions.includes(slot.position) === true,
  );
  add("eligibility", slotsOk, "every starter is eligible for their slot");
  const ownedIds = new Set(
    [...cards.values()].filter((c) => c.purchase === undefined).map((c) => c.itemId),
  );
  const lockOk =
    (config.lockedItems ?? []).every((id) => starters.some((c) => c.itemId === id)) &&
    (config.positionLocks ?? []).every(
      (l) => lineup.slots.find((s) => s.slotId === l.slotId)?.itemId === l.itemId,
    );
  add("locks", lockOk, "locked owned cards start (in their locked slots)");
  add(
    "exclusions",
    !(config.excludedItems ?? []).some((id) => starters.some((c) => c.itemId === id)),
    "no excluded card starts",
  );
  add(
    "owned identities",
    starters.every((c) => (c.purchase === undefined ? ownedIds.has(c.itemId) : c.itemId < 0)),
    "owned starters are owned items; purchases carry market keys, never item IDs",
  );
  const chem = calculateChemistry(
    {
      formation,
      assignments: formation.slots.map((s, i) => ({
        slotId: s.id,
        card: starter(i).chemistry,
      })),
      substitutes: [],
      reserves: [],
    },
    { ruleset: config.ruleset, manager: lineup.manager, affiliations: config.affiliations ?? [] },
  );
  add(
    "chemistry",
    chem.total === lineup.chemistry,
    `engine ${String(chem.total)}, reported ${String(lineup.chemistry)}`,
  );
  add(
    "minimum chemistry",
    chem.total >= (config.minChemistry ?? 0),
    `${String(chem.total)} ≥ ${String(config.minChemistry ?? 0)}`,
  );
  // Scores from the scoring engine at each starter's engine chemistry.
  const source = config.scoreSource ?? "baseline";
  const mode = source === "rating" ? "baseline" : source;
  const adjusted = config.objective.mode === "chemistry-adjusted";
  let sum = 0;
  let scoresOk = true;
  formation.slots.forEach((slot, i) => {
    const c = starter(i);
    const level = (chem.players[i]?.points ?? 0) as ChemistryLevel;
    let v: number | null;
    if (source === "rating") v = c.rating;
    else if (!SCORING.has(slot.position)) v = null;
    else if (!adjusted) {
      const s = scorePlayer(c.scoring, slot.position as ScoringPosition, config.scoringProfile);
      v = source === "baseline" ? s.baselineScore : s.enrichedScore;
    } else {
      const pos = slot.position as ScoringPosition;
      const equipped = adjustedModeScore(
        scorePlayer(c.scoring, pos, config.scoringProfile, { chemistryLevel: level }),
        mode,
      );
      v =
        (config.stylePolicy ?? "equipped") === "optimize" && config.chemistryStyles
          ? (policyScore(
              recommendStyles(
                c.scoring,
                pos,
                config.scoringProfile,
                mode,
                level,
                config.chemistryStyles,
              ),
              "optimize",
            ) ?? equipped)
          : equipped;
    }
    if (v === null || Math.abs(v - (lineup.slots[i]?.positionalScore ?? NaN)) > 1e-9)
      scoresOk = false;
    sum += v ?? NaN;
  });
  add("positional scores", scoresOk, "every slot's score recomputed by the scoring engine");
  const objective = sum / formation.slots.length + wcOf(config) * chem.total;
  add(
    "objective",
    Math.abs(objective - lineup.objective) <= 1e-6,
    `recomputed ${objective.toFixed(6)}, reported ${lineup.objective.toFixed(6)}`,
  );
  return checks;
}

/**
 * The best purchase plan for one budget, under one shared time limit
 * (`timeMs`, default the config's limit): the owned-only stage (skipped when
 * `original` is given) gets a quarter, the maximize stage two thirds of what
 * remains, the cheapest stage the rest. Unused time rolls forward. A stop
 * request skips the remaining stages; the best validated lineup is kept.
 */
export function planTransfers(input: {
  readonly config: TransferConfig;
  readonly owned: readonly OptimizerCard[];
  readonly market: readonly OptimizerCard[];
  readonly budget: TransferBudgetInput;
  /** Recorded on the plan; the buffer itself is already in the candidates' prices. */
  readonly priceBuffer?: number;
  readonly original?: OptimizationResult;
  /** Other known feasible lineups (e.g. a smaller budget's plan), offered as fallbacks. */
  readonly fallbacks?: readonly RecommendedLineup[];
  readonly timeMs?: number;
  readonly onStage?: (stage: TransferStage) => void;
}): TransferPlan {
  const started = Date.now();
  const { config, owned, market, budget } = input;
  const limitMs = input.timeMs ?? config.limits?.timeMs ?? 60_000;
  const deadline = started + limitMs - Math.min(1_000, limitMs * 0.05);
  const allot = (fraction: number) =>
    Math.max(MIN_STAGE_MS, Math.floor((deadline - Date.now()) * fraction));
  const stopped = () => config.shouldStop?.() === true;
  const problems: string[] = [];
  const warnings: string[] = [];
  if (market.some((c) => c.purchase === undefined || c.itemId >= 0))
    problems.push("Every market candidate needs a price and a negative solver key.");
  if (owned.some((c) => c.purchase !== undefined || c.itemId < 0))
    problems.push("Owned cards cannot carry a purchase price or a market key.");
  const formation = config.formations[0];
  if (config.formations.length !== 1 || formation === undefined)
    problems.push("A transfer plan uses exactly one formation.");
  const phases: {
    ownedOnly: PhaseStats | null;
    maximize: PhaseStats | null;
    cheapest: PhaseStats | null;
  } = { ownedOnly: null, maximize: null, cheapest: null };
  let validationMs = 0;
  const base = {
    budget: { ...budget, priceBuffer: input.priceBuffer ?? 0 },
    purchases: [],
    displaced: [],
    promoted: [],
    moved: [],
    slots: [],
    spend: { coins: 0, budgeted: 0, purchases: 0, remaining: budget.coins },
    change: { objective: null, meanPositionalScore: null, chemistry: null, averagePer10k: null },
    checks: [],
  };
  const finish = (status: OptimalityStatus, original: OptimizationResult | null): TransferPlan => ({
    ...base,
    status,
    proof: { objective: "not-proven", cheapest: "not-proven" },
    source: "search",
    original: original?.lineups[0] ?? null,
    originalStatus: original?.status ?? "invalid-request",
    originalNote: null,
    proposed: null,
    phases,
    timing: { validationMs, totalMs: Date.now() - started, limitMs },
    cancelled: stopped(),
    problems: [...problems],
    warnings,
  });
  if (problems.length > 0 || formation === undefined) return finish("invalid-request", null);

  // Stage 1: owned-only (or reuse).
  let orig = input.original;
  if (!orig) {
    input.onStage?.("owned-only");
    const lim = allot(0.25);
    const t = Date.now();
    orig = originalLineup({ ...config, limits: { ...config.limits, timeMs: lim } }, owned);
    phases.ownedOnly = phase(orig, lim, Date.now() - t);
  }

  const cards = [...owned, ...market];
  const byKey = new Map(cards.map((c) => [c.itemId, c]));
  const check = (l: RecommendedLineup) => {
    const t = Date.now();
    const checks = checkPlan(l, config, byKey, budget, formation);
    validationMs += Date.now() - t;
    return checks;
  };
  const valid = (l: RecommendedLineup) => check(l).every((c) => c.ok);
  type Source = TransferPlan["source"];
  interface Known {
    readonly lineup: RecommendedLineup;
    readonly source: Source;
  }
  const known: Known[] = [];
  const ownedLineup = orig.lineups[0];
  if (ownedLineup) {
    if (valid(ownedLineup)) known.push({ lineup: ownedLineup, source: "owned-only fallback" });
    else problems.push("The owned-only XI failed independent verification; it is not used.");
  }
  for (const l of input.fallbacks ?? [])
    if (valid(l)) known.push({ lineup: l, source: "smaller-budget fallback" });

  // Stage 2: maximize.
  let pass1: OptimizationResult | null = null;
  if (!stopped()) {
    input.onStage?.("maximize");
    const s = stage(config, allot(2 / 3), { cards, budget });
    pass1 = s.result;
    phases.maximize = s.stats;
    problems.push(...pass1.problems);
    warnings.push(...pass1.warnings);
    if (pass1.status === "invalid-request") return finish("invalid-request", orig);
    const l = pass1.lineups[0];
    if (l) {
      if (valid(l)) known.push({ lineup: l, source: "search" });
      else problems.push("The maximize stage's lineup failed independent verification.");
    }
  }

  const keyOf = (l: RecommendedLineup) =>
    spendKey({ coins: l.spend?.coins ?? 0, purchases: l.spend?.purchases ?? 0 });
  /** Best objective first; within TRANSFER_TIE of it, the cheapest; then the search's own. */
  const pick = (list: readonly Known[]): Known | null => {
    if (list.length === 0) return null;
    const top = Math.max(...list.map((k) => k.lineup.objective));
    const order: Source[] = ["search", "smaller-budget fallback", "owned-only fallback"];
    return (
      [...list]
        .filter((k) => k.lineup.objective >= top - TRANSFER_TIE)
        .sort(
          (a, b) =>
            keyOf(a.lineup) - keyOf(b.lineup) ||
            b.lineup.objective - a.lineup.objective ||
            order.indexOf(a.source) - order.indexOf(b.source),
        )[0] ?? null
    );
  };
  const best = pick(known);
  if (!best) {
    const status =
      pass1?.status === "infeasible"
        ? "infeasible"
        : stopped()
          ? "no-solution-before-limit"
          : (pass1?.status ?? "no-solution-before-limit");
    return finish(status, orig);
  }
  if (pass1?.status === "infeasible")
    problems.push(
      "Internal inconsistency: the maximize stage reported no feasible plan, but a known lineup is feasible.",
    );
  const topObjective = Math.max(...known.map((k) => k.lineup.objective));

  // Stage 3: cheapest among plans reaching the best known objective.
  let final = best;
  let cheapest: TransferPlan["proof"]["cheapest"] =
    keyOf(best.lineup) === 0 ? "nothing-bought" : "not-proven";
  if (cheapest !== "nothing-bought" && !stopped()) {
    input.onStage?.("cheapest");
    const s = stage(config, allot(1), {
      cards,
      budget,
      spendFloor: topObjective - TRANSFER_TIE,
    });
    phases.cheapest = s.stats;
    warnings.push(...s.result.warnings.filter((w) => !warnings.includes(w)));
    const l = s.result.lineups[0];
    if (l && l.objective >= topObjective - TRANSFER_TIE && keyOf(l) <= keyOf(best.lineup)) {
      if (valid(l)) {
        final = { lineup: l, source: "search" };
        if (s.result.status === "optimal") cheapest = keyOf(l) === 0 ? "nothing-bought" : "proven";
      } else problems.push("The cheapest stage's lineup failed independent verification.");
    } else if (!l) problems.push(...s.result.problems);
  }

  const proposed = final.lineup;
  const checks = check(proposed);
  // Comparison XI: the best validated owned-only lineup seen anywhere.
  const zeroBuy = known
    .filter((k) => (k.lineup.spend?.purchases ?? 0) === 0)
    .map((k) => k.lineup)
    .concat((proposed.spend?.purchases ?? 0) === 0 ? [proposed] : []);
  const before =
    zeroBuy.length === 0
      ? null
      : zeroBuy.reduce((a, b) => (b.objective > a.objective + TRANSFER_TIE ? b : a));
  const originalNote =
    before && ownedLineup && before !== ownedLineup
      ? "The transfer search found a better owned-only XI than the owned-only stage did (it stopped at its limit); that XI is the comparison."
      : null;
  if (!before)
    warnings.push(
      orig.status === "infeasible"
        ? "No owned-only XI meets these constraints, so there is no current XI to compare against."
        : "No owned-only XI was found within the time limit, so there is no current XI to compare against.",
    );
  else if (orig.status !== "optimal" && originalNote === null)
    warnings.push(
      "The owned-only XI was not proven best, so the improvement over it may be overstated.",
    );

  const beforeBySlot = new Map(before?.slots.map((s) => [s.slotId, s]) ?? []);
  const beforeSlotOf = new Map(before?.slots.map((s) => [s.itemId, s.slotId]) ?? []);
  const after = new Set(proposed.slots.map((s) => s.itemId));
  const adjusted = config.objective.mode === "chemistry-adjusted";
  const purchases: PlanPurchase[] = proposed.slots
    .filter((s) => byKey.get(s.itemId)?.purchase !== undefined)
    .map((s) => {
      const p = byKey.get(s.itemId)?.purchase;
      const adj = s.chemistryAdjustment;
      // The listing's own style: `equipped` when present (Phase 4D), else the applied style.
      const listing = adj?.equipped ? adj.equipped.styleId : (adj?.styleId ?? null);
      const style: PurchaseStyle = !adjusted
        ? { basis: "not-used", listingStyleId: null, styleId: null, styleName: null }
        : adj?.styleSource === "recommended"
          ? {
              basis: "hypothetical",
              listingStyleId: listing,
              styleId: adj.styleId,
              styleName: adj.styleName,
            }
          : {
              basis: listing === null ? "unknown" : "listing",
              listingStyleId: listing,
              styleId: listing,
              styleName: adj?.styleName ?? null,
            };
      return {
        key: s.itemId,
        slotId: s.slotId,
        position: s.position,
        price: p?.quoted ?? p?.price ?? NaN,
        budgeted: p?.price ?? NaN,
        positionalScore: s.positionalScore,
        chemistry: s.chemistry,
        style,
      };
    });
  const coins = purchases.reduce((n, p) => n + p.price, 0);
  const budgeted = purchases.reduce((n, p) => n + p.budgeted, 0);
  const slots: PlanSlotChange[] = proposed.slots.map((s) => {
    const b = beforeBySlot.get(s.slotId);
    return {
      slotId: s.slotId,
      position: s.position,
      before: b
        ? { itemId: b.itemId, positionalScore: b.positionalScore, chemistry: b.chemistry }
        : null,
      after: {
        itemId: s.itemId,
        positionalScore: s.positionalScore,
        chemistry: s.chemistry,
        purchased: byKey.get(s.itemId)?.purchase !== undefined,
      },
      scoreChange: b ? s.positionalScore - b.positionalScore : null,
    };
  });
  const failed = checks.filter((c) => !c.ok);
  if (failed.length > 0) {
    problems.push(
      `The plan failed independent verification: ${failed.map((c) => `${c.name} (${c.detail})`).join("; ")}.`,
    );
    return { ...finish("invalid-request", orig), checks };
  }
  const objectiveProof = pass1?.status === "optimal" ? "proven" : "not-proven";
  const dObjective = before ? proposed.objective - before.objective : null;
  return {
    ...base,
    status: objectiveProof === "proven" && cheapest !== "not-proven" ? "optimal" : "feasible",
    proof: { objective: objectiveProof, cheapest },
    source: final.source,
    original: before,
    originalStatus: orig.status,
    originalNote,
    proposed,
    purchases,
    displaced: (before?.slots ?? []).map((s) => s.itemId).filter((id) => !after.has(id)),
    promoted: proposed.slots
      .map((s) => s.itemId)
      .filter((id) => id > 0 && before !== null && !beforeSlotOf.has(id)),
    moved: proposed.slots.flatMap((s) => {
      const from = beforeSlotOf.get(s.itemId);
      return from !== undefined && from !== s.slotId
        ? [{ itemId: s.itemId, from, to: s.slotId }]
        : [];
    }),
    slots,
    spend: { coins, budgeted, purchases: purchases.length, remaining: budget.coins - budgeted },
    change: {
      objective: dObjective,
      meanPositionalScore: before
        ? proposed.meanPositionalScore - before.meanPositionalScore
        : null,
      chemistry: before ? proposed.chemistry - before.chemistry : null,
      averagePer10k: dObjective !== null && coins > 0 ? (dObjective * 10_000) / coins : null,
    },
    phases,
    timing: { validationMs, totalMs: Date.now() - started, limitMs },
    cancelled: stopped(),
    checks,
    problems,
    warnings,
  };
}

export interface FrontierRow {
  readonly budget: number;
  readonly plan: TransferPlan;
  /**
   * Marginal efficiency: objective change over the previous budget's plan ×
   * 10,000 / the budget increase. Need not fall as the budget grows.
   */
  readonly marginalPer10k: number | null;
  /** Average efficiency of this row's plan (objective change × 10,000 / quoted coins). */
  readonly averagePer10k: number | null;
  /** The extra budget bought nothing: a smaller budget's plan is as good (within TRANSFER_TIE). */
  readonly noGain: boolean;
  /**
   * Another row's plan is at least as good and costs no more (budgeted coins),
   * and is strictly better in one of the two. Should not occur once fallbacks
   * apply; reported if it does (e.g. unproven cheapest stages).
   */
  readonly dominated: boolean;
}

/** Marginal and average efficiency, and gain/dominance flags, for a frontier. */
export function frontierMetrics(
  plans: readonly { readonly budget: number; readonly plan: TransferPlan }[],
): FrontierRow[] {
  const rows = [...plans].sort((a, b) => a.budget - b.budget);
  return rows.map((r, i) => {
    const obj = r.plan.proposed?.objective ?? null;
    const prev = rows
      .slice(0, i)
      .reverse()
      .find((x) => x.plan.proposed !== null);
    const prevObj = prev?.plan.proposed?.objective ?? null;
    const marginalPer10k =
      prev && obj !== null && prevObj !== null && r.budget > prev.budget
        ? ((obj - prevObj) * 10_000) / (r.budget - prev.budget)
        : null;
    const noGain =
      obj !== null &&
      rows
        .slice(0, i)
        .some((x) => x.plan.proposed !== null && x.plan.proposed.objective >= obj - TRANSFER_TIE);
    const cost = r.plan.spend.budgeted;
    const dominated =
      obj !== null &&
      rows.some((x, j) => {
        const o = x.plan.proposed?.objective;
        if (j === i || o === undefined) return false;
        const c = x.plan.spend.budgeted;
        return o >= obj - TRANSFER_TIE && c <= cost && (o > obj + TRANSFER_TIE || c < cost);
      });
    return {
      budget: r.budget,
      plan: r.plan,
      marginalPer10k,
      averagePer10k: r.plan.change.averagePer10k,
      noGain,
      dominated,
    };
  });
}

export interface FrontierRun {
  readonly kind: "frontier";
  readonly budgets: readonly number[];
  readonly maxPurchases: number;
  readonly priceBuffer: number;
  readonly rows: readonly FrontierRow[];
  /** Budgets not solved because the run was cancelled. */
  readonly notComputed: readonly number[];
  readonly originalStatus: OptimalityStatus;
  readonly ownedOnly: PhaseStats | null;
  readonly timeLimitMs: number;
  readonly totalMs: number;
  readonly cancelled: boolean;
}

/**
 * Plans at several budgets under one shared limit: the owned-only XI once,
 * then each budget an equal share of the remaining time. Each budget's plan is
 * offered the previous budget's lineup as a fallback, so the recommended
 * objective never falls as the budget grows (even when a search is unproven).
 */
export function transferFrontier(input: {
  readonly config: TransferConfig;
  readonly owned: readonly OptimizerCard[];
  readonly market: readonly OptimizerCard[];
  readonly budgets?: readonly number[];
  readonly maxPurchases: number;
  readonly priceBuffer?: number;
  readonly original?: OptimizationResult;
  readonly timeMs?: number;
  readonly onStage?: (budgetIndex: number, budgetCount: number, stage: TransferStage) => void;
}): FrontierRun {
  const started = Date.now();
  const budgets = [...new Set(input.budgets ?? FRONTIER_BUDGETS)].sort((a, b) => a - b);
  const limitMs = input.timeMs ?? input.config.limits?.timeMs ?? 60_000;
  const deadline = started + limitMs - Math.min(1_000, limitMs * 0.05);
  const stopped = () => input.config.shouldStop?.() === true;
  let ownedOnly: PhaseStats | null = null;
  let original = input.original;
  if (!original) {
    input.onStage?.(0, budgets.length, "owned-only");
    const lim = Math.max(MIN_STAGE_MS, Math.floor((deadline - started) / (1 + 2 * budgets.length)));
    const t = Date.now();
    original = originalLineup(
      { ...input.config, limits: { ...input.config.limits, timeMs: lim } },
      input.owned,
    );
    ownedOnly = phase(original, lim, Date.now() - t);
  }
  const plans: { budget: number; plan: TransferPlan }[] = [];
  const notComputed: number[] = [];
  budgets.forEach((coins, i) => {
    if (stopped()) {
      notComputed.push(coins);
      return;
    }
    const prev = plans.at(-1)?.plan.proposed;
    const plan = planTransfers({
      config: input.config,
      owned: input.owned,
      market: input.market,
      budget: { coins, maxPurchases: input.maxPurchases },
      priceBuffer: input.priceBuffer ?? 0,
      original,
      fallbacks: prev ? [prev] : [],
      timeMs: Math.max(MIN_STAGE_MS, Math.floor((deadline - Date.now()) / (budgets.length - i))),
      onStage: (s) => input.onStage?.(i, budgets.length, s),
    });
    plans.push({ budget: coins, plan });
  });
  return {
    kind: "frontier",
    budgets,
    maxPurchases: input.maxPurchases,
    priceBuffer: input.priceBuffer ?? 0,
    rows: frontierMetrics(plans),
    notComputed,
    originalStatus: original.status,
    ownedOnly,
    timeLimitMs: limitMs,
    totalMs: Date.now() - started,
    cancelled: stopped(),
  };
}

export interface SensitivityRow {
  /** Price increase over the quotes, e.g. 0.1 for +10%. */
  readonly increase: number;
  /** The plan's purchases at the higher prices (rounded up to whole coins). */
  readonly coins: number;
  readonly affordable: boolean;
}

/** Whether a plan stays within its budget if every quoted price rises. */
export function priceSensitivity(
  plan: TransferPlan,
  increases: readonly number[] = [0.1, 0.2, 0.3],
): SensitivityRow[] {
  return increases.map((increase) => {
    const coins = plan.purchases.reduce((n, p) => n + scaledPrice(p.price, 1 + increase), 0);
    return { increase, coins, affordable: coins <= plan.budget.coins };
  });
}

export interface TransferRun {
  readonly kind: "plan";
  readonly plan: TransferPlan;
  readonly sensitivity: readonly SensitivityRow[];
  readonly timeLimitMs: number;
  readonly cancelled: boolean;
}

/** One transfer plan under one shared limit (no frontier: that is its own job). */
export function runTransferPlan(input: {
  readonly config: TransferConfig;
  readonly owned: readonly OptimizerCard[];
  readonly market: readonly OptimizerCard[];
  readonly budget: TransferBudgetInput;
  readonly priceBuffer?: number;
  readonly timeMs: number;
  readonly onStage?: (stage: TransferStage) => void;
}): TransferRun {
  const plan = planTransfers(input);
  return {
    kind: "plan",
    plan,
    sensitivity: priceSensitivity(plan),
    timeLimitMs: input.timeMs,
    cancelled: plan.cancelled,
  };
}
