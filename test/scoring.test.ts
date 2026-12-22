/**
 * Positional scoring tests. Expected values are computed by hand from the
 * balanced weights (ST: PAC .25 SHO .40 PAS .05 DRI .20 PHY .10; CB: PAC .20
 * PAS .10 DRI .05 DEF .40 PHY .25; GK: DIV .25 HAN .15 KIC .05 REF .30 SPD .05
 * POS .20), never taken from the engine.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { calculateChemistry } from "../src/chemistry/engine.js";
import { FC27_RULESET } from "../src/chemistry/rules.js";
import { MetadataCatalog } from "../src/metadata/catalog.js";
import { enrichPlayer } from "../src/enrichment/enrich.js";
import {
  comparePair,
  comparePlayers,
  rankingSensitivity,
  rankPlayers,
  scorePlayer,
} from "../src/scoring/engine.js";
import { toScoringCard } from "../src/scoring/input.js";
import { evaluateLineup } from "../src/scoring/lineup.js";
import {
  adjustProfile,
  BALANCED,
  getScoringProfile,
  parseMultipliers,
  SCORING_PROFILES,
  validateScoringProfile,
} from "../src/scoring/profiles.js";
import { SCORING_POSITIONS, type ScoringCard, type ScoringProfile } from "../src/scoring/types.js";
import { cc, lineupOf } from "./fixtures/chemistry.js";
import { catalogOf, datasetDoc, EVIDENCE, owned } from "./fixtures/metadata.js";
import { known, sc, unknown } from "./fixtures/scoring.js";
import { card } from "./fixtures/sync.js";

const profile = (id: string): ScoringProfile => {
  const p = getScoringProfile(id);
  if (!p) throw new Error(id);
  return p;
};
const close = (a: number | null, b: number): void => {
  expect(a).toBeCloseTo(b, 9);
};
const sumOf = (xs: readonly { contribution: number }[]) =>
  xs.reduce((n, x) => n + x.contribution, 0);

describe("profiles", () => {
  it.each(SCORING_PROFILES.map((p) => [p.id, p] as const))(
    "%s is valid, versioned and normalized",
    (_id, p) => {
      expect(validateScoringProfile(p)).toEqual([]);
      expect(p.version).toMatch(/\d{4}-\d{2}-\d{2}/);
      for (const pos of SCORING_POSITIONS) {
        const w = Object.values(p.positions[pos].faceWeights);
        expect(w.every((x) => x >= 0)).toBe(true);
        expect(w.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 12);
      }
    },
  );

  it("uses goalkeeper attributes only for GK", () => {
    expect(Object.keys(BALANCED.positions.GK.faceWeights).sort()).toEqual([
      "diving",
      "handling",
      "kicking",
      "positioning",
      "reflexes",
      "speed",
    ]);
    expect(Object.keys(BALANCED.positions.ST.faceWeights)).not.toContain("diving");
  });

  it.each([
    [
      "negative weight",
      (p: ScoringProfile) =>
        withPos(p, "CB", {
          faceWeights: { ...p.positions.CB.faceWeights, pace: -0.2, defending: 0.8 },
        }),
      /non-negative/,
    ],
    [
      "weights not summing to 1",
      (p: ScoringProfile) =>
        withPos(p, "CB", { faceWeights: { ...p.positions.CB.faceWeights, pace: 0.5 } }),
      /sum to/,
    ],
    [
      "GK with outfield attribute",
      (p: ScoringProfile) => withPos(p, "GK", { faceWeights: { pace: 1 } }),
      /unknown attribute "pace"/,
    ],
    [
      "unknown detailed attribute",
      (p: ScoringProfile) => withPos(p, "ST", { detailedWeights: { flair: 1 } as never }),
      /unknown attribute "flair"/,
    ],
    [
      "zero role multiplier",
      (p: ScoringProfile) =>
        withPos(p, "ST", { roles: [{ id: "x", name: "X", faceMultipliers: { pace: 0 } }] }),
      /must be positive/,
    ],
    [
      "negative PlayStyle bonus",
      (p: ScoringProfile) => withPos(p, "ST", { playStyleBonuses: { Rapid: -1 } }),
      /non-negative/,
    ],
    ["empty version", (p: ScoringProfile) => ({ ...p, version: " " }), /version is empty/],
  ])("rejects a profile with %s", (_label, mutate, pattern) => {
    const bad = mutate(BALANCED);
    expect(validateScoringProfile(bad).join(" ")).toMatch(pattern);
    expect(() => scorePlayer(sc(), "ST", bad)).toThrow(RangeError);
  });

  it("parses weight adjustments and rejects bad ones", () => {
    expect(parseMultipliers(["pace=1.3", "shooting=0.8"])).toEqual({ pace: 1.3, shooting: 0.8 });
    expect(() => parseMultipliers(["flair=2"])).toThrow(RangeError);
    expect(() => parseMultipliers(["pace=0"])).toThrow(RangeError);
    expect(() => parseMultipliers(["pace"])).toThrow(RangeError);
  });
});

function withPos(p: ScoringProfile, pos: "CB" | "GK" | "ST", patch: object): ScoringProfile {
  return { ...p, positions: { ...p.positions, [pos]: { ...p.positions[pos], ...patch } } };
}

describe("baseline scores (hand-calculated)", () => {
  const card = sc({ face: [90, 80, 70, 60, 50, 40], positions: [...SCORING_POSITIONS] });

  it("ST: .25×90 + .40×80 + .05×70 + .20×60 + .10×40 = 74", () => {
    close(scorePlayer(card, "ST", BALANCED).baselineScore, 74);
  });

  it("CB: .20×90 + .10×70 + .05×60 + .40×50 + .25×40 = 58", () => {
    close(scorePlayer(card, "CB", BALANCED).baselineScore, 58);
  });

  it("GK: .25×88 + .15×80 + .05×70 + .30×90 + .05×50 + .20×85 = 84", () => {
    const gk = sc({ gk: true, face: [88, 80, 70, 90, 50, 85] });
    close(scorePlayer(gk, "GK", BALANCED).baselineScore, 84);
  });

  it.each(SCORING_POSITIONS.filter((p) => p !== "GK").map((p) => [p]))(
    "%s: a card with all face values 77 scores exactly 77",
    (pos) => {
      close(
        scorePlayer(sc({ face: [77, 77, 77, 77, 77, 77], positions: [pos] }), pos, BALANCED)
          .baselineScore,
        77,
      );
    },
  );

  it("gives outfield cards no GK score and GK cards no outfield score", () => {
    expect(scorePlayer(sc({ positions: ["GK"] }), "GK", BALANCED).baselineScore).toBeNull();
    const gkAtSt = scorePlayer(sc({ gk: true }), "ST", BALANCED);
    expect(gkAtSt.baselineScore).toBeNull();
    expect(gkAtSt.enrichedScore).toBeNull();
  });

  it("weights positions differently: a defender outscores a striker at CB and vice versa", () => {
    const defender = sc({ face: [70, 40, 60, 55, 88, 85], positions: ["CB", "ST"] });
    const striker = sc({ face: [88, 88, 70, 85, 35, 70], positions: ["CB", "ST"] });
    const top = (pos: "CB" | "ST") =>
      rankPlayers([defender, striker], pos, BALANCED).entries[0]?.score.itemId;
    expect(top("CB")).toBe(defender.itemId);
    expect(top("ST")).toBe(striker.itemId);
  });
});

describe("invariants", () => {
  const rand = (seed: number) => {
    let a = seed;
    return () => (a = (a * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
  };
  const r = rand(7);
  const v = () => 1 + Math.floor(r() * 99);
  const cards = Array.from({ length: 150 }, () =>
    sc({ face: [v(), v(), v(), v(), v(), v()], positions: [...SCORING_POSITIONS] }),
  );

  it("bounds: baseline lies between the card's lowest and highest weighted attribute (0-100)", () => {
    for (const c of cards) {
      for (const pos of SCORING_POSITIONS.filter((p) => p !== "GK")) {
        const s = scorePlayer(c, pos, BALANCED);
        expect(s.baselineScore).toBeGreaterThanOrEqual(1);
        expect(s.baselineScore).toBeLessThanOrEqual(99);
      }
    }
  });

  it("explanations reconcile exactly with the scores", () => {
    for (const c of cards.slice(0, 40)) {
      for (const pos of ["ST", "CB", "CM", "LW"] as const) {
        const s = scorePlayer(c, pos, profile("counter"));
        close(sumOf(s.explanation.baselineTerms), s.baselineScore ?? NaN);
        close(
          sumOf(s.explanation.enrichedTerms) + s.explanation.clampAdjustment,
          s.enrichedScore ?? NaN,
        );
      }
    }
  });

  it("is deterministic", () => {
    expect(rankPlayers(cards, "CM", BALANCED)).toEqual(rankPlayers(cards, "CM", BALANCED));
    expect(
      rankPlayers([...cards].reverse(), "CM", BALANCED).entries.map((e) => e.score.itemId),
    ).toEqual(rankPlayers(cards, "CM", BALANCED).entries.map((e) => e.score.itemId));
  });

  it("is monotonic: raising a positively weighted attribute raises the score by weight × delta", () => {
    for (const c of cards.slice(0, 30)) {
      if (c.face.kind !== "outfield" || c.face.shooting > 90) continue;
      const better: ScoringCard = { ...c, face: { ...c.face, shooting: c.face.shooting + 5 } };
      const before = scorePlayer(c, "ST", BALANCED).baselineScore ?? 0;
      const after = scorePlayer(better, "ST", BALANCED).baselineScore ?? 0;
      expect(after - before).toBeCloseTo(0.4 * 5, 9);
      // Defending has zero weight at ST: changing it changes nothing.
      const def: ScoringCard = { ...c, face: { ...c.face, defending: 1 } };
      close(scorePlayer(def, "ST", BALANCED).baselineScore, before);
    }
  });
});

describe("eligibility, rating comparison and tactics", () => {
  it("excludes ineligible cards unless asked, and marks them", () => {
    const st = sc({ positions: ["ST"] });
    const cb = sc({ positions: ["CB"] });
    expect(rankPlayers([st, cb], "ST", BALANCED).entries.map((e) => e.score.itemId)).toEqual([
      st.itemId,
    ]);
    const all = rankPlayers([st, cb], "ST", BALANCED, { includeIneligible: true });
    expect(all.entries.find((e) => e.score.itemId === cb.itemId)?.score.eligible).toBe(false);
  });

  it("lets a lower-rated card outrank a higher-rated one, and explains why", () => {
    // 90-rated card built for defence vs 84-rated finisher, both eligible at ST.
    const big = sc({ rating: 90, face: [70, 65, 80, 75, 90, 88], positions: ["ST", "CDM"] });
    const finisher = sc({ rating: 84, face: [88, 87, 65, 84, 30, 75], positions: ["ST"] });
    const ranking = rankPlayers([big, finisher], "ST", BALANCED);
    expect(ranking.entries.map((e) => [e.score.itemId, e.rank, e.ratingRank])).toEqual([
      [finisher.itemId, 1, 2],
      [big.itemId, 2, 1],
    ]);
    const [a, b] = ranking.entries.map((e) => e.score);
    if (!a || !b) throw new Error("fixture");
    const pair = comparePair(a, b);
    // Hand: finisher .25×88+.40×87+.05×65+.20×84+.10×75 = 22+34.8+3.25+16.8+7.5 = 84.35
    //       big      .25×70+.40×65+.05×80+.20×75+.10×88 = 17.5+26+4+15+8.8   = 71.3
    expect(pair.baselineDiff).toBeCloseTo(13.05, 9);
    expect(sumOf(pair.drivers)).toBeCloseTo(pair.baselineDiff, 9);
    expect(pair.drivers[0]?.attribute).toBe("shooting"); // .40 × 22 = 8.8
    expect(pair.summary).toMatch(/despite a 6-point lower overall rating/);
    expect(pair.summary).toMatch(/stronger in physical, passing/);
  });

  it("tactical profiles change weights as specified and can change the leader", () => {
    // counter: pace ×1.5, dribbling ×1.15, passing ×0.9, physical ×0.9, renormalized.
    const raw = {
      pace: 0.25 * 1.5,
      shooting: 0.4,
      passing: 0.05 * 0.9,
      dribbling: 0.2 * 1.15,
      physical: 0.1 * 0.9,
    };
    const total = Object.values(raw).reduce((a, b) => a + b, 0);
    const counter = profile("counter").positions.ST.faceWeights;
    for (const [k, w] of Object.entries(raw))
      expect(counter[k as keyof typeof counter]).toBeCloseTo(w / total, 12);

    // Balanced: pacy 81.95 < finisher 82.25. Counter: pacy ≈83.66 > finisher ≈81.47.
    const pacy = sc({ face: [95, 78, 70, 85, 30, 65] });
    const finisher = sc({ face: [75, 90, 70, 80, 30, 80] });
    const leader = (p: ScoringProfile) =>
      rankPlayers([pacy, finisher], "ST", p).entries[0]?.score.itemId;
    close(scorePlayer(pacy, "ST", BALANCED).baselineScore, 81.95);
    close(scorePlayer(finisher, "ST", BALANCED).baselineScore, 82.25);
    expect(leader(BALANCED)).toBe(finisher.itemId);
    expect(leader(profile("counter"))).toBe(pacy.itemId);
  });

  it("tactical roles reweight within a position", () => {
    // Default: strong .25×80+.40×82+.05×60+.20×72+.10×99 = 80.1 < quick 81.4.
    // Target Forward (physical ×1.6, total 1.06): strong ≈81.16 > quick ≈80.30.
    const strong = sc({ face: [80, 82, 60, 72, 40, 99] });
    const quick = sc({ face: [92, 82, 60, 82, 40, 62] });
    const leader = (roleId?: string) =>
      rankPlayers([strong, quick], "ST", BALANCED, roleId ? { roleId } : {}).entries[0]?.score
        .itemId;
    expect(leader()).toBe(quick.itemId);
    expect(leader("target-forward")).toBe(strong.itemId);
    expect(() => scorePlayer(strong, "ST", BALANCED, { roleId: "libero" })).toThrow(/Unknown role/);
  });

  it("user adjustments renormalize and stay valid", () => {
    const adjusted = adjustProfile(BALANCED, { pace: 2 }, { id: "x", name: "x", description: "x" });
    expect(validateScoringProfile(adjusted)).toEqual([]);
    // ST pace .25×2 = .5; total 1.25 → .4
    expect(adjusted.positions.ST.faceWeights.pace).toBeCloseTo(0.4, 12);
  });
});

describe("detailed attributes", () => {
  const stKeys = Object.keys(BALANCED.positions.ST.detailedWeights);
  const allSeventy = Object.fromEntries(stKeys.map((k) => [k, 70]));

  it("works without detailed metadata and reports it unavailable", () => {
    const s = scorePlayer(sc(), "ST", BALANCED);
    expect(s.components.find((c) => c.id === "detailed-attributes")?.status).toBe("unavailable");
    expect(s.enrichedScore).toBe(s.baselineScore);
  });

  it("never replaces the face score with detailed attributes that contradict it", () => {
    // Face 90 everywhere but detailed attributes all 70: they do not reproduce the
    // card's own face attributes, so they are ignored (no penalty, no double count).
    const s = scorePlayer(
      sc({ face: [90, 90, 90, 90, 90, 90], detailed: allSeventy }),
      "ST",
      BALANCED,
    );
    close(s.baselineScore, 90);
    close(s.enrichedScore, 90);
    expect(s.components.find((c) => c.id === "detailed-attributes")).toMatchObject({
      status: "unavailable",
      points: 0,
    });
  });

  it("falls back to face attributes when detailed data is incomplete", () => {
    const partial = { ...allSeventy };
    delete partial["finishing"];
    const s = scorePlayer(sc({ detailed: partial }), "ST", BALANCED);
    close(s.enrichedScore, 80);
    expect(s.components.find((c) => c.id === "detailed-attributes")?.detail).toMatch(
      /missing .*finishing/,
    );
  });
});

describe("PlayStyles, Roles and other bonuses", () => {
  it("never treats unresolved codes as absence or as a penalty", () => {
    const s = scorePlayer(
      sc({ ps: [unknown(3), unknown(7)], psPlus: [unknown(12)], rolesPlusPlus: [unknown(131)] }),
      "ST",
      BALANCED,
    );
    const ps = s.components.find((c) => c.id === "playstyles");
    expect(ps).toMatchObject({ status: "unavailable", points: 0 });
    // Up to the best two table values (1.5, 1.5) + best ×2 for the PS+ (1, ×2 = 2) = 5, capped at 6.
    expect(ps?.potentialPoints).toBeCloseTo(5, 9);
    expect(s.components.find((c) => c.id === "roles")).toMatchObject({
      status: "unavailable",
      potentialPoints: 3,
    });
    expect(s.enrichedScore).toBe(s.baselineScore);
  });

  it("applies verified PlayStyle and PlayStyle+ bonuses for the position, with a cap", () => {
    // ST table: Finesse Shot 1.5, Quick Step 1.5 (×2 as PS+) → 1.5 + 3 = 4.5.
    const s = scorePlayer(
      sc({
        ps: [known(1, "Finesse Shot"), known(2, "Long Throw")],
        psPlus: [known(3, "Quick Step")],
      }),
      "ST",
      BALANCED,
    );
    expect(s.components.find((c) => c.id === "playstyles")).toMatchObject({
      status: "evaluated",
      points: 4.5,
    });
    close(s.enrichedScore, 80 + 4.5);
    // At CB those PlayStyles are worth only Quick Step 0.5 × 2 = 1.
    expect(
      scorePlayer(
        sc({ positions: ["CB"], ps: [known(1, "Finesse Shot")], psPlus: [known(3, "Quick Step")] }),
        "CB",
        BALANCED,
      ).components.find((c) => c.id === "playstyles")?.points,
    ).toBe(1);
    const many = sc({
      psPlus: [known(1, "Finesse Shot"), known(2, "Quick Step"), known(3, "Low Driven Shot")],
    });
    // 3 + 3 + 2 = 8 → capped at 6.
    expect(
      scorePlayer(many, "ST", BALANCED).components.find((c) => c.id === "playstyles")?.points,
    ).toBe(6);
  });

  it("marks a mix of resolved and unresolved PlayStyles as partial", () => {
    const s = scorePlayer(sc({ ps: [known(1, "Finesse Shot"), unknown(9)] }), "ST", BALANCED);
    expect(s.components.find((c) => c.id === "playstyles")).toMatchObject({
      status: "partial",
      points: 1.5,
    });
  });

  it("applies Role+/Role++ only for the selected role's verified label", () => {
    const af = sc({
      rolesPlusPlus: [known(1, "Advanced Forward")],
      rolesPlus: [known(2, "Poacher")],
    });
    const roleOf = (roleId?: string) =>
      scorePlayer(af, "ST", BALANCED, roleId ? { roleId } : {}).components.find(
        (c) => c.id === "roles",
      );
    expect(roleOf()).toMatchObject({ status: "evaluated", points: 3 });
    expect(roleOf("poacher")).toMatchObject({ status: "evaluated", points: 1.5 });
    expect(roleOf("target-forward")).toMatchObject({ status: "evaluated", points: 0 });
  });

  it("applies skill moves, weak foot and height only where weighted and known", () => {
    const s = scorePlayer(sc({ skillMoves: 5, weakFoot: 2, heightCm: 192 }), "ST", BALANCED);
    const pts = (id: string) => s.components.find((c) => c.id === id)?.points;
    expect(pts("skill-moves")).toBeCloseTo(1.5, 9); // (5-3) × .75
    expect(pts("weak-foot")).toBeCloseTo(-0.75, 9); // (2-3) × .75
    expect(pts("physical")).toBeCloseTo(0.5, 9); // (192-182)/10 × .5
    expect(
      scorePlayer(sc({ heightCm: 150 }), "ST", BALANCED).components.find((c) => c.id === "physical")
        ?.points,
    ).toBe(-1.5);
    const cb = scorePlayer(sc({ positions: ["CB"], skillMoves: 5 }), "CB", BALANCED);
    expect(cb.components.find((c) => c.id === "skill-moves")?.status).toBe("not-applicable");
    expect(
      scorePlayer(sc(), "ST", BALANCED).components.find((c) => c.id === "skill-moves")?.status,
    ).toBe("unavailable");
  });

  it("clamps enriched scores to 100 and records the adjustment", () => {
    const s = scorePlayer(
      sc({
        face: [99, 99, 99, 99, 99, 99],
        psPlus: [known(1, "Finesse Shot"), known(2, "Quick Step")],
        skillMoves: 5,
      }),
      "ST",
      BALANCED,
    );
    expect(s.enrichedScore).toBe(100);
    close(sumOf(s.explanation.enrichedTerms) + s.explanation.clampAdjustment, 100);
  });

  it("never applies chemistry-style boosts", () => {
    expect(
      scorePlayer(sc(), "ST", BALANCED).components.find((c) => c.id === "chemistry-style"),
    ).toMatchObject({
      status: "unavailable",
      points: 0,
    });
  });
});

describe("missing-metadata fairness", () => {
  it("ranks otherwise identical cards equally regardless of metadata", () => {
    const rich = sc({
      psPlus: [known(1, "Finesse Shot")],
      rolesPlusPlus: [known(2, "Advanced Forward")],
      skillMoves: 5,
    });
    const bare = sc({ psPlus: [unknown(1)], rolesPlusPlus: [unknown(2)] });
    const r = rankPlayers([rich, bare], "ST", BALANCED);
    expect(r.entries.map((e) => e.rank)).toEqual([1, 1]); // tie on the comparable baseline
    expect(r.entries[0]?.score.baselineScore).toBe(r.entries[1]?.score.baselineScore);
    expect(r.enrichedComparable).toBe(false);
    const byEnriched = rankPlayers([rich, bare], "ST", BALANCED, { rankBy: "enriched" });
    expect(byEnriched.warnings.join(" ")).toMatch(/not comparable/);
  });

  it("reports coverage and the potential effect of missing data", () => {
    const c = comparePlayers([sc({ psPlus: [unknown(1)] }), sc()], "ST", BALANCED);
    expect(c.notes.join(" ")).toMatch(/could add up to \+/);
    const s = scorePlayer(sc(), "ST", BALANCED);
    expect(s.coverage.evaluated).toContain("attributes");
    expect(s.coverage.unavailable.map((u) => u.component)).toEqual(
      expect.arrayContaining([
        "detailed-attributes",
        "skill-moves",
        "weak-foot",
        "physical",
        "chemistry-style",
      ]),
    );
    expect(s.explanation.limitations[0]).toMatch(/Heuristic/);
  });
});

describe("sensitivity", () => {
  const pacy = sc({ face: [95, 78, 70, 85, 30, 65] });
  const finisher = sc({ face: [75, 90, 70, 80, 30, 80] });
  const dominant = sc({ face: [96, 95, 85, 94, 40, 90] });

  it("keeps a dominant card on top under every ±20% weight change and profile", () => {
    const s = rankingSensitivity([pacy, finisher, dominant], "ST", BALANCED, {
      topN: 1,
      alternatives: SCORING_PROFILES,
    });
    expect(s.base).toEqual([dominant.itemId]);
    expect(s.variants.every((v) => !v.leaderChanged)).toBe(true);
  });

  it("shows a close call flipping when pace weight rises 20%", () => {
    // pace .25×1.2 = .30, total 1.05: pacy ≈82.57 vs finisher ≈81.90.
    const s = rankingSensitivity([pacy, finisher], "ST", BALANCED, { topN: 1 });
    expect(s.base).toEqual([finisher.itemId]);
    expect(s.variants.find((v) => v.label === "pace +20%")?.leaderChanged).toBe(true);
    expect(s.variants.find((v) => v.label === "shooting +20%")?.leaderChanged).toBe(false);
  });
});

describe("chemistry integration", () => {
  it("returns intrinsic scores and chemistry separately, never combined", () => {
    const chemCards = Array.from({ length: 11 }, () => cc({ club: 1, league: 2, nation: 3 }));
    const lineup = lineupOf("4-3-3", chemCards);
    const chemistry = calculateChemistry(lineup, { ruleset: FC27_RULESET });
    const scoring = new Map(
      lineup.assignments.map((a) => [
        a.card.itemId ?? 0,
        sc({
          itemId: a.card.itemId ?? 0,
          gk: a.slotId === "GK",
          positions: [...a.card.eligiblePositions],
        }),
      ]),
    );
    const e = evaluateLineup(lineup, scoring, chemistry, BALANCED);
    expect(e.chemistryTotal).toBe(33);
    expect(e.slots.every((s) => s.chemistry === 3)).toBe(true);
    for (const slot of e.slots) close(slot.intrinsic?.baselineScore ?? null, 80);
    close(e.meanIntrinsic, 80);
    expect(e.chemistryAdjustment.supported).toBe(false);
    expect(e.chemistryProvisional).toBe(false);
  });

  it("passes through provisional chemistry and handles slots without scoring data", () => {
    const chemCards = Array.from({ length: 11 }, () =>
      cc({ profile: { classification: "unknown" } }),
    );
    const lineup = lineupOf("4-3-3", chemCards);
    const chemistry = calculateChemistry(lineup, { ruleset: FC27_RULESET });
    const e = evaluateLineup(lineup, new Map(), chemistry, BALANCED);
    expect(e.chemistryProvisional).toBe(true);
    expect(e.chemistryAssumptions.join(" ")).toMatch(/no declared chemistry classification/);
    expect(e.slots.every((s) => s.intrinsic === null)).toBe(true);
    expect(e.warnings).toEqual(["11 slot(s) have no intrinsic score."]);
  });
});

describe("input adapter and independence", () => {
  it("passes only verified metadata to the engine", () => {
    const [p] = owned(card(1, { baseTraits: [3], iconTraits: [12] }));
    if (!p) throw new Error("fixture");
    const bare = toScoringCard(p);
    expect(bare.playStyles.base).toEqual([{ code: 3, label: null }]);
    expect(bare.detailed).toBeNull();
    const catalog = catalogOf(
      datasetDoc({
        codes: { playStyle: [{ code: 3, label: "Finesse Shot", evidence: EVIDENCE }] },
        cards: [{ resourceId: 800_001, assetId: 800_001, skillMoves: 4 }],
      }),
    );
    const rich = toScoringCard(p, enrichPlayer(p, catalog));
    expect(rich.playStyles.base).toEqual([{ code: 3, label: "Finesse Shot" }]);
    expect(rich.playStyles.plus).toEqual([{ code: 12, label: null }]);
    expect(rich.skillMoves).toBeNull(); // reference value is only "inferred", so not used
    expect(
      toScoringCard(p, enrichPlayer(p, MetadataCatalog.empty())).playStyles.base[0]?.label,
    ).toBeNull();
  });

  it("scoring modules import no providers, metadata loaders, enrichment or chemistry engine", async () => {
    const dir = join(import.meta.dirname, "..", "src", "scoring");
    const allowed: Record<string, RegExp> = {
      "engine.ts": /^\.\/(profiles|types|faceModel|chemistryStyles)\.js$/,
      "chemistryStyles.ts": /^(zod|\.\.\/metadata\/model\.js)$/,
      "faceModel.ts": /^(\.\/(profiles|types)\.js|\.\.\/(domain\/player|metadata\/model)\.js)$/,
      "profiles.ts": /^(\.\/types\.js|\.\.\/metadata\/model\.js)$/,
      "types.ts": /^(\.\.\/(domain\/player|metadata\/model)\.js|\.\/chemistryStyles\.js)$/,
      "lineup.ts": /^(\.\/(engine|types)\.js|\.\.\/chemistry\/types\.js)$/,
    };
    for (const [file, pattern] of Object.entries(allowed)) {
      const text = await readFile(join(dir, file), "utf8");
      const imports = [...text.matchAll(/^(?:import|export)[^;]*?from\s+"([^"]+)"/gms)].map(
        (m) => m[1] ?? "",
      );
      for (const spec of imports) expect(spec, `${file} imports ${spec}`).toMatch(pattern);
    }
  });

  it("the card view carries no names", () => {
    expect(Object.keys(sc()).sort()).toEqual([
      "detailed",
      "eligiblePositions",
      "face",
      "heightCm",
      "itemId",
      "playStyles",
      "rating",
      "roles",
      "skillMoves",
      "weakFoot",
    ]);
  });
});
