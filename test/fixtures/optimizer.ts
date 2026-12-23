/**
 * Synthetic optimizer fixtures and an independent brute-force reference.
 *
 * The reference enumerates every assignment of cards to slots (no bounds, no
 * pruning beyond hard constraints) and scores each with the Phase 4 scorer and
 * the Phase 3 chemistry engine. It shares no code with the solver.
 */
import type { ChemistryStyle, ChemistryStyleTable } from "../../src/scoring/chemistryStyles.js";
import { calculateChemistry } from "../../src/chemistry/engine.js";
import { getFormation } from "../../src/chemistry/formations.js";
import { FC27_RULESET } from "../../src/chemistry/rules.js";
import type { ChemistryProfile, Formation, Manager } from "../../src/chemistry/types.js";
import type { OptimizeRequest, OptimizerCard } from "../../src/optimizer/types.js";
import { adjustedModeScore, scorePlayer } from "../../src/scoring/engine.js";
import { BALANCED } from "../../src/scoring/profiles.js";
import type { ScoringPosition } from "../../src/scoring/types.js";

let seq = 0;

export interface CardSpec {
  positions: string[];
  /** All six face values (so the baseline score equals this at every outfield position). */
  value?: number;
  face?: [number, number, number, number, number, number];
  club?: number;
  league?: number;
  nation?: number;
  assetId?: number;
  itemId?: number;
  rating?: number;
  profile?: ChemistryProfile;
  loan?: OptimizerCard["loan"];
}

export function oc(spec: CardSpec): OptimizerCard {
  seq++;
  const itemId = spec.itemId ?? 10_000 + seq;
  const gk = spec.positions.includes("GK");
  const [a, b, c, d, e, f] = spec.face ?? Array<number>(6).fill(spec.value ?? 80);
  return {
    itemId,
    assetId: spec.assetId ?? 70_000 + seq,
    rating: spec.rating ?? spec.value ?? 80,
    chemistry: {
      origin: "snapshot",
      itemId,
      assetId: spec.assetId ?? 70_000 + seq,
      clubId: spec.club ?? 1_000 + seq,
      leagueId: spec.league ?? 2_000 + seq,
      nationId: spec.nation ?? 3_000 + seq,
      genderCode: 0,
      eligiblePositions: spec.positions,
      profile: spec.profile ?? { classification: "standard", basis: "declared" },
      loan: spec.loan ? { type: null, ...spec.loan } : null,
    },
    scoring: {
      itemId,
      rating: spec.rating ?? spec.value ?? 80,
      eligiblePositions: spec.positions,
      face: gk
        ? {
            kind: "goalkeeper",
            diving: a ?? 80,
            handling: b ?? 80,
            kicking: c ?? 80,
            reflexes: d ?? 80,
            speed: e ?? 80,
            positioning: f ?? 80,
          }
        : {
            kind: "outfield",
            pace: a ?? 80,
            shooting: b ?? 80,
            passing: c ?? 80,
            dribbling: d ?? 80,
            defending: e ?? 80,
            physical: f ?? 80,
          },
      detailed: null,
      playStyles: { base: [], plus: [] },
      roles: { plus: [], plusPlus: [] },
      skillMoves: null,
      weakFoot: null,
      heightCm: null,
    },
    loan: spec.loan ?? null,
  };
}

export const F433 = (): Formation => {
  const f = getFormation("4-3-3");
  if (!f) throw new Error("4-3-3 missing");
  return f;
};

export function request(
  cards: OptimizerCard[],
  extra: Partial<OptimizeRequest> = {},
): OptimizeRequest {
  return {
    cards,
    formations: [F433()],
    scoringProfile: BALANCED,
    objective: { mode: "balanced" },
    nowEpochSeconds: 1_800_000_000,
    ruleset: FC27_RULESET,
    limits: { timeMs: 60_000 },
    ...extra,
  };
}

export interface BruteOptions {
  wc: number;
  minChemistry?: number;
  manager?: Manager | null;
  locked?: number[];
  positionLocks?: { itemId: number; slotId: string }[];
  allowLoans?: boolean;
  scoreSource?: "baseline" | "rating";
  ruleset?: typeof FC27_RULESET;
  affiliations?: number[][];
  /**
   * Chemistry-adjusted objective: each starter is scored at the chemistry the
   * Phase 3 engine gives them (scorePlayer with chemistryLevel); wc must be 0.
   */
  adjusted?: "baseline" | "enhanced-conservative";
  /**
   * With `adjusted`: also try every style of this table on every starter (as
   * an engine style override, independent of the recommendation code) and
   * keep the best: the "optimize" style policy, by explicit enumeration.
   */
  optimizeStyles?: ChemistryStyleTable;
  /** Transfers: cards with `purchase` cost their price; sets over the budget are dropped. */
  budget?: { coins: number; maxPurchases: number };
}

export interface BruteResult {
  /** Best objective per distinct card set, best first (spend: market coins and purchases). */
  sets: {
    ids: string;
    objective: number;
    chemistry: number;
    mean: number;
    coins: number;
    purchases: number;
  }[];
}

/** Exhaustive reference: every assignment, scored independently. */
export function bruteForce(
  cards: OptimizerCard[],
  formation: Formation,
  o: BruteOptions,
): BruteResult {
  const slots = formation.slots;
  const usable = cards.filter((c) => o.allowLoans === true || c.loan === null);
  const score = (c: OptimizerCard, pos: string): number | null => {
    if (!c.chemistry.eligiblePositions.includes(pos)) return null;
    if (o.scoreSource === "rating") return c.rating;
    return scorePlayer(c.scoring, pos as ScoringPosition, BALANCED).baselineScore;
  };
  const best = new Map<
    string,
    { objective: number; chemistry: number; mean: number; coins: number; purchases: number }
  >();
  const chosen: OptimizerCard[] = [];
  const rec = (i: number, sum: number) => {
    if (i === slots.length) {
      const ids = chosen.map((c) => c.itemId);
      for (const id of o.locked ?? []) if (!ids.includes(id)) return;
      const lineup = {
        formation,
        assignments: slots.map((s, k) => ({
          slotId: s.id,
          card: chosen[k]?.chemistry ?? (chosen[0] as unknown as OptimizerCard).chemistry,
        })),
        substitutes: [],
        reserves: [],
      };
      const result = calculateChemistry(lineup, {
        ruleset: o.ruleset ?? FC27_RULESET,
        manager: o.manager ?? null,
        affiliations: o.affiliations ?? [],
      });
      const chem = result.total;
      if (chem < (o.minChemistry ?? 0)) return;
      const bought = chosen.filter((c) => c.purchase !== undefined);
      const coins = bought.reduce((n, c) => n + (c.purchase?.price ?? 0), 0);
      if (o.budget && (coins > o.budget.coins || bought.length > o.budget.maxPurchases)) return;
      let total = sum;
      if (o.adjusted) {
        const mode = o.adjusted;
        total = 0;
        slots.forEach((slot, k) => {
          const c = chosen[k];
          const level = result.players.find((pl) => pl.slotId === slot.id)?.points ?? 0;
          if (!c) return;
          const at = (styleOverride?: ChemistryStyle) =>
            adjustedModeScore(
              scorePlayer(c.scoring, slot.position as ScoringPosition, BALANCED, {
                chemistryLevel: level as 0 | 1 | 2 | 3,
                ...(styleOverride ? { styleOverride } : {}),
              }),
              mode,
            ) ?? NaN;
          let v = at();
          // A style of the wrong kind boosts nothing (scores the unadjusted value), so
          // trying every style is the same maximum as trying the compatible ones.
          for (const st of o.optimizeStyles?.styles ?? []) v = Math.max(v, at(st));
          total += v;
        });
      }
      const mean = total / slots.length;
      const objective = mean + o.wc * chem;
      const key = [...ids].sort((x, y) => x - y).join(",");
      const prev = best.get(key);
      if (!prev || objective > prev.objective)
        best.set(key, { objective, chemistry: chem, mean, coins, purchases: bought.length });
      return;
    }
    const slot = slots[i];
    if (!slot) return;
    const lock = o.positionLocks?.find((l) => l.slotId === slot.id);
    for (const c of usable) {
      if (lock && c.itemId !== lock.itemId) continue;
      if (!lock && o.positionLocks?.some((l) => l.itemId === c.itemId)) continue;
      if (chosen.some((x) => x.itemId === c.itemId || x.assetId === c.assetId)) continue;
      const s = score(c, slot.position);
      if (s === null) continue;
      chosen.push(c);
      rec(i + 1, sum + s);
      chosen.pop();
    }
  };
  rec(0, 0);
  const sets = [...best.entries()]
    .map(([ids, v]) => ({ ids, ...v }))
    .sort((a, b) => b.objective - a.objective || a.ids.localeCompare(b.ids));
  return { sets };
}

/** Deterministic pseudo-random generator. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/**
 * A small random 4-3-3 pool (~16 cards) with overlapping clubs, leagues and
 * nations, small enough to enumerate exhaustively.
 */
export function smallPool(seed: number): OptimizerCard[] {
  const r = rng(seed);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)] as T;
  const face = (): [number, number, number, number, number, number] =>
    [0, 0, 0, 0, 0, 0].map(() => 70 + Math.floor(r() * 25)) as [
      number,
      number,
      number,
      number,
      number,
      number,
    ];
  const layout: string[][] = [
    ["GK"],
    ["GK"],
    ["LB"],
    ["LB", "RB"],
    ["RB"],
    ["CB"],
    ["CB"],
    ["CB"],
    ["CM"],
    ["CM"],
    ["CM", "CDM"],
    ["CM"],
    ["LW", "ST"],
    ["ST"],
    ["RW", "ST"],
    ["LW", "RW"],
  ];
  return layout.map((positions) =>
    oc({
      positions,
      face: face(),
      club: pick([1, 2, 3, 4, 5, 6]),
      league: pick([10, 10, 11, 12]),
      nation: pick([20, 21, 21, 22, 23]),
    }),
  );
}

/** Sequential diversity reference: each next set is the best one differing by ≥ k from all chosen. */
export function diverseTop(sets: BruteResult["sets"], n: number, k: number): BruteResult["sets"] {
  const out: BruteResult["sets"] = [];
  for (const s of sets) {
    const ids = s.ids.split(",");
    if (out.every((o) => ids.filter((id) => !o.ids.split(",").includes(id)).length >= k))
      out.push(s);
    if (out.length >= n) break;
  }
  return out;
}
