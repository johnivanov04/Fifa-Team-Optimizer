/**
 * Writes synthetic club export files for the browser tests.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { syntheticRawClub } from "../test/fixtures/rawClub.js";

export const SMALL_CLUB = "test-results/e2e-files/synthetic-club.json";
export const LARGE_CLUB = "test-results/e2e-files/synthetic-large-club.json";

export default function setup(): void {
  mkdirSync("test-results/e2e-files", { recursive: true });
  writeFileSync(SMALL_CLUB, JSON.stringify(syntheticRawClub({ size: 60, seed: 7 })));
  writeFileSync(LARGE_CLUB, JSON.stringify(syntheticRawClub({ size: 1200, seed: 3 })));
}
