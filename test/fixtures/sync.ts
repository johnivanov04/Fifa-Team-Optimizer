/**
 * Helpers for provider/snapshot tests. All data is synthetic.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { OwnedPlayer } from "../../src/domain/player.js";
import { parseClub, type ClubImportResult } from "../../src/parser/parseClub.js";
import type { ProviderImport, ProviderInfo } from "../../src/providers/types.js";
import { createSnapshot, type ClubSnapshot } from "../../src/snapshots/snapshot.js";
import { clubDoc, rawOutfielder, type RawRecord } from "./builders.js";

export const TEST_PROVIDER: ProviderInfo = {
  id: "test",
  kind: "mock",
  displayName: "Test provider",
  capabilities: {
    liveSync: false,
    requiresUserExport: false,
    reportsClubTotal: false,
    guaranteesFullClub: false,
    supportsCancellation: false,
  },
};

/** A synthetic club card with a fixed item ID, for diff tests. */
export function card(itemId: number, overrides: RawRecord = {}): RawRecord {
  return rawOutfielder({
    id: itemId,
    assetId: 800_000 + itemId,
    resourceId: 800_000 + itemId,
    ...overrides,
  });
}

export function parse(items: unknown[], expectedTotal?: number): ClubImportResult {
  return parseClub(clubDoc(...items), expectedTotal === undefined ? {} : { expectedTotal });
}

let clock = Date.UTC(2026, 10, 1, 12, 0, 0);
/** Strictly increasing test timestamps so snapshot IDs sort in creation order. */
export function nextTime(): Date {
  clock += 60_000;
  return new Date(clock);
}

/** Builds a snapshot from raw items. `expectedTotal` defaults to the item count (complete). */
export function snapshotOf(
  items: unknown[],
  opts: { expectedTotal?: number | null; outcome?: "succeeded" | "interrupted" | "failed" } = {},
): ClubSnapshot {
  const expectedTotal =
    opts.expectedTotal === null ? undefined : (opts.expectedTotal ?? items.length);
  const result = parse(items, expectedTotal);
  const base = {
    sourceRefs: ["synthetic"],
    expectedTotal: expectedTotal ?? null,
    expectedTotalSource: expectedTotal === undefined ? null : ("user" as const),
  };
  const outcome: ProviderImport =
    (opts.outcome ?? "succeeded") === "succeeded"
      ? { ok: true, result, ...base }
      : {
          ok: false,
          error: {
            code: opts.outcome === "interrupted" ? "INTERRUPTED" : "SOURCE_UNAVAILABLE",
            message: "simulated",
            retryable: true,
          },
          partial: result,
          ...base,
        };
  return createSnapshot(TEST_PROVIDER, outcome, { now: nextTime() });
}

export function byId(players: readonly OwnedPlayer[]): number[] {
  return players.map((p) => p.itemId);
}

export async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "fc27-test-"));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
