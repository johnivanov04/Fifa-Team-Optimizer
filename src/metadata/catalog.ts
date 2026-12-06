/**
 * MetadataCatalog: an index over one or more validated datasets.
 *
 * Lookup is by stable identifier only (assetId for players, resourceId for
 * cards). Names are never used for matching.
 *
 * When sources disagree about the same identifier, the record is
 * "ambiguous" and is not used. No source silently wins.
 */
import { canonicalJson } from "../parser/util.js";
import { BUILTIN_CODE_MAPPINGS, BUILTIN_SOURCE, CodeTables, type CodeConflict } from "./codes.js";
import type {
  CardMetadata,
  DatasetRef,
  FormationDefinition,
  MetadataDataset,
  PlayerMetadata,
} from "./model.js";

export interface LoadedDataset {
  readonly dataset: MetadataDataset;
  readonly ref: DatasetRef;
}

export type Lookup<T> =
  | { readonly status: "found"; readonly record: T; readonly source: DatasetRef }
  | { readonly status: "missing" }
  | { readonly status: "ambiguous"; readonly sources: readonly DatasetRef[] };

export interface RecordConflict {
  readonly kind: "player" | "card" | "formation";
  readonly key: string;
  readonly sourceIds: readonly string[];
}

class KeyedIndex<K, T> {
  private readonly found = new Map<K, { record: T; source: DatasetRef }>();
  private readonly ambiguous = new Map<K, DatasetRef[]>();

  add(key: K, record: T, source: DatasetRef): void {
    const sources = this.ambiguous.get(key);
    if (sources) {
      sources.push(source);
      return;
    }
    const existing = this.found.get(key);
    if (!existing) {
      this.found.set(key, { record, source });
    } else if (canonicalJson(existing.record) !== canonicalJson(record)) {
      this.found.delete(key);
      this.ambiguous.set(key, [existing.source, source]);
    }
  }

  get(key: K): Lookup<T> {
    const sources = this.ambiguous.get(key);
    if (sources) return { status: "ambiguous", sources };
    const hit = this.found.get(key);
    return hit ? { status: "found", ...hit } : { status: "missing" };
  }

  get size(): number {
    return this.found.size;
  }

  conflicts(kind: RecordConflict["kind"]): RecordConflict[] {
    return [...this.ambiguous].map(([key, sources]) => ({
      kind,
      key: String(key),
      sourceIds: sources.map((s) => s.sourceId),
    }));
  }
}

export class MetadataCatalog {
  readonly datasets: readonly DatasetRef[];
  readonly codes: CodeTables;
  private readonly players = new KeyedIndex<number, PlayerMetadata>();
  private readonly cards = new KeyedIndex<number, CardMetadata>();
  private readonly formations = new KeyedIndex<string, FormationDefinition>();

  constructor(loaded: readonly LoadedDataset[]) {
    this.datasets = loaded.map((l) => l.ref);
    this.codes = new CodeTables([
      { mappings: BUILTIN_CODE_MAPPINGS, source: BUILTIN_SOURCE },
      ...loaded.map((l) => ({ mappings: l.dataset.codes, source: l.ref })),
    ]);
    for (const { dataset, ref } of loaded) {
      for (const p of dataset.players) this.players.add(p.assetId, p, ref);
      for (const c of dataset.cards) this.cards.add(c.resourceId, c, ref);
      for (const f of dataset.formations) this.formations.add(f.id, f, ref);
    }
  }

  /** An empty catalog: built-in code tables only. */
  static empty(): MetadataCatalog {
    return new MetadataCatalog([]);
  }

  player(assetId: number): Lookup<PlayerMetadata> {
    return this.players.get(assetId);
  }

  card(resourceId: number): Lookup<CardMetadata> {
    return this.cards.get(resourceId);
  }

  formation(id: string): Lookup<FormationDefinition> {
    return this.formations.get(id);
  }

  counts(): { players: number; cards: number; formations: number } {
    return { players: this.players.size, cards: this.cards.size, formations: this.formations.size };
  }

  recordConflicts(): RecordConflict[] {
    return [
      ...this.players.conflicts("player"),
      ...this.cards.conflicts("card"),
      ...this.formations.conflicts("formation"),
    ];
  }

  codeConflicts(): CodeConflict[] {
    return this.codes.conflicts();
  }
}
