/**
 * Text and JSON rendering for snapshot/sync commands. Pure functions.
 */
import type { OwnedPlayer } from "../domain/player.js";
import type { ImportCompleteness } from "../parser/parseClub.js";
import type { SnapshotDiff } from "../snapshots/diff.js";
import { isCompleteSnapshot, toSnapshotMeta, type SnapshotMeta } from "../snapshots/snapshot.js";
import type { SnapshotListing } from "../snapshots/store.js";
import type { SyncRunResult, SyncStatus } from "../sync/sync.js";

export const LIVE_SYNC_NOTE =
  "Note: live synchronization with EA is not available. Imports read export files you\n" +
  "supply; no permitted automatic integration exists yet (see docs/integration-research.md).";

export function describeCompleteness(c: ImportCompleteness): string {
  switch (c.status) {
    case "complete":
      return `complete (${c.observed} of ${c.expectedTotal})`;
    case "partial":
      return c.expectedTotal === null
        ? `partial (${c.observed} cards)`
        : `partial (${c.observed} of ${c.expectedTotal}${c.missing === null ? "" : `, ${c.missing} missing`})`;
    case "exceeds-expected":
      return `exceeds expected (${c.observed} observed, ${c.expectedTotal} expected)`;
    case "unknown":
      return `unknown (${c.observed} cards; no expected total)`;
  }
}

function describeSnapshot(s: SnapshotMeta): string {
  return `${s.id}  ${s.outcome.padEnd(11)} ${describeCompleteness(s.completeness)}`;
}

// --- import -------------------------------------------------------------------

export function formatImportResult(run: SyncRunResult): string {
  const s = run.snapshot;
  const meta = toSnapshotMeta(s);
  const lines = [
    "Club Import",
    "===========",
    `Snapshot:      ${s.id}`,
    `Saved to:      ${run.savedTo}`,
    `Source:        ${s.source.displayName} (${s.source.refs.join(", ") || "none"})`,
    `Outcome:       ${s.outcome.toUpperCase()}`,
  ];
  if (s.error) lines.push(`Error:         ${s.error.code}: ${s.error.message}`);
  lines.push(
    `Cards:         ${s.players.length} imported` +
      (s.counts
        ? `, ${s.counts.rejected} rejected, ${s.counts.duplicatesDropped} duplicate(s) dropped`
        : ""),
    `Completeness:  ${describeCompleteness(s.completeness)}` +
      (s.expectedTotalSource ? ` [expected total from ${s.expectedTotalSource}]` : ""),
    `Diagnostics:   ${meta.diagnosticCounts.error} error(s), ${meta.diagnosticCounts.warning} warning(s), ${meta.diagnosticCounts.info} info`,
  );
  if (run.identicalTo)
    lines.push(`Note:          card data identical to snapshot ${run.identicalTo.id}`);

  lines.push("");
  if (isCompleteSnapshot(s)) {
    lines.push("This snapshot is complete and is now the latest complete snapshot.");
  } else {
    lines.push(
      s.outcome === "succeeded"
        ? "This snapshot is not confirmed complete. It will not be used to infer removed cards."
        : "This import did not succeed. It is recorded for status only.",
    );
    lines.push(
      run.previousComplete
        ? `Latest complete snapshot remains ${run.previousComplete.id}.`
        : "No complete snapshot exists yet (use --expected-total with a full export).",
    );
  }
  lines.push("", "Run `fc27-club report <files>` for full diagnostics.");
  return lines.join("\n") + "\n";
}

export function importResultToJson(run: SyncRunResult): unknown {
  return {
    snapshot: toSnapshotMeta(run.snapshot),
    savedTo: run.savedTo,
    complete: isCompleteSnapshot(run.snapshot),
    identicalTo: run.identicalTo?.id ?? null,
    previousComplete: run.previousComplete?.id ?? null,
    liveSync: false,
  };
}

// --- list -------------------------------------------------------------------------

export function formatSnapshotList(listing: SnapshotListing, dir: string): string {
  const lines = [`Snapshots in ${dir}`, ""];
  if (listing.snapshots.length === 0) {
    lines.push("  (none)");
  } else {
    lines.push(
      `  ${"ID".padEnd(26)}${"OUTCOME".padEnd(12)}${"CARDS".padStart(6)}  COMPLETENESS / SOURCE`,
    );
    for (const s of listing.snapshots) {
      const marker = isCompleteSnapshot(s) ? "*" : " ";
      lines.push(
        `${marker} ${s.id.padEnd(26)}${s.outcome.padEnd(12)}${String(s.playerCount).padStart(6)}  ` +
          `${describeCompleteness(s.completeness)} / ${s.source.providerId}`,
      );
    }
    lines.push("", "  * = complete snapshot (safe baseline for detecting removed cards)");
  }
  appendProblems(lines, listing);
  return lines.join("\n") + "\n";
}

function appendProblems(lines: string[], listing: Pick<SnapshotListing, "problems">): void {
  if (listing.problems.length === 0) return;
  lines.push("", "Problems:");
  for (const p of listing.problems) lines.push(`  ${p.kind}: ${p.file}: ${p.message}`);
}

// --- status -----------------------------------------------------------------------

const STATE_TEXT: Record<SyncStatus["state"], string> = {
  "never-synced": "NEVER SYNCED (no snapshots yet)",
  complete: "COMPLETE (latest import is a confirmed full club)",
  partial: "PARTIAL (latest import succeeded but is not confirmed complete)",
  "last-attempt-failed": "LAST ATTEMPT FAILED",
};

export function formatSyncStatus(status: SyncStatus, dir: string): string {
  const lines = ["Sync Status", "===========", `State:              ${STATE_TEXT[status.state]}`];
  const show = (label: string, s: SnapshotMeta | null) => {
    lines.push(`${label.padEnd(20)}${s ? `${s.id} (${s.createdAt})` : "none"}`);
    if (s) lines.push(`${"".padEnd(20)}${s.outcome}, ${describeCompleteness(s.completeness)}`);
  };
  show("Latest attempt:", status.latestAttempt);
  if (status.latestAttempt?.error) {
    lines.push(
      `${"".padEnd(20)}${status.latestAttempt.error.code}: ${status.latestAttempt.error.message}`,
    );
  }
  show("Latest successful:", status.latestSuccessful);
  show("Latest complete:", status.latestComplete);
  if (status.latestComplete && status.attemptsSinceLatestComplete > 0) {
    lines.push(
      `${"".padEnd(20)}${status.attemptsSinceLatestComplete} newer attempt(s) not complete`,
    );
  }
  lines.push(`Snapshots stored:   ${status.totalSnapshots} in ${dir}`);
  appendProblems(lines, status);
  lines.push("", LIVE_SYNC_NOTE);
  return lines.join("\n") + "\n";
}

// --- compare ----------------------------------------------------------------------

function cardLine(p: OwnedPlayer): string {
  const version = p.versionKind === "alternate" ? " (special)" : "";
  const loan = p.loan ? " [loan]" : "";
  return `item ${p.itemId}  ${p.rating} ${p.positions.preferred.padEnd(4)} asset ${p.assetId}${version}${loan}`;
}

function short(value: unknown): string {
  const text = JSON.stringify(value);
  return text.length > 60 ? text.slice(0, 57) + "..." : text;
}

export function formatDiff(
  diff: SnapshotDiff,
  base: SnapshotMeta,
  target: SnapshotMeta,
  limit: number,
): string {
  const lines = [
    "Snapshot Comparison",
    "===================",
    `Base:    ${describeSnapshot(base)}`,
    `Target:  ${describeSnapshot(target)}`,
    "",
    diff.removalsConfirmed
      ? "Removals: CONFIRMED (target is a complete snapshot)."
      : "Removals: NOT CONFIRMED. The target is not a complete snapshot, so cards absent from it\n" +
        "          are listed as 'not seen', not as removed.",
    diff.additionsConfirmed
      ? "Additions: CONFIRMED (base is a complete snapshot)."
      : "Additions: NOT CONFIRMED. The base is not a complete snapshot, so 'new' cards may\n" +
        "          already have been owned.",
  ];

  const section = <T>(title: string, items: readonly T[], render: (item: T) => string[]) => {
    lines.push("", `${title} (${items.length})`);
    for (const item of items.slice(0, limit)) lines.push(...render(item).map((l) => `  ${l}`));
    if (items.length > limit) lines.push(`  ... ${items.length - limit} more (use --limit all)`);
  };

  section(diff.additionsConfirmed ? "Newly acquired" : "Not in base snapshot", diff.added, (p) => [
    cardLine(p),
  ]);
  if (diff.removalsConfirmed) section("Removed", diff.removed, (p) => [cardLine(p)]);
  else section("Not seen in target (status unknown)", diff.notSeen, (p) => [cardLine(p)]);
  section("Modified", diff.modified, (c) => [
    cardLine(c.after),
    ...c.changes.map((f) => `    ${f.field}: ${short(f.before)} -> ${short(f.after)}`),
  ]);
  if (diff.unverifiable.length > 0) {
    section("Unverifiable (rejected as invalid in one snapshot)", diff.unverifiable, (id) => [
      `item ${id}`,
    ]);
  }
  lines.push("", `Unchanged: ${diff.unchangedCount}`);
  return lines.join("\n") + "\n";
}

function cardRef(p: OwnedPlayer) {
  return {
    itemId: p.itemId,
    assetId: p.assetId,
    resourceId: p.resourceId,
    rating: p.rating,
    preferredPosition: p.positions.preferred,
    loan: p.loan !== null,
  };
}

export function diffToJson(diff: SnapshotDiff): unknown {
  return {
    base: diff.base,
    target: diff.target,
    removalsConfirmed: diff.removalsConfirmed,
    additionsConfirmed: diff.additionsConfirmed,
    added: diff.added.map(cardRef),
    removed: diff.removed.map(cardRef),
    notSeen: diff.notSeen.map(cardRef),
    modified: diff.modified.map((c) => ({ ...cardRef(c.after), changes: c.changes })),
    unverifiable: diff.unverifiable,
    unchangedCount: diff.unchangedCount,
  };
}
