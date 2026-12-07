/**
 * HiGHS (MIP) solver: checked against the independent brute-force reference,
 * against branch-and-bound, and against the Phase 3 chemistry engine.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { calculateChemistry } from "../src/chemistry/engine.js";
import { FC27_RULESET } from "../src/chemistry/rules.js";
import type { ChemistryProfile, ChemistryRuleset } from "../src/chemistry/types.js";
import {
  buildHighsModel,
  consistentVector,
  loadHighs,
  violatedRows,
  type HighsInstance,
} from "../src/optimizer/highs.js";
import { compile, setChemistry } from "../src/optimizer/search.js";
import { rng } from "./fixtures/optimizer.js";
import { optimizeLineups } from "../src/optimizer/optimize.js";
import type { OptimizationResult, OptimizeRequest, OptimizerCard } from "../src/optimizer/types.js";
import { bruteForce, diverseTop, F433, oc, request, smallPool } from "./fixtures/optimizer.js";

const W = 5 / 33;
let highs: HighsInstance;
beforeAll(async () => {
  highs = await loadHighs();
});

/** Runs HiGHS and asserts HiGHS itself produced the answer (no silent fallback). */
const run = (cards: OptimizerCard[], extra: Partial<OptimizeRequest> = {}) => {
  const r = optimizeLineups(request(cards, { solver: "highs", highs, ...extra }));
  for (const s of r.searches) {
    if (s.termination === "precheck") continue;
    expect(s.solver).toBe("highs");
    expect(s.fallbackReason).toBeNull();
  }
  return r;
};
const bnb = (cards: OptimizerCard[], extra: Partial<OptimizeRequest> = {}) =>
  optimizeLineups(request(cards, { solver: "branch-and-bound", ...extra }));
const setOf = (r: OptimizationResult, i = 0) =>
  (r.lineups[i]?.slots.map((s) => s.itemId) ?? []).sort((a, b) => a - b).join(",");

function engineChem(
  cards: OptimizerCard[],
  r: OptimizationResult,
  i = 0,
  ruleset: ChemistryRuleset = FC27_RULESET,
) {
  const l = r.lineups[i];
  if (!l) return null;
  const byId = new Map(cards.map((c) => [c.itemId, c]));
  return calculateChemistry(
    {
      formation: F433(),
      assignments: l.slots.map((s) => ({
        slotId: s.slotId,
        card: (byId.get(s.itemId) ?? oc({ positions: [] })).chemistry,
      })),
      substitutes: [],
      reserves: [],
    },
    { ruleset, manager: l.manager },
  ).total;
}

function withProfile(
  cards: OptimizerCard[],
  index: number,
  profile: ChemistryProfile,
): OptimizerCard[] {
  return cards.map((c, i) => (i === index ? { ...c, chemistry: { ...c.chemistry, profile } } : c));
}

describe("HiGHS matches brute force and branch-and-bound", () => {
  it.each([1, 2, 3, 4, 5, 6, 7, 8])("balanced top-3, seed %i", (seed) => {
    const pool = smallPool(seed);
    const brute = bruteForce(pool, F433(), { wc: W }).sets.slice(0, 3);
    const r = run(pool, { count: 3 });
    expect(r.status).toBe("optimal");
    expect(r.solver).toBe("highs");
    expect(r.lineups.map((l) => l.objective)).toHaveLength(brute.length);
    r.lineups.forEach((l, i) => {
      expect(l.objective).toBeCloseTo(brute[i]?.objective ?? NaN, 9);
      expect(l.optimality).toBe("optimal");
    });
    const b = bnb(pool, { count: 3 });
    r.lineups.forEach((l, i) => {
      expect(l.objective).toBeCloseTo(b.lineups[i]?.objective ?? NaN, 9);
    });
    expect(engineChem(pool, r)).toBe(r.lineups[0]?.chemistry);
  });

  it.each([1, 2, 3])("quality and chemistry-first, seed %i", (seed) => {
    const pool = smallPool(seed);
    expect(
      run(pool, { objective: { mode: "quality" }, count: 1 }).lineups[0]?.objective,
    ).toBeCloseTo(bruteForce(pool, F433(), { wc: 0 }).sets[0]?.objective ?? NaN, 9);
    const cf = run(pool, { objective: { mode: "chemistry-first" }, count: 1 }).lineups[0];
    const bf = bruteForce(pool, F433(), { wc: 1000 }).sets[0];
    expect(cf?.chemistry).toBe(bf?.chemistry);
    expect(cf?.meanPositionalScore).toBeCloseTo(bf?.mean ?? NaN, 9);
  });

  it.each([1, 2, 3, 4])("minimum chemistry (including infeasible), seed %i", (seed) => {
    const pool = smallPool(seed);
    const target = Math.min(33, (bruteForce(pool, F433(), { wc: W }).sets[0]?.chemistry ?? 0) + 3);
    const brute = bruteForce(pool, F433(), { wc: W, minChemistry: target });
    const r = run(pool, { minChemistry: target, count: 1 });
    if (brute.sets.length === 0) expect(r.status).toBe("infeasible");
    else {
      expect(r.lineups[0]?.objective).toBeCloseTo(brute.sets[0]?.objective ?? NaN, 9);
      expect(r.lineups[0]?.chemistry).toBeGreaterThanOrEqual(target);
    }
  });

  it("threshold-count and direct-point managers, and manager candidates", () => {
    const pool = smallPool(9);
    const manager = { nationId: 21, leagueId: 10 };
    expect(run(pool, { managers: [manager], count: 1 }).lineups[0]?.objective).toBeCloseTo(
      bruteForce(pool, F433(), { wc: W, manager }).sets[0]?.objective ?? NaN,
      9,
    );
    const direct: ChemistryRuleset = {
      ...FC27_RULESET,
      managerMode: "direct-point",
      alternativeManagerMode: null,
    };
    const r = run(pool, { managers: [manager], ruleset: direct, count: 1 });
    expect(r.lineups[0]?.objective).toBeCloseTo(
      bruteForce(pool, F433(), { wc: W, manager, ruleset: direct }).sets[0]?.objective ?? NaN,
      9,
    );
    expect(engineChem(pool, r, 0, direct)).toBe(r.lineups[0]?.chemistry);
    const managers = [null, manager, { nationId: 99, leagueId: 99 }];
    const best = Math.max(
      ...managers.map(
        (m) => bruteForce(pool, F433(), { wc: W, manager: m }).sets[0]?.objective ?? -1,
      ),
    );
    expect(run(pool, { managers, count: 1 }).lineups[0]?.objective).toBeCloseTo(best, 9);
  });

  it("ICON, Hero, Hall of FUT and custom-boost profiles", () => {
    let pool = smallPool(12);
    pool = withProfile(pool, 13, { classification: "hall-of-fut", basis: "declared" });
    pool = withProfile(pool, 14, { classification: "icon", basis: "declared" });
    pool = withProfile(pool, 8, { classification: "hero", basis: "declared" });
    pool = withProfile(pool, 5, {
      classification: "custom-boost",
      basis: "declared",
      contributions: { club: 2, league: 1, nation: 2, fullChemistryInPosition: false },
      note: "synthetic",
    });
    const brute = bruteForce(pool, F433(), { wc: W });
    const r = run(pool, { count: 2 });
    r.lineups.forEach((l, i) => {
      expect(l.objective).toBeCloseTo(brute.sets[i]?.objective ?? NaN, 9);
    });
    expect(engineChem(pool, r)).toBe(r.lineups[0]?.chemistry);
    // Same pool for branch-and-bound (audits its special-profile bounds).
    bnb(pool, { count: 2 }).lineups.forEach((l, i) => {
      expect(l.objective).toBeCloseTo(brute.sets[i]?.objective ?? NaN, 9);
    });
  });

  it("two ICONs adding to every league", () => {
    let pool = smallPool(13);
    pool = withProfile(pool, 12, { classification: "icon", basis: "declared" });
    pool = withProfile(pool, 15, { classification: "icon", basis: "declared" });
    const brute = bruteForce(pool, F433(), { wc: W }).sets[0]?.objective ?? NaN;
    expect(run(pool, { count: 1 }).lineups[0]?.objective).toBeCloseTo(brute, 9);
    expect(bnb(pool, { count: 1 }).lineups[0]?.objective).toBeCloseTo(brute, 9);
  });

  it("affiliated clubs", () => {
    const pool = smallPool(14);
    const affiliations = [
      [1, 2],
      [3, 4],
    ];
    const brute = bruteForce(pool, F433(), { wc: W, affiliations }).sets[0]?.objective ?? NaN;
    expect(run(pool, { affiliations, count: 1 }).lineups[0]?.objective).toBeCloseTo(brute, 9);
    expect(bnb(pool, { affiliations, count: 1 }).lineups[0]?.objective).toBeCloseTo(brute, 9);
  });

  it("position locks on one of two identical slots, locks, exclusions, duplicates and loans", () => {
    const pool = smallPool(5);
    const cb = pool.filter((c) => c.chemistry.eligiblePositions.includes("CB"));
    const lock = { itemId: cb[2]?.itemId ?? 0, slotId: "RCB" };
    const r = run(pool, { positionLocks: [lock], count: 1 });
    expect(r.lineups[0]?.slots.find((s) => s.slotId === "RCB")?.itemId).toBe(lock.itemId);
    const brute =
      bruteForce(pool, F433(), { wc: W, positionLocks: [lock] }).sets[0]?.objective ?? NaN;
    expect(r.lineups[0]?.objective).toBeCloseTo(brute, 9);
    expect(bnb(pool, { positionLocks: [lock], count: 1 }).lineups[0]?.objective).toBeCloseTo(
      brute,
      9,
    );

    const twin = oc({ positions: ["ST", "LW", "RW"], value: 99, assetId: pool[13]?.assetId ?? 0 });
    const t = run([...pool, twin], { count: 3 });
    for (const l of t.lineups) {
      const assets = l.slots.map(
        (s) => [...pool, twin].find((c) => c.itemId === s.itemId)?.assetId,
      );
      expect(new Set(assets).size).toBe(11);
    }
    const first = run(pool, { count: 1 }).lineups[0]?.slots[3]?.itemId ?? 0;
    expect(
      run(pool, { excludedItems: [first], count: 1 }).lineups[0]?.slots.map((s) => s.itemId),
    ).not.toContain(first);
    const locked = pool.find(
      (c) => !run(pool, { count: 1 }).lineups[0]?.slots.some((s) => s.itemId === c.itemId),
    );
    if (locked) {
      const lr = run(pool, { lockedItems: [locked.itemId], count: 1 });
      expect(lr.lineups[0]?.objective).toBeCloseTo(
        bruteForce(pool, F433(), { wc: W, locked: [locked.itemId] }).sets[0]?.objective ?? NaN,
        9,
      );
    }
    const loanStar = oc({
      positions: ["GK"],
      face: [99, 99, 99, 99, 99, 99],
      loan: { matchesRemaining: 2, expiresAtEpochSeconds: null },
    });
    expect(run([...pool, loanStar], { count: 1 }).lineups[0]?.slots.some((s) => s.loan)).toBe(
      false,
    );
    expect(
      run([...pool, loanStar], { loanPolicy: "active", count: 1 }).lineups[0]?.slots[0]?.itemId,
    ).toBe(loanStar.itemId);
  });

  it("unknown classifications are provisional; strict mode drops them", () => {
    const pool = smallPool(2).map((c, i) =>
      i < 3
        ? { ...c, chemistry: { ...c.chemistry, profile: { classification: "unknown" as const } } }
        : c,
    );
    const r = run(pool, { count: 1 });
    expect(r.lineups[0]?.objective).toBeCloseTo(
      bruteForce(pool, F433(), { wc: W }).sets[0]?.objective ?? NaN,
      9,
    );
    const strict = run(pool, { strictChemistry: true, count: 1 });
    expect(strict.pool.excludedStrict).toBe(3);
  });

  it("distinct alternatives with diversity constraints match the sequential reference", () => {
    const pool = smallPool(3);
    const brute = bruteForce(pool, F433(), { wc: W }).sets;
    for (const k of [1, 2, 3]) {
      const want = diverseTop(brute, 4, k);
      const h = run(pool, { count: 4, minDifferentPlayers: k });
      const b = bnb(pool, { count: 4, minDifferentPlayers: k });
      expect(h.lineups).toHaveLength(want.length);
      h.lineups.forEach((l, i) => {
        expect(l.objective).toBeCloseTo(want[i]?.objective ?? NaN, 9);
      });
      b.lineups.forEach((l, i) => {
        expect(l.objective).toBeCloseTo(want[i]?.objective ?? NaN, 9);
      });
      expect(new Set(h.lineups.map((_, i) => setOf(h, i))).size).toBe(h.lineups.length);
    }
  });

  it("reports infeasibility from pre-checks and from the solver", () => {
    const noGk = smallPool(1).filter((c) => !c.chemistry.eligiblePositions.includes("GK"));
    expect(run(noGk, { count: 1 }).status).toBe("infeasible");
    const isolated = smallPool(2).map((c, i) => ({
      ...c,
      chemistry: { ...c.chemistry, clubId: 500 + i, leagueId: 600 + i, nationId: 700 + i },
    }));
    const r = run(isolated, { minChemistry: 1, count: 1 });
    expect(r.status).toBe("infeasible");
    expect(r.searches[0]?.solver).toBe("highs");
  });
});

describe("HiGHS limits, cancellation, fallback and precision", () => {
  it("respects a tiny time budget without claiming optimality", () => {
    const pool = smallPool(4);
    const r = run(pool, { count: 1, limits: { timeMs: 1 } });
    expect(["feasible", "no-solution-before-limit", "optimal"]).toContain(r.status);
    if (r.status !== "optimal") for (const l of r.lineups) expect(l.optimality).toBe("feasible");
    expect(r.runtimeMs).toBeLessThan(1_000);
  });

  it("stops when cancelled", () => {
    const controller = new AbortController();
    controller.abort();
    const r = run(smallPool(4), { count: 1, signal: controller.signal });
    expect(r.cancelled).toBe(true);
    expect(r.status).not.toBe("optimal");
    const b = bnb(smallPool(4), {
      count: 1,
      signal: controller.signal,
      limits: { timeMs: 60_000, maxNodes: 1e9 },
    });
    expect(["feasible", "no-solution-before-limit", "optimal"]).toContain(b.status);
  });

  it("falls back to branch-and-bound when HiGHS fails", () => {
    const broken = {
      ...highs,
      createModel: () => {
        throw new Error("simulated WASM failure");
      },
    } as unknown as HighsInstance;
    const pool = smallPool(6);
    const r = optimizeLineups(request(pool, { solver: "highs", highs: broken, count: 1 }));
    expect(r.status).toBe("optimal");
    expect(r.solver).toBe("branch-and-bound");
    expect(r.searches[0]?.fallbackReason).toMatch(/simulated WASM failure/);
    expect(r.warnings.join(" ")).toMatch(/used branch-and-bound instead/);
    expect(r.lineups[0]?.objective).toBeCloseTo(
      bruteForce(pool, F433(), { wc: W }).sets[0]?.objective ?? NaN,
      9,
    );
  });

  it("rejects 'highs' without a loaded runtime, and 'auto' uses HiGHS only when loaded", () => {
    expect(optimizeLineups(request(smallPool(1), { solver: "highs" })).status).toBe(
      "invalid-request",
    );
    expect(optimizeLineups(request(smallPool(1), { solver: "auto", count: 1 })).solver).toBe(
      "branch-and-bound",
    );
    expect(optimizeLineups(request(smallPool(1), { solver: "auto", highs, count: 1 })).solver).toBe(
      "highs",
    );
  });

  it("recomputes objectives exactly (no MIP rounding) and reports a consistent bound", () => {
    const pool = smallPool(7);
    const r = run(pool, { count: 1 });
    const l = r.lineups[0];
    if (!l) throw new Error("no lineup");
    const mean = l.slots.reduce((n, s) => n + s.positionalScore, 0) / 11;
    expect(l.objective).toBe(mean + W * l.chemistry);
    expect(r.upperBound).not.toBeNull();
    expect((r.upperBound ?? 0) - l.objective).toBeLessThanOrEqual(1e-6);
    expect(r.gap).toBeLessThanOrEqual(1e-6);
  });
});

describe("MIP formulation is exact in both directions", () => {
  const profiles: ChemistryProfile[] = [
    { classification: "standard", basis: "declared" },
    { classification: "unknown" },
    { classification: "hero", basis: "declared" },
    { classification: "hall-of-fut", basis: "declared" },
    { classification: "icon", basis: "declared" },
    {
      classification: "custom-boost",
      basis: "declared",
      contributions: { club: 2, league: 1, nation: 1, fullChemistryInPosition: false },
      note: "synthetic",
    },
  ];
  const contributionsOf = (prof: ChemistryProfile) =>
    prof.classification === "custom-boost"
      ? { club: 2, nation: 1, league: 1, every: 0, full: false }
      : prof.classification === "icon"
        ? { club: 1, nation: 1, league: 0, every: 1, full: true }
        : prof.classification === "hero" || prof.classification === "hall-of-fut"
          ? { club: 1, nation: 1, league: 1, every: 0, full: true }
          : { club: 1, nation: 1, league: 1, every: 0, full: false };

  it("admits exactly the true chemistry: true values satisfy every row, any single change violates one", () => {
    const r = rng(77);
    const f = F433();
    for (let trial = 0; trial < 60; trial++) {
      // Two cards per slot so the model has real choices; the lineup uses the first.
      const cards = [...f.slots, ...f.slots].map((s) =>
        oc({
          positions: [s.position],
          club: 1 + Math.floor(r() * 4),
          league: 10 + Math.floor(r() * 3),
          nation: 20 + Math.floor(r() * 4),
          profile: profiles[Math.floor(r() * profiles.length)] ?? { classification: "unknown" },
        }),
      );
      const manager =
        r() < 0.5
          ? { nationId: 20 + Math.floor(r() * 4), leagueId: 10 + Math.floor(r() * 3) }
          : null;
      const affiliations = r() < 0.3 ? [[1, 2]] : [];
      const p = compile({
        formation: f,
        cards: cards.map((c) => ({
          itemId: c.itemId,
          assetId: c.assetId,
          clubId: c.chemistry.clubId,
          leagueId: c.chemistry.leagueId,
          nationId: c.chemistry.nationId,
          contributions: contributionsOf(c.chemistry.profile),
          scoreFor: (pos: string) => (c.chemistry.eligiblePositions.includes(pos) ? 80 : null),
        })),
        ruleset: FC27_RULESET,
        affiliations,
        manager,
      });
      const built = buildHighsModel(highs, p, {
        wc: W,
        minChemistry: 0,
        lockedCards: [],
        positionLocks: new Map(),
        forbidden: [],
        minDifferent: 1,
      });
      const assignment = f.slots.map((_, i) => i); // first card of each slot
      const v = consistentVector(p, built, assignment);
      expect(violatedRows(built, v)).toEqual([]);

      // Model chemistry equals the Phase 3 engine for this lineup.
      let modelChem = 0;
      for (const [, cc] of built.chemCols) modelChem += v[cc.chem] ?? 0;
      for (const ci of assignment) if (p.cards[ci]?.full) modelChem += 3;
      const engine = calculateChemistry(
        {
          formation: f,
          assignments: f.slots.map((s, i) => ({
            slotId: s.id,
            card: (cards[i] ?? oc({ positions: [] })).chemistry,
          })),
          substitutes: [],
          reserves: [],
        },
        { ruleset: FC27_RULESET, manager, affiliations },
      ).total;
      expect(modelChem).toBe(engine);
      expect(setChemistry(p, assignment).total).toBe(engine);

      // Flipping any free tier indicator, ICON link or represented flag violates a row.
      const free = (j: number) => (built.model.colLower[j] ?? 0) !== (built.model.colUpper[j] ?? 1);
      const flips = [
        ...[...built.zCols.values()].flat(),
        ...built.wCols.map((w) => w.w),
        ...built.rCol.values(),
      ].filter(free);
      for (const j of flips) {
        const changed = Float64Array.from(v);
        changed[j] = 1 - (v[j] ?? 0);
        expect(violatedRows(built, changed).length, `column ${String(j)}`).toBeGreaterThan(0);
      }
      // Any other chemistry value for a card violates a row.
      for (const [, cc] of built.chemCols) {
        for (const delta of [-1, 1]) {
          const val = (v[cc.chem] ?? 0) + delta;
          if (val < 0 || val > 3) continue;
          const changed = Float64Array.from(v);
          changed[cc.chem] = val;
          expect(violatedRows(built, changed).length).toBeGreaterThan(0);
        }
      }
    }
  });
});

describe("HiGHS results are verified independently", () => {
  it("falls back when a solution breaks a constraint (corrupted model without the minimum-chemistry row)", () => {
    const pool = smallPool(3);
    const free = bruteForce(pool, F433(), { wc: W }).sets[0]?.chemistry ?? 0;
    const target = Math.min(33, free + 2);
    const brute = bruteForce(pool, F433(), { wc: W, minChemistry: target });
    if (brute.sets.length === 0) throw new Error("fixture: target infeasible");
    const corrupt = {
      ...highs,
      createModel: (model: Parameters<HighsInstance["createModel"]>[0]) => {
        const m = model as unknown as {
          numRows: number;
          rowLower: number[];
          rowUpper: number[];
          matrix: { numRows: number; starts: number[]; indices: number[]; values: number[] };
        };
        const n = m.numRows - 1; // the minimum-chemistry row is added last
        const end = m.matrix.starts[n] ?? 0;
        return highs.createModel({
          ...(model as object),
          numRows: n,
          rowLower: m.rowLower.slice(0, n),
          rowUpper: m.rowUpper.slice(0, n),
          matrix: {
            ...m.matrix,
            numRows: n,
            starts: m.matrix.starts.slice(0, n + 1),
            indices: m.matrix.indices.slice(0, end),
            values: m.matrix.values.slice(0, end),
          },
        } as unknown as Parameters<HighsInstance["createModel"]>[0]);
      },
    } as unknown as HighsInstance;
    const r = optimizeLineups(
      request(pool, { solver: "highs", highs: corrupt, minChemistry: target, count: 1 }),
    );
    expect(r.searches[0]?.fallbackReason).toMatch(/failed independent verification/);
    expect(r.lineups[0]?.chemistry).toBeGreaterThanOrEqual(target);
    expect(r.lineups[0]?.objective).toBeCloseTo(brute.sets[0]?.objective ?? NaN, 9);
  });

  it("falls back when a reported solution does not decode to a lineup", () => {
    const zeroing = {
      ...highs,
      createModel: (model: Parameters<HighsInstance["createModel"]>[0]) => {
        const real = highs.createModel(model);
        return new Proxy(real, {
          get(target, key) {
            if (key === "getSolution") {
              return () => {
                const sol = target.getSolution();
                return { ...sol, colValue: new Float64Array(sol.colValue.length) };
              };
            }
            const value: unknown = Reflect.get(target, key);
            return typeof value === "function"
              ? (value as (...a: unknown[]) => unknown).bind(target)
              : value;
          },
        });
      },
    } as unknown as HighsInstance;
    const pool = smallPool(4);
    const r = optimizeLineups(request(pool, { solver: "highs", highs: zeroing, count: 1 }));
    expect(r.searches[0]?.fallbackReason).toMatch(/does not decode/);
    expect(r.solver).toBe("branch-and-bound");
    expect(r.lineups[0]?.objective).toBeCloseTo(
      bruteForce(pool, F433(), { wc: W }).sets[0]?.objective ?? NaN,
      9,
    );
  });
});

describe("optimality claims require a closed gap", () => {
  it("does not report optimal when the reported bound leaves a gap", () => {
    const loose = {
      ...highs,
      createModel: (model: Parameters<HighsInstance["createModel"]>[0]) => {
        const real = highs.createModel(model);
        const info = new Proxy(real.info, {
          get(target, key) {
            if (key === "get") {
              return (name: string) => {
                const value = target.get(name);
                return name === "mip_dual_bound" ? Number(value) + 0.5 : value;
              };
            }
            const v: unknown = Reflect.get(target, key);
            return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
          },
        });
        return new Proxy(real, {
          get(target, key) {
            if (key === "info") return info;
            const value: unknown = Reflect.get(target, key);
            return typeof value === "function"
              ? (value as (...a: unknown[]) => unknown).bind(target)
              : value;
          },
        });
      },
    } as unknown as HighsInstance;
    const r = optimizeLineups(request(smallPool(5), { solver: "highs", highs: loose, count: 1 }));
    expect(r.status).toBe("feasible");
    expect(r.lineups[0]?.optimality).toBe("feasible");
    expect(r.gap).toBeGreaterThan(0.4);
  });
});
