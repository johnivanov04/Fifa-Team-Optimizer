/**
 * Aggregate reporting over enriched players: coverage, unresolved codes,
 * conflicts, and missing fields. Pure functions.
 */
import type { MetadataCatalog, RecordConflict } from "../metadata/catalog.js";
import type { CodeConflict, CodeResolution } from "../metadata/codes.js";
import { CODE_DOMAINS, type CodeDomain, type DatasetRef } from "../metadata/model.js";
import type { CardMatchStatus, EnrichedPlayer, MatchStatus, Resolved } from "./enrich.js";

export type FieldName = keyof EnrichedPlayer["fields"];

export interface FieldCoverage {
  readonly verified: number;
  readonly inferred: number;
  readonly missing: number;
  /** Count of cards per reason the field is missing. */
  readonly missingReasons: Readonly<Record<string, number>>;
}

export interface UnresolvedCode {
  readonly code: number;
  /** How many owned cards carry this code. */
  readonly cards: number;
  readonly reason: "no-mapping" | "conflicting-mappings";
}

export interface CodeCoverage {
  /** Owned cards carrying at least one code in this domain. */
  readonly cardsWithCode: number;
  /** Total code occurrences across cards. */
  readonly occurrences: number;
  readonly resolvedOccurrences: number;
  readonly distinctCodes: number;
  readonly unresolved: readonly UnresolvedCode[];
}

export interface CardConflictRow {
  readonly itemId: number;
  readonly field: string;
  readonly owned: unknown;
  readonly reference: unknown;
  readonly sourceId: string;
}

export interface EnrichmentReport {
  readonly datasets: readonly DatasetRef[];
  readonly catalog: {
    readonly players: number;
    readonly cards: number;
    readonly formations: number;
  };
  readonly totals: {
    readonly cards: number;
    readonly distinctPlayers: number;
    readonly specialVersions: number;
    readonly loans: number;
    /** Players owned in more than one card version or copy. */
    readonly playersWithMultipleCards: number;
  };
  readonly playerMatch: Readonly<Record<MatchStatus, number>>;
  readonly cardMatch: Readonly<Record<CardMatchStatus, number>>;
  readonly modifiedFromReference: number;
  readonly fields: Readonly<Record<FieldName, FieldCoverage>>;
  readonly codes: Readonly<Record<CodeDomain, CodeCoverage>>;
  readonly conflicts: readonly CardConflictRow[];
  readonly catalogConflicts: {
    readonly records: readonly RecordConflict[];
    readonly codes: readonly CodeConflict[];
  };
}

const FIELD_NAMES: readonly FieldName[] = [
  "name",
  "commonName",
  "heightCm",
  "bodyType",
  "versionName",
  "classification",
  "detailedAttributes",
  "playStyleNames",
  "skillMoves",
  "weakFoot",
  "preferredFoot",
  "accelerateType",
];

/** Code resolutions of one card, grouped by lookup domain. */
export function codesByDomain(p: EnrichedPlayer): Record<CodeDomain, readonly CodeResolution[]> {
  const one = (r: CodeResolution | null): CodeResolution[] => (r ? [r] : []);
  const c = p.codes;
  return {
    nation: one(c.nation),
    league: one(c.league),
    club: one(c.club),
    playStyle: c.playStyles,
    playStylePlus: c.playStylesPlus,
    role: [],
    rolePlus: c.rolesPlus,
    rolePlusPlus: c.rolesPlusPlus,
    chemistryStyle: one(c.chemistryStyle),
    rarity: one(c.rarity),
    preferredFoot: one(c.preferredFoot),
    skillMoves: one(c.skillMoves),
    weakFoot: one(c.weakFoot),
  };
}

export function buildEnrichmentReport(
  players: readonly EnrichedPlayer[],
  catalog: MetadataCatalog,
): EnrichmentReport {
  const playerMatch: Record<MatchStatus, number> = {
    matched: 0,
    missing: 0,
    ambiguous: 0,
    "identity-mismatch": 0,
  };
  const cardMatch: Record<CardMatchStatus, number> = { ...playerMatch, "base-version-only": 0 };
  const fieldStats = new Map<
    FieldName,
    { verified: number; inferred: number; missing: number; reasons: Map<string, number> }
  >(FIELD_NAMES.map((f) => [f, { verified: 0, inferred: 0, missing: 0, reasons: new Map() }]));
  const codeStats = new Map<
    CodeDomain,
    {
      cards: number;
      occurrences: number;
      resolved: number;
      codes: Map<number, { cards: number; reason: UnresolvedCode["reason"] | null }>;
    }
  >(CODE_DOMAINS.map((d) => [d, { cards: 0, occurrences: 0, resolved: 0, codes: new Map() }]));
  const assetCounts = new Map<number, number>();
  const conflicts: CardConflictRow[] = [];
  let specialVersions = 0;
  let loans = 0;
  let modified = 0;

  for (const p of players) {
    playerMatch[p.match.player]++;
    cardMatch[p.match.card]++;
    if (p.isSpecialVersion) specialVersions++;
    if (p.isLoan) loans++;
    if (p.modifiedFromReference) modified++;
    assetCounts.set(p.assetId, (assetCounts.get(p.assetId) ?? 0) + 1);

    for (const name of FIELD_NAMES) {
      const stat = fieldStats.get(name);
      const value: Resolved<unknown> = p.fields[name];
      if (!stat) continue;
      stat[value.status]++;
      if (value.status === "missing") {
        stat.reasons.set(value.reason, (stat.reasons.get(value.reason) ?? 0) + 1);
      }
    }

    for (const [domain, resolutions] of Object.entries(codesByDomain(p)) as [
      CodeDomain,
      readonly CodeResolution[],
    ][]) {
      const stat = codeStats.get(domain);
      if (!stat || resolutions.length === 0) continue;
      stat.cards++;
      const seenOnCard = new Set<number>();
      for (const r of resolutions) {
        stat.occurrences++;
        if (r.status === "resolved") stat.resolved++;
        if (seenOnCard.has(r.code)) continue;
        seenOnCard.add(r.code);
        const entry = stat.codes.get(r.code) ?? {
          cards: 0,
          reason: r.status === "unresolved" ? r.reason : null,
        };
        entry.cards++;
        stat.codes.set(r.code, entry);
      }
    }

    for (const c of p.conflicts) {
      conflicts.push({
        itemId: p.itemId,
        field: c.field,
        owned: c.owned,
        reference: c.reference,
        sourceId: c.source.sourceId,
      });
    }
  }

  const fields = {} as Record<FieldName, FieldCoverage>;
  for (const [name, s] of fieldStats) {
    fields[name] = {
      verified: s.verified,
      inferred: s.inferred,
      missing: s.missing,
      missingReasons: Object.fromEntries([...s.reasons].sort((a, b) => b[1] - a[1])),
    };
  }
  const codes = {} as Record<CodeDomain, CodeCoverage>;
  for (const [domain, s] of codeStats) {
    const unresolved: UnresolvedCode[] = [];
    for (const [code, e] of s.codes) {
      if (e.reason !== null) unresolved.push({ code, cards: e.cards, reason: e.reason });
    }
    unresolved.sort((a, b) => b.cards - a.cards || a.code - b.code);
    codes[domain] = {
      cardsWithCode: s.cards,
      occurrences: s.occurrences,
      resolvedOccurrences: s.resolved,
      distinctCodes: s.codes.size,
      unresolved,
    };
  }

  return {
    datasets: catalog.datasets,
    catalog: catalog.counts(),
    totals: {
      cards: players.length,
      distinctPlayers: assetCounts.size,
      specialVersions,
      loans,
      playersWithMultipleCards: [...assetCounts.values()].filter((n) => n > 1).length,
    },
    playerMatch,
    cardMatch,
    modifiedFromReference: modified,
    fields,
    codes,
    conflicts,
    catalogConflicts: { records: catalog.recordConflicts(), codes: catalog.codeConflicts() },
  };
}
