/**
 * Provider abstraction for club data.
 *
 * A provider turns some external source into normalized `OwnedPlayer` records
 * (via a `ClubImportResult`). Everything downstream — snapshots, diffs, and
 * later the optimizer — depends only on this contract, never on a provider's
 * wire format. Adding an authorized API later means writing one new class that
 * implements `ClubDataProvider`; nothing else changes.
 *
 * Providers must not throw for expected failures; they return a failure
 * result. `runProviderImport` (src/sync/sync.ts) additionally converts any
 * unexpected exception into a PROVIDER_ERROR failure.
 */
import type { ClubImportResult } from "../parser/parseClub.js";

export type ProviderKind =
  /** User-supplied export files on disk. */
  | "local-file"
  /** Synthetic data for tests and demos. */
  | "mock"
  /**
   * Reserved for a future provider backed by an integration EA has
   * authorized for this application. None exists yet (see
   * docs/integration-research.md).
   */
  | "authorized-api";

export interface ProviderCapabilities {
  /** Retrieves data directly from game services without a manual export step. */
  readonly liveSync: boolean;
  /** Needs the user to produce and supply export files. */
  readonly requiresUserExport: boolean;
  /** Knows the total club size itself, so completeness can be assessed without user input. */
  readonly reportsClubTotal: boolean;
  /** A successful import is, by construction, the entire club. */
  readonly guaranteesFullClub: boolean;
  /** Honours `ImportRequest.signal`. */
  readonly supportsCancellation: boolean;
}

export interface ProviderInfo {
  /** Stable identifier recorded in snapshots, e.g. "local-file". */
  readonly id: string;
  readonly kind: ProviderKind;
  readonly displayName: string;
  readonly capabilities: ProviderCapabilities;
}

export interface ImportRequest {
  /**
   * Club size supplied by the user. Overrides any total the provider
   * reports. Completeness is "unknown" when neither is available.
   */
  readonly expectedTotal?: number;
  readonly signal?: AbortSignal;
}

export const SyncErrorCode = {
  /** The source could not be reached or read (missing file, network down). */
  SOURCE_UNAVAILABLE: "SOURCE_UNAVAILABLE",
  /** The source was read but is not a valid club export. */
  INVALID_SOURCE: "INVALID_SOURCE",
  /** The import stopped part-way (cancelled, or a later page failed). */
  INTERRUPTED: "INTERRUPTED",
  /** Unexpected provider failure (bug or unhandled exception). */
  PROVIDER_ERROR: "PROVIDER_ERROR",
} as const;
export type SyncErrorCode = (typeof SyncErrorCode)[keyof typeof SyncErrorCode];

export interface SyncError {
  readonly code: SyncErrorCode;
  readonly message: string;
  /** Whether retrying the same request might succeed. */
  readonly retryable: boolean;
}

/** Where the expected total used for completeness came from. */
export type ExpectedTotalSource = "user" | "provider" | null;

interface ProviderImportBase {
  /**
   * Short, non-identifying labels for what was read (e.g. file basenames).
   * Must not contain credentials, tokens, or absolute paths.
   */
  readonly sourceRefs: readonly string[];
  /** Expected club size used for completeness, if any. */
  readonly expectedTotal: number | null;
  readonly expectedTotalSource: ExpectedTotalSource;
}

export interface ProviderImportSuccess extends ProviderImportBase {
  readonly ok: true;
  readonly result: ClubImportResult;
}

export interface ProviderImportFailure extends ProviderImportBase {
  readonly ok: false;
  readonly error: SyncError;
  /** Data received before the failure, if any. Never treated as a full club. */
  readonly partial: ClubImportResult | null;
}

export type ProviderImport = ProviderImportSuccess | ProviderImportFailure;

export interface ClubDataProvider {
  readonly info: ProviderInfo;
  importClub(request?: ImportRequest): Promise<ProviderImport>;
}

/** Resolves the expected total: an explicit user value wins over a provider-reported one. */
export function resolveExpectedTotal(
  request: ImportRequest,
  providerTotal: number | null,
): { expectedTotal: number | undefined; source: ExpectedTotalSource } {
  if (request.expectedTotal !== undefined) {
    return { expectedTotal: request.expectedTotal, source: "user" };
  }
  if (providerTotal !== null) return { expectedTotal: providerTotal, source: "provider" };
  return { expectedTotal: undefined, source: null };
}
