/**
 * Synthetic provider that behaves like a paginated, authorized club source:
 * it knows the club total and delivers records page by page. It can simulate
 * failures and cancellation. Used for tests and demos only; it does not model
 * any real EA endpoint.
 */
import { parseClubSources, type ClubSource } from "../parser/parseClub.js";
import {
  resolveExpectedTotal,
  type ClubDataProvider,
  type ImportRequest,
  type ProviderCapabilities,
  type ProviderImport,
  type ProviderInfo,
  type SyncError,
} from "./types.js";

export interface MockClubProviderOptions {
  /** Pages of raw item records (EA club item shape). */
  readonly pages: readonly (readonly unknown[])[];
  /** Total the mock "service" reports; null to simulate a source without totals. */
  readonly reportedTotal?: number | null;
  /** Zero-based page index at which to fail; earlier pages are delivered. */
  readonly failAtPage?: number;
  /** Error to return at `failAtPage` (default: retryable SOURCE_UNAVAILABLE). */
  readonly failure?: SyncError;
  /** Throw instead of returning a failure, to exercise error containment. */
  readonly throwAtPage?: number;
  readonly id?: string;
  readonly capabilities?: Partial<ProviderCapabilities>;
}

export class MockClubProvider implements ClubDataProvider {
  readonly info: ProviderInfo;
  readonly #options: MockClubProviderOptions;

  constructor(options: MockClubProviderOptions) {
    this.#options = options;
    this.info = {
      id: options.id ?? "mock",
      kind: "mock",
      displayName: "Mock club provider (synthetic data)",
      capabilities: {
        liveSync: false,
        requiresUserExport: false,
        reportsClubTotal: (options.reportedTotal ?? null) !== null,
        guaranteesFullClub: false,
        supportsCancellation: true,
        ...options.capabilities,
      },
    };
  }

  async importClub(request: ImportRequest = {}): Promise<ProviderImport> {
    const { pages, failAtPage, throwAtPage } = this.#options;
    const { expectedTotal, source: expectedTotalSource } = resolveExpectedTotal(
      request,
      this.#options.reportedTotal ?? null,
    );
    const sources: ClubSource[] = [];
    const sourceRefs = pages.map((_, i) => `page-${i + 1}`);
    const parse = () =>
      parseClubSources(sources, expectedTotal === undefined ? {} : { expectedTotal });
    const fail = (error: SyncError): ProviderImport => ({
      ok: false,
      error,
      partial: sources.length > 0 ? parse() : null,
      sourceRefs,
      expectedTotal: expectedTotal ?? null,
      expectedTotalSource,
    });

    for (const [i, page] of pages.entries()) {
      // Yield like a real async source would, so cancellation can land mid-import.
      await Promise.resolve();
      if (request.signal?.aborted) {
        return fail({
          code: "INTERRUPTED",
          message: `Import cancelled after ${i} of ${pages.length} page(s).`,
          retryable: true,
        });
      }
      if (i === throwAtPage) throw new Error(`Simulated crash at page ${i + 1}.`);
      if (i === failAtPage) {
        const base = this.#options.failure ?? {
          code: "SOURCE_UNAVAILABLE",
          message: `Simulated failure at page ${i + 1}.`,
          retryable: true,
        };
        // A failure after some pages arrived is an interruption, whatever the cause.
        return fail(i > 0 ? { ...base, code: "INTERRUPTED" } : base);
      }
      sources.push({ label: sourceRefs[i] ?? `page-${i + 1}`, data: { itemData: page } });
    }

    return {
      ok: true,
      result: parse(),
      sourceRefs,
      expectedTotal: expectedTotal ?? null,
      expectedTotalSource,
    };
  }
}
