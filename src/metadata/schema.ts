/**
 * Validation for metadata datasets loaded from untrusted local files.
 *
 * Objects are strict: an unrecognised key (often a typo such as "skilMoves")
 * is an error rather than silently ignored data.
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import { canonicalJson } from "../parser/util.js";
import {
  CODE_DOMAINS,
  DETAILED_ATTRIBUTES,
  METADATA_SCHEMA_VERSION,
  type MetadataDataset,
} from "./model.js";

const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const code = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const rating = z.number().int().min(1).max(99);
const stars = z.number().int().min(1).max(5);
const text = z.string().trim().min(1);
const isoDate = z.iso.date();

const MappingEvidenceSchema = z.strictObject({
  source: text,
  method: text,
  verifiedAt: isoDate,
  note: text.exactOptional(),
});

const CodeMappingSchema = z.strictObject({
  code,
  label: text,
  value: z.number().int().exactOptional(),
  evidence: MappingEvidenceSchema,
});

const PlayerMetadataSchema = z.strictObject({
  assetId: id,
  name: z.strictObject({
    display: text,
    first: text.exactOptional(),
    last: text.exactOptional(),
    common: text.exactOptional(),
  }),
  heightCm: z.number().int().min(100).max(250).exactOptional(),
  bodyType: text.exactOptional(),
  nationId: code.exactOptional(),
  preferredFoot: z.enum(["left", "right"]).exactOptional(),
});

const CardMetadataSchema = z.strictObject({
  resourceId: id,
  assetId: id,
  versionName: text.exactOptional(),
  classification: z.enum(["standard", "icon", "hero"]).exactOptional(),
  rating: rating.exactOptional(),
  positions: z.strictObject({ preferred: text, alternates: z.array(text) }).exactOptional(),
  faceAttributes: z.tuple([rating, rating, rating, rating, rating, rating]).exactOptional(),
  detailedAttributes: z.partialRecord(z.enum(DETAILED_ATTRIBUTES), rating).exactOptional(),
  skillMoves: stars.exactOptional(),
  weakFoot: stars.exactOptional(),
  playStyles: z.strictObject({ base: z.array(code), plus: z.array(code) }).exactOptional(),
  playStyleNames: z.strictObject({ base: z.array(text), plus: z.array(text) }).exactOptional(),
  roles: z.strictObject({ plus: z.array(code), plusPlus: z.array(code) }).exactOptional(),
  accelerateType: text.exactOptional(),
  retrievedAt: z.iso.datetime({ offset: true }).exactOptional(),
  affiliation: z
    .strictObject({
      clubId: code.exactOptional(),
      leagueId: code.exactOptional(),
      nationId: code.exactOptional(),
    })
    .exactOptional(),
});

const FormationSchema = z.strictObject({
  id: text,
  name: text,
  positions: z.array(text).length(11),
});

export const MetadataDatasetSchema = z.strictObject({
  schemaVersion: z.literal(METADATA_SCHEMA_VERSION),
  provenance: z.strictObject({
    sourceId: text,
    sourceName: text,
    license: text,
    datasetVersion: text,
    retrievedAt: z.iso.datetime(),
    gameYear: z.number().int().exactOptional(),
    notes: text.exactOptional(),
  }),
  players: z.array(PlayerMetadataSchema),
  cards: z.array(CardMetadataSchema),
  codes: z.partialRecord(z.enum(CODE_DOMAINS), z.array(CodeMappingSchema)),
  formations: z.array(FormationSchema),
});

export interface DatasetValidationIssue {
  /** JSON path of the problem, e.g. "cards.3.skillMoves". */
  readonly path: string;
  readonly message: string;
}

export type DatasetValidation =
  | { readonly ok: true; readonly dataset: MetadataDataset; readonly contentHash: string }
  | { readonly ok: false; readonly issues: readonly DatasetValidationIssue[] };

const MAX_REPORTED_ISSUES = 20;

/** Validates an untrusted dataset document (schema plus semantic checks). */
export function validateMetadataDataset(data: unknown): DatasetValidation {
  const parsed = MetadataDatasetSchema.safeParse(data);
  if (!parsed.success) {
    return {
      ok: false,
      issues: parsed.error.issues.slice(0, MAX_REPORTED_ISSUES).map((issue) => ({
        path: issue.path.length > 0 ? issue.path.map(String).join(".") : "(root)",
        message: issue.message,
      })),
    };
  }
  // No cast: fails to compile if the schema drifts from MetadataDataset.
  const dataset: MetadataDataset = parsed.data;

  const issues: DatasetValidationIssue[] = [];
  dataset.formations.forEach((f, i) => {
    if (f.positions[0] !== "GK") {
      issues.push({ path: `formations.${i}.positions.0`, message: "First position must be GK." });
    }
  });
  if (issues.length > 0) return { ok: false, issues };

  return { ok: true, dataset, contentHash: hashDataset(dataset) };
}

export function hashDataset(dataset: MetadataDataset): string {
  return `sha256:${createHash("sha256").update(canonicalJson(dataset)).digest("hex")}`;
}
