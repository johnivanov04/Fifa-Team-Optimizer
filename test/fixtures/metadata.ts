/**
 * Synthetic metadata fixtures. Every name, ID and value is invented and
 * matches the synthetic club cards from fixtures/sync.ts (`card(n)` has
 * assetId = resourceId = 800000 + n). No real player data.
 */
import { MetadataCatalog } from "../../src/metadata/catalog.js";
import { toLoadedDataset } from "../../src/metadata/providers.js";
import type { OwnedPlayer } from "../../src/domain/player.js";
import { card, parse } from "./sync.js";
import type { RawRecord } from "./builders.js";

type Doc = Record<string, unknown>;

export const EVIDENCE = {
  source: "Synthetic test fixture",
  method: "Invented for tests",
  verifiedAt: "2026-11-01",
};

export function provenance(overrides: Doc = {}): Doc {
  return {
    sourceId: "synthetic",
    sourceName: "Synthetic test data",
    license: "Test use only",
    datasetVersion: "1",
    retrievedAt: "2026-11-01T00:00:00Z",
    ...overrides,
  };
}

export function datasetDoc(parts: Doc = {}): Doc {
  return {
    schemaVersion: 1,
    provenance: provenance(),
    players: [],
    cards: [],
    codes: {},
    formations: [],
    ...parts,
  };
}

export function playerMeta(n: number, overrides: Doc = {}): Doc {
  return {
    assetId: 800_000 + n,
    name: { display: `Test Player ${n}`, first: "Test", last: `Player${n}` },
    heightCm: 180,
    bodyType: "Synthetic Average",
    ...overrides,
  };
}

/**
 * Reference record that exactly matches the owned `card(n)` defaults.
 * Pass `resourceId` for a special version.
 */
export function cardMeta(n: number, overrides: Doc = {}): Doc {
  return {
    resourceId: 800_000 + n,
    assetId: 800_000 + n,
    versionName: "Synthetic Base",
    classification: "standard",
    rating: 84,
    positions: { preferred: "CM", alternates: ["CDM"] },
    faceAttributes: [70, 71, 82, 80, 65, 72],
    detailedAttributes: { acceleration: 71, sprintSpeed: 69, vision: 85 },
    skillMoves: 3,
    weakFoot: 3,
    playStyles: { base: [3, 7], plus: [12] },
    roles: { plus: [20], plusPlus: [131] },
    affiliation: { clubId: 5001, leagueId: 6001, nationId: 7001 },
    ...overrides,
  };
}

export function catalogOf(...docs: Doc[]): MetadataCatalog {
  return new MetadataCatalog(
    docs.map((doc, i) => {
      const v = toLoadedDataset(doc, `dataset-${i}.json`);
      if (!v.ok) throw new Error(`fixture dataset ${i} invalid: ${JSON.stringify(v.issues)}`);
      return v.loaded;
    }),
  );
}

/** Parses synthetic raw cards into owned players. */
export function owned(...items: RawRecord[]): readonly OwnedPlayer[] {
  return parse(items).players;
}

export function ownedCard(n: number, overrides: RawRecord = {}): OwnedPlayer {
  const [p] = owned(card(n, overrides));
  if (!p) throw new Error("fixture card failed to parse");
  return p;
}

/** A special version of player n: same assetId, different resourceId. */
export const SPECIAL_OFFSET = 50_331_648;
export function specialResourceId(n: number): number {
  return 800_000 + n + SPECIAL_OFFSET;
}
