/**
 * Enhanced scoring modes (Phase 4B). All cards, names and values are
 * synthetic; expected numbers are worked out by hand from the balanced
 * profile (ST face weights PAC .25 SHO .40 PAS .05 DRI .20 PHY .10; FWD
 * detailed acceleration .12, sprintSpeed .10; blend α = .5).
 */
import { describe, expect, it } from "vitest";
import type { EnrichedPlayer } from "../src/enrichment/enrich.js";
import { enrichPlayer } from "../src/enrichment/enrich.js";
import {
  inferPlayStyleMappings,
  strongPlayStyleLabels,
} from "../src/enrichment/playStyleInference.js";
import type { DetailedAttribute, DetailedAttributes } from "../src/metadata/model.js";
import { scorePlayer } from "../src/scoring/engine.js";
import {
  buildDetailedReference,
  detailedAdjustment,
  FACE_FORMULAS,
  faceConsistency,
  undetectedErrorBound,
  withDetailedReference,
} from "../src/scoring/faceModel.js";
import { toScoringCard } from "../src/scoring/input.js";
import { BALANCED, validateScoringProfile } from "../src/scoring/profiles.js";
import type { ScoringProfile } from "../src/scoring/types.js";
import { catalogOf, datasetDoc, EVIDENCE, owned } from "./fixtures/metadata.js";
import { sc } from "./fixtures/scoring.js";
import { card } from "./fixtures/sync.js";

type Six = [number, number, number, number, number, number];
const CATEGORIES = ["pace", "shooting", "passing", "dribbling", "defending", "physical"] as const;

/** Detailed attributes equal, within each face category, to that face value. */
function uniform(face: Six, patch: Partial<Record<DetailedAttribute, number>> = {}) {
  const out: Partial<Record<DetailedAttribute, number>> = {};
  CATEGORIES.forEach((cat, i) => {
    for (const k of Object.keys(FACE_FORMULAS[cat]) as DetailedAttribute[]) out[k] = face[i] ?? 0;
  });
  return { ...out, ...patch } as DetailedAttributes;
}
const comp = (s: ReturnType<typeof scorePlayer>, id: string) =>
  s.components.find((c) => c.id === id);
const withBlend = (detailedBlend: number): ScoringProfile => ({
  ...BALANCED,
  bonuses: { ...BALANCED.bonuses, detailedBlend },
});

describe("face model", () => {
  it("accepts detailed attributes that reproduce the face attributes", () => {
    const face: Six = [85, 80, 80, 80, 40, 75];
    const d = uniform(face, { acceleration: 90, sprintSpeed: 81 }); // .45×90 + .55×81 = 85.05
    const c = faceConsistency(sc({ face }).face, d);
    expect(c.consistent).toBe(true);
    expect(c.residuals["pace"]).toBeCloseTo(-0.05, 9);
  });

  it("rejects detailed attributes that do not, and names the category", () => {
    const c = faceConsistency(
      sc({ face: [85, 80, 80, 80, 40, 75] }).face,
      uniform([70, 80, 80, 80, 40, 75]),
    );
    expect(c.consistent).toBe(false);
    expect(c.detail).toMatch(/pace off by 15\.0/);
  });

  it("checks goalkeepers against their gk_* attributes, never speed", () => {
    const gk = sc({ gk: true, face: [84, 80, 75, 86, 50, 82] });
    const d = { gkDiving: 84, gkHandling: 80, gkKicking: 75, gkReflexes: 86, gkPositioning: 82 };
    expect(faceConsistency(gk.face, d).consistent).toBe(true);
    expect(faceConsistency(gk.face, { ...d, gkReflexes: 70 }).consistent).toBe(false);
  });

  it("gives 0 when sub-attributes are equal within every category", () => {
    const adj = detailedAdjustment(
      BALANCED.positions.ST.faceWeights,
      BALANCED.positions.ST.detailedWeights,
      uniform([85, 80, 70, 82, 40, 75]),
      1,
    );
    expect(adj.points).toBeCloseTo(0, 12);
  });
});

describe("enhanced scoring in the engine", () => {
  // acceleration 90 / sprintSpeed 80: pace .45×90 + .55×80 = 84.5 (face 85, within rounding).
  const face: Six = [85, 80, 80, 80, 80, 80];
  const quick = sc({ face, detailed: uniform(face, { acceleration: 90, sprintSpeed: 80 }) });
  // ST pace: .25 × .5 × [(12/22 − .45) × 90 + (10/22 − .55) × 80] = .125 × .954545… = .119318…
  const expected = 0.25 * 0.5 * ((12 / 22 - 0.45) * 90 + (10 / 22 - 0.55) * 80);

  it("adjusts within the face categories, keeping the baseline intact", () => {
    const s = scorePlayer(quick, "ST", BALANCED);
    expect(s.baselineScore).toBeCloseTo(0.25 * 85 + 0.75 * 80, 9);
    expect(comp(s, "detailed-attributes")).toMatchObject({ status: "evaluated" });
    expect(comp(s, "detailed-attributes")?.points).toBeCloseTo(expected, 9);
    expect(s.enrichedScore).toBeCloseTo(81.25 + expected, 9);
    // Explanation reconciles exactly: face terms + adjustment terms.
    const total = s.explanation.enrichedTerms.reduce((n, t) => n + t.contribution, 0);
    expect(total + s.explanation.clampAdjustment).toBeCloseTo(s.enrichedScore ?? NaN, 9);
  });

  it("blend 0 reproduces the baseline exactly", () => {
    const s = scorePlayer(quick, "ST", withBlend(0));
    expect(s.enrichedScore).toBe(s.baselineScore);
  });

  it("goalkeepers get no adjustment (their face attributes are the detailed ones)", () => {
    const gk = sc({
      gk: true,
      face: [84, 80, 75, 86, 50, 82],
      detailed: { gkDiving: 84, gkHandling: 80, gkKicking: 75, gkReflexes: 86, gkPositioning: 82 },
    });
    const s = scorePlayer(gk, "GK", BALANCED);
    expect(comp(s, "detailed-attributes")).toMatchObject({ status: "evaluated", points: 0 });
    expect(s.enrichedScore).toBe(s.baselineScore);
  });

  it("centres on a frozen reference average, so missing data is neither rewarded nor penalized", () => {
    const flat = sc({ face, detailed: uniform(face) });
    const none = sc({ face });
    const ref = buildDetailedReference("ref-test", BALANCED, [quick, flat, none]);
    expect(ref.cardsUsed).toBe(2); // "none" has no detailed data
    // Pool at ST: quick (pace gap .954545…) and flat (0): mean gap .477…
    expect(ref.gaps.ST?.pace).toBeCloseTo(((12 / 22 - 0.45) * 90 + (10 / 22 - 0.55) * 80) / 2, 9);
    const centred = withDetailedReference(BALANCED, ref);
    expect(validateScoringProfile(centred)).toEqual([]);
    const pts = (c: typeof quick) =>
      comp(scorePlayer(c, "ST", centred), "detailed-attributes")?.points;
    expect(pts(quick)).toBeCloseTo(expected / 2, 9);
    expect(pts(flat)).toBeCloseTo(-expected / 2, 9);
    expect(pts(none)).toBe(0); // the reference average
    const s = scorePlayer(quick, "ST", centred);
    expect(
      s.explanation.enrichedTerms.some((t) =>
        t.key.startsWith("reference average at ST (ref-test)"),
      ),
    ).toBe(true);
    expect(comp(s, "detailed-attributes")?.basis).toBe("consistency-checked");
  });

  it("is stable: unrelated cards change nothing once the reference is frozen", () => {
    const ref = withDetailedReference(
      BALANCED,
      buildDetailedReference("ref-frozen", BALANCED, [
        quick,
        sc({ face, detailed: uniform(face) }),
      ]),
    );
    const before = scorePlayer(quick, "ST", ref).enrichedScore;
    // A newly imported card plays no part in a frozen reference.
    const newcomer = sc({ face, detailed: uniform(face, { acceleration: 99, sprintSpeed: 73 }) });
    expect(scorePlayer(newcomer, "ST", ref).enrichedScore).not.toBeNull();
    expect(scorePlayer(quick, "ST", ref).enrichedScore).toBe(before);
  });

  it("bounds what the consistency check can miss in one attribute", () => {
    // ST, finishing-heavy shooting mix: positioning has EA weight .05, so the
    // check (tolerance 1) misses errors up to 20 points in it.
    const b = undetectedErrorBound(
      BALANCED.positions.ST.faceWeights,
      BALANCED.positions.ST.detailedWeights,
      0.5,
    );
    const pos = b.find((x) => x.attribute === "positioning");
    expect(pos?.maxError).toBeCloseTo(20, 9);
    // .40 (SHO) × .5 × |12/42 − .05| × 20 = .9429
    expect(pos?.points).toBeCloseTo(0.4 * 0.5 * (12 / 42 - 0.05) * 20, 9);
  });

  it("marks inferred PlayStyle points as inferred, never verified", () => {
    const s = scorePlayer(
      sc({ ps: [{ code: 0, label: "Finesse Shot", evidence: "inferred" }] }),
      "ST",
      BALANCED,
    );
    expect(comp(s, "playstyles")).toMatchObject({
      status: "evaluated",
      points: 1.5,
      basis: "inferred",
    });
    expect(comp(s, "playstyles")?.terms[0]?.key).toBe("Finesse Shot (inferred)");
    expect(comp(s, "playstyles")?.detail).toMatch(/1 through inferred mappings/);
  });
});

// --- PlayStyle inference ----------------------------------------------------------------

interface Fake {
  asset: number;
  base: number[];
  plus?: number[];
  names: { base: string[]; plus?: string[] } | null;
  modified?: boolean;
}
function fake(f: Fake): EnrichedPlayer {
  return {
    itemId: f.asset,
    assetId: f.asset,
    modifiedFromReference: f.modified ?? false,
    owned: { playStyles: { base: f.base, plus: f.plus ?? [] } },
    fields: {
      playStyleNames: f.names
        ? {
            status: "inferred",
            value: { base: f.names.base, plus: f.names.plus ?? [] },
            origin: "card-metadata",
            source: null,
            reason: "synthetic",
          }
        : { status: "missing", reason: "synthetic" },
    },
  } as unknown as EnrichedPlayer;
}
/** n players carrying code 1 = "Alpha"; every card also carries code 2 = "Beta" or not. */
function pool(n: number): EnrichedPlayer[] {
  const out: EnrichedPlayer[] = [];
  for (let i = 0; i < n; i++) {
    out.push(fake({ asset: 100 + i, base: [1], names: { base: ["Alpha"] } }));
    out.push(fake({ asset: 200 + i, base: [2], names: { base: ["Beta"] } }));
  }
  return out;
}

describe("PlayStyle inference", () => {
  it("maps codes by elimination and labels every result inferred", () => {
    const inf = inferPlayStyleMappings(pool(6));
    const one = inf.codes.find((c) => c.code === 1);
    expect(one).toMatchObject({
      name: "Alpha",
      strength: "strong",
      evidence: "inferred",
      players: 6,
      contradictions: 0,
      closestRival: { name: "Beta", separatingPlayers: 12 },
    });
    expect(new Set(inf.codes.map((c) => c.evidence as string))).toEqual(new Set(["inferred"]));
    expect([...strongPlayStyleLabels(inf)]).toEqual([
      [1, "Alpha"],
      [2, "Beta"],
    ]);
  });

  it("is weak, and not scored, when too few players separate it from a rival", () => {
    const inf = inferPlayStyleMappings(pool(2));
    expect(inf.codes.find((c) => c.code === 1)).toMatchObject({ name: "Alpha", strength: "weak" });
    expect(strongPlayStyleLabels(inf).size).toBe(0);
    expect(
      strongPlayStyleLabels(inferPlayStyleMappings(pool(2), { minPlayers: 2, minSeparation: 4 }))
        .size,
    ).toBe(2);
  });

  it("is ambiguous when two codes always appear together", () => {
    const cards = [...pool(6)];
    for (let i = 0; i < 6; i++)
      cards.push(fake({ asset: 300 + i, base: [3, 4], names: { base: ["Gamma", "Delta"] } }));
    const inf = inferPlayStyleMappings(cards);
    expect(inf.codes.find((c) => c.code === 3)).toMatchObject({
      name: null,
      strength: "ambiguous",
      candidates: ["Delta", "Gamma"],
    });
    expect(strongPlayStyleLabels(inf).has(3)).toBe(false);
  });

  it("is contradicted when no name agrees on every card", () => {
    const cards = [...pool(6), fake({ asset: 999, base: [1], names: { base: ["Beta"] } })];
    expect(inferPlayStyleMappings(cards).codes.find((c) => c.code === 1)?.strength).toBe(
      "contradicted",
    );
  });

  it("requires the same tier: a PlayStyle+ code never maps to a base-only name", () => {
    const cards = [
      ...pool(6),
      fake({ asset: 400, base: [], plus: [1], names: { base: ["Alpha"], plus: [] } }),
    ];
    // Excluded (count mismatch per tier), so the mapping is unchanged.
    const inf = inferPlayStyleMappings(cards);
    expect(inf.excludedCards).toBe(1);
    expect(inf.codes.find((c) => c.code === 1)?.strength).toBe("strong");
  });

  it("excludes modified and unmatched cards", () => {
    const cards = [
      ...pool(6),
      fake({ asset: 500, base: [1], names: { base: ["Beta"] }, modified: true }),
      fake({ asset: 501, base: [1], names: null }),
    ];
    const inf = inferPlayStyleMappings(cards);
    expect(inf.excludedCards).toBe(2);
    expect(inf.codes.find((c) => c.code === 1)?.strength).toBe("strong");
  });

  it("counts players, not cards: two versions of one player are one observation", () => {
    const cards = [
      fake({ asset: 1, base: [1], names: { base: ["Alpha"] } }),
      fake({ asset: 1, base: [1], names: { base: ["Alpha"] } }),
      ...pool(6).filter((e) => e.owned.playStyles.base[0] === 2),
    ];
    expect(inferPlayStyleMappings(cards).codes.find((c) => c.code === 1)).toMatchObject({
      players: 1,
      strength: "weak",
    });
  });
});

// --- Scoring modes in the input adapter ---------------------------------------------------

describe("scoring modes", () => {
  const [p] = owned(card(1, { baseTraits: [0], iconTraits: [7] }));
  if (!p) throw new Error("fixture");
  const catalog = catalogOf(
    datasetDoc({
      players: [{ assetId: 800_001, name: { display: "Synthetic Player" }, heightCm: 190 }],
      cards: [
        {
          resourceId: 800_001,
          assetId: 800_001,
          skillMoves: 4,
          weakFoot: 4,
          playStyleNames: { base: ["Finesse Shot"], plus: ["Gamechanger"] },
        },
      ],
    }),
  );
  const e = enrichPlayer(p, catalog);
  const strong = new Map([
    [0, "Finesse Shot"],
    [7, "Gamechanger"],
  ]);

  it("baseline ignores enrichment entirely", () => {
    const b = toScoringCard(p, e, { mode: "baseline", inferredPlayStyles: strong });
    expect(b.detailed).toBeNull();
    expect(b.playStyles.base).toEqual([{ code: 0, label: null }]);
    expect(b.exclusions).toBeUndefined();
  });

  it("conservative never uses inferred labels, inferred star codes or reference height", () => {
    const c = toScoringCard(p, e, { mode: "enhanced-conservative", inferredPlayStyles: strong });
    expect(c.playStyles.base).toEqual([{ code: 0, label: null }]);
    expect(c.skillMoves).toBeNull();
    expect(c.weakFoot).toBeNull();
    expect(c.heightCm).toBeNull();
    const s = scorePlayer(c, "ST", BALANCED);
    expect(comp(s, "playstyles")?.detail).toMatch(/experimental mode only/);
    expect(comp(s, "roles")?.status).not.toBe("evaluated");
  });

  it("experimental adds strong inferred labels from the OWNED codes, marked inferred", () => {
    const x = toScoringCard(p, e, { mode: "enhanced-experimental", inferredPlayStyles: strong });
    expect(x.playStyles.base).toEqual([{ code: 0, label: "Finesse Shot", evidence: "inferred" }]);
    expect(x.playStyles.plus).toEqual([{ code: 7, label: "Gamechanger", evidence: "inferred" }]);
    // ST: Finesse Shot 1.5 + Gamechanger 1 × 2 = 3.5.
    expect(comp(scorePlayer(x, "ST", BALANCED), "playstyles")).toMatchObject({
      points: 3.5,
      basis: "inferred",
    });
    // Unmatched cards get the same treatment: labels need only the owned codes.
    const bare = toScoringCard(p, null, {
      mode: "enhanced-experimental",
      inferredPlayStyles: strong,
    });
    expect(bare.playStyles.base[0]?.label).toBe("Finesse Shot");
  });

  it("a verified mapping wins over an inferred one and is not marked inferred", () => {
    const verifiedCatalog = catalogOf(
      datasetDoc({
        codes: { playStyle: [{ code: 0, label: "Finesse Shot", evidence: EVIDENCE }] },
      }),
    );
    const v = toScoringCard(p, enrichPlayer(p, verifiedCatalog), {
      mode: "enhanced-experimental",
      inferredPlayStyles: new Map([[0, "Something Else"]]),
    });
    expect(v.playStyles.base[0]).toEqual({ code: 0, label: "Finesse Shot" });
  });
});
