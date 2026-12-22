/**
 * Chemistry-style table conversion and chemistry-adjusted player scoring.
 * Synthetic styles only (test/fixtures/chemistryStyles.ts): invented ids,
 * names and non-proportional boosts.
 */
import { describe, expect, it } from "vitest";
import type { EnrichedPlayer } from "../src/enrichment/enrich.js";
import {
  chemistryStyleTableId,
  convertChemistryStyles,
} from "../src/metadata/datafluxor/chemistryStyles.js";
import type { DetailedAttributes } from "../src/metadata/model.js";
import {
  applyStyle,
  CHEMISTRY_LEVELS,
  ChemistryStyleTableSchema,
  findStyle,
  styleProblems,
  type ChemistryStyleTable,
} from "../src/scoring/chemistryStyles.js";
import { adjustedModeScore, modeScore, scorePlayer } from "../src/scoring/engine.js";
import { attributeWeights } from "../src/scoring/faceModel.js";
import { chemistryStyleView } from "../src/scoring/input.js";
import { BALANCED } from "../src/scoring/profiles.js";
import type { ScoringCard, ScoringPosition } from "../src/scoring/types.js";
import { consistentDetailed } from "./fixtures/enhancedClub.js";
import {
  ALL_ROUND,
  GLOVE,
  STRIKER,
  syntheticStylesBody,
  syntheticStyleTable,
  WALL,
} from "./fixtures/chemistryStyles.js";

const TABLE = syntheticStyleTable();
const FACE = [80, 85, 75, 82, 60, 70] as const;
const DETAILED = consistentDetailed(FACE, 3);

function outfield(
  styleId: number | null,
  opts: {
    detailed?: DetailedAttributes | null;
    enhanced?: boolean;
    table?: ChemistryStyleTable;
  } = {},
): ScoringCard {
  const table = opts.table ?? TABLE;
  const detailed = opts.detailed === undefined ? DETAILED : opts.detailed;
  const [pace, shooting, passing, dribbling, defending, physical] = FACE;
  return {
    itemId: 1,
    rating: 80,
    eligiblePositions: ["ST", "CM", "CB"],
    face: { kind: "outfield", pace, shooting, passing, dribbling, defending, physical },
    detailed: opts.enhanced === true ? detailed : null,
    playStyles: { base: [], plus: [] },
    roles: { plus: [], plusPlus: [] },
    skillMoves: null,
    weakFoot: null,
    heightCm: null,
    chemistryStyle: {
      tableId: table.id,
      maxAttribute: table.maxAttribute,
      styleId,
      style: findStyle(table, styleId),
      detailed,
    },
  };
}

function goalkeeper(styleId: number, detailed: DetailedAttributes | null): ScoringCard {
  return {
    itemId: 2,
    rating: 84,
    eligiblePositions: ["GK"],
    face: {
      kind: "goalkeeper",
      diving: 85,
      handling: 82,
      kicking: 78,
      reflexes: 86,
      speed: 50,
      positioning: 83,
    },
    detailed: null,
    playStyles: { base: [], plus: [] },
    roles: { plus: [], plusPlus: [] },
    skillMoves: null,
    weakFoot: null,
    heightCm: null,
    chemistryStyle: {
      tableId: TABLE.id,
      maxAttribute: 99,
      styleId,
      style: findStyle(TABLE, styleId),
      detailed,
    },
  };
}

const at = (card: ScoringCard, pos: ScoringPosition, level?: 0 | 1 | 2 | 3) =>
  scorePlayer(card, pos, BALANCED, level === undefined ? {} : { chemistryLevel: level });

describe("chemistry-style table", () => {
  it("converts a provider response, reads every level from the table and records provenance", () => {
    const r = convertChemistryStyles(syntheticStylesBody(), "2026-01-02T00:00:00.000Z");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(ChemistryStyleTableSchema.safeParse(r.table).success).toBe(true);
    expect(r.table.evidence).toBe("provider");
    expect(r.table.source).toMatchObject({
      endpoint: "/api/v1/fut/chemistry-styles",
      providerVersion: 7,
      providerUpdatedAt: "2026-01-01T00:00:00Z",
      retrievedAt: "2026-01-02T00:00:00.000Z",
    });
    expect(r.table.styles.map((s) => [s.id, s.kind])).toEqual([
      [STRIKER, "outfield"],
      [WALL, "outfield"],
      [ALL_ROUND, "outfield"],
      [GLOVE, "goalkeeper"],
    ]);
    // Not proportional: chemistry 2 is +3 finishing, not 2 × 1.
    const striker = findStyle(r.table, STRIKER);
    expect(striker?.boosts.map((b) => b.finishing)).toEqual([1, 3, 4]);
    expect(r.notes.join(" ")).toMatch(/not proportional/);
    // The id depends only on content.
    expect(r.table.id).toBe(chemistryStyleTableId(r.table.styles, 99));
    expect(syntheticStyleTable().id).toBe(r.table.id);
  });

  it.each([
    [
      "an unknown attribute",
      (s: Record<string, unknown>) => ({ ...s, boosts: { "1": { warp: 1 }, "2": {}, "3": {} } }),
      /unknown attribute "warp"/,
    ],
    [
      "a malformed value",
      (s: Record<string, unknown>) => ({
        ...s,
        boosts: { "1": { finishing: "1" }, "2": {}, "3": {} },
      }),
      /not a valid boost/,
    ],
    [
      "a negative value",
      (s: Record<string, unknown>) => ({
        ...s,
        boosts: { "1": { finishing: -1 }, "2": {}, "3": {} },
      }),
      /not a valid boost/,
    ],
    ["an unknown type", (s: Record<string, unknown>) => ({ ...s, type: "keeper" }), /unknown type/],
    [
      "a missing level",
      (s: Record<string, unknown>) => ({
        ...s,
        boosts: { "1": { finishing: 1 }, "3": { finishing: 3 } },
      }),
      /no boosts for chemistry 2/,
    ],
    [
      "a decreasing boost",
      (s: Record<string, unknown>) => ({
        ...s,
        boosts: { "1": { finishing: 3 }, "2": { finishing: 1 }, "3": { finishing: 4 } },
      }),
      /decreases with chemistry/,
    ],
    [
      "an invalid id",
      (s: Record<string, unknown>) => ({ ...s, ea_id: "x" }),
      /ea_id is missing or invalid/,
    ],
  ])("rejects the whole table for %s", (_, mutate, message) => {
    const body = syntheticStylesBody() as { data: { chemistry_styles: Record<string, unknown>[] } };
    const first = body.data.chemistry_styles[0] ?? {};
    body.data.chemistry_styles[0] = mutate(first);
    const r = convertChemistryStyles(body, "t");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.problems.join("\n")).toMatch(message);
  });

  it("rejects duplicate style ids and tables without styles", () => {
    const body = syntheticStylesBody() as { data: { chemistry_styles: unknown[] } };
    body.data.chemistry_styles.push(body.data.chemistry_styles[0]);
    expect(convertChemistryStyles(body, "t").ok).toBe(false);
    expect(convertChemistryStyles({ data: {} }, "t").ok).toBe(false);
    expect(styleProblems({ id: 1, name: "x", kind: "outfield", boosts: [{}, {}, {}] })).toEqual([
      "no boost at chemistry 3",
    ]);
  });

  it("applies the table's value at each level once, capped at 99, and never estimates", () => {
    const striker = findStyle(TABLE, STRIKER);
    if (!striker) throw new Error("fixture");
    const base = { finishing: 80, shotPower: 98, positioning: 99 } as const;
    const frozen = Object.freeze({ ...base });
    expect(applyStyle(striker, 0, frozen, 99).boosts).toEqual([]);
    const l2 = applyStyle(striker, 2, frozen, 99);
    expect(
      Object.fromEntries(
        l2.boosts.map((b) => [b.attribute, [b.base, b.boost, b.boosted, b.applied]]),
      ),
    ).toEqual({
      finishing: [80, 3, 83, 3],
      shotPower: [98, 2, 99, 1],
      positioning: [99, 2, 99, 0],
    });
    expect(frozen).toEqual(base); // never mutated
    // Missing base values are reported, not filled in.
    const partial = applyStyle(striker, 3, { finishing: 70 }, 99);
    expect(partial.boosts.map((b) => b.attribute)).toEqual(["finishing"]);
    expect([...partial.missing].sort()).toEqual(["positioning", "shotPower"]);
  });
});

describe("chemistry-adjusted positional scores", () => {
  const positions: ScoringPosition[] = ["ST", "CM", "CB"];

  it("without a chemistry level, scores are exactly the existing ones (no adjustment)", () => {
    const withStyle = at(outfield(STRIKER), "ST");
    const plain = Object.fromEntries(
      Object.entries(outfield(STRIKER)).filter(([k]) => k !== "chemistryStyle"),
    ) as unknown as ScoringCard;
    expect(withStyle).toEqual(at(plain, "ST"));
    expect(withStyle.chemistryAdjustment).toBeUndefined();
    expect(withStyle.components.find((c) => c.id === "chemistry-style")?.detail).toMatch(
      /not applied/,
    );
  });

  it("chemistry 0 reproduces the unadjusted score in every mode, position and style", () => {
    for (const enhanced of [false, true])
      for (const pos of positions)
        for (const style of [STRIKER, WALL, ALL_ROUND]) {
          const s = at(outfield(style, { enhanced }), pos, 0);
          for (const mode of ["baseline", "enhanced-conservative"] as const)
            expect(adjustedModeScore(s, mode)).toBe(modeScore(s, mode));
          expect(s.chemistryAdjustment).toMatchObject({
            applied: true,
            baselineDelta: 0,
            enrichedDelta: 0,
          });
        }
  });

  it("a uniform +k boost adds exactly k: each boosted point counts once (no double counting)", () => {
    for (const enhanced of [false, true])
      for (const pos of positions)
        for (const level of [1, 2, 3] as const) {
          const s = at(outfield(ALL_ROUND, { enhanced }), pos, level);
          const a = s.chemistryAdjustment;
          // The card's values stay below 99 - 3, so no cap applies.
          expect(a?.baselineDelta).toBeCloseTo(level, 10);
          expect(a?.enrichedDelta).toBeCloseTo(level, 10);
          expect(adjustedModeScore(s, "baseline")).toBeCloseTo((s.baselineScore ?? 0) + level, 10);
        }
  });

  it("weights boosts through the face formulas, plus the sub-attribute mix in enhanced modes", () => {
    for (const pos of positions)
      for (const enhanced of [false, true]) {
        const s = at(outfield(STRIKER, { enhanced }), pos, 2);
        const a = s.chemistryAdjustment;
        if (!a) throw new Error("no adjustment");
        const face = (s.components.find((c) => c.id === "attributes")?.terms ?? []).reduce<
          Record<string, number>
        >((m, t) => ({ ...m, [t.key]: t.weight }), {});
        const w = attributeWeights(
          "outfield",
          face,
          BALANCED.positions[pos].detailedWeights,
          BALANCED.bonuses.detailedBlend,
          enhanced,
        );
        const expectedBase = a.boosts.reduce(
          (n, b) => n + (w.get(b.attribute)?.baseline ?? 0) * b.applied,
          0,
        );
        const expectedRich = a.boosts.reduce(
          (n, b) => n + (w.get(b.attribute)?.enriched ?? 0) * b.applied,
          0,
        );
        expect(a.baselineDelta).toBeCloseTo(expectedBase, 12);
        expect(a.enrichedDelta).toBeCloseTo(expectedRich, 12);
        expect(a.boosts.map((b) => [b.attribute, b.applied])).toEqual(
          expect.arrayContaining([
            ["finishing", 3],
            ["shotPower", 2],
            ["positioning", 2],
          ]),
        );
      }
  });

  it("applies the 99 cap inside the score", () => {
    const high = { ...DETAILED, finishing: 98, shotPower: 99 };
    const s = at(outfield(STRIKER, { detailed: high }), "ST", 3).chemistryAdjustment;
    const by = Object.fromEntries((s?.boosts ?? []).map((b) => [b.attribute, b.applied]));
    // The card is no longer consistent with its face if detail moves too far; the
    // check decides. Either the boost is capped or no boost is applied at all.
    if (s?.applied === true) {
      expect(by["finishing"]).toBe(1);
      expect(by["shotPower"]).toBe(0);
      expect(s.reason).toMatch(/cap/);
    } else {
      expect(s?.reason).toMatch(/not applied|do not reproduce/);
    }
  });

  it("handles goalkeeper styles separately and scores only attributes with a base value", () => {
    const detail = {
      gkDiving: 85,
      gkHandling: 82,
      gkKicking: 78,
      gkReflexes: 86,
      gkPositioning: 83,
    };
    const s = at(goalkeeper(GLOVE, detail), "GK", 3);
    const a = s.chemistryAdjustment;
    expect(a?.applied).toBe(true);
    expect(a?.boosts.map((b) => [b.attribute, b.applied]).sort()).toEqual([
      ["gkDiving", 6],
      ["gkHandling", 3],
    ]);
    expect(a?.unscored).toEqual(["acceleration"]);
    const w = BALANCED.positions.GK.faceWeights;
    expect(a?.baselineDelta).toBeCloseTo(6 * (w.diving ?? 0) + 3 * (w.handling ?? 0), 12);
    // Outfield style on a goalkeeper, goalkeeper style on an outfield card: no boost.
    expect(at(goalkeeper(STRIKER, detail), "GK", 3).chemistryAdjustment?.reason).toMatch(
      /outfield style on a goalkeeper card/,
    );
    expect(at(outfield(GLOVE), "ST", 3).chemistryAdjustment?.reason).toMatch(
      /goalkeeper style on a outfield card/,
    );
  });

  it.each([
    ["an id missing from the table", outfield(999), /not in table/],
    ["no equipped style", outfield(null), /No equipped chemistry style/],
    [
      "no detailed attributes",
      outfield(STRIKER, { detailed: null }),
      /Boosts need unboosted detailed/,
    ],
    [
      "detailed attributes that contradict the face",
      outfield(STRIKER, { detailed: { ...DETAILED, finishing: 20, shotPower: 20, longShots: 20 } }),
      /do not reproduce/,
    ],
  ])("gives no boost (and says why) for %s", (_, card, reason) => {
    for (const level of CHEMISTRY_LEVELS) {
      const s = at(card, "ST", level);
      expect(s.chemistryAdjustment?.applied).toBe(false);
      expect(s.chemistryAdjustment?.reason).toMatch(reason);
      expect(adjustedModeScore(s, "baseline")).toBe(s.baselineScore);
      expect(s.components.find((c) => c.id === "chemistry-style")?.status).toBe("unavailable");
    }
  });

  it("never mutates the card or its stored attributes", () => {
    const card = outfield(ALL_ROUND, { enhanced: true });
    const before = JSON.stringify(card);
    const deepFreeze = (o: unknown): void => {
      if (o && typeof o === "object") {
        Object.freeze(o);
        for (const v of Object.values(o)) deepFreeze(v);
      }
    };
    deepFreeze(card);
    for (const level of CHEMISTRY_LEVELS) at(card, "CM", level);
    expect(JSON.stringify(card)).toBe(before);
  });
});

describe("style view from enrichment", () => {
  const owned = { itemId: 5, chemistryStyleId: STRIKER } as Parameters<
    typeof chemistryStyleView
  >[0];
  const enriched = (over: Partial<EnrichedPlayer> & { detail?: unknown }): EnrichedPlayer =>
    ({
      itemId: 5,
      modifiedFromReference: false,
      fields: {
        detailedAttributes:
          over.detail === undefined
            ? { status: "verified", value: DETAILED }
            : { status: "missing", reason: "x" },
      },
      ...over,
    }) as unknown as EnrichedPlayer;

  it("takes unboosted detail only from an exact, unmodified card version", () => {
    expect(chemistryStyleView(owned, enriched({}), TABLE).detailed).toEqual(DETAILED);
    const evolved = chemistryStyleView(owned, enriched({ modifiedFromReference: true }), TABLE);
    expect(evolved.detailed).toBeNull();
    expect(evolved.withheld).toMatch(/Evolution/);
    expect(chemistryStyleView(owned, enriched({ detail: null }), TABLE).detailed).toBeNull();
    expect(chemistryStyleView(owned, null, TABLE).withheld).toMatch(/No local metadata/);
    expect(chemistryStyleView(owned, enriched({}), TABLE).style?.name).toBe("Striker Kit");
    expect(() => chemistryStyleView(owned, enriched({ itemId: 6 }), TABLE)).toThrow(
      /different item/,
    );
  });
});
