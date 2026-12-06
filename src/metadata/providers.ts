/**
 * Metadata providers. A provider produces validated datasets. Enrichment
 * consumes a MetadataCatalog and never knows which provider was used.
 *
 * Only local and mock providers exist. The "licensed-source" kind is
 * reserved for a source with confirmed usage rights. No endpoint or
 * authentication flow is assumed.
 */
import { basename } from "node:path";
import type { LoadedDataset } from "./catalog.js";
import { validateMetadataDataset, type DatasetValidationIssue } from "./schema.js";

export type MetadataProviderKind = "local-file" | "mock" | "licensed-source";

export interface MetadataProviderInfo {
  readonly id: string;
  readonly kind: MetadataProviderKind;
  readonly displayName: string;
  readonly capabilities: {
    /** Fetches remote data. False for every current provider. */
    readonly remote: boolean;
    /** Needs a dataset file supplied by the user. */
    readonly requiresUserFile: boolean;
  };
}

export type MetadataLoadErrorCode = "SOURCE_UNAVAILABLE" | "INVALID_SOURCE" | "PROVIDER_ERROR";

export type MetadataLoadResult =
  | { readonly ok: true; readonly datasets: readonly LoadedDataset[] }
  | {
      readonly ok: false;
      readonly code: MetadataLoadErrorCode;
      readonly message: string;
      /** The file or page that failed (basename only). */
      readonly sourceRef: string;
      readonly issues: readonly DatasetValidationIssue[];
    };

export interface MetadataProvider {
  readonly info: MetadataProviderInfo;
  loadMetadata(): Promise<MetadataLoadResult>;
}

/** Validates one parsed document and attaches its provenance reference. */
export function toLoadedDataset(
  data: unknown,
  sourceRef: string,
): { ok: true; loaded: LoadedDataset } | { ok: false; issues: readonly DatasetValidationIssue[] } {
  const v = validateMetadataDataset(data);
  if (!v.ok) return { ok: false, issues: v.issues };
  const { provenance } = v.dataset;
  return {
    ok: true,
    loaded: {
      dataset: v.dataset,
      ref: {
        sourceId: provenance.sourceId,
        datasetVersion: provenance.datasetVersion,
        sourceRef,
        contentHash: v.contentHash,
      },
    },
  };
}

export const LOCAL_METADATA_PROVIDER_INFO: MetadataProviderInfo = {
  id: "local-metadata",
  kind: "local-file",
  displayName: "Local metadata dataset file(s)",
  capabilities: { remote: false, requiresUserFile: true },
};

export interface LocalMetadataProviderOptions {
  readonly paths: readonly string[];
  readonly readFile: (path: string) => Promise<string>;
}

/**
 * Reads metadata datasets from local JSON files. Loading is all-or-nothing:
 * one invalid file fails the load, so a typo cannot silently drop a source.
 */
export class LocalMetadataProvider implements MetadataProvider {
  readonly info = LOCAL_METADATA_PROVIDER_INFO;

  constructor(private readonly options: LocalMetadataProviderOptions) {
    if (options.paths.length === 0) throw new RangeError("At least one metadata file is required.");
  }

  async loadMetadata(): Promise<MetadataLoadResult> {
    const datasets: LoadedDataset[] = [];
    for (const path of this.options.paths) {
      const sourceRef = basename(path);
      let text: string;
      try {
        text = await this.options.readFile(path);
      } catch (err) {
        return failure(
          "SOURCE_UNAVAILABLE",
          `Cannot read ${sourceRef}: ${message(err)}`,
          sourceRef,
        );
      }
      let data: unknown;
      try {
        data = JSON.parse(text);
      } catch (err) {
        return failure(
          "INVALID_SOURCE",
          `Invalid JSON in ${sourceRef}: ${message(err)}`,
          sourceRef,
        );
      }
      const v = toLoadedDataset(data, sourceRef);
      if (!v.ok) {
        return failure(
          "INVALID_SOURCE",
          `${sourceRef} is not a valid metadata dataset.`,
          sourceRef,
          v.issues,
        );
      }
      datasets.push(v.loaded);
    }
    return { ok: true, datasets };
  }
}

export interface MockMetadataProviderOptions {
  /** Raw dataset documents. They are validated like file contents. */
  readonly documents: readonly unknown[];
  readonly id?: string;
}

/** In-memory provider for tests and examples. */
export class MockMetadataProvider implements MetadataProvider {
  readonly info: MetadataProviderInfo;

  constructor(private readonly options: MockMetadataProviderOptions) {
    this.info = {
      id: options.id ?? "mock-metadata",
      kind: "mock",
      displayName: "Mock metadata provider",
      capabilities: { remote: false, requiresUserFile: false },
    };
  }

  async loadMetadata(): Promise<MetadataLoadResult> {
    await Promise.resolve();
    const datasets: LoadedDataset[] = [];
    for (const [i, doc] of this.options.documents.entries()) {
      const sourceRef = `mock-${i}`;
      const v = toLoadedDataset(doc, sourceRef);
      if (!v.ok) {
        return failure(
          "INVALID_SOURCE",
          `${sourceRef} is not a valid metadata dataset.`,
          sourceRef,
          v.issues,
        );
      }
      datasets.push(v.loaded);
    }
    return { ok: true, datasets };
  }
}

function failure(
  code: MetadataLoadErrorCode,
  msg: string,
  sourceRef: string,
  issues: readonly DatasetValidationIssue[] = [],
): MetadataLoadResult {
  return { ok: false, code, message: msg, sourceRef, issues };
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
