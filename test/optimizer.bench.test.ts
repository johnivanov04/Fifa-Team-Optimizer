/**
 * Optimizer benchmarks (synthetic clubs). Skipped unless BENCH=1:
 *   BENCH=1 npx vitest run test/optimizer.bench.test.ts
 */
import { appendFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { getFormation } from "../src/chemistry/formations.js";
import type { Formation } from "../src/chemistry/types.js";
import { optimizeLineups } from "../src/optimizer/optimize.js";
import type { OptimizeRequest } from "../src/optimizer/types.js";
import { getScoringProfile } from "../src/scoring/profiles.js";
import { request } from "./fixtures/optimizer.js";
import { syntheticClub } from "./fixtures/syntheticClub.js";

const ON = process.env["BENCH"] === "1";
const OUT = process.env["BENCH_OUT"];
const report = (line: string): void => {
  if (OUT) appendFileSync(OUT, line + "\n");
  else console.log(line);
};
const TIME_MS = Number(process.env["BENCH_TIME_MS"] ?? 30_000);
const f = (id: string): Formation => {
  const x = getFormation(id);
  if (!x) throw new Error(id);
  return x;
};

describe.runIf(ON)("optimizer benchmarks", () => {
  const scenarios: [string, Partial<OptimizeRequest>][] = [
    ["quality", { objective: { mode: "quality" } }],
    ["balanced w=5", {}],
    [
      "balanced w=5 counter",
      { scoringProfile: getScoringProfile("counter") ?? undefined } as Partial<OptimizeRequest>,
    ],
    ["min chemistry 33", { minChemistry: 33 }],
    ["balanced, 3 formations", { formations: [f("4-3-3"), f("4-4-2"), f("4-2-3-1")] }],
  ];
  for (const size of [554, 1000]) {
    const cards = syntheticClub(size, size);
    for (const [label, extra] of scenarios) {
      it(
        `${String(size)} cards: ${label}`,
        () => {
          const heap0 = process.memoryUsage().heapUsed;
          const r = optimizeLineups(
            request(cards, { count: 1, limits: { timeMs: TIME_MS }, ...extra }),
          );
          const heap = (process.memoryUsage().heapUsed - heap0) / 1e6;
          const s = r.searches;
          const best = r.lineups[0];
          const bound = s
            .map((x) => x.upperBound ?? NaN)
            .reduce((a, b) => Math.max(a, b), -Infinity);
          report(
            [
              `${String(size).padStart(4)} ${label.padEnd(24)}`,
              r.status.padEnd(9),
              `${String(r.runtimeMs).padStart(6)} ms`,
              `cand ${String(Math.max(...s.map((x) => x.candidates)))}`,
              `nodes ${String(s.reduce((n, x) => n + x.nodes, 0))}`,
              best
                ? `mean ${best.meanPositionalScore.toFixed(2)} chem ${String(best.chemistry)} obj ${best.objective.toFixed(3)}`
                : "no lineup",
              r.status === "feasible" && best ? `gap ≤ ${(bound - best.objective).toFixed(3)}` : "",
              `heap Δ ${heap.toFixed(0)} MB`,
            ].join(" | "),
          );
          expect(["optimal", "feasible", "infeasible", "no-solution-before-limit"]).toContain(
            r.status,
          );
        },
        TIME_MS * 4 + 60_000,
      );
    }
  }
});
