/**
 * Import diagnostics. Every record that is dropped, altered, or looks suspect
 * produces a diagnostic; nothing is discarded silently.
 */

export type DiagnosticSeverity = "error" | "warning" | "info";

export const DiagnosticCode = {
  /** The source isn't valid JSON or lacks the `itemData` array. */
  INVALID_DOCUMENT: "INVALID_DOCUMENT",
  /** A record failed required-field validation and was rejected. */
  INVALID_ITEM: "INVALID_ITEM",
  /** A record has an `itemType` other than "player" and was skipped. */
  NON_PLAYER_ITEM: "NON_PLAYER_ITEM",
  /** The same item ID appeared again with identical content; the copy was dropped. */
  DUPLICATE_ITEM_IDENTICAL: "DUPLICATE_ITEM_IDENTICAL",
  /** The same item ID appeared again with different content; the first occurrence was kept. */
  DUPLICATE_ITEM_CONFLICT: "DUPLICATE_ITEM_CONFLICT",
  /** An optional field observed on all real cards is missing. */
  MISSING_EXPECTED_FIELD: "MISSING_EXPECTED_FIELD",
  /** An optional field is present but malformed; it was treated as absent. */
  INVALID_FIELD: "INVALID_FIELD",
  /** One or more records carry fields this parser does not recognise (kept verbatim). */
  UNKNOWN_FIELD: "UNKNOWN_FIELD",
  /** A position code outside the known set. */
  UNKNOWN_POSITION: "UNKNOWN_POSITION",
  /** preferredPosition isn't listed in possiblePositions; it was prepended. */
  PREFERRED_POSITION_NOT_ELIGIBLE: "PREFERRED_POSITION_NOT_ELIGIBLE",
  /** possiblePositions contained repeats; they were collapsed. */
  DUPLICATE_POSITION: "DUPLICATE_POSITION",
  /** A face attribute above 99. */
  ATTRIBUTE_OUT_OF_RANGE: "ATTRIBUTE_OUT_OF_RANGE",
  /** Loan fields disagree with each other. */
  LOAN_INCONSISTENT: "LOAN_INCONSISTENT",
  /** A loanType not seen before; preserved verbatim without interpretation. */
  UNKNOWN_LOAN_TYPE: "UNKNOWN_LOAN_TYPE",
  /** Import count compared against the expected club size. */
  IMPORT_INCOMPLETE: "IMPORT_INCOMPLETE",
  IMPORT_EXCEEDS_EXPECTED: "IMPORT_EXCEEDS_EXPECTED",
} as const;
export type DiagnosticCode = (typeof DiagnosticCode)[keyof typeof DiagnosticCode];

export interface Diagnostic {
  readonly severity: DiagnosticSeverity;
  readonly code: DiagnosticCode;
  readonly message: string;
  /** Label of the source (e.g. file path or page name) the record came from. */
  readonly source?: string;
  /** Zero-based index of the record within its source's `itemData`. */
  readonly index?: number;
  /** EA item ID, when it could be read. */
  readonly itemId?: number;
  /** Path of the offending field within the record. */
  readonly path?: readonly (string | number)[];
}
