/**
 * The club view shows cached reference metadata with its evidence status, but
 * scoring, chemistry classifications and owned values stay as they were.
 */
import { describe, expect, it } from "vitest";
import { MetadataCatalog } from "../../src/metadata/catalog.js";
import { authorizeImport } from "../../src/metadata/datafluxor/authorization.js";
import { buildDataFluxorDataset } from "../../src/metadata/datafluxor/dataset.js";
import { getScoringProfile } from "../../src/scoring/profiles.js";
import { buildCards } from "../../src/server/club.js";
import { DEFAULT_PREFERENCES } from "../../src/server/state.js";
import { dfCard, fixtureLicense } from "../fixtures/datafluxor.js";
import { card, snapshotOf } from "../fixtures/sync.js";

const NOW = new Date("2026-12-15T12:00:00Z");

function catalog(records: unknown[]): MetadataCatalog {
  const auth = authorizeImport({
    licenseConfig: fixtureLicense(),
    now: NOW,
    transportKind: "synthetic-fixture",
    plannedRequests: 1,
    remainingCredits: 990,
  });
  if (!auth.ok) throw new Error(auth.reasons.join("; "));
  const built = buildDataFluxorDataset(records, {
    authorization: auth.authorization,
    retrievedAt: NOW,
    retrievedAtByResource: new Map([[800_001, "2026-12-10T08:00:00.000Z"]]),
  });
  return new MetadataCatalog([
    {
      dataset: built.dataset,
      ref: {
        sourceId: built.dataset.provenance.sourceId,
        datasetVersion: built.dataset.provenance.datasetVersion,
        sourceRef: "datafluxor.json",
        contentHash: built.contentHash,
      },
    },
  ]);
}

const profile = getScoringProfile("balanced");
if (!profile) throw new Error("balanced profile missing");
const ctx = { profile, prefs: DEFAULT_PREFERENCES };

describe("club metadata display", () => {
  const snapshot = snapshotOf([card(1), card(2), card(3, { rating: 90 })]);
  const records = [
    dfCard(1),
    // Provider says ICON: never applied as a chemistry classification.
    dfCard(2, { rarity_group: "icon", rarity: "icon" }),
    dfCard(3), // reference rating 84, owned 90: a modified card
  ];
  const withMeta = buildCards(snapshot, catalog(records), ctx).cards;
  const without = buildCards(snapshot, MetadataCatalog.empty(), ctx).cards;
  const [a, b, c] = withMeta;

  it("shows names, affiliations, physical data and detailed attributes with status", () => {
    expect(a?.name).toBe("Synthetic Player 1");
    expect(a?.shortName).toBe("S. Player1");
    const m = a?.metadata;
    expect(m?.name).toEqual({ status: "verified", value: "Synthetic Player 1", note: null });
    expect(m?.league).toEqual({
      id: a?.leagueId ?? null,
      name: "Synthetic League",
      status: "verified",
    });
    expect(m?.heightCm.status).toBe("verified");
    expect(m?.heightCm.value).toBe(181);
    expect(m?.accelerate.value).toBe("CONTROLLED");
    expect(m?.detailedAttributes.status).toBe("verified");
    expect(m?.detailedAttributes.value?.find((x) => x.key === "sprintSpeed")?.label).toBe(
      "Sprint Speed",
    );
  });

  it("marks named PlayStyles inferred and never names roles without a verified mapping", () => {
    const m = a?.metadata;
    expect(m?.playStyles.status).toBe("inferred");
    expect(m?.playStyles.note).toMatch(/equal counts are not proof/);
    expect(m?.playStyles.value?.base.length).toBeGreaterThan(0);
    expect(
      [...(m?.roles.plus ?? []), ...(m?.roles.plusPlus ?? [])].every((r) => r.name === null),
    ).toBe(true);
  });

  it("reports source and per-card freshness", () => {
    expect(a?.metadata.source).toEqual({
      sourceId: "datafluxor-synthetic",
      sourceRef: "datafluxor.json",
      datasetVersion: a?.metadata.source?.datasetVersion,
      retrievedAt: "2026-12-10T08:00:00.000Z",
    });
    expect(without[0]?.metadata.source).toBeNull();
    expect(without[0]?.metadata.name.status).toBe("unavailable");
  });

  it("withholds reference attributes for a modified card", () => {
    expect(c?.metadata.modifiedFromReference).toBe(true);
    expect(c?.metadata.detailedAttributes.status).toBe("unavailable");
    expect(c?.metadata.playStyles.status).toBe("unavailable");
    expect(c?.rating).toBe(90);
  });

  it("leaves scores, owned values and chemistry classifications unchanged", () => {
    for (const [i, w] of withMeta.entries()) {
      const o = without[i];
      expect(w.scores).toEqual(o?.scores);
      expect(w.bestScore).toEqual(o?.bestScore);
      expect(w.face).toEqual(o?.face);
      expect(w.preferred).toEqual(o?.preferred);
      expect(w.classification).toBe("unknown");
    }
    expect(b?.classification).toBe("unknown");
  });
});
