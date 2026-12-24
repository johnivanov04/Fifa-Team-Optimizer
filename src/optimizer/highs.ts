/**
 * HiGHS (MIP, WebAssembly) backend for lineup optimization.
 * See docs/lineup-optimization.md, "MIP formulation".
 *
 * Variables
 *   x[c,g] ∈ {0,1}  card c fills one slot of position group g (slots with the
 *                   same position form one group of capacity |g|, which removes
 *                   slot-permutation symmetry entirely)
 *   z[d,id,k] ∈ {0,1}  tier k of club/league/nation `id` is reached
 *   chem[c] ∈ [0,3], u[c] ∈ {0,1}   standard card's chemistry and min(3,·) switch
 *   r[l] ∈ {0,1}, w[i,l] ∈ [0,1]    only with ICON-style every-league cards
 *
 * Every rule is modelled exactly (two-sided), so the model's chemistry equals the
 * Phase 3 engine's for every feasible point; results are re-verified anyway.
 *
 * Transfers (Phase 7A) need no new variables: y[c] = Σ_g x[c,g] already says
 * whether card c starts, so  Σ_market price[c]·y[c] ≤ budget  and
 * Σ_market y[c] ≤ maxPurchases  are exact. With `spendFloor`, the objective
 * expression becomes a constraint (≥ floor) and the model minimizes
 * 12·coins + purchases instead (whole coins, at most 11 purchases: exactly
 * lexicographic).
 */
import * as highsModule from "highs";
import type { CompiledProblem, SearchSolution, TransferBudget } from "./search.js";
import { assignmentValue, decodeSpendKey } from "./search.js";

type Loader = (typeof highsModule)["default"]["default"];
export type HighsInstance = Awaited<ReturnType<Loader>>;

/**
 * The package's type declarations describe a CommonJS default export, while its
 * ESM build exports the loader function directly; accept either shape.
 */
function resolveLoader(): Loader {
  const d: unknown = (highsModule as { default?: unknown }).default;
  if (typeof d === "function") return d as unknown as Loader;
  const inner: unknown = (d as { default?: unknown } | undefined)?.default;
  if (typeof inner === "function") return inner as unknown as Loader;
  throw new Error("Cannot locate the HiGHS loader in the 'highs' package.");
}

let loading: Promise<HighsInstance> | undefined;
/** Loads the WebAssembly runtime once per process (asynchronous). */
export function loadHighs(): Promise<HighsInstance> {
  loading ??= resolveLoader()();
  return loading;
}

export interface HighsSolveOptions {
  readonly wc: number;
  readonly minChemistry: number;
  readonly lockedCards: readonly number[];
  readonly positionLocks: ReadonlyMap<number, number>;
  /** Earlier solutions; each new solution must differ from each by ≥ minDifferent cards. */
  readonly forbidden: readonly ReadonlySet<number>[];
  readonly minDifferent: number;
  readonly deadline: number;
  /** Transfers: spend limits on market cards. */
  readonly budget?: TransferBudget;
  /** Transfers, second pass: objective ≥ spendFloor, minimize spend (see the header). */
  readonly spendFloor?: number;
  readonly initial?: SearchSolution | null;
  readonly signal?: AbortSignal;
  readonly shouldStop?: () => boolean;
  /** Periodic progress from HiGHS's MIP interrupt callback (nodes, incumbent objective). */
  /**
   * Periodic progress. In a transfer cost pass (`spendFloor`), the model's
   * objective is −(12 × coins + purchases), so it is reported as `spend`
   * and `incumbent` is null.
   */
  readonly onProgress?: (
    nodes: number,
    incumbent: number | null,
    spend: { coins: number; purchases: number } | null,
  ) => void;
}

export interface HighsOutcome {
  readonly best: SearchSolution | null;
  readonly termination: "completed" | "time-limit" | "cancelled" | "solver-error";
  /** HiGHS proved optimality (status Optimal) within the configured gap tolerance. */
  readonly proven: boolean;
  /** Valid upper bound on any solution of this model (null when unknown). */
  readonly upperBound: number | null;
  readonly infeasible: boolean;
  readonly nodes: number;
  readonly buildMs: number;
  readonly solveMs: number;
  /** Solver time until the first incumbent (MIP callback), if one was reported. */
  readonly firstFeasibleMs: number | null;
  readonly message: string | null;
}

/** Absolute objective gap at which HiGHS may declare optimality (objective units). */
export const HIGHS_ABS_GAP = 1e-7;

interface Row {
  idx: number[];
  val: number[];
  lo: number;
  hi: number;
}

function thresholdsOf(table: Int8Array): number[] {
  const t: number[] = [];
  for (let k = 1; k <= 3; k++) {
    const n = table.findIndex((v) => v >= k);
    if (n > 0) t.push(n);
  }
  return t;
}

/** The model plus the column maps needed to build start vectors and decode solutions. */
export interface BuiltModel {
  readonly model: {
    numCols: number;
    numRows: number;
    colCost: number[];
    colLower: number[];
    colUpper: number[];
    rowLower: number[];
    rowUpper: number[];
    matrix: {
      format: "csr";
      numRows: number;
      numCols: number;
      starts: number[];
      indices: number[];
      values: number[];
    };
    integrality: (0 | 1)[];
    sense: HighsInstance["constants"]["objectiveSense"]["maximize"];
  };
  readonly xCols: ReadonlyMap<number, readonly { g: number; col: number }[]>;
  readonly groups: readonly { position: string; slots: number[] }[];
  readonly groupOfSlot: readonly number[];
  readonly lockedByPos: ReadonlyMap<number, number>;
  readonly zCols: ReadonlyMap<string, readonly number[]>;
  readonly chemCols: ReadonlyMap<number, { chem: number; u: number; zs: number[]; share: number }>;
  readonly rCol: ReadonlyMap<number, number>;
  readonly wCols: readonly { w: number; icon: number; league: number }[];
  /**
   * Chemistry-adjusted objective: per card, e[k-1] = [chem ≥ k] (k = 1..3) and
   * w = x(group) ∧ e[k-1] carrying the score increment at level k.
   */
  readonly levelCols: ReadonlyMap<
    number,
    { readonly e: readonly number[]; readonly w: readonly { k: number; g: number; col: number }[] }
  >;
}

export type ModelOptions = Pick<
  HighsSolveOptions,
  | "wc"
  | "minChemistry"
  | "lockedCards"
  | "positionLocks"
  | "forbidden"
  | "minDifferent"
  | "budget"
  | "spendFloor"
>;

export function buildHighsModel(
  highs: HighsInstance,
  p: CompiledProblem,
  o: ModelOptions,
): BuiltModel {
  const nSlots = p.slots.length;
  const INF = highs.infinity;

  // --- position groups ------------------------------------------------------------
  const groupOfSlot: number[] = [];
  const groups: { position: string; slots: number[] }[] = [];
  p.slots.forEach((s, si) => {
    let g = groups.findIndex((x) => x.position === s.position);
    if (g < 0) {
      g = groups.length;
      groups.push({ position: s.position, slots: [] });
    }
    groups[g]?.slots.push(si);
    groupOfSlot.push(g);
  });
  const lockedByPos = new Map<number, number>(); // card -> slot
  for (const [si, ci] of o.positionLocks) lockedByPos.set(ci, si);

  // --- columns ----------------------------------------------------------------------
  const cost: number[] = [];
  const lower: number[] = [];
  const upper: number[] = [];
  const integrality: (0 | 1)[] = [];
  const col = (c: number, lo: number, hi: number, int: boolean): number => {
    cost.push(c);
    lower.push(lo);
    upper.push(hi);
    integrality.push(int ? 1 : 0);
    return cost.length - 1;
  };

  const xCols = new Map<number, { g: number; col: number }[]>(); // card -> its x columns
  groups.forEach((g, gi) => {
    const si = g.slots[0] ?? 0;
    for (const ci of p.candidates[si] ?? []) {
      const s = p.score[ci]?.[si] ?? NaN;
      if (Number.isNaN(s)) continue;
      const lockedSlot = lockedByPos.get(ci);
      if (lockedSlot !== undefined && groupOfSlot[lockedSlot] !== gi) continue; // locked elsewhere
      const fixed = lockedSlot !== undefined;
      const card = p.cards[ci];
      const fullBonus = card?.full ? 3 * o.wc : 0;
      // A full-chemistry card always has chemistry 3: its level-3 score is exact.
      const base = card?.full && p.levels ? (p.levels[3]?.[ci]?.[si] ?? s) : s;
      const j = col(base / nSlots + fullBonus, fixed ? 1 : 0, 1, true);
      xCols.set(ci, [...(xCols.get(ci) ?? []), { g: gi, col: j }]);
    }
  });
  const cardsInModel = [...xCols.keys()];
  const yTerms = (ci: number, coef: number): [number[], number[]] => {
    const cols = xCols.get(ci) ?? [];
    return [cols.map((x) => x.col), cols.map(() => coef)];
  };

  const rows: Row[] = [];
  const addRow = (terms: [number, number][], lo: number, hi: number) => {
    const merged = new Map<number, number>();
    for (const [j, v] of terms) if (v !== 0) merged.set(j, (merged.get(j) ?? 0) + v);
    rows.push({ idx: [...merged.keys()], val: [...merged.values()], lo, hi });
  };
  const yOf = (ci: number, coef = 1): [number, number][] => {
    const [idx, val] = yTerms(ci, coef);
    return idx.map((j, k) => [j, val[k] ?? 0]);
  };

  // Each group is filled exactly.
  groups.forEach((g, gi) => {
    const terms: [number, number][] = [];
    for (const [, cols] of xCols) for (const x of cols) if (x.g === gi) terms.push([x.col, 1]);
    addRow(terms, g.slots.length, g.slots.length);
  });
  // One version per player (covers "each card at most once").
  const byAsset = new Map<number, number[]>();
  for (const ci of cardsInModel) {
    const a = p.cards[ci]?.assetId ?? -1;
    byAsset.set(a, [...(byAsset.get(a) ?? []), ci]);
  }
  for (const cards of byAsset.values())
    addRow(
      cards.flatMap((ci) => yOf(ci)),
      -INF,
      1,
    );
  // Locked cards (any slot).
  for (const ci of o.lockedCards) addRow(yOf(ci), 1, 1);
  // Transfers: budget and purchase limit over market cards (y = Σ_g x).
  const marketCards = cardsInModel.filter((ci) => p.cards[ci]?.market === true);
  if (o.budget && marketCards.length > 0) {
    addRow(
      marketCards.flatMap((ci) => yOf(ci, p.cards[ci]?.cost ?? 0)),
      -INF,
      o.budget.coins,
    );
    addRow(
      marketCards.flatMap((ci) => yOf(ci)),
      -INF,
      o.budget.maxPurchases,
    );
  }
  // Diversity / no-good cuts.
  for (const f of o.forbidden) {
    addRow(
      [...f].flatMap((ci) => yOf(ci)),
      -INF,
      nSlots - o.minDifferent,
    );
  }

  // --- chemistry ----------------------------------------------------------------------
  const hasEvery = cardsInModel.some((ci) => (p.cards[ci]?.everyC ?? 0) > 0);
  const mg = p.manager;
  const mThreshold = mg !== null && p.managerMode === "threshold-count";
  const mDirect = mg !== null && p.managerMode === "direct-point";
  const dims = [
    { key: "club" as const, thr: thresholdsOf(p.tiers.club), extra: -1 },
    {
      key: "league" as const,
      thr: thresholdsOf(p.tiers.league),
      extra: mThreshold ? mg.league : -1,
    },
    {
      key: "nation" as const,
      thr: thresholdsOf(p.tiers.nation),
      extra: mThreshold ? mg.nation : -1,
    },
  ];

  // Represented leagues (only needed for every-league contributions).
  const rCol = new Map<number, number>();
  const wCols: { w: number; icon: number; league: number }[] = [];
  const everyCards = cardsInModel.filter((ci) => (p.cards[ci]?.everyC ?? 0) > 0);
  if (hasEvery) {
    const members = new Map<number, number[]>();
    for (const ci of cardsInModel) {
      const l = p.cards[ci]?.league ?? -1;
      if (l >= 0) members.set(l, [...(members.get(l) ?? []), ci]);
    }
    for (const [l, ms] of members) {
      const r = col(0, 0, 1, true);
      rCol.set(l, r);
      addRow([[r, 1], ...ms.flatMap((ci) => yOf(ci, -1))], -INF, 0); // r ≤ Σ y
      for (const ci of ms) addRow([[r, 1], ...yOf(ci, -1)], 0, INF); // r ≥ y_c
    }
  }

  // Tier indicators per id.
  const zCols = new Map<string, number[]>(); // `${dim}:${id}` -> z columns (tiers reached)
  for (const d of dims) {
    const members = new Map<number, number[]>();
    for (const ci of cardsInModel) {
      const id = p.cards[ci]?.[d.key] ?? -1;
      if (id >= 0) members.set(id, [...(members.get(id) ?? []), ci]);
    }
    for (const [id, ms] of members) {
      const contrib = (ci: number): number => {
        const c = p.cards[ci];
        if (!c) return 0;
        return d.key === "club" ? c.clubC : d.key === "nation" ? c.nationC : c.leagueC;
      };
      const extra = id === d.extra ? 1 : 0;
      // Count expression: Σ contrib·y (+ every-league w) + extra.
      const countTerms: [number, number][] = ms.flatMap((ci) => yOf(ci, contrib(ci)));
      if (d.key === "league" && hasEvery) {
        const r = rCol.get(id);
        for (const ei of everyCards) {
          if (r === undefined) continue;
          const w = col(0, 0, 1, false);
          wCols.push({ w, icon: ei, league: id });
          const ev = p.cards[ei]?.everyC ?? 0;
          addRow([[w, 1], ...yOf(ei, -1)], -INF, 0); // w ≤ y_i
          addRow(
            [
              [w, 1],
              [r, -1],
            ],
            -INF,
            0,
          ); // w ≤ r_l
          addRow([[w, 1], ...yOf(ei, -1), [r, -1]], -1, INF); // w ≥ y_i + r_l − 1
          countTerms.push([w, ev]);
        }
      }
      const maxCount =
        Math.min(
          nSlots * Math.max(1, ...ms.map(contrib)),
          [...ms.map(contrib)]
            .sort((a, b) => b - a)
            .slice(0, nSlots)
            .reduce((a, b) => a + b, 0) +
            (d.key === "league"
              ? everyCards.reduce((n, ei) => n + (p.cards[ei]?.everyC ?? 0), 0)
              : 0),
        ) + extra;
      const zs: number[] = [];
      for (const t of d.thr) {
        if (maxCount < t) break; // tier unreachable: z ≡ 0
        if (extra >= t) {
          // Reached by the manager alone; z ≡ 1.
          zs.push(col(0, 1, 1, true));
          continue;
        }
        const z = col(0, 0, 1, true);
        // t·z ≤ count            (z = 1 ⇒ count ≥ t)
        addRow([[z, t], ...countTerms.map(([j, v]): [number, number] => [j, -v])], -INF, extra);
        // count − M·z ≤ t − 1    (z = 0 ⇒ count ≤ t − 1)
        const M = maxCount - (t - 1);
        addRow([...countTerms, [z, -M]], -INF, t - 1 - extra);
        zs.push(z);
      }
      zCols.set(`${d.key}:${String(id)}`, zs);
    }
  }

  // Per-card chemistry: chem = min(3, S) when selected, 0 otherwise.
  const chemTerms: [number, number][] = [];
  const chemCols = new Map<number, { chem: number; u: number; zs: number[]; share: number }>();
  const BIG = 10;
  for (const ci of cardsInModel) {
    const c = p.cards[ci];
    if (!c) continue;
    if (c.full) {
      chemTerms.push(...yOf(ci, 3));
      continue;
    }
    const zs = [
      ...(c.club >= 0 ? (zCols.get(`club:${String(c.club)}`) ?? []) : []),
      ...(c.league >= 0 ? (zCols.get(`league:${String(c.league)}`) ?? []) : []),
      ...(c.nation >= 0 ? (zCols.get(`nation:${String(c.nation)}`) ?? []) : []),
    ];
    const share =
      mDirect &&
      ((mg.nation >= 0 && mg.nation === c.nation) || (mg.league >= 0 && mg.league === c.league))
        ? 1
        : 0;
    if (zs.length === 0 && share === 0) continue; // chemistry is always 0
    const chem = col(o.wc, 0, 3, false);
    const u = col(0, 0, 1, true);
    chemCols.set(ci, { chem, u, zs, share });
    chemTerms.push([chem, 1]);
    addRow([[chem, 1], ...yOf(ci, -3)], -INF, 0); // chem ≤ 3y
    addRow([[chem, 1], ...zs.map((z): [number, number] => [z, -1])], -INF, share); // chem ≤ S
    addRow([[chem, 1], [u, -BIG], ...yOf(ci, -BIG)], 3 - 2 * BIG, INF); // chem ≥ 3 − M(1−u) − M(1−y)
    addRow(
      [[chem, 1], ...zs.map((z): [number, number] => [z, -1]), [u, BIG], ...yOf(ci, -BIG)],
      share - BIG,
      INF,
    ); // chem ≥ S − Mu − M(1−y)
  }
  if (o.minChemistry > 0) addRow(chemTerms, o.minChemistry, INF);

  // Chemistry-adjusted scores. chem is integral (a sum of binary tiers capped
  // at 3, forced exactly above), so chem = e1 + e2 + e3 with e1 ≥ e2 ≥ e3
  // makes e_k = [chem ≥ k] exactly. For each level whose score increment
  // Δ_k(card, group) = levels[k] − levels[k−1] is non-zero somewhere, w(k, g)
  // ≤ x(g) and Σ_g w(k, g) = e_k give w(k, g) = x(g)·e_k exactly (a card fills
  // at most one group), so the objective adds Σ_k Δ_k at the card's own level.
  const levelCols = new Map<number, { e: number[]; w: { k: number; g: number; col: number }[] }>();
  if (p.levels) {
    const levels = p.levels;
    for (const [ci, cc] of chemCols) {
      const xs = xCols.get(ci) ?? [];
      const delta = (k: number, g: number): number => {
        const si = groups[g]?.slots[0] ?? 0;
        return (levels[k]?.[ci]?.[si] ?? 0) - (levels[k - 1]?.[ci]?.[si] ?? 0);
      };
      const active = [1, 2, 3].filter((k) => xs.some((x) => Math.abs(delta(k, x.g)) > 1e-12));
      if (active.length === 0) continue;
      const e = [1, 2, 3].map(() => col(0, 0, 1, true));
      const [e1, e2, e3] = e as [number, number, number];
      addRow(
        [
          [cc.chem, 1],
          [e1, -1],
          [e2, -1],
          [e3, -1],
        ],
        0,
        0,
      ); // chem = e1 + e2 + e3
      addRow(
        [
          [e2, 1],
          [e1, -1],
        ],
        -INF,
        0,
      ); // e2 ≤ e1
      addRow(
        [
          [e3, 1],
          [e2, -1],
        ],
        -INF,
        0,
      ); // e3 ≤ e2
      const w: { k: number; g: number; col: number }[] = [];
      for (const k of active) {
        const ek = e[k - 1] ?? 0;
        const sum: [number, number][] = [[ek, -1]];
        for (const x of xs) {
          const wc = col(delta(k, x.g) / nSlots, 0, 1, false);
          w.push({ k, g: x.g, col: wc });
          addRow(
            [
              [wc, 1],
              [x.col, -1],
            ],
            -INF,
            0,
          ); // w ≤ x
          sum.push([wc, 1]);
        }
        addRow(sum, 0, 0); // Σ_g w = e_k
      }
      levelCols.set(ci, { e, w });
    }
  }

  // Transfers, second pass: keep the objective at or above the floor and
  // minimize spend instead (maximize its negative).
  if (o.spendFloor !== undefined) {
    addRow(
      cost.flatMap((v, j): [number, number][] => (v === 0 ? [] : [[j, v]])),
      o.spendFloor,
      INF,
    );
    cost.fill(0);
    for (const ci of marketCards)
      for (const x of xCols.get(ci) ?? []) cost[x.col] = -(12 * (p.cards[ci]?.cost ?? 0) + 1);
  }

  // --- assemble (CSR) ---------------------------------------------------------------
  const starts: number[] = [0];
  const indices: number[] = [];
  const values: number[] = [];
  for (const r of rows) {
    indices.push(...r.idx);
    values.push(...r.val);
    starts.push(indices.length);
  }
  const model = {
    numCols: cost.length,
    numRows: rows.length,
    sense: highs.constants.objectiveSense.maximize,
    colCost: cost,
    colLower: lower,
    colUpper: upper,
    rowLower: rows.map((r) => r.lo),
    rowUpper: rows.map((r) => r.hi),
    matrix: {
      format: "csr" as const,
      numRows: rows.length,
      numCols: cost.length,
      starts,
      indices,
      values,
    },
    integrality,
  };
  return {
    model,
    xCols,
    groups,
    groupOfSlot,
    lockedByPos,
    zCols,
    chemCols,
    rCol,
    wCols,
    levelCols,
  };
}

export function solveWithHighs(
  highs: HighsInstance,
  p: CompiledProblem,
  o: HighsSolveOptions,
): HighsOutcome {
  const t0 = Date.now();
  const built = buildHighsModel(highs, p, o);
  const { model, xCols, groups, lockedByPos } = built;
  const buildMs = Date.now() - t0;

  const remainingS = (o.deadline - Date.now()) / 1000;
  const empty = (
    termination: HighsOutcome["termination"],
    message: string | null,
  ): HighsOutcome => ({
    best: null,
    termination,
    proven: false,
    upperBound: null,
    infeasible: false,
    nodes: 0,
    buildMs,
    solveMs: 0,
    firstFeasibleMs: null,
    message,
  });
  if (remainingS <= 0.01) return empty("time-limit", null);
  if (o.signal?.aborted === true || o.shouldStop?.() === true) return empty("cancelled", null);

  const solveStart = Date.now();
  let firstFeasibleMs: number | null = null;
  let lastProgress = 0;
  try {
    const m = highs.createModel(model);
    try {
      m.options.set("output_flag", false);
      m.options.set("time_limit", remainingS);
      m.options.set("mip_rel_gap", 0);
      m.options.set("mip_abs_gap", HIGHS_ABS_GAP);
      m.options.set("random_seed", 0);
      if (o.initial) {
        m.setSolution({ colValue: consistentVector(p, built, o.initial.assignment) });
      }
      const res = m.run({
        4: (e) => {
          firstFeasibleMs ??= Math.round((e.data.running_time ?? 0) * 1000);
          return undefined;
        },
        6: (e) => {
          if (o.signal?.aborted === true || o.shouldStop?.() === true) e.interrupt();
          const now = Date.now();
          if (o.onProgress && now - lastProgress >= 250) {
            lastProgress = now;
            const inc = e.data.objective_function_value;
            const known = typeof inc === "number" && Number.isFinite(inc) ? inc : null;
            const nodes = Number(e.data.mip_node_count ?? 0);
            if (o.spendFloor === undefined) o.onProgress(nodes, known, null);
            else o.onProgress(nodes, null, known === null ? null : decodeSpendKey(-known));
          }
          return undefined;
        },
      });
      const st = highs.constants.modelStatus;
      const status = res.modelStatus;
      const solveMs = Date.now() - solveStart;
      const nodes = Number(m.info.get("mip_node_count"));
      const dual = Number(m.info.get("mip_dual_bound"));
      const primalStatus = Number(m.info.get("primal_solution_status"));
      if (status === st.infeasible) {
        return { ...empty("completed", null), infeasible: true, nodes, solveMs, firstFeasibleMs };
      }
      const hasSolution = primalStatus === 2; // feasible primal solution available
      let best: SearchSolution | null = null;
      if (hasSolution) {
        const xv = m.getSolution().colValue;
        best = decode(p, xv, xCols, groups, lockedByPos, o.wc);
        if (!best) {
          return {
            ...empty(
              "solver-error",
              "HiGHS reported a solution that does not decode to a valid lineup",
            ),
            nodes,
            solveMs,
            firstFeasibleMs,
          };
        }
      }
      const termination: HighsOutcome["termination"] =
        status === st.optimal
          ? "completed"
          : status === st.timeLimit
            ? "time-limit"
            : status === st.interrupted
              ? "cancelled"
              : "solver-error";
      return {
        best,
        termination,
        proven: status === st.optimal,
        // In the spend pass the dual bound is about spend, not the lineup objective.
        upperBound: o.spendFloor === undefined && Number.isFinite(dual) ? dual : null,
        infeasible: false,
        nodes,
        buildMs,
        solveMs,
        firstFeasibleMs,
        message: termination === "solver-error" ? `HiGHS model status ${String(status)}` : null,
      };
    } finally {
      m.dispose();
    }
  } catch (err) {
    return {
      ...empty("solver-error", err instanceof Error ? err.message : String(err)),
      solveMs: Date.now() - solveStart,
    };
  }
}

/** Turns x values into a slot assignment (locked cards to their slots, others by item ID). */
function decode(
  p: CompiledProblem,
  xv: Float64Array,
  xCols: ReadonlyMap<number, readonly { g: number; col: number }[]>,
  groups: readonly { position: string; slots: number[] }[],
  lockedByPos: ReadonlyMap<number, number>,
  wc: number,
): SearchSolution | null {
  const nSlots = p.slots.length;
  const assignment = new Array<number>(nSlots).fill(-1);
  const chosenByGroup = groups.map(() => [] as number[]);
  for (const [ci, cols] of xCols) {
    for (const x of cols) if ((xv[x.col] ?? 0) > 0.5) chosenByGroup[x.g]?.push(ci);
  }
  for (const [ci, si] of lockedByPos)
    if ((chosenByGroup[groups.findIndex((g) => g.slots.includes(si))] ?? []).includes(ci))
      assignment[si] = ci;
  groups.forEach((g, gi) => {
    const free = (chosenByGroup[gi] ?? [])
      .filter((ci) => !assignment.includes(ci))
      .sort((a, b) => (p.cards[a]?.itemId ?? 0) - (p.cards[b]?.itemId ?? 0));
    for (const si of g.slots) if (assignment[si] === -1) assignment[si] = free.shift() ?? -1;
  });
  if (assignment.some((ci) => ci < 0) || new Set(assignment).size !== nSlots) return null;
  const v = assignmentValue(p, assignment, wc);
  if (Number.isNaN(v.scoreSum)) return null;
  return { assignment, ...v };
}

/**
 * The complete variable vector implied by a lineup (slot assignment), using the
 * true counts exactly as the Phase 3 engine computes them. Used as a warm start,
 * and by tests to check that the formulation admits exactly the true values.
 */
export function consistentVector(
  p: CompiledProblem,
  built: BuiltModel,
  assignment: readonly number[],
): Float64Array {
  const { model, xCols, groupOfSlot, zCols, chemCols, rCol, wCols, levelCols } = built;
  const v = new Float64Array(model.numCols);
  for (let j = 0; j < model.numCols; j++) v[j] = model.colLower[j] ?? 0;
  assignment.forEach((ci, si) => {
    const x = (xCols.get(ci) ?? []).find((c) => c.g === groupOfSlot[si]);
    if (x) v[x.col] = 1;
  });
  const selected = new Set(assignment);
  const counts = {
    club: new Map<number, number>(),
    league: new Map<number, number>(),
    nation: new Map<number, number>(),
  };
  const add = (m: Map<number, number>, k: number, n: number) => {
    if (k >= 0 && n !== 0) m.set(k, (m.get(k) ?? 0) + n);
  };
  const represented = new Set<number>();
  for (const ci of assignment) {
    const c = p.cards[ci];
    if (c && c.league >= 0) represented.add(c.league);
  }
  for (const ci of assignment) {
    const c = p.cards[ci];
    if (!c) continue;
    add(counts.club, c.club, c.clubC);
    add(counts.league, c.league, c.leagueC);
    add(counts.nation, c.nation, c.nationC);
    if (c.everyC > 0) for (const l of represented) add(counts.league, l, c.everyC);
  }
  for (const [l, r] of rCol) v[r] = represented.has(l) ? 1 : 0;
  for (const w of wCols) v[w.w] = selected.has(w.icon) && represented.has(w.league) ? 1 : 0;
  const mg = p.manager;
  if (mg && p.managerMode === "threshold-count") {
    add(counts.league, mg.league, 1);
    add(counts.nation, mg.nation, 1);
  }
  const thr = {
    club: thresholdsOf(p.tiers.club),
    league: thresholdsOf(p.tiers.league),
    nation: thresholdsOf(p.tiers.nation),
  };
  for (const [key, zs] of zCols) {
    const [dim, idText] = key.split(":") as ["club" | "league" | "nation", string];
    const n = counts[dim].get(Number(idText)) ?? 0;
    zs.forEach((z, k) => {
      if ((model.colLower[z] ?? 0) === (model.colUpper[z] ?? 1)) return;
      v[z] = n >= (thr[dim][k] ?? Infinity) ? 1 : 0;
    });
  }
  for (const [ci, cc] of chemCols) {
    const S = cc.zs.reduce((n, z) => n + (v[z] ?? 0), 0) + cc.share;
    v[cc.u] = S >= 3 ? 1 : 0;
    v[cc.chem] = selected.has(ci) ? Math.min(3, S) : 0;
  }
  const slotOf = new Map(assignment.map((ci, si) => [ci, si]));
  for (const [ci, lc] of levelCols) {
    const chem = v[chemCols.get(ci)?.chem ?? -1] ?? 0;
    lc.e.forEach((e, i) => (v[e] = chem >= i + 1 ? 1 : 0));
    const si = slotOf.get(ci);
    for (const w of lc.w)
      v[w.col] = si !== undefined && groupOfSlot[si] === w.g && chem >= w.k ? 1 : 0;
  }
  return v;
}

/** Rows violated by a vector (activity outside [lower, upper] beyond `tol`). */
export function violatedRows(built: BuiltModel, v: Float64Array, tol = 1e-9): number[] {
  const { matrix, rowLower, rowUpper } = built.model;
  const out: number[] = [];
  for (let r = 0; r < matrix.numRows; r++) {
    let a = 0;
    for (let k = matrix.starts[r] ?? 0; k < (matrix.starts[r + 1] ?? 0); k++) {
      a += (matrix.values[k] ?? 0) * (v[matrix.indices[k] ?? 0] ?? 0);
    }
    if (a < (rowLower[r] ?? -Infinity) - tol || a > (rowUpper[r] ?? Infinity) + tol) out.push(r);
  }
  return out;
}
