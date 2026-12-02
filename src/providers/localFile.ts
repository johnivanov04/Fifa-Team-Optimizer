/**
 * Imports one or more user-supplied EA club JSON files (e.g. overlapping
 * pages of the same club) through the Phase 0 parser.
 *
 * This provider reads local files only. It never contacts EA or any other
 * service, and it does not capture data itself.
 */
import { readFile as fsReadFile } from "node:fs/promises";
import { basename } from "node:path";
import { parseClubSources, type ClubSource } from "../parser/parseClub.js";
import {
  resolveExpectedTotal,
  type ClubDataProvider,
  type ImportRequest,
  type ProviderImport,
  type ProviderInfo,
  type SyncError,
} from "./types.js";

export interface LocalFileProviderOptions {
  readonly paths: readonly string[];
  /** Injected for tests; defaults to reading UTF-8 from disk. */
  readonly readFile?: (path: string) => Promise<string>;
}

export const LOCAL_FILE_PROVIDER_INFO: ProviderInfo = {
  id: "local-file",
  kind: "local-file",
  displayName: "Local club export files",
  capabilities: {
    liveSync: false,
    requiresUserExport: true,
    reportsClubTotal: false,
    guaranteesFullClub: false,
    supportsCancellation: true,
  },
};

export class LocalFileProvider implements ClubDataProvider {
  readonly info = LOCAL_FILE_PROVIDER_INFO;
  readonly #paths: readonly string[];
  readonly #readFile: (path: string) => Promise<string>;

  constructor(options: LocalFileProviderOptions) {
    if (options.paths.length === 0)
      throw new RangeError("LocalFileProvider needs at least one path.");
    this.#paths = options.paths;
    this.#readFile = options.readFile ?? ((path) => fsReadFile(path, "utf8"));
  }

  async importClub(request: ImportRequest = {}): Promise<ProviderImport> {
    const { expectedTotal, source: expectedTotalSource } = resolveExpectedTotal(request, null);
    const sourceRefs = this.#paths.map((p) => basename(p));
    const sources: ClubSource[] = [];
    const parse = () =>
      parseClubSources(sources, expectedTotal === undefined ? {} : { expectedTotal });

    const fail = (error: SyncError): ProviderImport => ({
      ok: false,
      error,
      // Anything read before the failure is kept for diagnostics, never as a full club.
      partial: sources.length > 0 ? parse() : null,
      sourceRefs,
      expectedTotal: expectedTotal ?? null,
      expectedTotalSource,
    });

    for (const [i, path] of this.#paths.entries()) {
      const label = sourceRefs[i] ?? path;
      if (request.signal?.aborted) {
        return fail({
          code: "INTERRUPTED",
          message: `Import cancelled after ${sources.length} of ${this.#paths.length} file(s).`,
          retryable: true,
        });
      }
      let text: string;
      try {
        text = await this.#readFile(path);
      } catch (err) {
        return fail({
          code: sources.length > 0 ? "INTERRUPTED" : "SOURCE_UNAVAILABLE",
          message: `Cannot read ${label}: ${errorMessage(err)}`,
          retryable: true,
        });
      }
      try {
        sources.push({ label, data: JSON.parse(text) as unknown });
      } catch (err) {
        return fail({
          code: "INVALID_SOURCE",
          message: `Invalid JSON in ${label}: ${errorMessage(err)}`,
          retryable: false,
        });
      }
    }

    const result = parse();
    if (result.counts.invalidSources > 0) {
      return {
        ok: false,
        error: {
          code: "INVALID_SOURCE",
          message: `${result.counts.invalidSources} file(s) are not EA club responses.`,
          retryable: false,
        },
        partial: result,
        sourceRefs,
        expectedTotal: expectedTotal ?? null,
        expectedTotalSource,
      };
    }
    return {
      ok: true,
      result,
      sourceRefs,
      expectedTotal: expectedTotal ?? null,
      expectedTotalSource,
    };
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
