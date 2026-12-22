/**
 * Writes synthetic club export files for the browser tests, plus a synthetic
 * metadata dataset naming two of the small club's cards and giving the other
 * cards consistent detailed attributes and invented PlayStyle names (for the
 * enhanced scoring modes). The small club's cards carry invented chemistry
 * styles, and a synthetic chemistry-style table is written for the optional
 * chemistry-adjusted objective. The web server is already running (Playwright
 * starts it first) but loads metadata lazily, on the first club request.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import {
  ALL_ROUND,
  GLOVE,
  STRIKER,
  syntheticStyleTable,
  WALL,
} from "../test/fixtures/chemistryStyles.js";
import { enhancedMetadata, enhancedRawClub } from "../test/fixtures/enhancedClub.js";
import { syntheticRawClub } from "../test/fixtures/rawClub.js";

export const SMALL_CLUB = "test-results/e2e-files/synthetic-club.json";
export const LARGE_CLUB = "test-results/e2e-files/synthetic-large-club.json";
const METADATA = "test-results/e2e-data/metadata/synthetic-names.json";

/** Names given to the two lowest-rated non-loan cards (never the first card shown). */
export const NAMED = [
  { display: "Zephyr Quillfeather", common: "Quillfeather", heightCm: 188 },
  { display: "Ondine Marrowvale", common: "Marrowvale", heightCm: 171 },
] as const;
export const NAMED_LEAGUE = "Synthetic Premier Division";

export default function setup(): void {
  mkdirSync("test-results/e2e-files", { recursive: true });
  const small = enhancedRawClub({ size: 60, seed: 7 });
  // Equipped chemistry styles (EA's `playStyle` field), invented ids.
  small.itemData = small.itemData.map((x, i) => ({
    ...x,
    playStyle: x["preferredPosition"] === "GK" ? GLOVE : [STRIKER, WALL, ALL_ROUND][i % 3],
  }));
  writeFileSync(SMALL_CLUB, JSON.stringify(small));
  writeFileSync(LARGE_CLUB, JSON.stringify(syntheticRawClub({ size: 1200, seed: 3 })));

  const items = small.itemData
    .filter((x) => x["loans"] === undefined)
    .sort((a, b) => Number(a["rating"]) - Number(b["rating"]))
    .slice(0, NAMED.length);
  const evidence = {
    source: "Synthetic browser-test fixture",
    method: "Written by e2e/globalSetup.ts",
    verifiedAt: "2026-12-15",
  };
  mkdirSync("test-results/e2e-data/metadata", { recursive: true });
  writeFileSync(
    "test-results/e2e-data/chemistry-styles.json",
    JSON.stringify(syntheticStyleTable(), null, 2),
  );
  writeFileSync(
    METADATA,
    JSON.stringify({
      schemaVersion: 1,
      provenance: {
        sourceId: "e2e-synthetic",
        sourceName: "Synthetic browser-test names",
        license: "Test use only",
        datasetVersion: "1",
        retrievedAt: "2026-12-15T00:00:00Z",
      },
      players: items.map((x, i) => ({
        assetId: x["assetId"],
        name: { display: NAMED[i]?.display, common: NAMED[i]?.common },
        heightCm: NAMED[i]?.heightCm,
      })),
      // Card-version records for every card except the two named ones, which
      // keep "no card record" (their detail stays unavailable, never guessed).
      cards: (enhancedMetadata(small) as { cards: { resourceId: unknown }[] }).cards.filter(
        (c) => !items.some((x) => x["resourceId"] === c.resourceId),
      ),
      codes: { league: [{ code: items[0]?.["leagueId"], label: NAMED_LEAGUE, evidence }] },
      formations: [],
    }),
  );
}
