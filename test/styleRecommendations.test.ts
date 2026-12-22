/**
 * Chemistry-style recommendations (Phase 4D): ranking, tie-breaking, chemistry
 * 0, compatibility, missing and modified detail, the 99 cap, score bounds, no
 * double counting and no mutation. Synthetic cards and styles only.
 */
import { describe, expect, it } from "vitest";
import type { DetailedAttributes } from "../src/metadata/model.js";
import {
  CHEMISTRY_LEVELS,
  findStyle,
  type ChemistryLevel,
  type ChemistryStyleTable,
} from "../src/scoring/chemistryStyles.js";
import { adjustedModeScore, modeScore, scorePlayer } from "../src/scoring/engine.js";
import { BALANCED } from "../src/scoring/profiles.js";
import {
  compatibleStyles,
  policyScore,
  recommendStyles,
} from "../src/scoring/styleRecommendations.js";
import type { ScoringCard, ScoringMode, ScoringPosition } from "../src/scoring/types.js";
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
import { oc, rng } from "./fixtures/optimizer.js";

const TABLE = richStyleTable();
const MODES: readonly ScoringMode[] = ["baseline", "enhanced-conservative"];

function styleOf(id: number) {
  const st = findStyle(TABLE, id);
  if (!st) throw new Error(`no style ${String(id)}`);
  return st;
}

function card(
  positions: string[],
  face: [number, number, number, number, number, number],
  styleId: number | null,
  detail: "consistent" | "missing" | "withheld" = "consistent",
  table: ChemistryStyleTable = TABLE,
): ScoringCard {
  const c = oc({ positions, face }).scoring;
  const f = c.face;
  const detailed: DetailedAttributes | null =
    detail !== "consistent"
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
  return {
    ...c,
    detailed: detail === "consistent" ? detailed : null,
    chemistryStyle: {
      tableId: table.id,
      maxAttribute: table.maxAttribute,
      styleId,
      style: findStyle(table, styleId),
      detailed,
      ...(detail === "withheld"
        ? { withheld: "Owned card differs from its reference (Evolution); attributes withheld." }
        : {}),
    },
  };
}

const rec = (
  c: ScoringCard,
  pos: ScoringPosition,
  level: ChemistryLevel,
  mode: ScoringMode = "baseline",
) => {
  const r = recommendStyles(c, pos, BALANCED, mode, level, TABLE);
  if (!r) throw new Error("no recommendation");
  return r;
};

describe("ranking and tie-breaking", () => {
  const st = card(["ST"], [86, 84, 75, 80, 40, 72], WALL);

  it("ranks every compatible style by adjusted score and recommends the best", () => {
    const r = rec(st, "ST", 3);
    expect(r.available).toBe(true);
    expect(r.ranked.map((o) => o.styleId).sort()).toEqual(
      compatibleStyles(TABLE, "outfield")
        .map((s) => s.id)
        .sort(),
    );
    for (let i = 1; i < r.ranked.length; i++)
      expect(r.ranked[i - 1]?.score ?? 0).toBeGreaterThanOrEqual((r.ranked[i]?.score ?? 0) - 1e-9);
    // Each option is exactly the engine's score with that style as an override.
    for (const o of r.ranked) {
      const s = scorePlayer(st, "ST", BALANCED, {
        chemistryLevel: 3,
        styleOverride: styleOf(o.styleId),
      });
      expect(o.score).toBe(adjustedModeScore(s, "baseline"));
      expect(o.improvement).toBeCloseTo(o.score - r.equipped.score, 12);
    }
    expect(r.best.change).toBe(true);
    expect(r.best.styleId).toBe(r.ranked[0]?.styleId);
    expect(r.best.improvement).toBeGreaterThan(0);
    expect(r.best.score).toBe(r.ranked[0]?.score);
  });

  it("prefers the equipped style on a tie, then the lower id (deterministic)", () => {
    // A defender equipped with Wall Twin: Wall Kit has identical boosts.
    const cb = card(["CB"], [70, 40, 60, 62, 86, 84], WALL_TWIN);
    for (const level of [1, 2, 3] as const) {
      const r = rec(cb, "CB", level);
      const wall = r.ranked.find((o) => o.styleId === WALL);
      const twin = r.ranked.find((o) => o.styleId === WALL_TWIN);
      expect(wall?.score).toBe(twin?.score);
      // The equipped twin ranks before its tie; never a needless change between equals.
      const iTwin = r.ranked.findIndex((o) => o.styleId === WALL_TWIN);
      const iWall = r.ranked.findIndex((o) => o.styleId === WALL);
      expect(iTwin).toBeLessThan(iWall);
      if (r.best.change) expect(r.best.styleId).not.toBe(WALL);
    }
    // Equipped with something else: of the two equal styles the lower id ranks first.
    const other = card(["CB"], [70, 40, 60, 62, 86, 84], STRIKER);
    const r = rec(other, "CB", 3);
    const iw = r.ranked.findIndex((o) => o.styleId === WALL);
    const it2 = r.ranked.findIndex((o) => o.styleId === WALL_TWIN);
    expect(iw).toBeLessThan(it2);
    // Same inputs, same answer.
    expect(rec(other, "CB", 3)).toEqual(r);
  });

  it("recommends no change at chemistry 0, whatever is equipped", () => {
    for (const equipped of [WALL, STRIKER, null, 999]) {
      const c = card(["ST"], [86, 84, 75, 80, 40, 72], equipped);
      for (const mode of MODES) {
        const r = rec(c, "ST", 0, mode);
        expect(r.best.change).toBe(false);
        expect(r.best.improvement).toBe(0);
        for (const o of r.ranked) expect(o.score).toBe(r.unadjusted);
        expect(r.equipped.score).toBe(r.unadjusted);
      }
    }
  });

  it("keeps the equipped style when it is already the best", () => {
    const st2 = card(["ST"], [86, 84, 75, 80, 40, 72], WALL);
    const best = rec(st2, "ST", 3).best.styleId;
    const r = rec(card(["ST"], [86, 84, 75, 80, 40, 72], best), "ST", 3);
    expect(r.best.change).toBe(false);
    expect(r.best.styleId).toBe(best);
    expect(r.ranked[0]?.equipped).toBe(true);
  });

  it("an equipped style that is unknown or of the wrong kind scores unboosted and is replaced", () => {
    for (const equipped of [999, GLOVE, null]) {
      const r = rec(card(["ST"], [86, 84, 75, 80, 40, 72], equipped), "ST", 2);
      expect(r.equipped.score).toBe(r.unadjusted);
      expect(r.equipped.applied).toBe(false);
      expect(r.best.change).toBe(true);
    }
  });
});

describe("compatibility, metadata and Evolution safeguards", () => {
  it("goalkeepers are offered goalkeeper styles only, outfield players outfield styles only", () => {
    const gk = card(["GK"], [84, 82, 70, 86, 60, 83], GLOVE);
    const r = rec(gk, "GK", 3);
    expect(r.ranked.map((o) => o.styleId).sort()).toEqual([GLOVE, REACH]);
    const out = rec(card(["CM"], [75, 70, 84, 82, 70, 72], STRIKER), "CM", 3);
    expect(out.ranked.some((o) => o.styleId === GLOVE || o.styleId === REACH)).toBe(false);
  });

  it("recommends nothing without detailed attributes, or when they are withheld (Evolution)", () => {
    for (const detail of ["missing", "withheld"] as const) {
      const c = card(["ST"], [86, 84, 75, 80, 40, 72], WALL, detail);
      for (const level of CHEMISTRY_LEVELS) {
        const r = rec(c, "ST", level);
        expect(r.available).toBe(false);
        expect(r.ranked).toEqual([]);
        expect(r.best).toMatchObject({ styleId: WALL, change: false, improvement: 0 });
        expect(r.best.score).toBe(r.unadjusted);
        expect(r.reason).toMatch(/No recommendation/);
      }
    }
    const evo = rec(card(["ST"], [86, 84, 75, 80, 40, 72], WALL, "withheld"), "ST", 3);
    expect(evo.reason).toMatch(/Evolution/);
  });

  it("returns null without a style view or a score at the position", () => {
    const plain = oc({ positions: ["ST"] }).scoring;
    expect(recommendStyles(plain, "ST", BALANCED, "baseline", 3, TABLE)).toBeNull();
    const gk = card(["GK"], [84, 82, 70, 86, 60, 83], GLOVE);
    expect(recommendStyles(gk, "ST", BALANCED, "baseline", 3, TABLE)).toBeNull();
  });

  it("refuses a table other than the card's", () => {
    const c = card(["ST"], [86, 84, 75, 80, 40, 72], WALL);
    expect(() =>
      recommendStyles(c, "ST", BALANCED, "baseline", 3, { ...TABLE, id: "cs-000000000000" }),
    ).toThrow(/carries style table/);
  });
});

describe("boost arithmetic and score contract", () => {
  it("caps every boosted attribute at 99 and never counts a boost twice", () => {
    // Near-maximal attributes: most boosts are capped.
    const c = card(["CM"], [98, 97, 98, 98, 96, 97], ALL_ROUND);
    for (const level of [1, 2, 3] as const) {
      const r = rec(c, "CM", level);
      for (const o of r.ranked)
        for (const b of o.boosts) {
          expect(b.boosted).toBeLessThanOrEqual(99);
          expect(b.applied).toBe(b.boosted - b.base);
          expect(b.applied).toBeLessThanOrEqual(b.boost);
        }
    }
    // Uncapped, the all-attribute style adds exactly its per-attribute boost: weights sum
    // to one, so nothing is counted twice.
    const mid = card(["CM"], [72, 70, 74, 73, 68, 71], STRIKER);
    for (const level of [1, 2, 3] as const) {
      const r = rec(mid, "CM", level);
      expect(r.ranked.find((o) => o.styleId === ALL_ROUND)?.delta).toBeCloseTo(level, 9);
    }
  });

  it("every option stays within 0-100, at least the unadjusted score, in every mode", () => {
    const r = rng(42);
    const face = (lo: number) =>
      [0, 0, 0, 0, 0, 0].map(() => lo + Math.floor(r() * (100 - lo))) as [
        number,
        number,
        number,
        number,
        number,
        number,
      ];
    let checked = 0;
    for (let i = 0; i < 60; i++) {
      const gk = i % 5 === 0;
      const lo = i % 2 === 0 ? 90 : 40;
      const c = card(gk ? ["GK"] : ["ST", "CM", "CB"], face(lo), gk ? GLOVE : WALL);
      for (const pos of (gk ? ["GK"] : ["ST", "CM", "CB"]) as ScoringPosition[])
        for (const mode of MODES)
          for (const level of CHEMISTRY_LEVELS) {
            const x = rec(c, pos, level, mode);
            for (const o of x.ranked) {
              expect(o.score).toBeGreaterThanOrEqual(x.unadjusted - 1e-12);
              expect(o.score).toBeLessThanOrEqual(100);
              expect(o.score).toBeGreaterThanOrEqual(0);
              checked++;
            }
            expect(x.best.score).toBeGreaterThanOrEqual(x.equipped.score);
            expect(policyScore(x, "optimize")).toBe(x.best.score);
            expect(policyScore(x, "equipped")).toBe(x.equipped.score);
          }
    }
    expect(checked).toBeGreaterThan(1000);
  });

  it("is monotone in chemistry for every style", () => {
    const c = card(["ST"], [86, 84, 75, 80, 40, 72], WALL);
    const byLevel = CHEMISTRY_LEVELS.map((k) => rec(c, "ST", k));
    for (const st of compatibleStyles(TABLE, "outfield"))
      for (let k = 1; k < 4; k++) {
        const now = byLevel[k]?.ranked.find((o) => o.styleId === st.id)?.score ?? NaN;
        const before =
          byLevel[k - 1]?.ranked.find((o) => o.styleId === st.id)?.score ?? byLevel[0]?.unadjusted;
        expect(now).toBeGreaterThanOrEqual((before ?? NaN) - 1e-12);
      }
  });

  it("the equipped score is the Phase 4C score, and the unadjusted score is unchanged", () => {
    const c = card(["ST", "CAM"], [86, 84, 75, 80, 40, 72], STRIKER);
    for (const mode of MODES)
      for (const pos of ["ST", "CAM"] as const)
        for (const level of CHEMISTRY_LEVELS) {
          const s = scorePlayer(c, pos, BALANCED, { chemistryLevel: level });
          const r = rec(c, pos, level, mode);
          expect(r.equipped.score).toBe(adjustedModeScore(s, mode));
          expect(r.unadjusted).toBe(modeScore(scorePlayer(c, pos, BALANCED), mode));
        }
  });

  it("never mutates the card or the table", () => {
    const deepFreeze = <T>(o: T): T => {
      if (o && typeof o === "object") {
        for (const v of Object.values(o)) deepFreeze(v);
        Object.freeze(o);
      }
      return o;
    };
    const table = deepFreeze(structuredClone(TABLE));
    const c = deepFreeze(card(["ST"], [86, 84, 75, 80, 40, 72], WALL, "consistent", table));
    const before = JSON.stringify([c, table]);
    for (const level of CHEMISTRY_LEVELS)
      recommendStyles(c, "ST", BALANCED, "baseline", level, table);
    expect(JSON.stringify([c, table])).toBe(before);
  });

  it("an override marks the score hypothetical; the equipped style is not", () => {
    const c = card(["ST"], [86, 84, 75, 80, 40, 72], WALL);
    const own = scorePlayer(c, "ST", BALANCED, { chemistryLevel: 3 }).chemistryAdjustment;
    expect(own?.hypothetical).toBe(false);
    const other = scorePlayer(c, "ST", BALANCED, {
      chemistryLevel: 3,
      styleOverride: styleOf(STRIKER),
    });
    expect(other.chemistryAdjustment?.hypothetical).toBe(true);
    expect(other.chemistryAdjustment?.styleId).toBe(STRIKER);
    expect(other.chemistryAdjustment?.reason).toMatch(/^Hypothetical/);
  });
});
