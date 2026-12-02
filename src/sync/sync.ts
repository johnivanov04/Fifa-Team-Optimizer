/**
 * Orchestrates an import: run a provider safely, record the attempt as a
 * snapshot (whatever the outcome), and report sync status.
 */
import type { ClubDataProvider, ImportRequest, ProviderImport } from "../providers/types.js";
import {
  createSnapshot,
  isCompleteSnapshot,
  type ClubSnapshot,
  type SnapshotMeta,
} from "../snapshots/snapshot.js";
import type { SnapshotListing, SnapshotStore, StoreProblem } from "../snapshots/store.js";

/** Runs a provider, converting any thrown exception into a PROVIDER_ERROR failure. */
export async function runProviderImport(
  provider: ClubDataProvider,
  request: ImportRequest = {},
): Promise<ProviderImport> {
  try {
    return await provider.importClub(request);
  } catch (err) {
    return {
      ok: false,
      error: {
        code: "PROVIDER_ERROR",
        message: `Provider "${provider.info.id}" failed unexpectedly: ${
          err instanceof Error ? err.message : String(err)
        }`,
        retryable: false,
      },
      partial: null,
      sourceRefs: [],
      expectedTotal: request.expectedTotal ?? null,
      expectedTotalSource: request.expectedTotal === undefined ? null : "user",
    };
  }
}

export interface SyncRunResult {
  readonly snapshot: ClubSnapshot;
  readonly savedTo: string;
  /** Most recent earlier successful snapshot with identical card content, if any. */
  readonly identicalTo: SnapshotMeta | null;
  /** Latest complete snapshot before this run (unchanged by this run unless it is complete). */
  readonly previousComplete: SnapshotMeta | null;
}

export interface SyncOptions {
  readonly now?: () => Date;
}

/**
 * Imports from a provider and records the attempt. Failed and interrupted
 * imports are saved too (so status can report them), but never displace the
 * last complete snapshot: snapshots are immutable and "latest complete" is
 * always derived from outcome + completeness.
 */
export async function syncToStore(
  provider: ClubDataProvider,
  store: SnapshotStore,
  request: ImportRequest = {},
  options: SyncOptions = {},
): Promise<SyncRunResult> {
  const before = await store.list();
  const outcome = await runProviderImport(provider, request);
  const snapshot = createSnapshot(provider.info, outcome, {
    now: (options.now ?? (() => new Date()))(),
  });
  const savedTo = await store.save(snapshot);

  const identicalTo =
    snapshot.outcome === "succeeded" && snapshot.players.length > 0
      ? (before.snapshots
          .filter((s) => s.outcome === "succeeded" && s.contentHash === snapshot.contentHash)
          .at(-1) ?? null)
      : null;

  return {
    snapshot,
    savedTo,
    identicalTo,
    previousComplete: before.snapshots.filter(isCompleteSnapshot).at(-1) ?? null,
  };
}

export type SyncState =
  /** Nothing has been imported yet. */
  | "never-synced"
  /** The latest attempt produced a complete snapshot. */
  | "complete"
  /** The latest attempt succeeded but could not be confirmed complete. */
  | "partial"
  /** The latest attempt failed or was interrupted. */
  | "last-attempt-failed";

export interface SyncStatus {
  readonly state: SyncState;
  readonly latestAttempt: SnapshotMeta | null;
  readonly latestSuccessful: SnapshotMeta | null;
  readonly latestComplete: SnapshotMeta | null;
  /** Attempts recorded after the latest complete snapshot. */
  readonly attemptsSinceLatestComplete: number;
  readonly totalSnapshots: number;
  readonly problems: readonly StoreProblem[];
}

export function computeSyncStatus(listing: SnapshotListing): SyncStatus {
  const { snapshots, problems } = listing;
  const latestAttempt = snapshots.at(-1) ?? null;
  const latestSuccessful = snapshots.filter((s) => s.outcome === "succeeded").at(-1) ?? null;
  const latestComplete = snapshots.filter(isCompleteSnapshot).at(-1) ?? null;
  const completeIndex = latestComplete ? snapshots.indexOf(latestComplete) : -1;

  let state: SyncState;
  if (!latestAttempt) state = "never-synced";
  else if (latestAttempt.outcome !== "succeeded") state = "last-attempt-failed";
  else if (isCompleteSnapshot(latestAttempt)) state = "complete";
  else state = "partial";

  return {
    state,
    latestAttempt,
    latestSuccessful,
    latestComplete,
    attemptsSinceLatestComplete: latestComplete
      ? snapshots.length - 1 - completeIndex
      : snapshots.length,
    totalSnapshots: snapshots.length,
    problems,
  };
}
