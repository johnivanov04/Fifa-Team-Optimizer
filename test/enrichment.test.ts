import { describe, expect, it } from "vitest";
import { enrichPlayer, enrichPlayers, type Resolved } from "../src/enrichment/enrich.js";
import { buildEnrichmentReport } from "../src/enrichment/report.js";
import { MetadataCatalog } from "../src/metadata/catalog.js";
import { rawGoalkeeper, rawMatchLoan } from "./fixtures/builders.js";
import {
  cardMeta,
  catalogOf,
  datasetDoc,
  EVIDENCE,
  owned,
  ownedCard,
  playerMeta,
  provenance,
  specialResourceId,
} from "./fixtures/metadata.js";
import { card } from "./fixtures/sync.js";

function reasonOf(r: Resolved<unknown>): string {
  return r.status === "verified" ? "" : r.reason;
}

const full = () => catalogOf(datasetDoc({ players: [playerMeta(1)], cards: [cardMeta(1)] }));

describe("identity and card-version resolution", () => {
  it("resolves player identity by assetId and the exact card by resourceId", () => {
    const e = enrichPlayer(ownedCard(1), full());
    expect(e.match).toEqual({ player: "matched", card: "matched" });
    expect(e.fields.name).toMatchObject({
      status: "verified",
      value: "Test Player 1",
      origin: "player-metadata",
      source: { sourceId: "synthetic", datasetVersion: "1", sourceRef: "dataset-0.json" },
    });
    expect(e.fields.heightCm).toMatchObject({ status: "verified", value: 180 });
    expect(e.fields.versionName).toMatchObject({ status: "verified", value: "Synthetic Base" });
    expect(e.fields.classification).toMatchObject({ status: "verified", value: "standard" });
    expect(e.fields.detailedAttributes).toMatchObject({
      status: "verified",
      value: { acceleration: 71, sprintSpeed: 69, vision: 85 },
    });
    expect(e.modifiedFromReference).toBe(false);
    expect(e.conflicts).toEqual([]);
  });

  it("never matches by name: same name under another assetId is ignored", () => {
    const catalog = catalogOf(
      datasetDoc({ players: [playerMeta(2, { name: { display: "Test Player 1" } })] }),
    );
    const e = enrichPlayer(ownedCard(1), catalog);
    expect(e.match.player).toBe("missing");
    expect(e.fields.name.status).toBe("missing");
  });

  it("rejects a card record whose assetId contradicts the owned card", () => {
    // Right resourceId, wrong player: an incorrect identifier match.
    const catalog = catalogOf(datasetDoc({ cards: [cardMeta(1, { assetId: 999_999 })] }));
    const e = enrichPlayer(ownedCard(1), catalog);
    expect(e.match.card).toBe("identity-mismatch");
    expect(e.fields.detailedAttributes).toMatchObject({
      status: "missing",
    });
    expect(reasonOf(e.fields.detailedAttributes)).toMatch(/different player/);
    expect(e.fields.versionName.status).toBe("missing");
    expect(e.conflicts).toEqual([]);
  });

  it("does not let a base card's data stand in for a mismatched special", () => {
    const special = ownedCard(1, { resourceId: specialResourceId(1) });
    const catalog = catalogOf(
      datasetDoc({
        cards: [cardMeta(1), cardMeta(1, { resourceId: specialResourceId(1), assetId: 5 })],
      }),
    );
    expect(enrichPlayer(special, catalog).match.card).toBe("identity-mismatch");
  });
});

describe("special cards", () => {
  const special = () =>
    ownedCard(1, {
      resourceId: specialResourceId(1),
      rating: 90,
      attributeArray: [80, 81, 88, 87, 70, 78],
      iconTraits: [12, 14],
    });

  it("uses exact special-version metadata when present", () => {
    const catalog = catalogOf(
      datasetDoc({
        players: [playerMeta(1)],
        cards: [
          cardMeta(1),
          cardMeta(1, {
            resourceId: specialResourceId(1),
            versionName: "Synthetic Promo",
            classification: "hero",
            rating: 90,
            faceAttributes: [80, 81, 88, 87, 70, 78],
            playStyles: { base: [3, 7], plus: [12, 14] },
            detailedAttributes: { acceleration: 82 },
          }),
        ],
      }),
    );
    const e = enrichPlayer(special(), catalog);
    expect(e.isSpecialVersion).toBe(true);
    expect(e.match.card).toBe("matched");
    expect(e.fields.versionName).toMatchObject({ status: "verified", value: "Synthetic Promo" });
    expect(e.fields.classification).toMatchObject({ status: "verified", value: "hero" });
    expect(e.fields.detailedAttributes).toMatchObject({
      status: "verified",
      value: { acceleration: 82 },
    });
    expect(e.fields.name.status).toBe("verified"); // identity shared across versions
  });

  it("only infers from the base card when the special version is unknown", () => {
    const e = enrichPlayer(special(), full());
    expect(e.match.card).toBe("base-version-only");
    expect(e.fields.name.status).toBe("verified");
    expect(e.fields.classification).toMatchObject({
      status: "inferred",
      origin: "base-card-metadata",
    });
    expect(e.fields.skillMoves).toMatchObject({
      status: "inferred",
      value: 3,
      origin: "base-card-metadata",
    });
    // Base attributes are never applied to a different version.
    expect(e.fields.detailedAttributes.status).toBe("missing");
    expect(e.fields.versionName.status).toBe("missing");
    // And the base card is not compared against the special, so no false conflicts.
    expect(e.conflicts).toEqual([]);
    expect(e.modifiedFromReference).toBe(false);
  });
});

describe("Evolutions and modified owned cards", () => {
  const evolved = () =>
    ownedCard(1, {
      rating: 88,
      attributeArray: [75, 71, 86, 84, 65, 74],
      possiblePositions: ["CM", "CDM", "CAM"],
      iconTraits: [12, 15],
    });

  it("keeps owned values, records conflicts and flags the card as modified", () => {
    const before = evolved();
    const snapshot = structuredClone(before);
    const e = enrichPlayer(before, full());

    expect(e.modifiedFromReference).toBe(true);
    expect(e.owned).toEqual(snapshot); // never overwritten
    expect(e.owned.rating).toBe(88);
    expect(Object.fromEntries(e.conflicts.map((c) => [c.field, [c.owned, c.reference]]))).toEqual({
      rating: [88, 84],
      faceAttributes: [
        [75, 71, 86, 84, 65, 74],
        [70, 71, 82, 80, 65, 72],
      ],
      "positions.alternates": [["CAM", "CDM"], ["CDM"]],
      "playStyles.plus": [[12, 15], [12]],
    });
  });

  it("withholds outdated reference attributes from a modified card", () => {
    const e = enrichPlayer(evolved(), full());
    expect(e.fields.detailedAttributes).toMatchObject({
      status: "missing",
    });
    expect(reasonOf(e.fields.detailedAttributes)).toMatch(/differs from the reference/);
    // Identity-level data is unaffected by the Evolution.
    expect(e.fields.name.status).toBe("verified");
  });

  it("treats a club change as a conflict but not as a modified card", () => {
    const e = enrichPlayer(ownedCard(1, { teamid: 5002 }), full());
    expect(e.conflicts).toEqual([
      expect.objectContaining({ field: "affiliation.clubId", owned: 5002, reference: 5001 }),
    ]);
    expect(e.modifiedFromReference).toBe(false);
    expect(e.fields.detailedAttributes.status).toBe("verified");
  });

  it("ignores order differences in PlayStyles, Roles and positions", () => {
    const reordered = catalogOf(
      datasetDoc({
        cards: [
          cardMeta(1, {
            playStyles: { base: [7, 3], plus: [12] },
            roles: { plus: [20], plusPlus: [131] },
          }),
        ],
      }),
    );
    expect(enrichPlayer(ownedCard(1), reordered).conflicts).toEqual([]);
  });
});

describe("missing, conflicting and partial metadata", () => {
  it("enriches nothing but keeps the owned record when metadata is absent", () => {
    const p = ownedCard(1);
    const e = enrichPlayer(p, MetadataCatalog.empty());
    expect(e.owned).toBe(p);
    expect(e.match).toEqual({ player: "missing", card: "missing" });
    for (const field of Object.values(e.fields)) expect(field.status).toBe("missing");
  });

  it("does not use records that sources disagree about", () => {
    const catalog = catalogOf(
      datasetDoc({ cards: [cardMeta(1)] }),
      datasetDoc({
        provenance: provenance({ sourceId: "other" }),
        cards: [cardMeta(1, { skillMoves: 4 })],
      }),
    );
    const e = enrichPlayer(ownedCard(1), catalog);
    expect(e.match.card).toBe("ambiguous");
    expect(e.fields.skillMoves.status).toBe("missing");

    expect(reasonOf(e.fields.detailedAttributes)).toMatch(/disagree/);
  });

  it("enriches some cards and leaves others untouched", () => {
    const players = owned(card(1), card(2), rawGoalkeeper({ id: 3 }));
    const result = enrichPlayers(players, full());
    expect(result.map((e) => e.match.player)).toEqual(["matched", "missing", "missing"]);
    expect(result).toHaveLength(3);
  });

  it("handles loan cards like any other owned card", () => {
    const [loan] = owned(rawMatchLoan(5, { assetId: 800_001, resourceId: 800_001 }));
    if (!loan) throw new Error("fixture");
    const e = enrichPlayer(loan, full());
    expect(e.isLoan).toBe(true);
    expect(e.match.card).toBe("matched");
    expect(e.owned.loan).toMatchObject({ matchesRemaining: 5 });
  });

  it("enriches every copy and version of the same player", () => {
    const players = owned(
      card(1),
      card(1, { id: 77, resourceId: specialResourceId(1) }),
      rawMatchLoan(3, { assetId: 800_001, resourceId: 800_001 }),
    );
    const result = enrichPlayers(players, full());
    expect(result.every((e) => e.fields.name.status === "verified")).toBe(true);
    expect(result.map((e) => e.match.card)).toEqual(["matched", "base-version-only", "matched"]);
    const report = buildEnrichmentReport(result, full());
    expect(report.totals).toMatchObject({
      cards: 3,
      distinctPlayers: 1,
      playersWithMultipleCards: 1,
      loans: 1,
      specialVersions: 1,
    });
  });
});

describe("numeric codes", () => {
  it("leaves every code unresolved without verified mappings", () => {
    const e = enrichPlayer(ownedCard(1), MetadataCatalog.empty());
    expect(e.codes.nation).toMatchObject({
      status: "unresolved",
      code: 7001,
      reason: "no-mapping",
    });
    expect(e.codes.chemistryStyle).toMatchObject({ status: "unresolved", code: 250 });
    expect(e.codes.playStyles.map((c) => c.status)).toEqual(["unresolved", "unresolved"]);
    expect(e.codes.rolesPlusPlus).toEqual([
      expect.objectContaining({ code: 131, status: "unresolved" }),
    ]);
    expect(e.fields.skillMoves).toMatchObject({
      status: "missing",
      reason: "no verified skill moves mapping",
    });
  });

  it("decodes verified mappings, preferring them over reference star values", () => {
    const catalog = catalogOf(
      datasetDoc({
        cards: [cardMeta(1, { skillMoves: 4 })],
        codes: {
          skillMoves: [{ code: 2, label: "3★", value: 3, evidence: EVIDENCE }],
          preferredFoot: [{ code: 1, label: "Right", evidence: EVIDENCE }],
          nation: [{ code: 7001, label: "Synthland", evidence: EVIDENCE }],
        },
      }),
    );
    const e = enrichPlayer(ownedCard(1), catalog);
    expect(e.fields.skillMoves).toMatchObject({
      status: "verified",
      value: 3,
      origin: "code-table",
    });
    expect(e.fields.preferredFoot).toMatchObject({ status: "verified", value: "right" });
    expect(e.codes.nation).toMatchObject({
      status: "resolved",
      label: "Synthland",
      evidence: EVIDENCE,
    });
    expect(e.codes.league?.status).toBe("unresolved");
  });

  it("marks reference star values as inferred when the owned code is undecodable", () => {
    const e = enrichPlayer(ownedCard(1), full());
    expect(e.fields.weakFoot).toMatchObject({
      status: "inferred",
      value: 3,
      origin: "card-metadata",
    });
    expect(reasonOf(e.fields.weakFoot)).toMatch(/no verified mapping/);
  });

  it("does not assume an offset for codes adjacent to a verified one", () => {
    const catalog = catalogOf(
      datasetDoc({
        codes: { skillMoves: [{ code: 3, label: "4★", value: 4, evidence: EVIDENCE }] },
      }),
    );
    // Owned code 2 is not derived from the code-3 mapping.
    expect(enrichPlayer(ownedCard(1), catalog).fields.skillMoves.status).toBe("missing");
  });
});

describe("enrichment report", () => {
  it("counts coverage, unresolved codes, conflicts and provenance", () => {
    const catalog = catalogOf(
      datasetDoc({
        players: [playerMeta(1)],
        cards: [cardMeta(1)],
        codes: { league: [{ code: 6001, label: "Synthetic League", evidence: EVIDENCE }] },
      }),
    );
    const players = enrichPlayers(owned(card(1), card(2, { rating: 70 }), card(3)), catalog);
    const r = buildEnrichmentReport(players, catalog);

    expect(r.datasets).toEqual([
      expect.objectContaining({ sourceId: "synthetic", sourceRef: "dataset-0.json" }),
    ]);
    expect(r.playerMatch).toMatchObject({ matched: 1, missing: 2 });
    expect(r.fields.name).toMatchObject({
      verified: 1,
      inferred: 0,
      missing: 2,
      missingReasons: { "no player metadata": 2 },
    });
    expect(r.codes.league).toMatchObject({
      cardsWithCode: 3,
      occurrences: 3,
      resolvedOccurrences: 3,
      unresolved: [],
    });
    expect(r.codes.nation.unresolved).toEqual([{ code: 7001, cards: 3, reason: "no-mapping" }]);
    expect(r.codes.playStyle).toMatchObject({ occurrences: 6, distinctCodes: 2 });
    expect(r.conflicts).toEqual([]);
  });
});
