/**
 * Optimizer benchmarks on synthetic clubs (skipped unless BENCH=1):
 *   BENCH=1 BENCH_OUT=/tmp/bench.jsonl npx vitest run test/optimizer.bench.test.ts
 * Each run appends one JSON line (or logs it when BENCH_OUT is unset).
 */
import { appendFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { getFormation } from "../src/chemistry/formations.js";
import type { Formation } from "../src/chemistry/types.js";
import { loadHighs, type HighsInstance } from "../src/optimizer/highs.js";
import { optimizeLineups } from "../src/optimizer/optimize.js";
import type { OptimizeRequest, OptimizerCard, SolverChoice } from "../src/optimizer/types.js";
import type { ChemistryStyleTable } from "../src/scoring/chemistryStyles.js";
import { request } from "./fixtures/optimizer.js";
import { syntheticClub } from "./fixtures/syntheticClub.js";
import { findStyle } from "../src/scoring/chemistryStyles.js";
import {
  ALL_ROUND,
  GLOVE,
  richStyleTable,
  STRIKER,
  syntheticStyleTable,
  WALL,
} from "./fixtures/chemistryStyles.js";
import { consistentDetailed } from "./fixtures/enhancedClub.js";
import { planTransfers } from "../src/transfers/plan.js";

/** Synthetic styles and unboosted detail on every card (10% without detail). */
function styledClub(
  size: number,
  seed: number,
  table: ChemistryStyleTable = syntheticStyleTable(),
): OptimizerCard[] {
  return syntheticClub(size, seed).map((c, i) => {
    const f = c.scoring.face;
    const detailed =
      i % 10 === 9
        ? null
        : f.kind === "outfield"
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
    const styleId =
      f.kind === "goalkeeper" ? GLOVE : ([STRIKER, WALL, ALL_ROUND][i % 3] ?? STRIKER);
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
  });
}

const ON = process.env["BENCH"] === "1";
const OUT = process.env["BENCH_OUT"];
const report = (row: Record<string, unknown>): void => {
  const line = JSON.stringify(row);
  if (OUT) appendFileSync(OUT, line + "\n");
  else console.log(line);
};
const f = (id: string): Formation => {
  const x = getFormation(id);
  if (!x) throw new Error(id);
  return x;
};

let highs: HighsInstance;
let loadMs = 0;

function bench(
  dataset: string,
  cards: OptimizerCard[],
  scenario: string,
  solver: SolverChoice,
  budgetMs: number,
  extra: Partial<OptimizeRequest>,
): void {
  const t0 = Date.now();
  const r = optimizeLineups(
    request(cards, { solver, highs, limits: { timeMs: budgetMs }, count: 1, ...extra }),
  );
  const wall = Date.now() - t0;
  const best = r.lineups[0];
  report({
    dataset,
    scenario,
    solver,
    budgetMs,
    wallMs: wall,
    overrunMs: Math.max(0, wall - budgetMs),
    status: r.status,
    buildMs: r.searches.reduce((n, s) => n + s.buildMs, 0),
    firstFeasibleMs: r.searches[0]?.firstFeasibleMs ?? null,
    objective: best?.objective ?? null,
    chemistry: best?.chemistry ?? null,
    mean: best?.meanPositionalScore ?? null,
    bound: r.upperBound,
    gap: r.gap,
    lineups: r.lineups.length,
    candidates: Math.max(0, ...r.searches.map((s) => s.candidates)),
    nodes: r.searches.reduce((n, s) => n + s.nodes, 0),
    peakRssMb: Math.round(process.resourceUsage().maxRSS / 1024),
    highsLoadMs: loadMs,
  });
  expect(["optimal", "feasible", "infeasible", "no-solution-before-limit"]).toContain(r.status);
}

describe.runIf(ON)("optimizer benchmarks", () => {
  beforeAll(async () => {
    const t = Date.now();
    highs = await loadHighs();
    loadMs = Date.now() - t;
  });

  const solvers: SolverChoice[] = ["highs", "branch-and-bound"];
  const budgets = (process.env["BENCH_BUDGETS"] ?? "1000,3000,5000,10000,30000")
    .split(",")
    .map(Number);
  const scenarioBudgets = (process.env["BENCH_SCENARIO_BUDGETS"] ?? "5000,30000")
    .split(",")
    .map(Number);

  it(
    "budget sweep: balanced top-1, several seeds",
    () => {
      for (const size of [554, 1000]) {
        for (const seed of [1, 2, 3]) {
          const cards = syntheticClub(size, size * 10 + seed);
          for (const budget of budgets) {
            for (const solver of solvers) {
              bench(
                `synthetic-${String(size)}-s${String(seed)}`,
                cards,
                "balanced",
                solver,
                budget,
                {},
              );
            }
          }
        }
      }
    },
    24 * 60 * 60 * 1000,
  );

  it(
    "chemistry-adjusted objective vs balanced, 100/500/1000 cards",
    () => {
      const sizes = (process.env["BENCH_ADJ_SIZES"] ?? "100,500,1000").split(",").map(Number);
      for (const size of sizes) {
        for (const seed of [1, 2]) {
          const cards = styledClub(size, size * 10 + seed);
          for (const budget of scenarioBudgets) {
            for (const solver of solvers) {
              const name = `styled-${String(size)}-s${String(seed)}`;
              bench(name, cards, "balanced", solver, budget, {});
              bench(name, cards, "chemistry-adjusted", solver, budget, {
                objective: { mode: "chemistry-adjusted" },
              });
            }
          }
        }
      }
    },
    24 * 60 * 60 * 1000,
  );

  it(
    "chemistry styles: equipped vs optimized, 100/500/1000 cards",
    () => {
      const table = richStyleTable();
      const sizes = (process.env["BENCH_ADJ_SIZES"] ?? "100,500,1000").split(",").map(Number);
      for (const size of sizes) {
        for (const seed of [1, 2]) {
          const cards = styledClub(size, size * 10 + seed, table);
          for (const budget of scenarioBudgets) {
            for (const solver of solvers) {
              const name = `styled-${String(size)}-s${String(seed)}`;
              const adjusted = { objective: { mode: "chemistry-adjusted" as const } };
              bench(name, cards, "adjusted-equipped", solver, budget, adjusted);
              bench(name, cards, "adjusted-optimize", solver, budget, {
                ...adjusted,
                stylePolicy: "optimize",
                chemistryStyles: table,
              });
              bench(name, cards, "adjusted-optimize-min30", solver, budget, {
                ...adjusted,
                stylePolicy: "optimize",
                chemistryStyles: table,
                minChemistry: 30,
              });
            }
          }
        }
      }
    },
    24 * 60 * 60 * 1000,
  );

  it(
    "scenario matrix",
    () => {
      const scenarios: [string, Partial<OptimizeRequest>][] = [
        ["quality", { objective: { mode: "quality" } }],
        ["chemistry-first", { objective: { mode: "chemistry-first" } }],
        ["min-chem-30", { minChemistry: 30 }],
        ["min-chem-33", { minChemistry: 33 }],
        ["3-formations", { formations: [f("4-3-3"), f("4-4-2"), f("4-2-3-1")] }],
        ["balanced-top5", { count: 5 }],
      ];
      for (const size of [554, 1000]) {
        const cards = syntheticClub(size, size * 10 + 1);
        for (const [label, extra] of scenarios) {
          for (const budget of scenarioBudgets) {
            for (const solver of solvers) {
              bench(`synthetic-${String(size)}-s1`, cards, label, solver, budget, extra);
            }
          }
        }
      }
    },
    24 * 60 * 60 * 1000,
  );
  it(
    "transfers: owned club plus market candidates",
    () => {
      const pairs = (process.env["BENCH_TRANSFER_SIZES"] ?? "100:500,500:2000,1000:5000")
        .split(",")
        .map((x) => x.split(":").map(Number) as [number, number]);
      // The whole plan's limit, shared by its stages (Phase 7A-B semantics).
      const totalMs = Number(process.env["BENCH_TRANSFER_BUDGET_MS"] ?? "60000");
      for (const [ownedSize, marketSize] of pairs) {
        const owned = syntheticClub(ownedSize, ownedSize * 7 + 3);
        const market: OptimizerCard[] = syntheticClub(marketSize, marketSize * 13 + 5).map(
          (c, i) => ({
            ...c,
            itemId: -(i + 1),
            assetId: c.assetId + 50_000_000,
            chemistry: {
              ...c.chemistry,
              origin: "market",
              itemId: null,
              assetId: c.assetId + 50_000_000,
              loan: null,
            },
            scoring: { ...c.scoring, itemId: null },
            loan: null,
            // Synthetic price shape: roughly exponential in rating.
            purchase: {
              price: Math.round((1500 * Math.pow(1.55, c.rating - 78)) / 100) * 100 + 200,
            },
          }),
        );
        for (const solver of solvers) {
          for (const coins of [100_000, 1_000_000]) {
            const t0 = Date.now();
            const plan = planTransfers({
              config: { ...request([], { solver, highs }) },
              owned,
              market,
              budget: { coins, maxPurchases: 3 },
              timeMs: totalMs,
            });
            report({
              dataset: `transfers-${String(ownedSize)}-owned-${String(marketSize)}-market`,
              scenario: `budget-${String(coins)}`,
              solver,
              totalLimitMs: totalMs,
              wallMs: Date.now() - t0,
              status: plan.status,
              proof: plan.proof,
              source: plan.source,
              originalStatus: plan.originalStatus,
              phases: plan.phases,
              timing: plan.timing,
              purchases: plan.spend.purchases,
              coins: plan.spend.coins,
              objectiveChange: plan.change.objective,
              checksOk: plan.checks.every((c) => c.ok),
              peakRssMb: Math.round(process.resourceUsage().maxRSS / 1024),
            });
            expect(plan.checks.every((c) => c.ok)).toBe(true);
          }
        }
      }
    },
    24 * 60 * 60 * 1000,
  );
});
