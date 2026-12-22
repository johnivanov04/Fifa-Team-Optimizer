/**
 * Joint lineup and chemistry-style optimization (Phase 4D): both solvers under
 * the "optimize" style policy against an exhaustive reference that tries every
 * style on every starter explicitly; the equipped policy is exactly Phase 4C;
 * per-card style maxima are exact (a style changes only its own card's score,
 * never chemistry); valid branch-and-bound bounds; style summaries; usage.
 * Synthetic cards and styles only.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { calculateChemistry } from "../src/chemistry/engine.js";
import { FC27_RULESET } from "../src/chemistry/rules.js";
import { loadHighs, type HighsInstance } from "../src/optimizer/highs.js";
import { optimizeLineups } from "../src/optimizer/optimize.js";
import type { OptimizationResult, OptimizeRequest, OptimizerCard } from "../src/optimizer/types.js";
import type { DetailedAttributes } from "../src/metadata/model.js";
import { findStyle, type ChemistryStyleTable } from "../src/scoring/chemistryStyles.js";
import { adjustedModeScore, scorePlayer } from "../src/scoring/engine.js";
import { BALANCED } from "../src/scoring/profiles.js";
import type { ScoringPosition } from "../src/scoring/types.js";
import {
  ALL_ROUND,
  GLOVE,
  REACH,
  richStyleTable,
  STRIKER,
  WALL,
  WALL_TWIN,
} from "./fixtures/chemistryStyles.js";
import { consistentDetailed } from "./fixtures/enhancedClub.js";
import { bruteForce, F433, request, rng, smallPool } from "./fixtures/optimizer.js";

const TABLE = richStyleTable();
let highs: HighsInstance;
beforeAll(async () => {
  highs = await loadHighs();
});

function styled(
  c: OptimizerCard,
  styleId: number | null,
  detail: boolean,
  table: ChemistryStyleTable = TABLE,
): OptimizerCard {
  const f = c.scoring.face;
  const detailed: DetailedAttributes | null = !detail
    ? null
    : f.kind === "outfield"
      ? consistentDetailed([f.pace, f.shooting, f.passing, f.dribbling, f.defending, f.physical], 4)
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
}

function styledPool(seed: number): OptimizerCard[] {
  const r = rng(seed * 17 + 3);
  return smallPool(seed).map((c) => {
    const gk = c.scoring.face.kind === "goalkeeper";
    const roll = r();
    const style =
      roll < 0.08
        ? null
        : roll < 0.14
          ? 999
          : roll < 0.2
            ? gk
              ? STRIKER
              : GLOVE
            : gk
              ? GLOVE
              : ([STRIKER, WALL, ALL_ROUND, WALL_TWIN][Math.floor(r() * 4)] ?? STRIKER);
    return styled(c, style, r() > 0.2);
  });
}

const req = (cards: OptimizerCard[], extra: Partial<OptimizeRequest> = {}): OptimizeRequest =>
  request(cards, {
    objective: { mode: "chemistry-adjusted" },
    count: 1,
    chemistryStyles: TABLE,
    ...extra,
  });

/** xs[i], or a test failure. */
function at<T>(xs: readonly T[], i: number): T {
  const v = xs[i];
  if (v === undefined) throw new Error(`index ${String(i)} missing`);
  return v;
}

const ids = (r: OptimizationResult) =>
  (r.lineups[0]?.slots.map((s) => s.itemId) ?? []).sort((a, b) => a - b).join(",");

/** Best score over every style (explicit override) at the slot's chemistry. */
function explicitBest(c: OptimizerCard, pos: string, level: number): number {
  const at = (styleOverride?: (typeof TABLE.styles)[number]) =>
    adjustedModeScore(
      scorePlayer(c.scoring, pos as ScoringPosition, BALANCED, {
        chemistryLevel: level as 0 | 1 | 2 | 3,
        ...(styleOverride ? { styleOverride } : {}),
      }),
      "baseline",
    ) ?? NaN;
  return Math.max(at(), ...TABLE.styles.map((st) => at(st)));
}

describe("optimize style policy: exhaustive comparison", () => {
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    it(`seed ${String(seed)}: both solvers match explicit style enumeration`, () => {
      const cards = styledPool(seed);
      const brute = bruteForce(cards, F433(), {
        wc: 0,
        adjusted: "baseline",
        optimizeStyles: TABLE,
      });
      const best = brute.sets[0];
      if (!best) throw new Error("no feasible lineup");
      const equippedBrute = bruteForce(cards, F433(), { wc: 0, adjusted: "baseline" }).sets[0];
      for (const solver of ["branch-and-bound", "highs"] as const) {
        const r = optimizeLineups(req(cards, { solver, highs, stylePolicy: "optimize" }));
        expect(r.problems).toEqual([]);
        expect(r.status, solver).toBe("optimal");
        const l = r.lineups[0];
        expect(l?.objective, solver).toBeCloseTo(best.objective, 9);
        expect(l?.stylePolicy).toBe("optimize");
        // Never below the equipped-styles optimum.
        expect(l?.objective ?? 0).toBeGreaterThanOrEqual((equippedBrute?.objective ?? 0) - 1e-9);
        // Every slot score is the explicit best over all styles at its engine chemistry.
        for (const s of l?.slots ?? []) {
          const c = cards.find((x) => x.itemId === s.itemId);
          if (!c) throw new Error("card");
          expect(s.positionalScore).toBeCloseTo(explicitBest(c, s.position, s.chemistry), 12);
          const a = s.chemistryAdjustment;
          expect(a?.styleSource).toBe(a?.recommended?.change ? "recommended" : "equipped");
          if (a?.recommended?.change) {
            expect(a.styleId).toBe(a.recommended.styleId);
            expect(s.positionalScore).toBe(a.recommended.score);
            expect(a.reason).toMatch(/^Hypothetical/);
          } else expect(s.positionalScore).toBe(a?.equipped?.score);
        }
        const gap = best.objective - (brute.sets[1]?.objective ?? -1);
        if (gap > 1e-9) expect(ids(r), solver).toBe(best.ids);
      }
    });
  }

  it("respects minimum chemistry, locks and exclusions like the reference", () => {
    const cards = styledPool(12);
    const locked = [cards[9]?.itemId ?? 0];
    const posLock = { itemId: cards[4]?.itemId ?? 0, slotId: "RB" };
    const excluded = [cards[14]?.itemId ?? 0];
    const pool = cards.filter((c) => !excluded.includes(c.itemId));
    const brute = bruteForce(pool, F433(), {
      wc: 0,
      adjusted: "baseline",
      optimizeStyles: TABLE,
      minChemistry: 18,
      locked,
      positionLocks: [posLock],
    }).sets[0];
    for (const solver of ["branch-and-bound", "highs"] as const) {
      const r = optimizeLineups(
        req(cards, {
          solver,
          highs,
          stylePolicy: "optimize",
          minChemistry: 18,
          lockedItems: locked,
          positionLocks: [posLock],
          excludedItems: excluded,
        }),
      );
      if (!brute) {
        expect(r.status, solver).toBe("infeasible");
        continue;
      }
      expect(r.status, solver).toBe("optimal");
      expect(r.lineups[0]?.objective, solver).toBeCloseTo(brute.objective, 9);
      expect(r.lineups[0]?.chemistry ?? 0).toBeGreaterThanOrEqual(18);
    }
  });

  it("separability: styles never change chemistry, and a card's score ignores other cards' styles", () => {
    const cards = styledPool(3);
    const r = optimizeLineups(req(cards, { solver: "highs", highs, stylePolicy: "optimize" }));
    const l = r.lineups[0];
    if (!l) throw new Error("no lineup");
    const xi = l.slots.map((s) =>
      at(
        cards.filter((c) => c.itemId === s.itemId),
        0,
      ),
    );
    const chemOf = (cs: OptimizerCard[]) =>
      calculateChemistry(
        {
          formation: F433(),
          assignments: l.slots.map((s, i) => ({
            slotId: s.slotId,
            card: at(cs, i).chemistry,
          })),
          substitutes: [],
          reserves: [],
        },
        { ruleset: FC27_RULESET, manager: null, affiliations: [] },
      );
    const base = chemOf(xi);
    // Joint enumeration over three starters' styles, the rest equipped: the best joint
    // total equals the sum of each starter's own best, and chemistry never moves.
    const picks = [1, 5, 9];
    const outfield = TABLE.styles.filter((st) => st.kind === "outfield");
    let jointBest = -Infinity;
    for (const a of outfield)
      for (const b of outfield)
        for (const c of outfield) {
          const chosen = [a, b, c];
          const restyled = xi.map((card, i) => {
            const k = picks.indexOf(i);
            const st = k === -1 ? undefined : chosen[k];
            return st ? styled(card, st.id, card.scoring.chemistryStyle?.detailed != null) : card;
          });
          expect(chemOf(restyled).total).toBe(base.total);
          let total = 0;
          for (const i of picks) {
            const s = l.slots[i];
            const card = at(restyled, i);
            total +=
              adjustedModeScore(
                scorePlayer(card.scoring, s?.position as ScoringPosition, BALANCED, {
                  chemistryLevel: (s?.chemistry ?? 0) as 0 | 1 | 2 | 3,
                }),
                "baseline",
              ) ?? NaN;
          }
          jointBest = Math.max(jointBest, total);
        }
    // Each starter's own best over the same styles, as an engine override (no equipping).
    const separate = picks.reduce((n, i) => {
      const s = l.slots[i];
      const card = at(xi, i);
      const own = outfield.map(
        (st) =>
          adjustedModeScore(
            scorePlayer(card.scoring, s?.position as ScoringPosition, BALANCED, {
              chemistryLevel: (s?.chemistry ?? 0) as 0 | 1 | 2 | 3,
              styleOverride: st,
            }),
            "baseline",
          ) ?? NaN,
      );
      return n + Math.max(...own);
    }, 0);
    expect(jointBest).toBeCloseTo(separate, 12);
  });
});

describe("equipped policy is Phase 4C exactly", () => {
  it("same lineups, scores and objectives with or without the table and policy attached", () => {
    for (const seed of [2, 5, 8]) {
      const cards = styledPool(seed);
      const plain = optimizeLineups(
        request(cards, {
          objective: { mode: "chemistry-adjusted" },
          count: 1,
          solver: "highs",
          highs,
        }),
      );
      const equipped = optimizeLineups(
        req(cards, { solver: "highs", highs, stylePolicy: "equipped" }),
      );
      expect(equipped.lineups[0]?.objective).toBe(plain.lineups[0]?.objective);
      expect(ids(equipped)).toBe(ids(plain));
      expect(equipped.lineups[0]?.slots.map((s) => s.positionalScore)).toEqual(
        plain.lineups[0]?.slots.map((s) => s.positionalScore),
      );
      for (const s of equipped.lineups[0]?.slots ?? [])
        expect(s.chemistryAdjustment?.styleSource).toBe("equipped");
    }
  });

  it("the summary's recommended mean is the same XI with the best styles (no more than the joint optimum)", () => {
    for (const seed of [1, 4, 7]) {
      const cards = styledPool(seed);
      const e = optimizeLineups(req(cards, { solver: "highs", highs })).lineups[0];
      const o = optimizeLineups(req(cards, { solver: "highs", highs, stylePolicy: "optimize" }))
        .lineups[0];
      const se = e?.styleSummary;
      const so = o?.styleSummary;
      if (!e || !o || !se || !so) throw new Error("missing summary");
      expect(se.equippedMean).toBeCloseTo(e.objective, 12);
      expect(se.meanImprovement).toBeCloseTo(se.recommendedMean - se.equippedMean, 12);
      expect(se.recommendedMean).toBeLessThanOrEqual(o.objective + 1e-9);
      expect(so.recommendedMean).toBeCloseTo(o.objective, 12);
      expect(so.changes.length).toBe(
        o.slots.filter((s) => s.chemistryAdjustment?.recommended?.change).length,
      );
      for (const ch of se.changes) expect(ch.improvement).toBeGreaterThan(0);
      // Starters at chemistry 0 never get a recommended change.
      for (const s of [...e.slots, ...o.slots])
        if (s.chemistry === 0) expect(s.chemistryAdjustment?.recommended?.change).toBe(false);
    }
  });

  it("cards without usable detail get no recommendation and no boost under either policy", () => {
    const cards = smallPool(9).map((c, i) =>
      styled(c, c.scoring.face.kind === "goalkeeper" ? GLOVE : STRIKER, i % 2 === 0),
    );
    const r = optimizeLineups(req(cards, { solver: "highs", highs, stylePolicy: "optimize" }));
    for (const s of r.lineups[0]?.slots ?? []) {
      const a = s.chemistryAdjustment;
      if (a?.recommended?.available === false) {
        expect(a.recommended.change).toBe(false);
        expect(a.delta).toBe(0);
        expect(r.lineups[0]?.styleSummary?.unavailable.some((u) => u.slotId === s.slotId)).toBe(
          true,
        );
      }
    }
  });
});

describe("optimize style policy: bounds and usage", () => {
  it("branch-and-bound upper bounds stay above the proven optimum", () => {
    let stopped = 0;
    for (const seed of [2, 7]) {
      const cards = [...styledPool(seed), ...styledPool(seed + 100)];
      const mip = optimizeLineups(req(cards, { solver: "highs", highs, stylePolicy: "optimize" }));
      const full = optimizeLineups(
        req(cards, { solver: "branch-and-bound", stylePolicy: "optimize" }),
      );
      expect(mip.status).toBe("optimal");
      expect(full.status).toBe("optimal");
      const best = mip.lineups[0]?.objective ?? NaN;
      expect(full.lineups[0]?.objective).toBeCloseTo(best, 9);
      for (const maxNodes of [5, 20, 200]) {
        const r = optimizeLineups(
          req(cards, { solver: "branch-and-bound", stylePolicy: "optimize", limits: { maxNodes } }),
        );
        if (r.status === "optimal") continue;
        stopped++;
        expect(r.upperBound ?? -Infinity).toBeGreaterThanOrEqual(best - 1e-9);
        if (r.lineups[0]) expect(r.lineups[0].objective).toBeLessThanOrEqual(best + 1e-9);
      }
    }
    expect(stopped).toBeGreaterThan(0);
  });

  it("is deterministic", () => {
    const cards = styledPool(4);
    const a = optimizeLineups(req(cards, { solver: "highs", highs, stylePolicy: "optimize" }));
    const b = optimizeLineups(req(cards, { solver: "highs", highs, stylePolicy: "optimize" }));
    expect(b.lineups[0]?.slots).toEqual(a.lineups[0]?.slots);
    expect(b.lineups[0]?.styleSummary).toEqual(a.lineups[0]?.styleSummary);
  });

  it("goalkeepers get goalkeeper styles only", () => {
    const cards = styledPool(5);
    const r = optimizeLineups(req(cards, { solver: "highs", highs, stylePolicy: "optimize" }));
    const gk = r.lineups[0]?.slots.find((s) => s.position === "GK");
    const rec = gk?.chemistryAdjustment?.recommended;
    if (rec?.change) expect([GLOVE, REACH]).toContain(rec.styleId);
  });

  it("refuses optimized styles with another objective, without the table, or with another table", () => {
    const cards = styledPool(4);
    const noTable = Object.fromEntries(
      Object.entries(req(cards)).filter(([k]) => k !== "chemistryStyles"),
    ) as unknown as OptimizeRequest;
    const cases: [OptimizeRequest, RegExp][] = [
      [
        req(cards, { objective: { mode: "balanced" }, stylePolicy: "optimize" }),
        /applies only to the chemistry-adjusted objective/,
      ],
      [{ ...noTable, stylePolicy: "optimize" }, /needs the chemistry-style table/],
      [
        req(cards, { chemistryStyles: { ...TABLE, id: "cs-000000000000" } }),
        /not the one the cards carry/,
      ],
    ];
    for (const [request_, message] of cases) {
      const r = optimizeLineups(request_);
      expect(r.problems.join(" ")).toMatch(message);
      expect(r.lineups).toEqual([]);
    }
  });
});
