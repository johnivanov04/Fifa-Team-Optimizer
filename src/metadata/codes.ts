/**
 * Numeric-code lookup tables.
 *
 * BUILT-IN MAPPINGS ARE DELIBERATELY EMPTY. As of Phase 2 no mapping from an
 * EA numeric code (nation, league, club, PlayStyle, Role, chemistry style,
 * rarity, foot, skill moves, weak foot) to a meaning has been verified
 * against a permitted source (see docs/metadata-research.md). Community
 * lists and apparent patterns (e.g. "skill-move code = stars - 1") are not
 * verification, so they are not encoded here.
 *
 * Verified mappings enter through metadata datasets, where each one must
 * carry evidence (source, method, date). A mapping added here must do the same.
 * Codes without a verified mapping always resolve as "unresolved".
 */
import { CODE_DOMAINS, type CodeDomain, type CodeMapping, type DatasetRef } from "./model.js";

export const BUILTIN_CODE_MAPPINGS: Readonly<Record<CodeDomain, readonly CodeMapping[]>> = {
  nation: [],
  league: [],
  club: [],
  playStyle: [],
  playStylePlus: [],
  role: [],
  rolePlus: [],
  rolePlusPlus: [],
  chemistryStyle: [],
  rarity: [],
  preferredFoot: [],
  skillMoves: [],
  weakFoot: [],
};

/** Provenance label for mappings compiled into the application. */
export const BUILTIN_SOURCE: DatasetRef = {
  sourceId: "builtin",
  datasetVersion: "1",
  sourceRef: "builtin",
  contentHash: "builtin",
};

export type CodeResolution =
  | {
      readonly status: "resolved";
      readonly domain: CodeDomain;
      readonly code: number;
      readonly label: string;
      readonly value: number | null;
      readonly evidence: CodeMapping["evidence"];
      readonly source: DatasetRef;
    }
  | {
      readonly status: "unresolved";
      readonly domain: CodeDomain;
      readonly code: number;
      /** "no-mapping": nothing verified; "conflicting-mappings": sources disagree. */
      readonly reason: "no-mapping" | "conflicting-mappings";
    };

interface Entry {
  readonly mapping: CodeMapping;
  readonly source: DatasetRef;
}

export interface CodeConflict {
  readonly domain: CodeDomain;
  readonly code: number;
  readonly candidates: readonly { readonly label: string; readonly sourceId: string }[];
}

/**
 * Merged code tables from several sources. Two sources agreeing on a code is
 * fine; disagreeing (different label or value) makes the code unresolved
 * rather than letting one source silently win.
 */
export class CodeTables {
  private readonly entries = new Map<CodeDomain, Map<number, Entry>>();
  private readonly conflicting = new Map<CodeDomain, Map<number, Entry[]>>();

  constructor(
    sources: readonly {
      readonly mappings: Readonly<Partial<Record<CodeDomain, readonly CodeMapping[]>>>;
      readonly source: DatasetRef;
    }[] = [{ mappings: BUILTIN_CODE_MAPPINGS, source: BUILTIN_SOURCE }],
  ) {
    for (const domain of CODE_DOMAINS) {
      this.entries.set(domain, new Map());
      this.conflicting.set(domain, new Map());
    }
    for (const { mappings, source } of sources) {
      for (const domain of CODE_DOMAINS) {
        for (const mapping of mappings[domain] ?? []) this.add(domain, { mapping, source });
      }
    }
  }

  private add(domain: CodeDomain, entry: Entry): void {
    const table = this.entries.get(domain);
    const conflicts = this.conflicting.get(domain);
    if (!table || !conflicts) return;
    const { code } = entry.mapping;
    const existingConflict = conflicts.get(code);
    if (existingConflict) {
      existingConflict.push(entry);
      return;
    }
    const existing = table.get(code);
    if (!existing) {
      table.set(code, entry);
    } else if (!sameMeaning(existing.mapping, entry.mapping)) {
      table.delete(code);
      conflicts.set(code, [existing, entry]);
    }
  }

  resolve(domain: CodeDomain, code: number): CodeResolution {
    if (this.conflicting.get(domain)?.has(code)) {
      return { status: "unresolved", domain, code, reason: "conflicting-mappings" };
    }
    const entry = this.entries.get(domain)?.get(code);
    if (!entry) return { status: "unresolved", domain, code, reason: "no-mapping" };
    return {
      status: "resolved",
      domain,
      code,
      label: entry.mapping.label,
      value: entry.mapping.value ?? null,
      evidence: entry.mapping.evidence,
      source: entry.source,
    };
  }

  /** Number of usable (non-conflicting) mappings per domain. */
  sizes(): Record<CodeDomain, number> {
    const out = {} as Record<CodeDomain, number>;
    for (const domain of CODE_DOMAINS) out[domain] = this.entries.get(domain)?.size ?? 0;
    return out;
  }

  conflicts(): CodeConflict[] {
    const out: CodeConflict[] = [];
    for (const [domain, byCode] of this.conflicting) {
      for (const [code, entries] of byCode) {
        out.push({
          domain,
          code,
          candidates: entries.map((e) => ({ label: e.mapping.label, sourceId: e.source.sourceId })),
        });
      }
    }
    return out;
  }
}

function sameMeaning(a: CodeMapping, b: CodeMapping): boolean {
  return a.label === b.label && (a.value ?? null) === (b.value ?? null);
}
