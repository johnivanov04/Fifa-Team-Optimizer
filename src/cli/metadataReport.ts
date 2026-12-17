/**
 * Rendering for `metadata`, `enrich`, `coverage`, `unresolved` and
 * `conflicts`. Pure.
 */
import type { EnrichedPlayer, Resolved } from "../enrichment/enrich.js";
import type { EnrichmentReport, FieldCoverage, FieldName } from "../enrichment/report.js";
import type { MetadataCatalog } from "../metadata/catalog.js";
import { CODE_DOMAINS, type DatasetRef } from "../metadata/model.js";
import type { LoadedDataset } from "../metadata/catalog.js";

export const METADATA_NOTE =
  "Metadata comes only from local datasets you supply. No metadata source is bundled or downloaded,\n" +
  "and no numeric-code mapping has been verified yet (see docs/metadata-research.md).";

const LEGEND = "Legend: ✓ verified   ~ inferred   – missing";

export function formatDatasetSummary(
  loaded: readonly LoadedDataset[],
  catalog: MetadataCatalog,
): string {
  const lines = ["Metadata datasets", ""];
  for (const { dataset, ref } of loaded) {
    const p = dataset.provenance;
    const codeCount = Object.values(dataset.codes).reduce((n, list) => n + list.length, 0);
    lines.push(
      ref.sourceRef,
      `  Source:     ${p.sourceName} (${p.sourceId}), version ${p.datasetVersion}`,
      `  Retrieved:  ${p.retrievedAt}`,
      `  License:    ${p.license}`,
      `  Contents:   ${dataset.players.length} players, ${dataset.cards.length} cards, ` +
        `${codeCount} code mappings, ${dataset.formations.length} formations`,
      `  Hash:       ${ref.contentHash}`,
      "",
    );
  }
  const counts = catalog.counts();
  const sizes = catalog.codes.sizes();
  lines.push(
    `Combined: ${counts.players} players, ${counts.cards} cards, ${counts.formations} formations`,
    `Verified code mappings: ${CODE_DOMAINS.map((d) => `${d} ${sizes[d]}`).join(", ")}`,
  );
  const records = catalog.recordConflicts();
  const codes = catalog.codeConflicts();
  if (records.length + codes.length > 0) {
    lines.push(
      "",
      `Conflicts between sources (these entries are NOT used): ${records.length} records, ${codes.length} codes`,
    );
    for (const c of records.slice(0, 20))
      lines.push(`  ${c.kind} ${c.key}: ${c.sourceIds.join(" vs ")}`);
    for (const c of codes.slice(0, 20)) {
      lines.push(
        `  ${c.domain} ${c.code}: ${c.candidates.map((x) => `"${x.label}" (${x.sourceId})`).join(" vs ")}`,
      );
    }
  }
  return lines.join("\n") + "\n";
}

function datasetsLine(datasets: readonly DatasetRef[]): string {
  return datasets.length === 0
    ? "Metadata: none loaded (pass --metadata <file>)"
    : `Metadata: ${datasets.map((d) => `${d.sourceRef} [${d.sourceId} v${d.datasetVersion}]`).join(", ")}`;
}

function mark(r: Resolved<unknown>): string {
  return r.status === "verified" ? "✓" : r.status === "inferred" ? "~" : "–";
}

function show<T>(r: Resolved<T>, fmt: (v: T) => string = String): string {
  return r.status === "missing" ? "–" : `${mark(r)}${fmt(r.value)}`;
}

function codeShare(p: EnrichedPlayer): string {
  const all = [
    p.codes.nation,
    p.codes.league,
    p.codes.club,
    p.codes.chemistryStyle,
    p.codes.rarity,
    p.codes.skillMoves,
    p.codes.weakFoot,
    p.codes.preferredFoot,
    ...p.codes.playStyles,
    ...p.codes.playStylesPlus,
    ...p.codes.rolesPlus,
    ...p.codes.rolesPlusPlus,
  ].filter((c) => c !== null);
  return `${all.filter((c) => c.status === "resolved").length}/${all.length}`;
}

export function formatEnrichment(
  players: readonly EnrichedPlayer[],
  report: EnrichmentReport,
  snapshotId: string,
  limit: number,
): string {
  const lines = [
    `Enrichment of snapshot ${snapshotId}`,
    datasetsLine(report.datasets),
    "",
    ...coverageHeadline(report),
    "",
    LEGEND,
    "",
    "Item ID         OVR Pos  Name                      Version              SM  WF  Codes  Flags",
  ];
  const shown = [...players]
    .sort((a, b) => b.owned.rating - a.owned.rating || a.itemId - b.itemId)
    .slice(0, limit);
  for (const p of shown) {
    const flags = [
      p.isSpecialVersion ? "special" : "",
      p.isLoan ? "loan" : "",
      p.modifiedFromReference ? "MODIFIED" : "",
      p.conflicts.length > 0 ? `${p.conflicts.length} conflict(s)` : "",
    ].filter(Boolean);
    lines.push(
      [
        String(p.itemId).padEnd(15),
        String(p.owned.rating).padStart(3),
        p.owned.positions.preferred.padEnd(4),
        show(p.fields.name).slice(0, 25).padEnd(25),
        show(p.fields.versionName).slice(0, 20).padEnd(20),
        show(p.fields.skillMoves).padEnd(3),
        show(p.fields.weakFoot).padEnd(3),
        codeShare(p).padEnd(6),
        flags.join(", "),
      ].join(" "),
    );
  }
  if (players.length > shown.length)
    lines.push(`… ${players.length - shown.length} more (use --limit)`);
  lines.push("", METADATA_NOTE);
  return lines.join("\n") + "\n";
}

function pct(n: number, total: number): string {
  return total === 0 ? "0%" : `${((100 * n) / total).toFixed(1)}%`;
}

function coverageHeadline(r: EnrichmentReport): string[] {
  const t = r.totals;
  const name = r.fields.name;
  const codeTotal = CODE_DOMAINS.reduce((n, d) => n + r.codes[d].occurrences, 0);
  const codeResolved = CODE_DOMAINS.reduce((n, d) => n + r.codes[d].resolvedOccurrences, 0);
  return [
    `Cards: ${t.cards} (${t.distinctPlayers} distinct players, ${t.specialVersions} special versions, ${t.loans} loans)`,
    `Player identity matched: ${r.playerMatch.matched}/${t.cards} (${pct(r.playerMatch.matched, t.cards)})`,
    `Card version matched:    ${r.cardMatch.matched}/${t.cards} exact, ${r.cardMatch["base-version-only"]} base version only`,
    `Names verified:          ${name.verified}/${t.cards} (${pct(name.verified, t.cards)})`,
    `Numeric codes resolved:  ${codeResolved}/${codeTotal} (${pct(codeResolved, codeTotal)})`,
    `Modified vs. reference:  ${r.modifiedFromReference}   Field conflicts: ${r.conflicts.length}`,
  ];
}

const FIELD_LABELS: Record<FieldName, string> = {
  name: "Name",
  commonName: "Short name",
  heightCm: "Height",
  bodyType: "Body type",
  versionName: "Card version name",
  classification: "Icon/Hero class",
  detailedAttributes: "Detailed attributes",
  playStyleNames: "Named PlayStyles",
  skillMoves: "Skill moves",
  weakFoot: "Weak foot",
  preferredFoot: "Preferred foot",
  accelerateType: "AcceleRATE",
};

function fieldRow(label: string, c: FieldCoverage, total: number): string {
  return `  ${label.padEnd(20)} ${String(c.verified).padStart(5)} ${String(c.inferred).padStart(8)} ${String(c.missing).padStart(7)}   ${pct(c.verified, total).padStart(6)}`;
}

export function formatCoverage(r: EnrichmentReport, snapshotId: string): string {
  const total = r.totals.cards;
  const lines = [
    `Metadata coverage for snapshot ${snapshotId}`,
    datasetsLine(r.datasets),
    "",
    ...coverageHeadline(r),
    `Players with several cards: ${r.totals.playersWithMultipleCards}`,
    "",
    `Match status      player  card`,
    ...(["matched", "missing", "ambiguous", "identity-mismatch"] as const).map(
      (s) =>
        `  ${s.padEnd(17)} ${String(r.playerMatch[s]).padStart(5)} ${String(r.cardMatch[s]).padStart(5)}`,
    ),
    `  ${"base-version-only".padEnd(17)} ${"".padStart(5)} ${String(r.cardMatch["base-version-only"]).padStart(5)}`,
    "",
    `Fields                 verified inferred missing   verified%`,
    ...(Object.keys(FIELD_LABELS) as FieldName[]).map((f) =>
      fieldRow(FIELD_LABELS[f], r.fields[f], total),
    ),
    "",
    `Numeric codes          cards  occurrences  resolved  distinct  unresolved`,
    ...CODE_DOMAINS.filter((d) => d !== "role").map((d) => {
      const c = r.codes[d];
      return `  ${d.padEnd(20)} ${String(c.cardsWithCode).padStart(5)} ${String(c.occurrences).padStart(12)} ${String(c.resolvedOccurrences).padStart(9)} ${String(c.distinctCodes).padStart(9)} ${String(c.unresolved.length).padStart(11)}`;
    }),
    "",
    METADATA_NOTE,
  ];
  return lines.join("\n") + "\n";
}

export function formatUnresolved(r: EnrichmentReport, snapshotId: string, limit: number): string {
  const lines = [
    `Unresolved numeric codes in snapshot ${snapshotId}`,
    datasetsLine(r.datasets),
    "",
  ];
  let any = false;
  for (const d of CODE_DOMAINS) {
    const list = r.codes[d].unresolved;
    if (list.length === 0) continue;
    any = true;
    lines.push(`${d}: ${list.length} unresolved code(s)`);
    const shown = list.slice(0, limit);
    lines.push(
      "  " +
        shown
          .map(
            (u) =>
              `${u.code} (${u.cards} card${u.cards === 1 ? "" : "s"}${u.reason === "conflicting-mappings" ? ", sources conflict" : ""})`,
          )
          .join(", "),
    );
    if (list.length > shown.length)
      lines.push(`  … ${list.length - shown.length} more (use --limit)`);
  }
  if (!any) lines.push("Every numeric code on these cards has a verified mapping.");
  lines.push("", "Unresolved codes stay as raw numbers. They are never guessed.");
  return lines.join("\n") + "\n";
}

export function formatConflicts(r: EnrichmentReport, snapshotId: string, limit: number): string {
  const lines = [
    `Conflicts and missing fields for snapshot ${snapshotId}`,
    datasetsLine(r.datasets),
    "",
  ];

  lines.push(
    `Owned card vs. reference: ${r.conflicts.length} difference(s). Owned values are kept.`,
  );
  for (const c of r.conflicts.slice(0, limit)) {
    lines.push(
      `  ${c.itemId}  ${c.field}: owned ${JSON.stringify(c.owned)}, reference ${JSON.stringify(c.reference)} [${c.sourceId}]`,
    );
  }
  if (r.conflicts.length > limit)
    lines.push(`  … ${r.conflicts.length - limit} more (use --limit)`);

  const { records, codes } = r.catalogConflicts;
  lines.push(
    "",
    `Conflicts between metadata sources (not used): ${records.length} records, ${codes.length} codes`,
  );
  for (const c of records.slice(0, limit))
    lines.push(`  ${c.kind} ${c.key}: ${c.sourceIds.join(" vs ")}`);
  for (const c of codes.slice(0, limit)) {
    lines.push(
      `  ${c.domain} ${c.code}: ${c.candidates.map((x) => `"${x.label}" (${x.sourceId})`).join(" vs ")}`,
    );
  }

  lines.push("", "Missing fields (cards affected, by reason)");
  for (const f of Object.keys(FIELD_LABELS) as FieldName[]) {
    const c = r.fields[f];
    if (c.missing === 0) continue;
    lines.push(`  ${FIELD_LABELS[f]}: ${c.missing}`);
    for (const [reason, n] of Object.entries(c.missingReasons)) lines.push(`    ${n} × ${reason}`);
  }
  return lines.join("\n") + "\n";
}
