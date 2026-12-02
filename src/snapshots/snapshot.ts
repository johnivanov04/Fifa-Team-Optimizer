/**
 * Club snapshots: an immutable record of one import attempt — successful,
 * failed, or interrupted — with its source, completeness and players.
 */
import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { DiagnosticCode, type Diagnostic } from "../domain/diagnostics.js";
import type { OwnedPlayer } from "../domain/player.js";
import {
  assessCompleteness,
  type ImportCompleteness,
  type ImportCounts,
} from "../parser/parseClub.js";
import { canonicalJson } from "../parser/util.js";
import type {
  ExpectedTotalSource,
  ProviderImport,
  ProviderInfo,
  ProviderKind,
  SyncError,
} from "../providers/types.js";

export const SNAPSHOT_SCHEMA_VERSION = 1;

export type SnapshotOutcome = "succeeded" | "failed" | "interrupted";

export interface SnapshotSource {
  readonly providerId: string;
  readonly providerKind: ProviderKind;
  readonly displayName: string;
  readonly refs: readonly string[];
}

export interface ClubSnapshot {
  readonly schemaVersion: typeof SNAPSHOT_SCHEMA_VERSION;
  /** Sortable, unique: "<UTC timestamp>-<random hex>". */
  readonly id: string;
  /** ISO-8601 UTC import time. */
  readonly createdAt: string;
  readonly source: SnapshotSource;
  readonly outcome: SnapshotOutcome;
  readonly error: SyncError | null;
  readonly expectedTotalSource: ExpectedTotalSource;
  /**
   * Completeness as recorded. Never "complete" unless outcome is "succeeded".
   * `observed` counts imported plus rejected player records.
   */
  readonly completeness: ImportCompleteness;
  readonly counts: ImportCounts | null;
  /** Item IDs seen in the source but rejected as invalid; present, yet unreadable. */
  readonly rejectedItemIds: readonly number[];
  readonly diagnostics: readonly Diagnostic[];
  /** sha256 over the canonical players list; detects identical imports and corruption. */
  readonly contentHash: string;
  readonly players: readonly OwnedPlayer[];
}

/** Snapshot without the bulky parts, for listings and status. */
export type SnapshotMeta = Omit<ClubSnapshot, "players" | "diagnostics"> & {
  readonly playerCount: number;
  readonly diagnosticCounts: {
    readonly error: number;
    readonly warning: number;
    readonly info: number;
  };
};

const SNAPSHOT_ID_PATTERN = /^\d{8}T\d{9}Z-[0-9a-f]{4,}$/;

export function isValidSnapshotId(id: string): boolean {
  return SNAPSHOT_ID_PATTERN.test(id);
}

export function generateSnapshotId(now: Date, random = randomBytes(2).toString("hex")): string {
  return `${now.toISOString().replace(/[-:.]/g, "")}-${random}`;
}

/** A snapshot that may be trusted as the whole club. */
export function isCompleteSnapshot(s: Pick<ClubSnapshot, "outcome" | "completeness">): boolean {
  return s.outcome === "succeeded" && s.completeness.status === "complete";
}

export function computeContentHash(players: readonly OwnedPlayer[]): string {
  const sorted = [...players].sort((a, b) => a.itemId - b.itemId);
  return "sha256:" + createHash("sha256").update(canonicalJson(sorted)).digest("hex");
}

export interface CreateSnapshotOptions {
  readonly now: Date;
  readonly id?: string;
}

/** Builds a snapshot from any provider outcome, including failures. */
export function createSnapshot(
  provider: ProviderInfo,
  outcome: ProviderImport,
  options: CreateSnapshotOptions,
): ClubSnapshot {
  const result = outcome.ok ? outcome.result : outcome.partial;
  const players = result ? [...result.players] : [];
  const status: SnapshotOutcome = outcome.ok
    ? "succeeded"
    : outcome.error.code === "INTERRUPTED"
      ? "interrupted"
      : "failed";

  let completeness =
    result?.completeness ?? assessCompleteness(0, outcome.expectedTotal ?? undefined);
  // A failed or interrupted import can never vouch for the whole club, even if
  // the counts happen to line up.
  if (status !== "succeeded" && completeness.status === "complete") {
    completeness = { ...completeness, status: "partial", missing: null };
  }

  return {
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    id: options.id ?? generateSnapshotId(options.now),
    createdAt: options.now.toISOString(),
    source: {
      providerId: provider.id,
      providerKind: provider.kind,
      displayName: provider.displayName,
      refs: [...outcome.sourceRefs],
    },
    outcome: status,
    error: outcome.ok ? null : outcome.error,
    expectedTotalSource: outcome.expectedTotalSource,
    completeness,
    counts: result?.counts ?? null,
    rejectedItemIds: result
      ? result.rejected.flatMap((r) => (r.itemId === null ? [] : [r.itemId]))
      : [],
    diagnostics: result ? [...result.diagnostics] : [],
    contentHash: computeContentHash(players),
    players,
  };
}

export function toSnapshotMeta(s: ClubSnapshot): SnapshotMeta {
  const { players, diagnostics, ...rest } = s;
  const diagnosticCounts = { error: 0, warning: 0, info: 0 };
  for (const d of diagnostics) diagnosticCounts[d.severity]++;
  return { ...rest, playerCount: players.length, diagnosticCounts };
}

// ---------------------------------------------------------------------------
// Validation schema for snapshot files read back from disk.
// ---------------------------------------------------------------------------

const int = z.number().int();
const nullableInt = int.nullable();
const intList = z.array(int);

const OwnedPlayerSchema = z.object({
  itemId: int.positive(),
  assetId: int.positive(),
  resourceId: int.positive(),
  guidAssetId: z.string().nullable(),
  versionKind: z.enum(["base", "alternate"]),
  rating: int,
  isGoalkeeper: z.boolean(),
  positions: z.object({
    preferred: z.string(),
    alternates: z.array(z.string()),
    eligible: z.array(z.string()),
  }),
  attributes: z.object({
    raw: z.tuple([int, int, int, int, int, int]),
    face: z.discriminatedUnion("kind", [
      z.object({
        kind: z.literal("outfield"),
        pace: int,
        shooting: int,
        passing: int,
        dribbling: int,
        defending: int,
        physical: int,
      }),
      z.object({
        kind: z.literal("goalkeeper"),
        diving: int,
        handling: int,
        kicking: int,
        reflexes: int,
        speed: int,
        positioning: int,
      }),
    ]),
  }),
  affiliation: z.object({ clubId: nullableInt, leagueId: nullableInt, nationId: nullableInt }),
  playStyles: z.object({ base: intList, plus: intList }),
  roles: z.object({ plus: intList, plusPlus: intList }),
  chemistryStyleId: nullableInt,
  skillMovesCode: nullableInt,
  weakFootCode: nullableInt,
  preferredFootCode: nullableInt,
  genderCode: nullableInt,
  rarity: z.object({ rareFlag: nullableInt, cardSubtypeId: nullableInt }),
  tradeability: z.enum(["tradeable", "untradeable", "unknown"]),
  loan: z
    .object({
      type: z.string().nullable(),
      value: z.number().nullable(),
      matchesRemaining: nullableInt,
      expiresAtEpochSeconds: nullableInt,
      loansField: nullableInt,
    })
    .nullable(),
  market: z.object({
    averagePrice: nullableInt,
    minPrice: nullableInt,
    maxPrice: nullableInt,
    lastSalePrice: nullableInt,
    discardValue: nullableInt,
    untradeableDiscardValue: nullableInt,
  }),
  undocumented: z.object({
    timestamp: nullableInt,
    formation: z.string().nullable(),
    owners: nullableInt,
    itemState: z.string().nullable(),
    injuryType: z.string().nullable(),
    injuryGames: nullableInt,
    contract: nullableInt,
    assists: nullableInt,
    lifetimeAssists: nullableInt,
    loyaltyBonus: nullableInt,
    pile: nullableInt,
    resourceGameYear: nullableInt,
    statsArray: z.array(z.number()).nullable(),
    lifetimeStatsArray: z.array(z.number()).nullable(),
    rankId: nullableInt,
    gradingScore: z.number().nullable(),
    isCollected: z.boolean().nullable(),
    groups: intList.nullable(),
    hyperCosmetics: z.record(z.string(), z.unknown()).nullable(),
  }),
  unknownFields: z.record(z.string(), z.unknown()),
});

const DiagnosticSchema = z.object({
  severity: z.enum(["error", "warning", "info"]),
  code: z.enum(Object.values(DiagnosticCode)),
  message: z.string(),
  source: z.string().exactOptional(),
  index: int.exactOptional(),
  itemId: int.exactOptional(),
  path: z.array(z.union([z.string(), z.number()])).exactOptional(),
});

const ProviderKindSchema = z.enum(["local-file", "mock", "authorized-api"]);
const SyncErrorSchema = z.object({
  code: z.enum(["SOURCE_UNAVAILABLE", "INVALID_SOURCE", "INTERRUPTED", "PROVIDER_ERROR"]),
  message: z.string(),
  retryable: z.boolean(),
});

export const ClubSnapshotSchema = z.object({
  schemaVersion: z.literal(SNAPSHOT_SCHEMA_VERSION),
  id: z.string().regex(SNAPSHOT_ID_PATTERN),
  createdAt: z.iso.datetime(),
  source: z.object({
    providerId: z.string().min(1),
    providerKind: ProviderKindSchema,
    displayName: z.string(),
    refs: z.array(z.string()),
  }),
  outcome: z.enum(["succeeded", "failed", "interrupted"]),
  error: SyncErrorSchema.nullable(),
  expectedTotalSource: z.enum(["user", "provider"]).nullable(),
  completeness: z.object({
    status: z.enum(["complete", "partial", "exceeds-expected", "unknown"]),
    expectedTotal: int.nonnegative().nullable(),
    observed: int.nonnegative(),
    missing: int.nonnegative().nullable(),
  }),
  counts: z
    .object({
      sources: int,
      invalidSources: int,
      rawRecords: int,
      imported: int,
      rejected: int,
      skippedNonPlayer: int,
      duplicatesDropped: int,
    })
    .nullable(),
  rejectedItemIds: intList,
  diagnostics: z.array(DiagnosticSchema),
  contentHash: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  players: z.array(OwnedPlayerSchema),
});

export class SnapshotValidationError extends Error {
  override readonly name = "SnapshotValidationError";
}

/**
 * Validates an untrusted snapshot document: schema, internal consistency,
 * unique item IDs, and content hash.
 */
export function validateSnapshot(data: unknown): ClubSnapshot {
  const parsed = ClubSnapshotSchema.safeParse(data);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue && issue.path.length > 0 ? issue.path.map(String).join(".") : "(root)";
    throw new SnapshotValidationError(
      `Invalid snapshot at ${where}: ${issue?.message ?? "unknown error"}`,
    );
  }
  // No cast: this assignment fails to compile if the schema drifts from the
  // ClubSnapshot / OwnedPlayer types.
  const snapshot: ClubSnapshot = parsed.data;

  const seen = new Set<number>();
  for (const p of snapshot.players) {
    if (seen.has(p.itemId)) {
      throw new SnapshotValidationError(`Duplicate item ID ${p.itemId} in snapshot.`);
    }
    seen.add(p.itemId);
  }
  if (snapshot.outcome !== "succeeded" && snapshot.completeness.status === "complete") {
    throw new SnapshotValidationError("A failed or interrupted snapshot cannot be complete.");
  }
  if (computeContentHash(snapshot.players) !== snapshot.contentHash) {
    throw new SnapshotValidationError("Content hash mismatch: snapshot is corrupt or was edited.");
  }
  return snapshot;
}
