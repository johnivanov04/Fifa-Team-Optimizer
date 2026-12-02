/**
 * Club-level import: validates the response envelope, normalizes each record,
 * de-duplicates by item ID across one or more sources (e.g. paginated club
 * responses), aggregates diagnostics and assesses completeness.
 */
import type { Diagnostic } from "../domain/diagnostics.js";
import type { OwnedPlayer } from "../domain/player.js";
import { RawClubDocumentSchema } from "../raw/schema.js";
import { normalizeItem, readItemId } from "./normalize.js";
import { canonicalJson, differingKeys, isPlainObject } from "./util.js";

export interface ClubSource {
  /** Human-readable label used in diagnostics (e.g. a file path). */
  readonly label: string;
  /** Parsed JSON of one EA club response. */
  readonly data: unknown;
}

export interface ParseClubOptions {
  /**
   * Total number of player cards the club is known to contain (e.g. from the
   * in-game club count). Enables completeness assessment. The club JSON
   * itself carries no total, so without this completeness is "unknown".
   */
  readonly expectedTotal?: number;
}

export type CompletenessStatus = "complete" | "partial" | "exceeds-expected" | "unknown";

export interface ImportCompleteness {
  readonly status: CompletenessStatus;
  readonly expectedTotal: number | null;
  /** Distinct player records seen (imported + rejected). */
  readonly observed: number;
  /** expectedTotal - observed, when known and positive. */
  readonly missing: number | null;
}

export interface RejectedRecord {
  readonly source: string;
  readonly index: number;
  readonly itemId: number | null;
  readonly diagnostics: readonly Diagnostic[];
}

export interface SkippedRecord {
  readonly source: string;
  readonly index: number;
  readonly itemId: number | null;
  readonly itemType: string;
}

export interface ImportCounts {
  readonly sources: number;
  readonly invalidSources: number;
  readonly rawRecords: number;
  readonly imported: number;
  readonly rejected: number;
  readonly skippedNonPlayer: number;
  readonly duplicatesDropped: number;
}

export interface ClubImportResult {
  readonly players: readonly OwnedPlayer[];
  readonly rejected: readonly RejectedRecord[];
  readonly skipped: readonly SkippedRecord[];
  readonly diagnostics: readonly Diagnostic[];
  readonly counts: ImportCounts;
  readonly completeness: ImportCompleteness;
}

/** Parses a single club response. */
export function parseClub(data: unknown, options: ParseClubOptions = {}): ClubImportResult {
  return parseClubSources([{ label: "input", data }], options);
}

/** Parses and merges several club responses (e.g. pages of the same club). */
export function parseClubSources(
  sources: readonly ClubSource[],
  options: ParseClubOptions = {},
): ClubImportResult {
  const players: OwnedPlayer[] = [];
  const rejected: RejectedRecord[] = [];
  const skipped: SkippedRecord[] = [];
  const diagnostics: Diagnostic[] = [];
  const firstSeen = new Map<
    number,
    { source: string; index: number; raw: unknown; canon: string }
  >();
  const unknownFieldCounts = new Map<string, number>();
  let rawRecords = 0;
  let invalidSources = 0;
  let duplicatesDropped = 0;

  for (const source of sources) {
    const envelope = RawClubDocumentSchema.safeParse(source.data);
    if (!envelope.success) {
      invalidSources++;
      const detail = isPlainObject(source.data)
        ? "missing or invalid itemData array"
        : "top level is not a JSON object";
      diagnostics.push({
        severity: "error",
        code: "INVALID_DOCUMENT",
        message: `Not an EA club response: ${detail}.`,
        source: source.label,
      });
      continue;
    }

    envelope.data.itemData.forEach((raw, index) => {
      rawRecords++;
      const itemId = readItemId(raw);

      if (itemId !== null) {
        const canon = canonicalJson(raw);
        const prior = firstSeen.get(itemId);
        if (prior) {
          duplicatesDropped++;
          const where = `${prior.source}#${prior.index}`;
          if (prior.canon === canon) {
            diagnostics.push({
              severity: "info",
              code: "DUPLICATE_ITEM_IDENTICAL",
              message: `Item ${itemId} repeated with identical content (first at ${where}); copy dropped.`,
              source: source.label,
              index,
              itemId,
            });
          } else {
            const keys =
              isPlainObject(prior.raw) && isPlainObject(raw) ? differingKeys(prior.raw, raw) : [];
            diagnostics.push({
              severity: "warning",
              code: "DUPLICATE_ITEM_CONFLICT",
              message:
                `Item ${itemId} repeated with different content (first at ${where}); ` +
                `kept first occurrence. Differing fields: ${keys.join(", ") || "(structure)"}.`,
              source: source.label,
              index,
              itemId,
            });
          }
          return;
        }
        firstSeen.set(itemId, { source: source.label, index, raw, canon });
      }

      const outcome = normalizeItem(raw, { source: source.label, index });
      diagnostics.push(...outcome.diagnostics);
      switch (outcome.status) {
        case "imported":
          players.push(outcome.player);
          for (const name of outcome.unknownFieldNames) {
            unknownFieldCounts.set(name, (unknownFieldCounts.get(name) ?? 0) + 1);
          }
          break;
        case "rejected":
          rejected.push({
            source: source.label,
            index,
            itemId: outcome.itemId,
            diagnostics: outcome.diagnostics,
          });
          break;
        case "skipped":
          skipped.push({
            source: source.label,
            index,
            itemId: outcome.itemId,
            itemType: outcome.itemType,
          });
          break;
      }
    });
  }

  for (const [name, count] of [...unknownFieldCounts].sort(([a], [b]) => a.localeCompare(b))) {
    diagnostics.push({
      severity: "info",
      code: "UNKNOWN_FIELD",
      message: `Unrecognised field "${name}" on ${count} record(s); preserved in unknownFields.`,
      path: [name],
    });
  }

  const completeness = assessCompleteness(players.length + rejected.length, options.expectedTotal);
  if (completeness.status === "partial") {
    diagnostics.push({
      severity: "warning",
      code: "IMPORT_INCOMPLETE",
      message:
        `Partial import: ${completeness.observed} of ${completeness.expectedTotal} expected ` +
        `cards (${completeness.missing} missing).`,
    });
  } else if (completeness.status === "exceeds-expected") {
    diagnostics.push({
      severity: "warning",
      code: "IMPORT_EXCEEDS_EXPECTED",
      message:
        `Observed ${completeness.observed} cards but expected only ${completeness.expectedTotal}; ` +
        `the expected total may be stale or count cards differently (e.g. loans).`,
    });
  }

  return {
    players,
    rejected,
    skipped,
    diagnostics,
    counts: {
      sources: sources.length,
      invalidSources,
      rawRecords,
      imported: players.length,
      rejected: rejected.length,
      skippedNonPlayer: skipped.length,
      duplicatesDropped,
    },
    completeness,
  };
}

export function assessCompleteness(
  observed: number,
  expectedTotal: number | undefined,
): ImportCompleteness {
  if (expectedTotal === undefined) {
    return { status: "unknown", expectedTotal: null, observed, missing: null };
  }
  if (!Number.isInteger(expectedTotal) || expectedTotal < 0) {
    throw new RangeError(`expectedTotal must be a non-negative integer (got ${expectedTotal}).`);
  }
  if (observed < expectedTotal) {
    return { status: "partial", expectedTotal, observed, missing: expectedTotal - observed };
  }
  if (observed > expectedTotal) {
    return { status: "exceeds-expected", expectedTotal, observed, missing: null };
  }
  return { status: "complete", expectedTotal, observed, missing: 0 };
}
