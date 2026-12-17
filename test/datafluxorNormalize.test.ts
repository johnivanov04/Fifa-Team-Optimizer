import { describe, expect, it } from "vitest";
import {
  GOALKEEPER_DETAILED_KEYS,
  normalizeDataFluxorCard,
  OUTFIELD_DETAILED_KEYS,
  type NormalizeResult,
} from "../src/metadata/datafluxor/normalize.js";
import { DETAILED_ATTRIBUTES } from "../src/metadata/model.js";
import {
  dfCard,
  dfDetailRecord,
  dfDetails,
  dfGoalkeeper,
  outfieldDetailedStats,
  PROVIDER_CARD_ID_BASE,
} from "./fixtures/datafluxor.js";

function ok(r: NormalizeResult) {
  if (!r.ok) throw new Error(`expected ok, got ${JSON.stringify(r.issues)}`);
  return r;
}
const fields = (r: NormalizeResult) => r.issues.map((i) => i.field);

describe("DataFluxor normalization: identifiers", () => {
  it("maps ea_id to resourceId and player_id to assetId", () => {
    const { value } = ok(normalizeDataFluxorCard(dfCard(1, { ea_id: 50_800_001 })));
    expect(value.card.resourceId).toBe(50_800_001);
    expect(value.card.assetId).toBe(800_001);
    expect(value.player?.assetId).toBe(800_001);
  });

  it("keeps the provider card id and PlayStyle ids out of EA-keyed metadata", () => {
    const { value } = ok(normalizeDataFluxorCard(dfCard(1)));
    const ea = JSON.stringify({ card: value.card, player: value.player });
    expect(ea).not.toContain(String(PROVIDER_CARD_ID_BASE + 1));
    expect(value.card).not.toHaveProperty("playStyles");
    expect(value.provider.providerCardId).toBe(PROVIDER_CARD_ID_BASE + 1);
    expect(value.provider.providerPlayStyleIds).toEqual({ base: [901, 902], plus: [903] });
    expect(value.provider.resourceId).toBe(800_001);
  });

  it("skips records without an exact EA id or player id", () => {
    const noEa = normalizeDataFluxorCard(dfCard(1, { ea_id: 0 }));
    expect(noEa.ok).toBe(false);
    expect(noEa.issues[0]).toMatchObject({ severity: "error", field: "ea_id" });
    expect(normalizeDataFluxorCard(dfCard(1, { player_id: 0 })).ok).toBe(false);
  });

  it("rejects records that do not match the documented schema", () => {
    const r = normalizeDataFluxorCard({ ...dfCard(1), rating: "84" });
    expect(r.ok).toBe(false);
    expect(r.issues[0]).toMatchObject({
      severity: "error",
      providerCardId: PROVIDER_CARD_ID_BASE + 1,
    });
    expect(normalizeDataFluxorCard(null).ok).toBe(false);
  });

  it("flags replaced club-move copies and cards not in game", () => {
    const r = ok(normalizeDataFluxorCard(dfCard(1, { replaced: true, in_game: false })));
    expect(fields(r)).toEqual(expect.arrayContaining(["replaced", "in_game"]));
    expect(r.value.provider.replaced).toBe(true);
  });
});

describe("DataFluxor normalization: player fields", () => {
  it("normalizes names (NFC, whitespace) and keeps a distinct short name as common name", () => {
    const decomposed = "José  Synthetic ";
    const { value } = ok(
      normalizeDataFluxorCard(dfCard(1, { name: decomposed, short_name: "J. Synthetic" })),
    );
    expect(value.player?.name).toEqual({ display: "José Synthetic", common: "J. Synthetic" });
    const same = ok(normalizeDataFluxorCard(dfCard(1, { short_name: "Synthetic Player 1" })));
    expect(same.value.player?.name).toEqual({ display: "Synthetic Player 1" });
  });

  it("leaves the player out when the record has no name", () => {
    const r = ok(normalizeDataFluxorCard(dfCard(1, { name: "   " })));
    expect(r.value.player).toBeNull();
    expect(fields(r)).toContain("name");
  });

  it("maps height, preferred foot and nation", () => {
    const { value } = ok(normalizeDataFluxorCard(dfCard(1)));
    expect(value.player).toMatchObject({ heightCm: 181, preferredFoot: "right", nationId: 7001 });
    expect(ok(normalizeDataFluxorCard(dfCard(1, { foot: "L" }))).value.player?.preferredFoot).toBe(
      "left",
    );
    expect(
      ok(normalizeDataFluxorCard(dfCard(1, { foot: "left" }))).value.player?.preferredFoot,
    ).toBe("left");
  });

  it("drops implausible height and unknown foot values with an issue", () => {
    const r = ok(normalizeDataFluxorCard(dfCard(1, { height_cm: 20, foot: "B" })));
    expect(r.value.player).not.toHaveProperty("heightCm");
    expect(r.value.player).not.toHaveProperty("preferredFoot");
    expect(fields(r)).toEqual(expect.arrayContaining(["height_cm", "foot"]));
  });
});

describe("DataFluxor normalization: card fields", () => {
  it("maps rating, face attributes in EA order, star values and affiliation", () => {
    const { value } = ok(normalizeDataFluxorCard(dfCard(1)));
    expect(value.card).toMatchObject({
      rating: 84,
      faceAttributes: [70, 71, 82, 80, 65, 72],
      skillMoves: 3,
      weakFoot: 3,
      versionName: "Gold",
      affiliation: { clubId: 5001, leagueId: 6001, nationId: 7001 },
    });
  });

  it("drops star values outside 1-5 instead of clamping", () => {
    const r = ok(normalizeDataFluxorCard(dfCard(1, { skills: 0, weak_foot: 6 })));
    expect(r.value.card).not.toHaveProperty("skillMoves");
    expect(r.value.card).not.toHaveProperty("weakFoot");
    expect(fields(r)).toEqual(expect.arrayContaining(["skills", "weak_foot"]));
  });

  it("sets positions only when the record lists alternates (single-card endpoint)", () => {
    expect(ok(normalizeDataFluxorCard(dfCard(1))).value.card).not.toHaveProperty("positions");
    const detail = ok(
      normalizeDataFluxorCard(dfDetailRecord(1, { alt_positions: ["cdm", "CM", "CDM"] })),
    );
    expect(detail.value.card.positions).toEqual({ preferred: "CM", alternates: ["CDM"] });
  });

  it("maps all 29 outfield detailed attributes, including fk_accuracy", () => {
    const { value } = ok(normalizeDataFluxorCard(dfCard(1)));
    const detailed = value.card.detailedAttributes ?? {};
    expect(Object.keys(detailed)).toHaveLength(29);
    expect(detailed.freeKickAccuracy).toBe(outfieldDetailedStats()["fk_accuracy"]);
    expect(detailed.sprintSpeed).toBe(outfieldDetailedStats()["sprint_speed"]);
    expect(value.provider.detailedCoverage).toEqual({ expected: 29, present: 29, missing: [] });
    // Every mapped key is a real app attribute.
    for (const k of [
      ...Object.values(OUTFIELD_DETAILED_KEYS),
      ...Object.values(GOALKEEPER_DETAILED_KEYS),
    ]) {
      expect(DETAILED_ATTRIBUTES).toContain(k);
    }
  });

  it("drops unknown keys and out-of-range values, and reports incomplete coverage", () => {
    const stats = { ...outfieldDetailedStats(), vision: 0, mystery_stat: 50 } as Record<
      string,
      unknown
    >;
    delete stats["curve"];
    const r = ok(
      normalizeDataFluxorCard(dfCard(1, { details: dfDetails({ detailed_stats: stats }) })),
    );
    expect(r.value.card.detailedAttributes).not.toHaveProperty("vision");
    expect(r.value.card.detailedAttributes).not.toHaveProperty("curve");
    expect(r.value.provider.detailedCoverage.missing).toEqual(["vision", "curve"]);
    expect(fields(r)).toEqual(
      expect.arrayContaining([
        "details.detailed_stats.vision",
        "details.detailed_stats.mystery_stat",
        "details.detailed_stats",
      ]),
    );
  });

  it("never copies prices, quotes or artwork", () => {
    const { value } = ok(normalizeDataFluxorCard(dfDetailRecord(1)));
    const text = JSON.stringify(value);
    for (const banned of [
      '"price',
      '"quote',
      "image",
      '"assets"',
      "has_image",
      "synthetic-artwork-reference",
      "1234",
    ]) {
      expect(text).not.toContain(banned);
    }
  });
});

describe("DataFluxor normalization: goalkeepers", () => {
  it("reads GK face stats in EA order DIV HAN KIC REF SPD POS", () => {
    const { value } = ok(normalizeDataFluxorCard(dfGoalkeeper(3)));
    expect(value.card.faceAttributes).toEqual([85, 83, 75, 87, 50, 84]);
    expect(value.provider.kind).toBe("goalkeeper");
  });

  it("maps the five goalkeeping attributes and measures coverage against them", () => {
    const { value, issues } = ok(normalizeDataFluxorCard(dfGoalkeeper(3)));
    expect(value.card.detailedAttributes).toEqual({
      gkDiving: 85,
      gkHandling: 83,
      gkKicking: 75,
      gkPositioning: 84,
      gkReflexes: 87,
    });
    expect(value.provider.detailedCoverage).toEqual({ expected: 5, present: 5, missing: [] });
    expect(issues).toEqual([]);
  });

  it("keeps outfield attributes on a goalkeeper but drops goalkeeping attributes on an outfielder", () => {
    const gk = ok(
      normalizeDataFluxorCard(
        dfGoalkeeper(3, {
          details: dfDetails({ detailed_stats: { gk_diving: 85, reactions: 80 } }),
        }),
      ),
    );
    expect(gk.value.card.detailedAttributes).toEqual({ gkDiving: 85, reactions: 80 });

    const out = ok(
      normalizeDataFluxorCard(
        dfCard(1, {
          details: dfDetails({ detailed_stats: { ...outfieldDetailedStats(), gk_diving: 12 } }),
        }),
      ),
    );
    expect(out.value.card.detailedAttributes).not.toHaveProperty("gkDiving");
    expect(fields(out)).toContain("details.detailed_stats.gk_diving");
  });

  it("drops face stats whose kind contradicts the position", () => {
    const r = ok(
      normalizeDataFluxorCard(
        dfGoalkeeper(3, { stats: { pac: 70, sho: 71, pas: 82, dri: 80, def: 65, phy: 72 } }),
      ),
    );
    expect(r.value.card).not.toHaveProperty("faceAttributes");
    expect(fields(r)).toContain("stats");
  });
});

describe("DataFluxor normalization: PlayStyles", () => {
  it("keeps PlayStyle names, never provider PlayStyle ids, in the card", () => {
    const { value } = ok(normalizeDataFluxorCard(dfCard(1)));
    expect(value.card.playStyleNames).toEqual({
      base: ["Synthetic Style A", "Synthetic Style B"],
      plus: ["Synthetic Style C"],
    });
  });

  it("omits names entirely when any entry is unnamed", () => {
    const r = ok(
      normalizeDataFluxorCard(
        dfCard(1, { details: dfDetails({ play_styles: [{ id: 901, name: "A" }, { id: 902 }] }) }),
      ),
    );
    expect(r.value.card).not.toHaveProperty("playStyleNames");
    expect(r.value.provider.providerPlayStyleIds.base).toEqual([901, 902]);
    expect(fields(r)).toContain("details.play_styles");
  });

  it("treats an absent PlayStyle+ list as unknown, not empty", () => {
    const details = dfDetails();
    delete details["play_styles_plus"];
    const r = ok(normalizeDataFluxorCard(dfCard(1, { details })));
    expect(r.value.card).not.toHaveProperty("playStyleNames");
  });

  it("publishes nothing about PlayStyles when the record has no details", () => {
    const { value } = ok(normalizeDataFluxorCard({ ...dfCard(1), details: undefined }));
    expect(value.card).not.toHaveProperty("playStyleNames");
    expect(value.card).not.toHaveProperty("detailedAttributes");
    expect(value.card).not.toHaveProperty("roles");
  });
});

describe("DataFluxor normalization: roles", () => {
  it("keeps role ids as EA codes and role names only as unverified provider labels", () => {
    const { value } = ok(normalizeDataFluxorCard(dfCard(1)));
    expect(value.card.roles).toEqual({ plus: [20], plusPlus: [131] });
    expect(JSON.stringify(value.card)).not.toContain("Synthetic Role");
    expect(value.provider.providerRoleLabels).toEqual({
      plus: [null],
      plusPlus: ["Synthetic Role"],
    });
  });

  it("can leave role ids out", () => {
    const { value } = ok(normalizeDataFluxorCard(dfCard(1), { roleIds: "omit" }));
    expect(value.card).not.toHaveProperty("roles");
  });

  it("does not publish roles when either list is absent", () => {
    const details = dfDetails();
    delete details["roles_plus"];
    expect(ok(normalizeDataFluxorCard(dfCard(1, { details }))).value.card).not.toHaveProperty(
      "roles",
    );
  });
});

describe("DataFluxor normalization: card classification", () => {
  it.each([
    ["gold", "standard"],
    ["silver", "standard"],
    ["bronze", "standard"],
    ["icon", "icon"],
    ["hero", "hero"],
  ])("maps group %s to %s", (group, expected) => {
    const { value } = ok(normalizeDataFluxorCard(dfCard(1, { rarity_group: group })));
    expect(value.card.classification).toBe(expected);
  });

  it("leaves promo cards (which include Hall of FUT) unclassified but records the card type", () => {
    const r = ok(
      normalizeDataFluxorCard(
        dfCard(1, {
          rarity_group: "promo",
          rarity: "synthetic_hall_of_fame",
          rarity_name: "Synthetic Hall",
          rarity_id: 10,
        }),
      ),
    );
    expect(r.value.card).not.toHaveProperty("classification");
    expect(r.value.card.versionName).toBe("Synthetic Hall");
    expect(r.value.provider.cardType).toEqual({
      rarityId: 10,
      slug: "synthetic_hall_of_fame",
      name: "Synthetic Hall",
      group: "promo",
    });
    expect(r.issues).toEqual([]);
  });

  it("reports an unknown group and leaves classification unset", () => {
    const r = ok(normalizeDataFluxorCard(dfCard(1, { rarity_group: "mystery" })));
    expect(r.value.card).not.toHaveProperty("classification");
    expect(fields(r)).toContain("rarity_group");
  });
});
