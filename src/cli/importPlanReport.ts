/**
 * Text output for `import-plan`: an offline DataFluxor import estimate.
 */
import type { LicenseDecision } from "../metadata/datafluxor/license.js";
import type { ImportPlan, Strategy } from "../metadata/datafluxor/planner.js";

export const IMPORT_PLAN_NOTE =
  "Note: import-plan is offline. It makes no API requests and imports nothing; live requests are made only by datafluxor-import with an explicit --approve-requests budget.";

function range(s: Strategy): string {
  const { lower, upper } = s.requests;
  return lower === upper ? String(upper) : `${lower}-${upper}`;
}

export function formatImportPlan(
  plan: ImportPlan,
  license: LicenseDecision,
  snapshotId: string,
  plannedLimit = 10,
): string {
  const c = plan.counts;
  const lines = [
    `DataFluxor import plan for snapshot ${snapshotId}`,
    "",
    `Owned items:             ${c.ownedItems}`,
    `Distinct card versions:  ${c.distinctVersions}`,
    `Cached (fresh / stale):  ${c.cachedFresh} / ${c.cachedStale}`,
    `To fetch:                ${c.toFetch}   (without league id: ${c.withoutLeague})`,
    `League partitions:       ${plan.partitions.length}`,
    "",
    "Strategies (requests = credits):",
    ...plan.strategies.map((s) => {
      const head = `  ${s.id.padEnd(18)} ${(s.available ? range(s) : "n/a").padStart(9)}  ${
        s.coverage === "all" ? "all cards" : "partial"
      }${s.scopes.includes("catalogue-mirror") ? "  [needs catalogue-mirror scope]" : ""}`;
      return s.available ? head : `${head}  (${s.unavailableReason ?? "unavailable"})`;
    }),
    "",
    `Recommended: ${plan.recommended ?? "none"}. ${plan.recommendationReason}`,
  ];
  const rec = plan.strategies.find((s) => s.id === plan.recommended);
  if (rec) {
    lines.push(`Minimum duration (3.5 s between requests): ${plan.minDurationSeconds} s`);
    if (plan.remainingCredits !== null) {
      lines.push(
        `Budget: ${rec.requests.upper} of ${plan.remainingCredits} remaining credits (${
          plan.withinBudget === true ? "fits" : "DOES NOT FIT"
        })`,
      );
    }
    lines.push("", `Planned requests (${rec.id}):`);
    for (const r of rec.planned.slice(0, plannedLimit)) {
      lines.push(`  ${r.method} ${r.path}${r.maxPages > 1 ? `  (up to ${r.maxPages} pages)` : ""}`);
      lines.push(`      ${r.purpose}`);
    }
    if (rec.planned.length > plannedLimit) {
      lines.push(`  … ${rec.planned.length - plannedLimit} more`);
    }
    lines.push("", ...rec.notes.map((n) => `  - ${n}`));
  }
  lines.push(
    "",
    license.allowed
      ? "License gate: PASSED (a recorded grant covers the required scopes)."
      : "License gate: BLOCKED",
    ...(license.allowed ? [] : license.reasons.map((r) => `  - ${r}`)),
    "",
    ...plan.notes.map((n) => `- ${n}`),
    IMPORT_PLAN_NOTE,
  );
  return lines.join("\n") + "\n";
}
