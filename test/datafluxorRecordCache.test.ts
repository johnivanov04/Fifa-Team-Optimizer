import { describe, expect, it } from "vitest";
import {
  cacheTimes,
  cardRecordsFromSavedResponse,
  emptyRecordCache,
  mergeIntoCache,
} from "../src/metadata/datafluxor/recordCache.js";
import { dfCard, dfDetailEnvelope, dfPage, dfPrices } from "./fixtures/datafluxor.js";

const OWNED = new Set([800_001, 800_002]);

describe("DataFluxor record cache", () => {
  it("keeps only owned card versions, with documented fields only", () => {
    const r = mergeIntoCache(emptyRecordCache(), {
      records: [dfCard(1), dfCard(2), dfCard(3), { not: "a card" }],
      retrievedAt: "2026-12-15T10:00:00.000Z",
      origin: "test",
      allowed: OWNED,
    });
    expect(r.added).toBe(2);
    expect(r.skipped).toEqual({ notOwned: 1, invalid: 1, older: 0 });
    expect(r.cache.records.map((x) => x.resourceId)).toEqual([800_001, 800_002]);
    const text = JSON.stringify(r.cache);
    for (const field of ["price", "prices", "quotes", "image_url", "has_image", "assets"]) {
      expect(text).not.toContain(`"${field}"`);
    }
  });

  it("replaces a record with a newer retrieval but never with an older one", () => {
    const first = mergeIntoCache(emptyRecordCache(), {
      records: [dfCard(1)],
      retrievedAt: "2026-12-15T10:00:00.000Z",
      origin: "a",
      allowed: OWNED,
    }).cache;
    const older = mergeIntoCache(first, {
      records: [dfCard(1, { rating: 85 })],
      retrievedAt: "2026-12-01T10:00:00.000Z",
      origin: "b",
      allowed: OWNED,
    });
    expect(older.skipped.older).toBe(1);
    expect(older.cache.records[0]?.record.rating).toBe(84);
    const newer = mergeIntoCache(first, {
      records: [dfCard(1, { rating: 85 })],
      retrievedAt: "2026-12-16T10:00:00.000Z",
      origin: "c",
      allowed: OWNED,
    });
    expect(newer.replaced).toBe(1);
    expect(newer.cache.records[0]?.record.rating).toBe(85);
    expect(cacheTimes(newer.cache).get(800_001)).toBe("2026-12-16T10:00:00.000Z");
  });

  it("reads card records and retrieval time from saved list, detail and wrapped responses", () => {
    expect(cardRecordsFromSavedResponse(dfPage([dfCard(1), dfCard(2)]))).toEqual({
      records: [expect.any(Object), expect.any(Object)],
      retrievedAt: "2026-12-15T00:00:00Z",
    });
    const wrapped = cardRecordsFromSavedResponse({
      at: "2026-12-14T09:00:00.000Z",
      status: 200,
      json: dfDetailEnvelope(dfCard(1)),
    });
    expect(wrapped.records).toHaveLength(1);
    expect(wrapped.retrievedAt).toBe("2026-12-14T09:00:00.000Z");
    // Prices carry no card records; failed responses yield nothing.
    expect(cardRecordsFromSavedResponse(dfPrices([{ ea_id: 1, card_id: 2 }])).records).toEqual([]);
    expect(
      cardRecordsFromSavedResponse({ at: "2026-12-14T09:00:00.000Z", status: 401, json: {} })
        .records,
    ).toEqual([]);
  });
});
