/**
 * The chemistry-adjusted objective: both solvers against the independent
 * exhaustive reference (which scores each starter at the chemistry the Phase 3
 * engine gives them), exact objective agreement, valid branch-and-bound upper
 * bounds, the MIP's chemistry/score consistency rows, and usage errors.
 * Synthetic cards and styles only.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { calculateChemistry } from "../src/chemistry/engine.js";
import { FC27_RULESET } from "../src/chemistry/rules.js";
import {
  buildHighsModel,
  consistentVector,
  loadHighs,
  violatedRows,
  type HighsInstance,
} from "../src/optimizer/highs.js";
import { optimizeLineups } from "../src/optimizer/optimize.js";
import { assignmentValue, compile } from "../src/optimizer/search.js";
import type { OptimizationResult, OptimizeRequest, OptimizerCard } from "../src/optimizer/types.js";
import type { DetailedAttributes } from "../src/metadata/model.js";
import { findStyle, type ChemistryStyleTable } from "../src/scoring/chemistryStyles.js";
import { adjustedModeScore, scorePlayer } from "../src/scoring/engine.js";
import { BALANCED } from "../src/scoring/profiles.js";
import type { ScoringPosition } from "../src/scoring/types.js";
import { consistentDetailed } from "./fixtures/enhancedClub.js";
import {
  ALL_ROUND,
  GLOVE,
  STRIKER,
  syntheticStyleTable,
  WALL,
} from "./fixtures/chemistryStyles.js";
import { bruteForce, F433, oc, request, rng, smallPool } from "./fixtures/optimizer.js";

const TABLE = syntheticStyleTable();
let highs: HighsInstance;
beforeAll(async () => {
  highs = await loadHighs();
});

/** Attaches a style (and unboosted detail when `detail`) to a card. */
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

/** A random small pool where styles, gaps and mismatches all occur. */
function styledPool(seed: number): OptimizerCard[] {
  const r = rng(seed * 31 + 5);
  return smallPool(seed).map((c) => {
    const gk = c.scoring.face.kind === "goalkeeper";
    const roll = r();
    const style =
      roll < 0.08
        ? null // no style recorded
        : roll < 0.14
          ? 999 // not in the table
          : roll < 0.2
            ? gk
              ? STRIKER
              : GLOVE // wrong kind
            : gk
              ? GLOVE
              : ([STRIKER, WALL, ALL_ROUND][Math.floor(r() * 3)] ?? STRIKER);
    return styled(c, style, r() > 0.2);
  });
}

const adjustedReq = (
  cards: OptimizerCard[],
  extra: Partial<OptimizeRequest> = {},
): OptimizeRequest =>
  request(cards, { objective: { mode: "chemistry-adjusted" }, count: 1, ...extra });

const setOf = (r: OptimizationResult) =>
  (r.lineups[0]?.slots.map((s) => s.itemId) ?? []).sort((a, b) => a - b).join(",");

/** Independent re-evaluation of a returned lineup with the Phase 3 engine and the scorer. */
function reEvaluate(cards: OptimizerCard[], r: OptimizationResult, mode = "baseline" as const) {
  const l = r.lineups[0];
  if (!l) return null;
  const byId = new Map(cards.map((c) => [c.itemId, c]));
  const chem = calculateChemistry(
    {
      formation: F433(),
      assignments: l.slots.map((s) => ({
        slotId: s.slotId,
        card: (byId.get(s.itemId) ?? oc({ positions: [] })).chemistry,
      })),
      substitutes: [],
      reserves: [],
    },
    { ruleset: FC27_RULESET, manager: l.manager, affiliations: [] },
  );
  let sum = 0;
  for (const s of l.slots) {
    const level = chem.players.find((p) => p.slotId === s.slotId)?.points ?? 0;
    const card = byId.get(s.itemId);
    if (!card) return null;
    const sc = scorePlayer(card.scoring, s.position as ScoringPosition, BALANCED, {
      chemistryLevel: level as 0 | 1 | 2 | 3,
    });
    const v = adjustedModeScore(sc, mode) ?? NaN;
    expect(s.positionalScore).toBeCloseTo(v, 9);
    expect(s.chemistry).toBe(level);
    sum += v;
  }
  return { objective: sum / l.slots.length, chemistry: chem.total };
}

describe("chemistry-adjusted objective: exhaustive comparison", () => {
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    it(`seed ${String(seed)}: branch-and-bound and HiGHS match the exhaustive optimum`, () => {
      const cards = styledPool(seed);
      const brute = bruteForce(cards, F433(), { wc: 0, adjusted: "baseline" }).sets[0];
      if (!brute) throw new Error("no feasible lineup");
      for (const solver of ["branch-and-bound", "highs"] as const) {
        const r = optimizeLineups(adjustedReq(cards, { solver, highs }));
        expect(r.problems).toEqual([]);
        expect(r.status, solver).toBe("optimal");
        expect(r.lineups[0]?.objective, solver).toBeCloseTo(brute.objective, 9);
        // The returned lineup's objective is exactly the independent re-evaluation.
        const re = reEvaluate(cards, r);
        // Guard: the boosts actually matter in this instance.
        expect(r.lineups[0]?.slots.some((x) => (x.chemistryAdjustment?.delta ?? 0) > 0)).toBe(true);
        expect(re?.objective).toBeCloseTo(r.lineups[0]?.objective ?? NaN, 12);
        expect(re?.chemistry).toBe(r.lineups[0]?.chemistry);
        // Ties aside, the same set.
        if (
          brute.objective -
            (bruteForce(cards, F433(), { wc: 0, adjusted: "baseline" }).sets[1]?.objective ?? -1) >
          1e-9
        )
          expect(setOf(r), solver).toBe(brute.ids);
        for (const s of r.searches)
          if (s.termination !== "precheck") expect(s.fallbackReason, solver).toBeNull();
      }
    });
  }

  it("respects minimum chemistry, locks, position locks and exclusions like the reference", () => {
    const cards = styledPool(11);
    const locked = [cards[8]?.itemId ?? 0];
    const posLock = { itemId: cards[3]?.itemId ?? 0, slotId: "RB" };
    const excluded = [cards[13]?.itemId ?? 0];
    const pool = cards.filter((c) => !excluded.includes(c.itemId));
    const brute = bruteForce(pool, F433(), {
      wc: 0,
      adjusted: "baseline",
      minChemistry: 20,
      locked,
      positionLocks: [posLock],
    }).sets[0];
    for (const solver of ["branch-and-bound", "highs"] as const) {
      const r = optimizeLineups(
        adjustedReq(cards, {
          solver,
          highs,
          minChemistry: 20,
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
      expect(r.lineups[0]?.chemistry ?? 0).toBeGreaterThanOrEqual(20);
      expect(r.lineups[0]?.slots.find((s) => s.slotId === "RB")?.itemId).toBe(posLock.itemId);
    }
  });

  it("enhanced scores: solvers match the reference built on enriched scores", () => {
    const cards = styledPool(21).map((c) => ({
      ...c,
      scoring: { ...c.scoring, detailed: c.scoring.chemistryStyle?.detailed ?? null },
    }));
    const brute = bruteForce(cards, F433(), { wc: 0, adjusted: "enhanced-conservative" }).sets[0];
    for (const solver of ["branch-and-bound", "highs"] as const) {
      const r = optimizeLineups(
        adjustedReq(cards, { solver, highs, scoreSource: "enhanced-conservative" }),
      );
      expect(r.status, solver).toBe("optimal");
      expect(r.lineups[0]?.objective, solver).toBeCloseTo(brute?.objective ?? NaN, 9);
    }
  });

  it("is the same optimisation as balanced/quality when no card can be boosted", () => {
    // No usable detail anywhere: every adjusted score equals the unadjusted one.
    const cards = smallPool(3).map((c) => styled(c, STRIKER, false));
    const adj = optimizeLineups(adjustedReq(cards, { solver: "branch-and-bound" }));
    const quality = optimizeLineups(
      request(cards, { objective: { mode: "quality" }, count: 1, solver: "branch-and-bound" }),
    );
    expect(adj.lineups[0]?.objective).toBeCloseTo(quality.lineups[0]?.objective ?? NaN, 12);
    expect(adj.lineups[0]?.slots.every((s) => s.chemistryAdjustment?.applied === false)).toBe(true);
  });
});

describe("chemistry-adjusted objective: bounds and model consistency", () => {
  it("branch-and-bound never reports an upper bound below the true optimum", () => {
    let stopped = 0;
    for (const seed of [2, 7, 9]) {
      // 32 cards: too many to enumerate, so the optimum is the one both solvers prove.
      const cards = [...styledPool(seed), ...styledPool(seed + 100)];
      const full = optimizeLineups(adjustedReq(cards, { solver: "branch-and-bound" }));
      const mip = optimizeLineups(adjustedReq(cards, { solver: "highs", highs }));
      expect(full.status).toBe("optimal");
      expect(mip.status).toBe("optimal");
      const best = full.lineups[0]?.objective ?? NaN;
      expect(mip.lineups[0]?.objective).toBeCloseTo(best, 9);
      for (const maxNodes of [5, 20, 200]) {
        const r = optimizeLineups(
          adjustedReq(cards, { solver: "branch-and-bound", limits: { maxNodes } }),
        );
        if (r.status === "optimal") {
          expect(r.lineups[0]?.objective).toBeCloseTo(best, 9);
          continue;
        }
        stopped++;
        expect(r.upperBound).not.toBeNull();
        expect(r.upperBound ?? -Infinity).toBeGreaterThanOrEqual(best - 1e-9);
        if (r.lineups[0]) expect(r.lineups[0].objective).toBeLessThanOrEqual(best + 1e-9);
      }
    }
    // Guard: some searches really were stopped early, so bounds were exercised.
    expect(stopped).toBeGreaterThan(0);
  });

  it("MIP: true chemistry and level scores satisfy every row and the model objective is exact", () => {
    const r = rng(5);
    const f = F433();
    for (let trial = 0; trial < 25; trial++) {
      const cards = [...f.slots, ...f.slots].map((s) =>
        styled(
          oc({
            positions: [s.position],
            face: [0, 0, 0, 0, 0, 0].map(() => 60 + Math.floor(r() * 35)) as [
              number,
              number,
              number,
              number,
              number,
              number,
            ],
            club: 1 + Math.floor(r() * 4),
            league: 10 + Math.floor(r() * 3),
            nation: 20 + Math.floor(r() * 4),
          }),
          s.position === "GK" ? GLOVE : ([STRIKER, WALL, ALL_ROUND][trial % 3] ?? STRIKER),
          r() > 0.15,
        ),
      );
      const levels = (c: OptimizerCard, pos: string) =>
        c.chemistry.eligiblePositions.includes(pos)
          ? [0, 1, 2, 3].map(
              (k) =>
                adjustedModeScore(
                  scorePlayer(c.scoring, pos as ScoringPosition, BALANCED, {
                    chemistryLevel: k as 0 | 1 | 2 | 3,
                  }),
                  "baseline",
                ) ?? NaN,
            )
          : null;
      const p = compile({
        formation: f,
        cards: cards.map((c) => ({
          itemId: c.itemId,
          assetId: c.assetId,
          clubId: c.chemistry.clubId,
          leagueId: c.chemistry.leagueId,
          nationId: c.chemistry.nationId,
          contributions: { club: 1, nation: 1, league: 1, every: 0, full: false },
          scoreFor: (pos: string) => levels(c, pos)?.[0] ?? null,
          levelsFor: (pos: string) => levels(c, pos),
        })),
        adjusted: true,
        ruleset: FC27_RULESET,
        affiliations: [],
        manager: null,
      });
      const built = buildHighsModel(highs, p, {
        wc: 0,
        minChemistry: 0,
        lockedCards: [],
        positionLocks: new Map(),
        forbidden: [],
        minDifferent: 1,
      });
      for (const assignment of [f.slots.map((_, i) => i), f.slots.map((_, i) => i + 11)]) {
        const v = consistentVector(p, built, assignment);
        expect(violatedRows(built, v)).toEqual([]);
        let modelObjective = 0;
        built.model.colCost.forEach((c, j) => (modelObjective += c * (v[j] ?? 0)));
        expect(modelObjective).toBeCloseTo(assignmentValue(p, assignment, 0).objective, 9);
        // Any other chemistry value for a card breaks a row (scores follow chemistry exactly).
        for (const [, cc] of built.chemCols)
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

describe("chemistry-adjusted objective: usage", () => {
  const cards = styledPool(4);
  it.each([
    [
      "a chemistry weight",
      { objective: { mode: "chemistry-adjusted", chemistryWeight: 5 } },
      /no chemistry weight/,
    ],
    ["rating scores", { scoreSource: "rating" }, /needs positional scores/],
  ] as const)("refuses %s", (_, extra, message) => {
    const r = optimizeLineups(adjustedReq(cards, extra));
    expect(r.problems.join(" ")).toMatch(message);
    expect(r.lineups).toEqual([]);
  });

  it("refuses cards without a table and cards with two tables", () => {
    const plain = smallPool(4);
    expect(optimizeLineups(adjustedReq(plain)).problems.join(" ")).toMatch(
      /needs a local chemistry-style table/,
    );
    const other = { ...TABLE, id: "cs-000000000000" };
    const mixed = cards.map((c, i) => (i === 0 ? styled(c, STRIKER, true, other) : c));
    expect(optimizeLineups(adjustedReq(mixed)).problems.join(" ")).toMatch(
      /different chemistry-style tables/,
    );
  });

  it("leaves the other objectives untouched when a table is attached", () => {
    const plain = smallPool(6);
    const withStyles = plain.map((c) => styled(c, ALL_ROUND, true));
    for (const mode of ["balanced", "quality", "chemistry-first"] as const) {
      const a = optimizeLineups(request(plain, { objective: { mode }, count: 1 }));
      const b = optimizeLineups(request(withStyles, { objective: { mode }, count: 1 }));
      expect(b.lineups[0]?.objective).toBe(a.lineups[0]?.objective);
      expect(setOf(b)).toBe(setOf(a));
      expect(b.lineups[0]?.chemistryStyleTableId).toBeNull();
      expect(b.lineups[0]?.slots.every((s) => s.chemistryAdjustment === null)).toBe(true);
    }
  });

  it("reports the table and per-slot adjustments with the unadjusted score", () => {
    const r = optimizeLineups(adjustedReq(cards, { solver: "branch-and-bound" }));
    const l = r.lineups[0];
    expect(l?.chemistryStyleTableId).toBe(TABLE.id);
    for (const s of l?.slots ?? []) {
      expect(s.chemistryAdjustment).not.toBeNull();
      expect(s.positionalScore - (s.chemistryAdjustment?.unadjusted ?? 0)).toBeCloseTo(
        s.chemistryAdjustment?.delta ?? NaN,
        12,
      );
      if (s.chemistry === 0) expect(s.chemistryAdjustment?.delta).toBe(0);
    }
  });
});
