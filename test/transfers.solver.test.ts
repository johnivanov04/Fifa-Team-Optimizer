/**
 * Transfer optimization (Phase 7A): both solvers, with a budget over market
 * candidates, against exhaustive enumeration (no shared code), plus the
 * tie-breaking, monotonicity and constraint cases.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { loadHighs, type HighsInstance } from "../src/optimizer/highs.js";
import { optimizeLineups } from "../src/optimizer/optimize.js";
import { decodeSpendKey, spendKey } from "../src/optimizer/search.js";
import type { OptimizerCard, SolverChoice } from "../src/optimizer/types.js";
import {
  frontierMetrics,
  planTransfers,
  priceSensitivity,
  runTransferPlan,
  transferFrontier,
  TRANSFER_TIE,
  type TransferConfig,
  type TransferPlan,
  type TransferStage,
} from "../src/transfers/plan.js";
import { budgetedPrice } from "../src/transfers/market.js";
import { BALANCED } from "../src/scoring/profiles.js";
import { findStyle } from "../src/scoring/chemistryStyles.js";
import type { DetailedAttributes } from "../src/metadata/model.js";
import { ALL_ROUND, GLOVE, richStyleTable, STRIKER, WALL } from "./fixtures/chemistryStyles.js";
import { consistentDetailed } from "./fixtures/enhancedClub.js";
import { FC27_RULESET } from "../src/chemistry/rules.js";
import {
  bruteForce,
  F433,
  oc,
  rng,
  smallPool,
  type BruteOptions,
  type CardSpec,
} from "./fixtures/optimizer.js";

let highs: HighsInstance;
beforeAll(async () => {
  highs = await loadHighs();
});

let key = 0;
/** A market candidate: negative solver key, origin "market", a quoted price. */
function mc(spec: CardSpec, price: number): OptimizerCard {
  key--;
  const c = oc({ ...spec, itemId: key });
  return {
    ...c,
    chemistry: { ...c.chemistry, origin: "market", itemId: null },
    scoring: { ...c.scoring, itemId: null },
    purchase: { price },
  };
}

const config = (solver: SolverChoice, extra: Partial<TransferConfig> = {}): TransferConfig => ({
  formations: [F433()],
  scoringProfile: BALANCED,
  objective: { mode: "balanced" },
  nowEpochSeconds: 1_800_000_000,
  ruleset: FC27_RULESET,
  limits: { timeMs: 60_000 },
  solver,
  highs,
  ...extra,
});

/** The reference plan: best objective, then (within TRANSFER_TIE) least coins, then fewest purchases. */
function reference(
  owned: OptimizerCard[],
  market: OptimizerCard[],
  o: BruteOptions & { budget: { coins: number; maxPurchases: number } },
) {
  const sets = bruteForce([...owned, ...market], F433(), o).sets;
  const top = sets[0];
  if (!top) return null;
  const near = sets.filter((s) => s.objective >= top.objective - TRANSFER_TIE);
  near.sort(
    (a, b) =>
      12 * a.coins + a.purchases - (12 * b.coins + b.purchases) || b.objective - a.objective,
  );
  return { best: top, cheapest: near[0] ?? top };
}

/** A random club (16 owned cards) and five candidates, some duplicating owned players. */
function transferPool(seed: number) {
  const r = rng(seed * 7919);
  const owned = smallPool(seed);
  const face = (): [number, number, number, number, number, number] =>
    [0, 0, 0, 0, 0, 0].map(() => 74 + Math.floor(r() * 24)) as [
      number,
      number,
      number,
      number,
      number,
      number,
    ];
  const positions = [["ST"], ["CB"], ["CM", "CDM"], ["GK"], ["LW", "RW"], ["RB", "LB"]];
  const market = Array.from({ length: 5 }, (_, i) => {
    const dup = i === 0 ? owned[Math.floor(r() * owned.length)] : undefined;
    return mc(
      {
        positions: dup ? [...dup.chemistry.eligiblePositions] : (positions[i % 6] ?? ["ST"]),
        face: face(),
        club: [1, 2, 3, 4, 5, 6][Math.floor(r() * 6)] ?? 1,
        league: [10, 10, 11, 12][Math.floor(r() * 4)] ?? 10,
        nation: [20, 21, 22, 23][Math.floor(r() * 4)] ?? 20,
        ...(dup ? { assetId: dup.assetId } : {}),
      },
      1000 * (5 + Math.floor(r() * 60)),
    );
  });
  return { owned, market };
}

describe("transfer plans match exhaustive enumeration", () => {
  const cases: { seed: number; coins: number; maxPurchases: number; minChemistry: number }[] = [
    { seed: 1, coins: 60_000, maxPurchases: 2, minChemistry: 0 },
    { seed: 2, coins: 30_000, maxPurchases: 3, minChemistry: 0 },
    { seed: 3, coins: 150_000, maxPurchases: 5, minChemistry: 0 },
    { seed: 4, coins: 0, maxPurchases: 3, minChemistry: 0 },
    { seed: 5, coins: 90_000, maxPurchases: 1, minChemistry: 10 },
    { seed: 6, coins: 45_000, maxPurchases: 4, minChemistry: 15 },
  ];
  for (const solver of ["branch-and-bound", "highs"] as const) {
    for (const c of cases) {
      it(`${solver}, seed ${String(c.seed)}: budget ${String(c.coins)}, ≤${String(c.maxPurchases)} purchases, min chem ${String(c.minChemistry)}`, () => {
        const { owned, market } = transferPool(c.seed);
        const budget = { coins: c.coins, maxPurchases: c.maxPurchases };
        const ref = reference(owned, market, {
          wc: 5 / 33,
          minChemistry: c.minChemistry,
          budget,
        });
        const plan = planTransfers({
          config: config(solver, { minChemistry: c.minChemistry }),
          owned,
          market,
          budget,
        });
        if (!ref) {
          expect(plan.status).toBe("infeasible");
          return;
        }
        expect(plan.status).toBe("optimal");
        expect(plan.checks.every((x) => x.ok)).toBe(true);
        expect(plan.proposed?.objective).toBeCloseTo(ref.best.objective, 6);
        expect(plan.spend.coins).toBe(ref.cheapest.coins);
        expect(plan.spend.purchases).toBe(ref.cheapest.purchases);
        expect(plan.spend.coins).toBeLessThanOrEqual(c.coins);
        expect(plan.spend.remaining).toBe(c.coins - plan.spend.coins);
        // Only selected candidates are charged, each once.
        expect(plan.purchases.reduce((n, p) => n + p.price, 0)).toBe(plan.spend.coins);
        expect(new Set(plan.purchases.map((p) => p.key)).size).toBe(plan.purchases.length);
      });
    }
  }

  it("with identical twins at different prices, both solvers pick the cheapest optimum", () => {
    for (const seed of [21, 22, 23]) {
      const { owned, market } = transferPool(seed);
      // Each of the first three candidates gets a twin: same card, another player, other price.
      const twins = market.slice(0, 3).map((c, i) => {
        key--;
        return {
          ...c,
          itemId: key,
          assetId: c.assetId + 500_000,
          chemistry: { ...c.chemistry, assetId: c.assetId + 500_000 },
          purchase: { price: (c.purchase?.price ?? 0) + (i % 2 === 0 ? -1000 : 1000) },
        };
      });
      const all = [...market.slice(0, 3), ...twins];
      const budget = { coins: 120_000, maxPurchases: 3 };
      const ref = reference(owned, all, { wc: 5 / 33, budget });
      for (const solver of ["branch-and-bound", "highs"] as const) {
        const plan = planTransfers({ config: config(solver), owned, market: all, budget });
        expect(plan.proposed?.objective).toBeCloseTo(ref?.best.objective ?? NaN, 6);
        expect(plan.spend.coins).toBe(ref?.cheapest.coins);
        expect(plan.spend.purchases).toBe(ref?.cheapest.purchases);
      }
    }
  });

  it("the chemistry-adjusted objective with a budget matches enumeration (both style policies)", () => {
    const table = richStyleTable();
    const styled = (c: OptimizerCard, styleId: number | null): OptimizerCard => {
      const f = c.scoring.face;
      const detailed: DetailedAttributes =
        f.kind === "outfield"
          ? consistentDetailed(
              [f.pace, f.shooting, f.passing, f.dribbling, f.defending, f.physical],
              3,
            )
          : {
              gkDiving: f.diving,
              gkHandling: f.handling,
              gkKicking: f.kicking,
              gkReflexes: f.reflexes,
              gkPositioning: f.positioning,
            };
      return {
        ...c,
        scoring: {
          ...c.scoring,
          chemistryStyle: {
            tableId: table.id,
            maxAttribute: table.maxAttribute,
            styleId,
            style: findStyle(table, styleId),
            detailed,
          },
        },
      };
    };
    // One seed: enumerating every style of every starter is slow (about a minute).
    for (const seed of [31]) {
      const pool = transferPool(seed);
      const owned = pool.owned.map((c, i) =>
        styled(
          c,
          c.scoring.face.kind === "goalkeeper"
            ? GLOVE
            : ([STRIKER, WALL, ALL_ROUND][i % 3] ?? null),
        ),
      );
      // Listings with a recorded style keep it; the others assume none (no boosts when equipped).
      const market = pool.market.map((c, i) =>
        styled(c, i % 2 === 0 || c.scoring.face.kind === "goalkeeper" ? null : STRIKER),
      );
      const budget = { coins: 100_000, maxPurchases: 2 };
      for (const policy of ["equipped", "optimize"] as const) {
        const ref = reference(owned, market, {
          wc: 0,
          adjusted: "baseline",
          budget,
          ...(policy === "optimize" ? { optimizeStyles: table } : {}),
        });
        for (const solver of ["branch-and-bound", "highs"] as const) {
          const plan = planTransfers({
            config: config(solver, {
              objective: { mode: "chemistry-adjusted" },
              chemistryStyles: table,
              stylePolicy: policy,
            }),
            owned,
            market,
            budget,
          });
          expect(plan.status, `${policy} ${solver}`).toBe("optimal");
          expect(plan.checks.every((x) => x.ok)).toBe(true);
          expect(plan.proposed?.objective).toBeCloseTo(ref?.best.objective ?? NaN, 6);
          expect(plan.spend.coins).toBe(ref?.cheapest.coins);
          // Known listing style, unknown listing style, or a hypothetical recommendation.
          for (const b of plan.purchases) {
            const listing = market.find((c) => c.itemId === b.key)?.scoring.chemistryStyle?.styleId;
            expect(b.style.listingStyleId).toBe(listing ?? null);
            if (policy === "optimize") expect(b.style.basis).toBe("hypothetical");
            else expect(b.style.basis).toBe(listing == null ? "unknown" : "listing");
          }
        }
      }
    }
  }, 300_000);
});

describe("transfer plan cases", () => {
  const base = () => {
    // Exactly eleven owned starters (one per slot) plus a bench CB of the same value.
    const pos = ["GK", "LB", "CB", "CB", "RB", "CM", "CM", "CM", "LW", "ST", "RW"];
    const owned = pos.map((p) =>
      oc({ positions: [p], value: 80, club: 1, league: 10, nation: 20 }),
    );
    return { owned };
  };

  it("zero budget and no beneficial purchase both spend nothing", () => {
    const { owned } = base();
    const worse = mc({ positions: ["ST"], value: 70, club: 1, league: 10, nation: 20 }, 1000);
    for (const coins of [0, 1_000_000]) {
      const plan = planTransfers({
        config: config("highs"),
        owned,
        market: [worse],
        budget: { coins, maxPurchases: 3 },
      });
      expect(plan.status).toBe("optimal");
      expect(plan.purchases).toEqual([]);
      expect(plan.spend.coins).toBe(0);
      expect(plan.change.objective).toBeCloseTo(0, 12);
      expect(plan.change.averagePer10k).toBeNull();
      expect(plan.proof).toEqual({ objective: "proven", cheapest: "nothing-bought" });
      expect(plan.purchases.every((b) => b.style.basis === "not-used")).toBe(true);
      expect(plan.displaced).toEqual([]);
    }
  });

  it("buys exactly at the budget boundary, not one coin over", () => {
    const { owned } = base();
    const star = mc({ positions: ["ST"], value: 95, club: 1, league: 10, nation: 20 }, 50_000);
    const at = planTransfers({
      config: config("branch-and-bound"),
      owned,
      market: [star],
      budget: { coins: 50_000, maxPurchases: 1 },
    });
    expect(at.purchases.map((p) => p.key)).toEqual([star.itemId]);
    expect(at.spend.remaining).toBe(0);
    expect(at.displaced).toHaveLength(1);
    const below = planTransfers({
      config: config("branch-and-bound"),
      owned,
      market: [star],
      budget: { coins: 49_999, maxPurchases: 1 },
    });
    expect(below.purchases).toEqual([]);
  });

  it("equal objectives: the cheaper plan, then the one with fewer purchases", () => {
    const { owned } = base();
    // Two identical upgrades at different prices.
    const dear = mc({ positions: ["ST"], value: 90, club: 1, league: 10, nation: 20 }, 40_000);
    const cheap = mc({ positions: ["ST"], value: 90, club: 1, league: 10, nation: 20 }, 30_000);
    for (const solver of ["branch-and-bound", "highs"] as const) {
      const plan = planTransfers({
        config: config(solver),
        owned,
        market: [dear, cheap],
        budget: { coins: 100_000, maxPurchases: 2 },
      });
      expect(plan.purchases.map((p) => p.key)).toEqual([cheap.itemId]);
      expect(plan.spend.coins).toBe(30_000);
    }
  });

  it("duplicate players: never two versions of one player, owned or bought", () => {
    const { owned } = base();
    const st = owned[9];
    if (!st) throw new Error("fixture");
    const sameSt = mc(
      { positions: ["ST", "RW"], value: 92, club: 1, league: 10, nation: 20, assetId: st.assetId },
      10_000,
    );
    const twin = mc(
      { positions: ["LW"], value: 93, club: 1, league: 10, nation: 20, assetId: st.assetId },
      10_000,
    );
    const plan = planTransfers({
      config: config("highs"),
      owned,
      market: [sameSt, twin],
      budget: { coins: 100_000, maxPurchases: 3 },
    });
    const assets = plan.proposed?.slots.map(
      (s) => [...owned, sameSt, twin].find((c) => c.itemId === s.itemId)?.assetId,
    );
    expect(new Set(assets).size).toBe(11);
    expect(plan.checks.find((c) => c.name === "one version per player")?.ok).toBe(true);
  });

  it("chemistry decides the value of a purchase", () => {
    const { owned } = base();
    // Same quality; only one links with the club's league and nation.
    const linked = mc({ positions: ["ST"], value: 86, club: 1, league: 10, nation: 20 }, 20_000);
    const loner = mc({ positions: ["ST"], value: 86, club: 99, league: 99, nation: 99 }, 10_000);
    const plan = planTransfers({
      config: config("highs"),
      owned,
      market: [linked, loner],
      budget: { coins: 50_000, maxPurchases: 1 },
    });
    expect(plan.purchases.map((p) => p.key)).toEqual([linked.itemId]);
    const quality = planTransfers({
      config: config("highs", { objective: { mode: "quality" } }),
      owned,
      market: [linked, loner],
      budget: { coins: 50_000, maxPurchases: 1 },
    });
    // Without chemistry in the objective the cheaper equal-quality card wins.
    expect(quality.purchases.map((p) => p.key)).toEqual([loner.itemId]);
  });

  it("moves owned players when a purchase fits better elsewhere", () => {
    const pos = ["GK", "LB", "CB", "CB", "RB", "CM", "CM", "CM", "LW", "ST", "RW"];
    const owned = pos.map((p) =>
      oc({
        positions: p === "LW" ? ["LW", "ST"] : [p],
        value: p === "LW" ? 88 : 80,
        club: 1,
        league: 10,
        nation: 20,
      }),
    );
    const winger = mc({ positions: ["LW"], value: 87, club: 1, league: 10, nation: 20 }, 5_000);
    const plan = planTransfers({
      config: config("highs"),
      owned,
      market: [winger],
      budget: { coins: 10_000, maxPurchases: 1 },
    });
    // The versatile LW moves to ST, the bought LW takes the wing, the old ST is displaced.
    expect(plan.purchases.map((p) => p.slotId)).toEqual(["LW"]);
    expect(plan.moved).toEqual([{ itemId: owned[8]?.itemId, from: "LW", to: "ST" }]);
    expect(plan.displaced).toEqual([owned[9]?.itemId]);
  });

  it("locks, exclusions and the purchase limit are kept", () => {
    const { owned } = base();
    const stars = ["ST", "CB", "CM"].map((p) =>
      mc({ positions: [p], value: 95, club: 1, league: 10, nation: 20 }, 10_000),
    );
    const st = owned[9]?.itemId ?? 0;
    const plan = planTransfers({
      config: config("branch-and-bound", { lockedItems: [st] }),
      owned,
      market: stars,
      budget: { coins: 100_000, maxPurchases: 2 },
    });
    expect(plan.proposed?.slots.some((s) => s.itemId === st)).toBe(true);
    expect(plan.purchases).toHaveLength(2);
    expect(plan.purchases.map((p) => p.position).sort()).toEqual(["CB", "CM"]);
  });

  it("an infeasible chemistry minimum is reported, not relaxed", () => {
    const { owned } = base();
    const plan = planTransfers({
      config: config("highs", { minChemistry: 33 }),
      owned: owned.map((c, i) => ({
        ...c,
        chemistry: { ...c.chemistry, clubId: 100 + i, leagueId: 200 + i, nationId: 300 + i },
      })),
      market: [mc({ positions: ["ST"], value: 90 }, 1000)],
      budget: { coins: 10_000, maxPurchases: 1 },
    });
    expect(plan.status).toBe("infeasible");
    expect(plan.proposed).toBeNull();
  });

  it("a candidate with an owned item ID or a bad price is refused", () => {
    const { owned } = base();
    const good = mc({ positions: ["ST"], value: 90 }, 1000);
    for (const bad of [
      { ...good, itemId: 5 },
      { ...good, purchase: { price: -1 } },
      { ...good, purchase: { price: 10.5 } },
      // A zero price is never a valid quote (an unknown price is never 0).
      { ...good, purchase: { price: 0 } },
      // The quote may not exceed the budgeted (buffered) price.
      { ...good, purchase: { price: 1000, quoted: 1001 } },
    ]) {
      const r = optimizeLineups({
        ...config("highs"),
        cards: [...owned, bad],
        budget: { coins: 10_000, maxPurchases: 1 },
      });
      expect(r.status).toBe("invalid-request");
    }
    expect(
      optimizeLineups({ ...config("highs"), cards: [...owned, good] }).problems.join(" "),
    ).toMatch(/need a budget/);
  });
});

describe("fallbacks, proof status and time limits", () => {
  const eleven = (pos: string[]) =>
    pos.map((p) => oc({ positions: [p], value: 80, club: 1, league: 10, nation: 20 }));
  const XI = ["GK", "LB", "CB", "CB", "RB", "CM", "CM", "CM", "LW", "ST", "RW"];

  it("a search stopped before the maximize stage keeps the known owned-only XI", () => {
    const owned = eleven(XI);
    const star = mc({ positions: ["ST"], value: 95, club: 1, league: 10, nation: 20 }, 50_000);
    let stop = false;
    const stages: TransferStage[] = [];
    const plan = planTransfers({
      config: config("highs", { shouldStop: () => stop }),
      owned,
      market: [star],
      budget: { coins: 100_000, maxPurchases: 1 },
      onStage: (s) => {
        stages.push(s);
        if (s === "maximize") stop = true;
      },
    });
    expect(stages).toEqual(["owned-only", "maximize"]);
    expect(plan.cancelled).toBe(true);
    expect(plan.status).toBe("feasible");
    expect(plan.proof.objective).toBe("not-proven");
    expect(plan.source).toBe("owned-only fallback");
    expect(plan.purchases).toEqual([]);
    expect(plan.proposed?.objective).toBeCloseTo(plan.original?.objective ?? NaN, 12);
    expect(plan.checks.every((c) => c.ok)).toBe(true);
  });

  it("an unproven cheapest stage is reported as such, even when the objective is proven", () => {
    const owned = eleven(XI);
    // Two equally good strikers: the cheaper one is the lexicographic optimum.
    const dear = mc({ positions: ["ST"], value: 95, club: 1, league: 10, nation: 20 }, 60_000);
    const cheap = mc({ positions: ["ST"], value: 95, club: 1, league: 10, nation: 20 }, 40_000);
    let stop = false;
    const plan = planTransfers({
      config: config("highs", { shouldStop: () => stop }),
      owned,
      market: [dear, cheap],
      budget: { coins: 100_000, maxPurchases: 1 },
      onStage: (s) => {
        if (s === "cheapest") stop = true;
      },
    });
    expect(plan.proof.objective).toBe("proven");
    if (plan.spend.coins > 0) {
      // The cheapest stage was stopped: the plan is valid but not proven cheapest.
      expect(plan.proof.cheapest).toBe("not-proven");
      expect(plan.status).toBe("feasible");
    } else expect(plan.proof.cheapest).toBe("nothing-bought");
    expect(plan.checks.every((c) => c.ok)).toBe(true);
    // Unstopped, the same pool is proven optimal and buys the cheaper twin.
    const full = planTransfers({
      config: config("highs"),
      owned,
      market: [dear, cheap],
      budget: { coins: 100_000, maxPurchases: 1 },
    });
    expect(full.status).toBe("optimal");
    expect(full.proof).toEqual({ objective: "proven", cheapest: "proven" });
    expect(full.spend.coins).toBe(40_000);
  });

  it("cut-short searches never recommend less than the owned-only XI", () => {
    for (const seed of [41, 42, 43, 44]) {
      const { owned, market } = transferPool(seed);
      const original = planTransfers({
        config: config("highs"),
        owned,
        market: [],
        budget: { coins: 0, maxPurchases: 0 },
      }).proposed;
      const plan = planTransfers({
        config: config("branch-and-bound", { limits: { timeMs: 60_000, maxNodes: 1 } }),
        owned,
        market,
        budget: { coins: 80_000, maxPurchases: 3 },
      });
      expect(plan.proposed?.objective ?? -Infinity).toBeGreaterThanOrEqual(
        (original?.objective ?? Infinity) - TRANSFER_TIE,
      );
      expect(plan.checks.every((c) => c.ok)).toBe(true);
      if (plan.status === "optimal") expect(plan.proof.objective).toBe("proven");
      else expect(plan.status).toBe("feasible");
    }
  });

  it("no owned-only XI exists: there is no comparison, and the plan says so", () => {
    const owned = eleven(XI.filter((p) => p !== "GK").concat(["CB"]));
    const keeper = mc({ positions: ["GK"], value: 85, club: 1, league: 10, nation: 20 }, 20_000);
    const plan = planTransfers({
      config: config("highs"),
      owned,
      market: [keeper],
      budget: { coins: 50_000, maxPurchases: 1 },
    });
    expect(plan.originalStatus).toBe("infeasible");
    expect(plan.original).toBeNull();
    expect(plan.change.objective).toBeNull();
    expect(plan.change.averagePer10k).toBeNull();
    expect(plan.displaced).toEqual([]);
    expect(plan.purchases.map((b) => b.key)).toEqual([keeper.itemId]);
    expect(plan.warnings.join(" ")).toMatch(/No owned-only XI meets these constraints/);
  });

  it("stages share one limit, in order, and report where the time went", () => {
    const { owned, market } = transferPool(16);
    const stages: TransferStage[] = [];
    const plan = planTransfers({
      config: config("highs"),
      owned,
      market,
      budget: { coins: 80_000, maxPurchases: 3 },
      timeMs: 4_000,
      onStage: (s) => stages.push(s),
    });
    expect(stages[0]).toBe("owned-only");
    expect(stages[1]).toBe("maximize");
    // Allowances overlap (unused time rolls forward), but none exceeds what was left,
    // and the whole plan fits the one limit.
    expect(plan.phases.ownedOnly?.limitMs).toBeLessThanOrEqual(1_000);
    expect(plan.phases.maximize?.limitMs).toBeLessThanOrEqual((4_000 * 2) / 3);
    if (plan.phases.cheapest) expect(plan.phases.cheapest.limitMs).toBeLessThanOrEqual(4_000);
    expect(plan.timing.totalMs).toBeLessThanOrEqual(4_000);
    expect(plan.timing.limitMs).toBe(4_000);
    expect(plan.timing.validationMs).toBeGreaterThanOrEqual(0);
    for (const x of [plan.phases.ownedOnly, plan.phases.maximize])
      expect(x?.wallMs).toBeGreaterThanOrEqual(x?.runtimeMs ?? Infinity);
  });

  it("a price buffer is enforced on rounded-up prices and never changes the quotes", () => {
    const owned = eleven(XI);
    const star = mc({ positions: ["ST"], value: 95, club: 1, league: 10, nation: 20 }, 96_001);
    expect(budgetedPrice(96_001, 0)).toEqual({ price: 96_001 });
    expect(budgetedPrice(96_001, 0.05)).toEqual({ price: 100_802, quoted: 96_001 });
    const plain = planTransfers({
      config: config("highs"),
      owned,
      market: [star],
      budget: { coins: 100_000, maxPurchases: 1 },
    });
    expect(plain.spend).toEqual({
      coins: 96_001,
      budgeted: 96_001,
      purchases: 1,
      remaining: 3_999,
    });
    const buffered = { ...star, purchase: budgetedPrice(96_001, 0.05) };
    const safe = planTransfers({
      config: config("highs"),
      owned,
      market: [buffered],
      budget: { coins: 100_000, maxPurchases: 1 },
      priceBuffer: 0.05,
    });
    // 96,001 × 1.05 = 100,801.05 → 100,802 > 100,000: no longer affordable.
    expect(safe.purchases).toEqual([]);
    expect(safe.budget.priceBuffer).toBe(0.05);
    const roomy = planTransfers({
      config: config("highs"),
      owned,
      market: [buffered],
      budget: { coins: 101_000, maxPurchases: 1 },
      priceBuffer: 0.05,
    });
    expect(roomy.purchases.map((b) => [b.price, b.budgeted])).toEqual([[96_001, 100_802]]);
    expect(roomy.spend).toEqual({ coins: 96_001, budgeted: 100_802, purchases: 1, remaining: 198 });
    expect(roomy.checks.every((c) => c.ok)).toBe(true);
  });
});

describe("budget frontier", () => {
  it("the proven objective never falls as the budget rises; no row is dominated", () => {
    for (const seed of [11, 12]) {
      const { owned, market } = transferPool(seed);
      const run = transferFrontier({
        config: config("highs"),
        owned,
        market,
        budgets: [0, 10_000, 25_000, 50_000, 100_000, 400_000],
        maxPurchases: 5,
      });
      let prev = -Infinity;
      for (const r of run.rows) {
        expect(r.plan.status).toBe("optimal");
        const obj = r.plan.proposed?.objective ?? -Infinity;
        expect(obj).toBeGreaterThanOrEqual(prev - TRANSFER_TIE);
        expect(r.noGain).toBe(obj <= prev + TRANSFER_TIE);
        expect(r.dominated).toBe(false);
        prev = obj;
        expect(r.plan.spend.coins).toBeLessThanOrEqual(r.budget);
      }
      expect(run.rows[0]?.plan.spend.coins).toBe(0);
      expect(run.notComputed).toEqual([]);
    }
  });

  it("even with searches cut short, a larger budget never recommends a worse XI", () => {
    for (const seed of [13, 14]) {
      const { owned, market } = transferPool(seed);
      const run = transferFrontier({
        config: config("branch-and-bound", { limits: { timeMs: 60_000, maxNodes: 1 } }),
        owned,
        market,
        budgets: [0, 20_000, 60_000, 200_000],
        maxPurchases: 3,
      });
      let prev = -Infinity;
      for (const r of run.rows) {
        const obj = r.plan.proposed?.objective ?? -Infinity;
        expect(obj).toBeGreaterThanOrEqual(prev - TRANSFER_TIE);
        expect(r.plan.checks.every((c) => c.ok)).toBe(true);
        expect(r.dominated).toBe(false);
        prev = obj;
      }
    }
  });

  it("a cancelled frontier keeps the budgets solved so far and lists the rest", () => {
    const { owned, market } = transferPool(17);
    let solved = 0;
    const run = transferFrontier({
      config: config("highs", { shouldStop: () => solved >= 2 }),
      owned,
      market,
      budgets: [0, 20_000, 60_000, 200_000],
      maxPurchases: 3,
      onStage: (i, _n, s) => {
        if (s === "maximize") solved = i;
      },
    });
    expect(run.cancelled).toBe(true);
    expect(run.rows.map((r) => r.budget)).toEqual([0, 20_000, 60_000]);
    expect(run.notComputed).toEqual([200_000]);
    // The interrupted budget still returns its best validated plan (at least the previous one).
    const [, second, third] = run.rows;
    expect(third?.plan.cancelled).toBe(true);
    expect(third?.plan.proposed?.objective ?? -Infinity).toBeGreaterThanOrEqual(
      (second?.plan.proposed?.objective ?? Infinity) - TRANSFER_TIE,
    );
    expect(third?.plan.checks.every((c) => c.ok)).toBe(true);
  });

  it("a frontier row and a separately planned budget agree (frontier independence)", () => {
    const { owned, market } = transferPool(15);
    const budget = { coins: 50_000, maxPurchases: 3 };
    const single = runTransferPlan({
      config: config("highs"),
      owned,
      market,
      budget,
      timeMs: 60_000,
    });
    expect(single.kind).toBe("plan");
    expect("rows" in single).toBe(false);
    const run = transferFrontier({
      config: config("highs"),
      owned,
      market,
      budgets: [0, 50_000],
      maxPurchases: 3,
    });
    const row = run.rows.find((r) => r.budget === 50_000);
    expect(single.plan.status).toBe("optimal");
    expect(row?.plan.status).toBe("optimal");
    expect(row?.plan.proposed?.objective).toBeCloseTo(single.plan.proposed?.objective ?? NaN, 9);
    expect(row?.plan.spend).toEqual(single.plan.spend);
  });

  it("average and marginal efficiency are distinct; marginal gains may rise", () => {
    const fake = (objective: number, coins: number): TransferPlan =>
      ({
        proposed: { objective },
        spend: { coins, budgeted: coins, purchases: coins > 0 ? 1 : 0, remaining: 0 },
        change: {
          objective: objective - 80,
          meanPositionalScore: null,
          chemistry: null,
          averagePer10k: coins > 0 ? ((objective - 80) * 10_000) / coins : null,
        },
      }) as unknown as TransferPlan;
    const rows = frontierMetrics([
      { budget: 0, plan: fake(80, 0) },
      { budget: 10_000, plan: fake(80.1, 10_000) },
      { budget: 20_000, plan: fake(80.5, 20_000) },
      { budget: 40_000, plan: fake(80.5, 20_000) },
      { budget: 50_000, plan: fake(80.5, 45_000) },
    ]);
    expect(rows.map((r) => r.marginalPer10k)).toEqual([
      null,
      expect.closeTo(0.1, 9),
      expect.closeTo(0.4, 9), // rises: returns need not diminish
      expect.closeTo(0, 9),
      expect.closeTo(0, 9),
    ]);
    expect(rows[2]?.averagePer10k).toBeCloseTo(0.25, 9);
    expect(rows.map((r) => r.noGain)).toEqual([false, false, false, true, true]);
    // Same objective as the 20k plan for more coins: dominated.
    expect(rows.map((r) => r.dominated)).toEqual([false, false, false, false, true]);
  });

  it("price sensitivity reports plans that become unaffordable", () => {
    const { owned } = {
      owned: ["GK", "LB", "CB", "CB", "RB", "CM", "CM", "CM", "LW", "ST", "RW"].map((p) =>
        oc({ positions: [p], value: 80, club: 1, league: 10, nation: 20 }),
      ),
    };
    const star = mc({ positions: ["ST"], value: 95, club: 1, league: 10, nation: 20 }, 90_000);
    const plan = planTransfers({
      config: config("highs"),
      owned,
      market: [star],
      budget: { coins: 100_000, maxPurchases: 1 },
    });
    expect(priceSensitivity(plan)).toEqual([
      { increase: 0.1, coins: 99_000, affordable: true },
      { increase: 0.2, coins: 108_000, affordable: false },
      { increase: 0.3, coins: 117_000, affordable: false },
    ]);
  });
});

describe("search progress during the cheapest-plan stage", () => {
  it("decodes the solver's internal cost back into coins and purchases", () => {
    for (const s of [
      { coins: 0, purchases: 0 },
      { coins: 143_500, purchases: 2 },
      { coins: 1, purchases: 11 },
    ])
      expect(decodeSpendKey(spendKey(s))).toEqual(s);
    // A solver value carries floating-point noise; it is rounded first.
    expect(decodeSpendKey(spendKey({ coins: 120_400, purchases: 3 }) + 1e-7)).toEqual({
      coins: 120_400,
      purchases: 3,
    });
  });

  for (const solver of ["branch-and-bound", "highs"] as const)
    it(`${solver}: reports spending, never the internal negative cost as the best objective`, () => {
      const seen: { stage: string; incumbent: number | null; spend: unknown }[] = [];
      let stage = "";
      for (const seed of [1, 3, 6]) {
        const { owned, market } = transferPool(seed);
        planTransfers({
          config: config(solver, {
            onProgress: (p) => {
              seen.push({ stage, incumbent: p.incumbent, spend: p.spend });
            },
          }),
          owned,
          market,
          budget: { coins: 150_000, maxPurchases: 5 },
          onStage: (s) => {
            stage = s;
          },
        });
      }
      // HiGHS reports from its first callback on; branch-and-bound reports every
      // 1,024 nodes, which these small pools may never reach.
      if (solver === "highs") expect(seen.some((e) => e.stage === "cheapest")).toBe(true);
      for (const e of seen) {
        if (e.stage === "cheapest") {
          expect(e.incumbent).toBeNull();
          if (e.spend !== null && e.spend !== undefined) {
            const sp = e.spend as { coins: number; purchases: number };
            expect(sp.coins).toBeGreaterThanOrEqual(0);
            expect(sp.coins).toBeLessThanOrEqual(150_000);
            expect(Number.isInteger(sp.purchases)).toBe(true);
          }
        } else {
          expect(e.spend ?? null).toBeNull();
          if (e.incumbent !== null) expect(e.incumbent).toBeGreaterThan(0);
        }
      }
    });
});
