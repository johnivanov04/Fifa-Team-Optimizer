/**
 * Local cache of DataFluxor card records (local caching is permitted by the
 * provider; see the license configuration).
 *
 * - Club-scoped: only records for card versions the user owns are kept.
 * - Minimal: records are reduced to the documented fields the adapter reads,
 *   so prices, sales, history and image references never enter the cache.
 * - One record per EA resourceId; a newer retrieval replaces an older one.
 *
 * The metadata dataset is always rebuilt from this cache, so per-card
 * freshness is known.
 */
import { z } from "zod";
import { DfCardSchema, type DfCard } from "./responses.js";

export const RECORD_CACHE_SCHEMA_VERSION = 1;

const CachedRecordSchema = z.strictObject({
  resourceId: z.number().int().positive(),
  retrievedAt: z.iso.datetime(),
  /** Where the record came from, e.g. "evaluation-2026-12-14" or "import run …". */
  origin: z.string().trim().min(1),
  record: DfCardSchema,
});
export type CachedRecord = z.infer<typeof CachedRecordSchema>;

export const RecordCacheSchema = z.strictObject({
  schemaVersion: z.literal(RECORD_CACHE_SCHEMA_VERSION),
  provider: z.literal("datafluxor"),
  records: z.array(CachedRecordSchema),
});
export type RecordCache = z.infer<typeof RecordCacheSchema>;

export function emptyRecordCache(): RecordCache {
  return { schemaVersion: RECORD_CACHE_SCHEMA_VERSION, provider: "datafluxor", records: [] };
}

export interface MergeInput {
  readonly records: readonly unknown[];
  readonly retrievedAt: string;
  readonly origin: string;
  /** Owned EA resourceIds: anything else is not cached. */
  readonly allowed: ReadonlySet<number>;
}

export interface MergeResult {
  readonly cache: RecordCache;
  readonly added: number;
  readonly replaced: number;
  readonly unchanged: number;
  readonly skipped: { readonly notOwned: number; readonly invalid: number; readonly older: number };
}

export function mergeIntoCache(cache: RecordCache, input: MergeInput): MergeResult {
  const byId = new Map(cache.records.map((r) => [r.resourceId, r]));
  let added = 0;
  let replaced = 0;
  let unchanged = 0;
  const skipped = { notOwned: 0, invalid: 0, older: 0 };
  for (const raw of input.records) {
    const parsed = DfCardSchema.safeParse(raw);
    if (!parsed.success || parsed.data.ea_id <= 0) {
      skipped.invalid++;
      continue;
    }
    const record: DfCard = parsed.data;
    if (!input.allowed.has(record.ea_id)) {
      skipped.notOwned++;
      continue;
    }
    const prev = byId.get(record.ea_id);
    if (prev && prev.retrievedAt > input.retrievedAt) {
      skipped.older++;
      continue;
    }
    if (prev && JSON.stringify(prev.record) === JSON.stringify(record)) {
      unchanged++;
      if (prev.retrievedAt === input.retrievedAt) continue;
    } else if (prev) {
      replaced++;
    } else {
      added++;
    }
    byId.set(record.ea_id, {
      resourceId: record.ea_id,
      retrievedAt: input.retrievedAt,
      origin: input.origin,
      record,
    });
  }
  return {
    cache: {
      ...cache,
      records: [...byId.values()].sort((a, b) => a.resourceId - b.resourceId),
    },
    added,
    replaced,
    unchanged,
    skipped,
  };
}

/** resourceId → retrievedAt, for the planner and the dataset builder. */
export function cacheTimes(cache: RecordCache): Map<number, string> {
  return new Map(cache.records.map((r) => [r.resourceId, r.retrievedAt]));
}

/**
 * Card records and their retrieval time from one saved response. Accepts a
 * bare response envelope or the evaluation's wrapper `{ at, status, json }`.
 * /prices responses carry no card records and yield none.
 */
export function cardRecordsFromSavedResponse(doc: unknown): {
  records: unknown[];
  retrievedAt: string | null;
} {
  const wrapper = z
    .object({ at: z.iso.datetime().optional(), status: z.number().optional(), json: z.unknown() })
    .safeParse(doc);
  const isWrapper = wrapper.success && wrapper.data.json !== undefined;
  if (isWrapper && wrapper.data.status !== undefined && wrapper.data.status !== 200) {
    return { records: [], retrievedAt: null };
  }
  const envelope = isWrapper ? wrapper.data.json : doc;
  const e = z
    .object({ timestamp: z.iso.datetime().optional(), data: z.unknown() })
    .safeParse(envelope);
  if (!e.success) return { records: [], retrievedAt: null };
  const retrievedAt = (isWrapper ? wrapper.data.at : undefined) ?? e.data.timestamp ?? null;
  const data = e.data.data;
  const page = z.object({ cards: z.array(z.unknown()) }).safeParse(data);
  if (page.success) return { records: page.data.cards, retrievedAt };
  if (DfCardSchema.safeParse(data).success) return { records: [data], retrievedAt };
  return { records: [], retrievedAt };
}

/**
 * A saved response reduced to the user's club: card records for owned
 * versions only (documented fields only, so no prices or image references),
 * plus page counts. Everything else in the body is dropped.
 */
export function scopeSavedResponse(
  body: unknown,
  allowed: ReadonlySet<number>,
): { body: unknown; keptRecords: number; droppedRecords: number } {
  const own = (raw: unknown): DfCard | null => {
    const r = DfCardSchema.safeParse(raw);
    return r.success && allowed.has(r.data.ea_id) ? r.data : null;
  };
  const env = z
    .object({
      success: z.boolean().optional(),
      credit_cost: z.number().optional(),
      timestamp: z.string().optional(),
      data: z.unknown(),
    })
    .safeParse(body);
  if (!env.success) return { body: null, keptRecords: 0, droppedRecords: 0 };
  const { data, ...meta } = env.data;
  const page = z
    .object({
      cards: z.array(z.unknown()),
      total: z.number().optional(),
      offset: z.number().optional(),
      limit: z.number().optional(),
    })
    .safeParse(data);
  if (page.success) {
    const cards = page.data.cards.flatMap((c) => {
      const o = own(c);
      return o ? [o] : [];
    });
    return {
      body: {
        ...meta,
        data: {
          cards,
          total: page.data.total,
          offset: page.data.offset,
          limit: page.data.limit,
          returned: page.data.cards.length,
        },
      },
      keptRecords: cards.length,
      droppedRecords: page.data.cards.length - cards.length,
    };
  }
  const prices = z
    .object({ items: z.array(z.object({ ea_id: z.number(), card_id: z.number() })) })
    .safeParse(data);
  if (prices.success) {
    const items = prices.data.items
      .filter((i) => allowed.has(i.ea_id))
      .map((i) => ({ ea_id: i.ea_id, card_id: i.card_id }));
    return {
      body: { ...meta, data: { items } },
      keptRecords: items.length,
      droppedRecords: prices.data.items.length - items.length,
    };
  }
  const single = own(data);
  if (single) return { body: { ...meta, data: single }, keptRecords: 1, droppedRecords: 0 };
  return {
    body: { ...meta, data: null },
    keptRecords: 0,
    droppedRecords: DfCardSchema.safeParse(data).success ? 1 : 0,
  };
}
