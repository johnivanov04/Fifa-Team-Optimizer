/**
 * The frozen reference behind the enhanced scoring modes, and the one place
 * that builds mode-specific scoring cards (CLI, server and worker share it).
 *
 * A reference holds two things derived from a club snapshot and its metadata:
 *  - detailed-adjustment centring gaps (faceModel.ts `buildDetailedReference`);
 *  - the strongly supported INFERRED PlayStyle code mappings
 *    (playStyleInference.ts), with their evidence counts.
 *
 * It is built once, stored, and recorded with every enhanced result, so scores
 * do not move when unrelated cards are imported, and a saved result is always
 * re-evaluated with the reference it was generated with. Rebuilding is an
 * explicit step that produces a new reference id.
 */
import { z } from "zod";
import type { OwnedPlayer } from "../domain/player.js";
import { buildDetailedReference } from "../scoring/faceModel.js";
import { toScoringCard } from "../scoring/input.js";
import type { ChemistryStyleTable } from "../scoring/chemistryStyles.js";
import { BALANCED } from "../scoring/profiles.js";
import {
  OUTFIELD_FACE,
  SCORING_POSITIONS,
  type DetailedReference,
  type ScoringCard,
  type ScoringMode,
} from "../scoring/types.js";
import type { EnrichedPlayer } from "./enrich.js";
import {
  DEFAULT_PLAYSTYLE_POLICY,
  inferPlayStyleMappings,
  type PlayStyleInferencePolicy,
} from "./playStyleInference.js";

export const SCORING_REFERENCE_SCHEMA_VERSION = 1;

export interface InferredPlayStyleMapping {
  readonly code: number;
  readonly name: string;
  /** Distinct players carrying the code in the reference population. */
  readonly players: number;
  /** Distinct players ruling out the closest rival name. */
  readonly separatingPlayers: number;
  readonly closestRival: string | null;
}

export interface ScoringReference {
  readonly schemaVersion: typeof SCORING_REFERENCE_SCHEMA_VERSION;
  readonly id: string;
  readonly createdAt: string;
  readonly source: {
    readonly snapshotId: string;
    readonly cards: number;
    /** Outfield cards whose detailed attributes passed the consistency check. */
    readonly consistencyCheckedCards: number;
    /** Cards usable for PlayStyle inference (unmodified, exact match, counts agree). */
    readonly inferenceCards: number;
  };
  readonly detailed: DetailedReference;
  readonly playStyles: {
    readonly evidence: "inferred";
    readonly policy: PlayStyleInferencePolicy;
    /** Only "strong" mappings; every one is inferred, none verified. */
    readonly mappings: readonly InferredPlayStyleMapping[];
  };
}

const gapRecord = z.partialRecord(z.enum(OUTFIELD_FACE), z.number());
export const ScoringReferenceSchema = z.strictObject({
  schemaVersion: z.literal(SCORING_REFERENCE_SCHEMA_VERSION),
  id: z.string().regex(/^[\w.:-]{1,80}$/),
  createdAt: z.string().min(1).max(40),
  source: z.strictObject({
    snapshotId: z.string().min(1).max(80),
    cards: z.number().int().nonnegative(),
    consistencyCheckedCards: z.number().int().nonnegative(),
    inferenceCards: z.number().int().nonnegative(),
  }),
  detailed: z.strictObject({
    id: z.string().min(1).max(80),
    gaps: z.partialRecord(z.enum(SCORING_POSITIONS), gapRecord),
  }),
  playStyles: z.strictObject({
    evidence: z.literal("inferred"),
    policy: z.strictObject({
      minPlayers: z.number().int().positive(),
      minSeparation: z.number().int().positive(),
    }),
    mappings: z
      .array(
        z.strictObject({
          code: z.number().int().nonnegative(),
          name: z.string().min(1).max(60),
          players: z.number().int().nonnegative(),
          separatingPlayers: z.number().int().nonnegative(),
          closestRival: z.string().max(60).nullable(),
        }),
      )
      .max(200),
  }),
});

/**
 * Builds a reference from one snapshot's players and their enrichment. The
 * gaps depend only on each position's detailed weights, which every built-in
 * profile shares, so one reference serves every profile, role and blend.
 */
export function buildScoringReference(
  snapshotId: string,
  players: readonly OwnedPlayer[],
  enriched: readonly EnrichedPlayer[],
  createdAt: Date,
  policy: PlayStyleInferencePolicy = DEFAULT_PLAYSTYLE_POLICY,
): ScoringReference {
  const id = `ref-${snapshotId}`;
  const cards = players.map((p, i) =>
    toScoringCard(p, enriched[i] ?? null, { mode: "enhanced-conservative" }),
  );
  const detailed = buildDetailedReference(id, BALANCED, cards);
  const inference = inferPlayStyleMappings(enriched, policy);
  return {
    schemaVersion: SCORING_REFERENCE_SCHEMA_VERSION,
    id,
    createdAt: createdAt.toISOString(),
    source: {
      snapshotId,
      cards: players.length,
      consistencyCheckedCards: detailed.cardsUsed,
      inferenceCards: inference.usableCards,
    },
    detailed: { id: detailed.id, gaps: detailed.gaps },
    playStyles: {
      evidence: "inferred",
      policy,
      mappings: inference.codes.flatMap((c) =>
        c.strength === "strong" && c.name
          ? [
              {
                code: c.code,
                name: c.name,
                players: c.players,
                separatingPlayers: c.closestRival?.separatingPlayers ?? 0,
                closestRival: c.closestRival?.name ?? null,
              },
            ]
          : [],
      ),
    },
  };
}

export function inferredPlayStyleMap(reference: ScoringReference): ReadonlyMap<number, string> {
  return new Map(reference.playStyles.mappings.map((m) => [m.code, m.name]));
}

/**
 * Scoring cards for a mode. Baseline ignores enrichment and the reference;
 * the enhanced modes use the reference's inferred mappings (experimental only).
 */
export function scoringCardsFor(
  players: readonly OwnedPlayer[],
  enriched: readonly (EnrichedPlayer | null)[],
  mode: ScoringMode,
  reference: ScoringReference | null,
  chemistryStyles?: ChemistryStyleTable,
): ScoringCard[] {
  const inferredPlayStyles =
    mode === "enhanced-experimental" && reference ? inferredPlayStyleMap(reference) : undefined;
  return players.map((p, i) =>
    toScoringCard(p, enriched[i] ?? null, {
      mode,
      ...(inferredPlayStyles ? { inferredPlayStyles } : {}),
      ...(chemistryStyles ? { chemistryStyles } : {}),
    }),
  );
}
