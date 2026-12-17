import { describe, expect, it } from "vitest";
import { enrichPlayer } from "../src/enrichment/enrich.js";
import { MetadataCatalog } from "../src/metadata/catalog.js";
import {
  authorizeImport,
  type ImportAuthorization,
} from "../src/metadata/datafluxor/authorization.js";
import {
  buildDataFluxorDataset,
  DATAFLUXOR_SYNTHETIC_SOURCE_ID,
} from "../src/metadata/datafluxor/dataset.js";
import { toLoadedDataset } from "../src/metadata/providers.js";
import { toScoringCard } from "../src/scoring/input.js";
import { rawMatchLoan } from "./fixtures/builders.js";
import {
  dfCard,
  dfDetails,
  dfGoalkeeper,
  fixtureLicense,
  PROVIDER_CARD_ID_BASE,
} from "./fixtures/datafluxor.js";
import { catalogOf, datasetDoc, EVIDENCE, ownedCard, owned } from "./fixtures/metadata.js";

const NOW = new Date("2026-12-15T12:00:00Z");

function auth(): ImportAuthorization {
  const r = authorizeImport({
    licenseConfig: fixtureLicense(),
    now: NOW,
    transportKind: "synthetic-fixture",
    plannedRequests: 1,
    remainingCredits: 990,
  });
  if (!r.ok) throw new Error(r.reasons.join("; "));
  return r.authorization;
}

function build(records: unknown[]) {
  return buildDataFluxorDataset(records, { authorization: auth(), retrievedAt: NOW });
}

function catalogFrom(records: unknown[], ...extra: Record<string, unknown>[]): MetadataCatalog {
  const { dataset } = build(records);
  const loaded = toLoadedDataset(dataset, "datafluxor-synthetic.json");
  if (!loaded.ok) throw new Error(JSON.stringify(loaded.issues));
  const others = extra.map((doc, i) => {
    const l = toLoadedDataset(doc, `extra-${i}.json`);
    if (!l.ok) throw new Error(JSON.stringify(l.issues));
    return l.loaded;
  });
  return new MetadataCatalog([loaded.loaded, ...others]);
}

describe("DataFluxor dataset builder", () => {
  it("produces a valid dataset with provenance from the license grant", () => {
    const r = build([dfCard(1), dfCard(2)]);
    expect(r.counts).toEqual({ records: 2, cards: 2, players: 2, skipped: 0 });
    expect(r.contentHash).toMatch(/^sha256:/);
    expect(r.dataset.provenance).toMatchObject({
      sourceId: DATAFLUXOR_SYNTHETIC_SOURCE_ID,
      sourceName: "DataFluxor FUT Data API",
      retrievedAt: NOW.toISOString(),
    });
    expect(r.dataset.provenance.license).toContain("Synthetic test data only");
    expect(r.dataset.provenance.license).toContain("synthetic test grant");
    expect(r.dataset.provenance.notes).toContain("Synthetic fixtures written for tests");
    // Only affiliation names; PlayStyle, role and other code tables stay empty.
    expect(Object.keys(r.dataset.codes).sort()).toEqual(["club", "league", "nation"]);
    expect(r.dataset.codes.league?.map((m) => [m.code, m.label])).toEqual([
      [6001, "Synthetic League"],
    ]);
  });

  it("puts provider identifiers only in the sidecar", () => {
    const r = build([dfCard(1)]);
    expect(JSON.stringify(r.dataset)).not.toContain(String(PROVIDER_CARD_ID_BASE + 1));
    expect(r.sidecar.records[0]).toMatchObject({
      resourceId: 800_001,
      providerCardId: PROVIDER_CARD_ID_BASE + 1,
    });
    expect(r.sidecar.sourceId).toBe(r.dataset.provenance.sourceId);
  });

  it("prefers current records over replaced copies, and drops disagreeing duplicates", () => {
    const replaced = dfCard(1, { card_id: 1, replaced: true, club_id: 4999 });
    const r1 = build([replaced, dfCard(1)]);
    expect(r1.dataset.cards).toHaveLength(1);
    expect(r1.dataset.cards[0]?.affiliation?.clubId).toBe(5001);

    const r2 = build([dfCard(1), dfCard(1, { card_id: 2, rating: 85 })]);
    expect(r2.dataset.cards).toHaveLength(0);
    expect(r2.issues.some((i) => i.severity === "error" && i.resourceId === 800_001)).toBe(true);
  });

  it("merges a player's versions, taking the name from the base version", () => {
    const special = dfCard(1, { ea_id: 50_800_001, card_id: 9, name: "SYNTHETIC PLAYER 1" });
    const r = build([special, dfCard(1)]);
    expect(r.dataset.players).toEqual([
      expect.objectContaining({
        assetId: 800_001,
        name: { display: "Synthetic Player 1", common: "S. Player1" },
      }),
    ]);
  });

  it("leaves out a player whose versions disagree on name, and fields they disagree on", () => {
    const r = build([dfCard(1), dfCard(1, { ea_id: 50_800_001, card_id: 9, name: "Other Name" })]);
    expect(r.dataset.players).toEqual([]);
    const h = build([dfCard(2), dfCard(2, { ea_id: 50_800_002, card_id: 9, height_cm: 190 })]);
    expect(h.dataset.players[0]).not.toHaveProperty("heightCm");
    expect(h.dataset.players[0]?.preferredFoot).toBe("right");
  });
});

describe("DataFluxor metadata in enrichment", () => {
  it("verifies identity-matched fields and keeps owned data authoritative", () => {
    const e = enrichPlayer(ownedCard(1), catalogFrom([dfCard(1)]));
    expect(e.match).toEqual({ player: "matched", card: "matched" });
    expect(e.modifiedFromReference).toBe(false);
    expect(e.conflicts).toEqual([]);
    expect(e.fields.name).toMatchObject({ status: "verified", value: "Synthetic Player 1" });
    expect(e.fields.heightCm).toMatchObject({ status: "verified", value: 181 });
    expect(e.fields.classification).toMatchObject({ status: "verified", value: "standard" });
    expect(e.fields.detailedAttributes.status).toBe("verified");
    // Star values and foot cannot be checked against unmapped owned codes.
    expect(e.fields.skillMoves.status).toBe("inferred");
    expect(e.fields.preferredFoot.status).toBe("inferred");
  });

  it("reports named PlayStyles as inferred: equal counts do not prove equal PlayStyles", () => {
    const e = enrichPlayer(ownedCard(1), catalogFrom([dfCard(1)]));
    expect(e.fields.playStyleNames).toMatchObject({
      status: "inferred",
      value: { base: ["Synthetic Style A", "Synthetic Style B"], plus: ["Synthetic Style C"] },
    });
    if (e.fields.playStyleNames.status === "inferred") {
      expect(e.fields.playStyleNames.reason).toMatch(/not proof/);
    }
    // Scoring reads only verified code labels, so nothing changes there.
    const sc = toScoringCard(ownedCard(1), e);
    expect(sc.playStyles.base.every((r) => r.label === null)).toBe(true);
  });

  it("verifies named PlayStyles only when verified code mappings decode to the same names", () => {
    const mappings = (labels: [string, string, string]) =>
      datasetDoc({
        codes: {
          playStyle: [
            { code: 3, label: labels[0], evidence: EVIDENCE },
            { code: 7, label: labels[1], evidence: EVIDENCE },
          ],
          playStylePlus: [{ code: 12, label: labels[2], evidence: EVIDENCE }],
        },
      });
    const same = enrichPlayer(
      ownedCard(1),
      catalogFrom(
        [dfCard(1)],
        mappings(["Synthetic Style B", "Synthetic Style A", "Synthetic Style C"]),
      ),
    );
    expect(same.fields.playStyleNames.status).toBe("verified");

    const different = enrichPlayer(
      ownedCard(1),
      catalogFrom([dfCard(1)], mappings(["Synthetic Style A", "Other", "Synthetic Style C"])),
    );
    expect(different.fields.playStyleNames).toMatchObject({
      status: "inferred",
      reason: expect.stringMatching(/different names/) as unknown,
    });
  });

  it("flags an owned card whose PlayStyle count differs (e.g. an Evolution added one)", () => {
    const e = enrichPlayer(ownedCard(1, { baseTraits: [3, 7, 9] }), catalogFrom([dfCard(1)]));
    expect(e.conflicts.map((c) => c.field)).toContain("playStyleNames.baseCount");
    expect(e.modifiedFromReference).toBe(true);
    expect(e.fields.playStyleNames.status).toBe("missing");
    expect(e.fields.detailedAttributes.status).toBe("missing");
  });

  it("treats an evolved owned card as authoritative and withholds reference attributes", () => {
    const evolved = ownedCard(1, { rating: 87, attributeArray: [74, 71, 85, 83, 65, 72] });
    const e = enrichPlayer(evolved, catalogFrom([dfCard(1)]));
    expect(e.modifiedFromReference).toBe(true);
    expect(e.conflicts.map((c) => c.field)).toEqual(
      expect.arrayContaining(["rating", "faceAttributes"]),
    );
    expect(e.fields.detailedAttributes.status).toBe("missing");
    expect(e.fields.playStyleNames.status).toBe("missing");
    expect(e.owned.rating).toBe(87);
  });

  it("never touches loans or tradeability", () => {
    const [loan] = owned(rawMatchLoan(4, { id: 1, assetId: 800_001, resourceId: 800_001 }));
    if (!loan) throw new Error("fixture");
    const e = enrichPlayer(loan, catalogFrom([dfCard(1)]));
    expect(e.isLoan).toBe(true);
    expect(e.owned.loan).toMatchObject({ type: "MATCH_LOAN", matchesRemaining: 4 });
    expect(e.owned.tradeability).toBe("untradeable");
    expect(e.owned).toBe(loan);
    expect(e.match.card).toBe("matched");
  });

  it("enriches a goalkeeper with goalkeeping attributes only", () => {
    const gk = ownedCard(3, {
      preferredPosition: "GK",
      possiblePositions: ["GK"],
      rating: 86,
      attributeArray: [85, 83, 75, 87, 50, 84],
      baseTraits: [30],
      iconTraits: undefined,
      plusRoles: undefined,
      plusPlusRoles: [145],
    });
    const e = enrichPlayer(gk, catalogFrom([dfGoalkeeper(3)]));
    expect(e.conflicts).toEqual([]);
    expect(e.fields.detailedAttributes).toMatchObject({
      status: "verified",
      value: { gkDiving: 85, gkHandling: 83, gkKicking: 75, gkPositioning: 84, gkReflexes: 87 },
    });
  });

  it("does not borrow named PlayStyles from another version of the player", () => {
    const special = ownedCard(1, { resourceId: 50_800_001 });
    const e = enrichPlayer(special, catalogFrom([dfCard(1)]));
    expect(e.match.card).toBe("base-version-only");
    expect(e.fields.playStyleNames).toMatchObject({
      status: "missing",
      reason: expect.stringMatching(/not borrowed/) as unknown,
    });
  });

  it("keeps the existing metadata format working without named PlayStyles", () => {
    const e = enrichPlayer(ownedCard(1), catalogOf(datasetDoc()));
    expect(e.fields.playStyleNames).toMatchObject({ status: "missing" });
    const noDetails = enrichPlayer(
      ownedCard(1),
      catalogFrom([dfCard(1, { details: dfDetails({ play_styles: undefined }) })]),
    );
    expect(noDetails.fields.playStyleNames).toMatchObject({
      status: "missing",
      reason: "not in card metadata",
    });
  });
  it("leaves an affiliation unnamed when records disagree, and keeps per-card retrieval times", () => {
    const r = buildDataFluxorDataset(
      [dfCard(1), dfCard(2, { club: "Other Name" }), dfCard(3, { club_id: 5003, club: "Third" })],
      {
        authorization: auth(),
        retrievedAt: new Date("2026-12-15T00:00:00Z"),
        retrievedAtByResource: new Map([[800_001, "2026-12-01T00:00:00.000Z"]]),
      },
    );
    expect(r.dataset.codes.club?.map((m) => m.code)).toEqual([5003]);
    expect(r.issues.some((i) => i.message.includes("club 5001 has 2 different names"))).toBe(true);
    // The dataset is as old as its oldest card; each sidecar record has its own time.
    expect(r.dataset.provenance.retrievedAt).toBe("2026-12-01T00:00:00.000Z");
    expect(r.sidecar.records.map((x) => x.retrievedAt)).toEqual([
      "2026-12-01T00:00:00.000Z",
      "2026-12-15T00:00:00.000Z",
      "2026-12-15T00:00:00.000Z",
    ]);
  });
});
