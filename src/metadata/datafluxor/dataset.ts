/**
 * Builds a validated MetadataDataset (EA-keyed) plus a separate provider
 * sidecar (DataFluxor-keyed) from DataFluxor card records.
 *
 * Requires an ImportAuthorization from the license gate: without
 * established usage rights no dataset can be produced.
 */
import { canonicalJson } from "../../parser/util.js";
import {
  METADATA_SCHEMA_VERSION,
  type CodeMapping,
  type CardMetadata,
  type MetadataDataset,
  type PlayerMetadata,
} from "../model.js";
import { validateMetadataDataset } from "../schema.js";
import { assertAuthorized, type ImportAuthorization } from "./authorization.js";
import {
  normalizeDataFluxorCard,
  type DataFluxorProviderRecord,
  type NormalizedCard,
  type NormalizeIssue,
  type NormalizeOptions,
} from "./normalize.js";

export const DATAFLUXOR_SOURCE_ID = "datafluxor";
/** Source id for datasets built from synthetic fixtures under a test license. */
export const DATAFLUXOR_SYNTHETIC_SOURCE_ID = "datafluxor-synthetic";

export interface DataFluxorSidecar {
  readonly schemaVersion: 1;
  readonly sourceId: string;
  readonly datasetVersion: string;
  readonly retrievedAt: string;
  readonly records: readonly SidecarRecord[];
}

/** Provider record plus when this card's data was retrieved. */
export type SidecarRecord = DataFluxorProviderRecord & { readonly retrievedAt: string };

export interface BuildOptions {
  readonly authorization: ImportAuthorization;
  /** Retrieval time for records without their own entry in retrievedAtByResource. */
  readonly retrievedAt: Date;
  /** Per-card retrieval times (ISO), keyed by EA resourceId, e.g. from the record cache. */
  readonly retrievedAtByResource?: ReadonlyMap<number, string>;
  readonly datasetVersion?: string;
  readonly normalize?: NormalizeOptions;
}

export interface BuildResult {
  readonly dataset: MetadataDataset;
  readonly contentHash: string;
  readonly sidecar: DataFluxorSidecar;
  readonly issues: readonly NormalizeIssue[];
  readonly counts: {
    readonly records: number;
    readonly cards: number;
    readonly players: number;
    readonly skipped: number;
  };
}

export function buildDataFluxorDataset(
  records: readonly unknown[],
  options: BuildOptions,
): BuildResult {
  assertAuthorized(options.authorization);
  const issues: NormalizeIssue[] = [];
  const normalized: NormalizedCard[] = [];
  for (const record of records) {
    const r = normalizeDataFluxorCard(record, options.normalize);
    issues.push(...r.issues);
    if (r.ok) normalized.push(r.value);
  }

  const cards = dedupeCards(normalized, issues);
  const players = mergePlayers(cards, issues);

  const fallback = options.retrievedAt.toISOString();
  const timeOf = (resourceId: number): string =>
    options.retrievedAtByResource?.get(resourceId) ?? fallback;
  const times = cards.map((c) => timeOf(c.card.resourceId)).sort();
  // The dataset is only as fresh as its oldest card; per-card times live in the sidecar.
  const retrievedAt = times[0] ?? fallback;
  const license = options.authorization.license;
  const sourceId =
    license.fixtureOnly === true ? DATAFLUXOR_SYNTHETIC_SOURCE_ID : DATAFLUXOR_SOURCE_ID;
  const datasetVersion = options.datasetVersion ?? times.at(-1) ?? fallback;

  const doc: MetadataDataset = {
    schemaVersion: METADATA_SCHEMA_VERSION,
    provenance: {
      sourceId,
      sourceName: "DataFluxor FUT Data API",
      license: [
        license.licenseSummary,
        `licensor: ${license.licensor}`,
        `document: ${license.documentRef}`,
        license.grantedAt ? `granted ${license.grantedAt}` : `recorded ${license.recordedAt}`,
        ...(license.expiresAt ? [`expires ${license.expiresAt}`] : []),
      ].join("; "),
      datasetVersion,
      retrievedAt,
      notes:
        `Provider data provenance: ${license.dataProvenance}. ` +
        "Provider-specific identifiers are kept in a separate sidecar file. " +
        "Prices, sales, history and artwork were not imported.",
    },
    players: players.sort((a, b) => a.assetId - b.assetId),
    cards: cards
      .map((c) => ({ ...c.card, retrievedAt: timeOf(c.card.resourceId) }))
      .sort((a, b) => a.resourceId - b.resourceId),
    codes: affiliationCodes(cards, timeOf, issues),
    formations: [],
  };
  const validated = validateMetadataDataset(doc);
  if (!validated.ok) {
    throw new Error(
      `Internal error: normalized DataFluxor dataset failed validation: ${JSON.stringify(validated.issues)}`,
    );
  }
  return {
    dataset: validated.dataset,
    contentHash: validated.contentHash,
    sidecar: {
      schemaVersion: 1,
      sourceId,
      datasetVersion,
      retrievedAt,
      records: cards
        .map((c) => ({ ...c.provider, retrievedAt: timeOf(c.card.resourceId) }))
        .sort((a, b) => a.resourceId - b.resourceId),
    },
    issues,
    counts: {
      records: records.length,
      cards: doc.cards.length,
      players: doc.players.length,
      skipped: records.length - normalized.length,
    },
  };
}

const AFFILIATION_EVIDENCE = {
  source: "DataFluxor FUT Data API card records",
  method:
    "Name published by the provider next to this EA id in card records. Card-record club, league and nation ids equalled the EA club export's on 14/14 cross-checked cards (evaluation 2026-12-14); the /prices endpoint's club id differed on 1 of 5 and is never used.",
  note: "Provider label; not checked in-game.",
};

/**
 * Club, league and nation names for EA ids, from the provider's labels.
 * An id the records name differently is left out.
 */
function affiliationCodes(
  cards: readonly NormalizedCard[],
  timeOf: (resourceId: number) => string,
  issues: NormalizeIssue[],
): MetadataDataset["codes"] {
  const domains = { club: "club", league: "league", nation: "nation" } as const;
  const out: Partial<Record<"club" | "league" | "nation", CodeMapping[]>> = {};
  for (const domain of Object.keys(domains) as ("club" | "league" | "nation")[]) {
    const seen = new Map<number, { names: Set<string>; date: string }>();
    for (const c of cards) {
      const l = c.affiliationLabels[domain];
      if (!l) continue;
      const date = timeOf(c.card.resourceId).slice(0, 10);
      const entry = seen.get(l.id) ?? { names: new Set<string>(), date };
      entry.names.add(l.name);
      if (date < entry.date) entry.date = date;
      seen.set(l.id, entry);
    }
    const mappings: CodeMapping[] = [];
    for (const [id, { names, date }] of [...seen].sort(([a], [b]) => a - b)) {
      const [name] = [...names];
      if (names.size !== 1 || name === undefined) {
        issues.push({
          severity: "warning",
          providerCardId: null,
          resourceId: null,
          field: domain,
          message: `${domain} ${id} has ${names.size} different names in the records; left unnamed.`,
        });
        continue;
      }
      mappings.push({
        code: id,
        label: name,
        evidence: { ...AFFILIATION_EVIDENCE, verifiedAt: date },
      });
    }
    if (mappings.length > 0) out[domain] = mappings;
  }
  return out;
}

/**
 * One record per EA resourceId. Current records win over replaced club-move
 * copies; two current records that disagree are both dropped.
 */
function dedupeCards(items: readonly NormalizedCard[], issues: NormalizeIssue[]): NormalizedCard[] {
  const byId = new Map<number, NormalizedCard[]>();
  for (const it of items) {
    const list = byId.get(it.card.resourceId) ?? [];
    list.push(it);
    byId.set(it.card.resourceId, list);
  }
  const out: NormalizedCard[] = [];
  for (const [resourceId, list] of byId) {
    const current = list.filter((x) => !x.provider.replaced);
    const pool = current.length > 0 ? current : list;
    const first = pool[0];
    if (!first) continue;
    const distinct = new Set(pool.map((x) => canonicalJson(x.card)));
    if (distinct.size > 1) {
      issues.push({
        severity: "error",
        providerCardId: null,
        resourceId,
        field: "ea_id",
        message: `${pool.length} provider records disagree about this card version; all dropped.`,
      });
      continue;
    }
    out.push(first);
  }
  return out;
}

/**
 * One player record per assetId. The base version (resourceId === assetId)
 * supplies the name when present. Names that differ by more than letter case
 * drop the player record; other disagreeing fields are left out.
 */
function mergePlayers(
  cards: readonly NormalizedCard[],
  issues: NormalizeIssue[],
): PlayerMetadata[] {
  const byAsset = new Map<number, { card: CardMetadata; player: PlayerMetadata }[]>();
  for (const c of cards) {
    if (!c.player) continue;
    const list = byAsset.get(c.player.assetId) ?? [];
    list.push({ card: c.card, player: c.player });
    byAsset.set(c.player.assetId, list);
  }
  const out: PlayerMetadata[] = [];
  for (const [assetId, list] of byAsset) {
    const ordered = [...list].sort(
      (a, b) =>
        Number(b.card.resourceId === assetId) - Number(a.card.resourceId === assetId) ||
        a.card.resourceId - b.card.resourceId,
    );
    const primary = ordered[0]?.player;
    if (!primary) continue;
    const warn = (field: string, message: string) =>
      issues.push({
        severity: "warning",
        providerCardId: null,
        resourceId: null,
        field,
        message: `Player ${assetId}: ${message}`,
      });

    const names = new Set(list.map((x) => x.player.name.display.toLocaleLowerCase("en")));
    if (names.size > 1) {
      warn("name", "versions carry different names; player identity left out.");
      continue;
    }
    const merged: Record<string, unknown> = { assetId, name: primary.name };
    for (const field of ["heightCm", "preferredFoot", "nationId"] as const) {
      const values = new Set(list.map((x) => x.player[field]).filter((v) => v !== undefined));
      if (values.size === 1) merged[field] = [...values][0];
      else if (values.size > 1) warn(field, `versions disagree about ${field}; left out.`);
    }
    out.push(merged as unknown as PlayerMetadata);
  }
  return out;
}
