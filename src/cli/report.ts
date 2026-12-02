/**
 * Renders an import result + summary as plain text or JSON. Pure functions so
 * they can be unit-tested without touching the filesystem or stdout.
 */
import type { ClubSummary } from "../analysis/summary.js";
import type { Diagnostic, DiagnosticSeverity } from "../domain/diagnostics.js";
import type { ClubImportResult } from "../parser/parseClub.js";

export interface ReportOptions {
  /** Maximum number of individual diagnostics to list; Infinity for all. */
  readonly maxDiagnostics: number;
}

const SEVERITY_ORDER: Record<DiagnosticSeverity, number> = { error: 0, warning: 1, info: 2 };

export function formatTextReport(
  result: ClubImportResult,
  summary: ClubSummary,
  options: ReportOptions,
): string {
  const out: string[] = [];
  const line = (s = ""): void => {
    out.push(s);
  };
  const section = (title: string): void => {
    line();
    line(title);
    line("-".repeat(title.length));
  };
  const pct = (n: number): string =>
    summary.totalCards === 0 ? "0.0%" : `${((100 * n) / summary.totalCards).toFixed(1)}%`;

  const { counts, completeness } = result;
  line("FC 27 Club Import Report");
  line("========================");

  section("Import");
  line(`Sources:                 ${counts.sources} (${counts.invalidSources} invalid)`);
  line(`Raw records:             ${counts.rawRecords}`);
  line(`Cards imported:          ${counts.imported}`);
  line(`Records rejected:        ${counts.rejected}`);
  line(`Non-player skipped:      ${counts.skippedNonPlayer}`);
  line(`Duplicate IDs dropped:   ${counts.duplicatesDropped}`);
  const completenessText =
    completeness.status === "unknown"
      ? "unknown (no expected total given; use --expected-total)"
      : completeness.status === "partial"
        ? `PARTIAL: ${completeness.observed} of ${completeness.expectedTotal} (${completeness.missing} missing, ${((100 * completeness.observed) / (completeness.expectedTotal ?? 1)).toFixed(1)}% coverage)`
        : completeness.status === "complete"
          ? `complete (${completeness.observed} of ${completeness.expectedTotal})`
          : `exceeds expected (${completeness.observed} observed, ${completeness.expectedTotal} expected)`;
  line(`Completeness:            ${completenessText}`);

  section("Cards");
  line(`Total cards:             ${summary.totalCards}`);
  line(`Unique players:          ${summary.uniquePlayers}  (distinct assetId)`);
  line(`Unique card versions:    ${summary.uniqueCardVersions}  (distinct resourceId)`);
  line(`Players with 2+ cards:   ${summary.playersWithMultipleCards}`);
  line(
    `Base / alternate:        ${summary.versionKinds.base} / ${summary.versionKinds.alternate}  (alternate = resourceId != assetId)`,
  );
  line(`Goalkeepers:             ${summary.goalkeepers}`);

  section("Tradeability");
  line(
    `Tradeable:               ${summary.tradeability.tradeable} (${pct(summary.tradeability.tradeable)})`,
  );
  line(
    `Untradeable:             ${summary.tradeability.untradeable} (${pct(summary.tradeability.untradeable)})`,
  );
  if (summary.tradeability.unknown > 0) {
    line(`Unknown:                 ${summary.tradeability.unknown}`);
  }

  section("Loans");
  line(`Loan cards:              ${summary.loans.total}`);
  for (const b of summary.loans.byType) {
    line(`  ${(b.key ?? "(unknown type)").padEnd(24)}${b.count}`);
  }

  section("Rating distribution");
  const maxRatingCount = Math.max(1, ...summary.ratingDistribution.map((b) => b.count));
  for (const b of summary.ratingDistribution) {
    line(
      `  ${String(b.key).padStart(3)}  ${String(b.count).padStart(4)}  ${bar(b.count, maxRatingCount)}`,
    );
  }

  section("Preferred position distribution");
  for (const b of summary.preferredPositionDistribution) {
    line(`  ${b.key.padEnd(5)}${String(b.count).padStart(4)}`);
  }

  section("Position eligibility (incl. alternates)");
  for (const b of summary.eligiblePositionDistribution) {
    line(`  ${b.key.padEnd(5)}${String(b.count).padStart(4)}`);
  }

  section("League distribution (raw EA leagueId)");
  for (const b of summary.leagueDistribution) {
    line(`  ${String(b.key ?? "unknown").padEnd(8)}${String(b.count).padStart(4)}`);
  }

  section("Diagnostics");
  const bySeverity = countSeverities(result.diagnostics);
  line(`Errors: ${bySeverity.error}   Warnings: ${bySeverity.warning}   Info: ${bySeverity.info}`);
  const byCode = new Map<string, number>();
  for (const d of result.diagnostics) byCode.set(d.code, (byCode.get(d.code) ?? 0) + 1);
  for (const [code, n] of [...byCode].sort(([a], [b]) => a.localeCompare(b))) {
    line(`  ${code.padEnd(34)}${n}`);
  }
  const sorted = [...result.diagnostics].sort(
    (a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity],
  );
  const shown = sorted.slice(0, options.maxDiagnostics);
  if (shown.length > 0) {
    line();
    for (const d of shown) line(`  ${formatDiagnostic(d)}`);
    if (sorted.length > shown.length) {
      line(`  ... ${sorted.length - shown.length} more (use --diagnostics all)`);
    }
  }

  return out.join("\n") + "\n";
}

export function formatDiagnostic(d: Diagnostic): string {
  const where: string[] = [];
  if (d.source !== undefined) where.push(d.source + (d.index !== undefined ? `#${d.index}` : ""));
  if (d.itemId !== undefined) where.push(`item ${d.itemId}`);
  if (d.path !== undefined && d.path.length > 0) where.push(d.path.join("."));
  const loc = where.length > 0 ? ` [${where.join(" ")}]` : "";
  return `${d.severity.toUpperCase().padEnd(7)} ${d.code}${loc}: ${d.message}`;
}

export function buildJsonReport(result: ClubImportResult, summary: ClubSummary): unknown {
  return {
    counts: result.counts,
    completeness: result.completeness,
    summary,
    diagnostics: result.diagnostics,
  };
}

function countSeverities(diags: readonly Diagnostic[]): Record<DiagnosticSeverity, number> {
  const counts: Record<DiagnosticSeverity, number> = { error: 0, warning: 0, info: 0 };
  for (const d of diags) counts[d.severity]++;
  return counts;
}

function bar(count: number, max: number, width = 40): string {
  return "#".repeat(Math.max(1, Math.round((count / max) * width)));
}
