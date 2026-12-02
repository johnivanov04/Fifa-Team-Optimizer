import { describe, expect, it } from "vitest";
import { assessCompleteness, parseClub, parseClubSources } from "../src/parser/parseClub.js";
import {
  clubDoc,
  rawGoalkeeper,
  rawMatchLoan,
  rawOutfielder,
  rawSpecialCard,
} from "./fixtures/builders.js";

function expectCountsBalance(result: ReturnType<typeof parseClub>): void {
  const c = result.counts;
  expect(c.imported + c.rejected + c.skippedNonPlayer + c.duplicatesDropped).toBe(c.rawRecords);
}

describe("parseClub: document envelope", () => {
  it.each([
    ["null", null],
    ["an array", []],
    ["a string", "itemData"],
    ["an object without itemData", { items: [] }],
    ["itemData that is not an array", { itemData: { 0: {} } }],
  ])("reports %s as an invalid document", (_label, data) => {
    const result = parseClub(data);
    expect(result.players).toEqual([]);
    expect(result.counts.invalidSources).toBe(1);
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({
      severity: "error",
      code: "INVALID_DOCUMENT",
      source: "input",
    });
  });

  it("accepts an empty club", () => {
    const result = parseClub({ itemData: [] });
    expect(result.players).toEqual([]);
    expect(result.diagnostics).toEqual([]);
    expect(result.counts.rawRecords).toBe(0);
  });

  it("ignores unknown top-level keys", () => {
    const result = parseClub({ ...clubDoc(rawOutfielder()), pageInfo: { start: 0 } });
    expect(result.players).toHaveLength(1);
    expect(result.diagnostics).toEqual([]);
  });
});

describe("parseClub: mixed records", () => {
  it("imports valid records and accounts for every invalid one", () => {
    const result = parseClub(
      clubDoc(
        rawOutfielder(),
        null,
        rawGoalkeeper(),
        rawOutfielder({ attributeArray: [] }),
        { id: 1_000_200_000, itemType: "staff" },
        rawSpecialCard(),
      ),
    );

    expect(result.players.map((p) => p.positions.preferred)).toEqual(["CM", "GK", "RW"]);
    expect(result.rejected.map((r) => r.index)).toEqual([1, 3]);
    expect(result.rejected[0]?.itemId).toBeNull();
    expect(result.rejected[1]?.itemId).toEqual(expect.any(Number));
    expect(result.skipped).toEqual([
      { source: "input", index: 4, itemId: 1_000_200_000, itemType: "staff" },
    ]);
    expect(result.counts).toMatchObject({
      rawRecords: 6,
      imported: 3,
      rejected: 2,
      skippedNonPlayer: 1,
    });
    expectCountsBalance(result);
  });
});

describe("parseClub: duplicate item IDs", () => {
  it("drops an identical repeat with an info diagnostic", () => {
    const card = rawOutfielder();
    const reordered = Object.fromEntries(Object.entries(card).reverse());
    const result = parseClub(clubDoc(card, reordered));

    expect(result.players).toHaveLength(1);
    expect(result.counts.duplicatesDropped).toBe(1);
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        severity: "info",
        code: "DUPLICATE_ITEM_IDENTICAL",
        index: 1,
        itemId: card["id"],
      }),
    ]);
    expectCountsBalance(result);
  });

  it("keeps the first of two conflicting records and names the differing fields", () => {
    const first = rawOutfielder({ rating: 84 });
    const second = { ...first, rating: 85, untradeable: true };
    const result = parseClub(clubDoc(first, second));

    expect(result.players).toHaveLength(1);
    expect(result.players[0]?.rating).toBe(84);
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({
      severity: "warning",
      code: "DUPLICATE_ITEM_CONFLICT",
      itemId: first["id"],
    });
    expect(result.diagnostics[0]?.message).toContain("rating, untradeable");
    expectCountsBalance(result);
  });

  it("de-duplicates across sources (overlapping pages)", () => {
    const a = rawOutfielder();
    const b = rawGoalkeeper();
    const c = rawSpecialCard();
    const result = parseClubSources([
      { label: "page1.json", data: clubDoc(a, b) },
      { label: "page2.json", data: clubDoc(b, c) },
    ]);

    expect(result.players).toHaveLength(3);
    expect(result.counts).toMatchObject({ sources: 2, rawRecords: 4, duplicatesDropped: 1 });
    expect(result.diagnostics[0]?.message).toContain("first at page1.json#1");
    expect(result.diagnostics[0]?.source).toBe("page2.json");
  });

  it("continues past an invalid source", () => {
    const result = parseClubSources([
      { label: "bad.json", data: { nope: true } },
      { label: "good.json", data: clubDoc(rawOutfielder()) },
    ]);
    expect(result.players).toHaveLength(1);
    expect(result.counts.invalidSources).toBe(1);
    expect(result.diagnostics.map((d) => d.code)).toEqual(["INVALID_DOCUMENT"]);
  });
});

describe("parseClub: multiple versions of the same player", () => {
  it("keeps base and special versions as separate cards sharing an assetId", () => {
    const base = rawOutfielder({ assetId: 900_050, resourceId: 900_050, rating: 84 });
    const special = rawSpecialCard({ assetId: 900_050, resourceId: 900_050 + 50_331_648 });
    const result = parseClub(clubDoc(base, special));

    expect(result.players).toHaveLength(2);
    expect(result.players.map((p) => p.assetId)).toEqual([900_050, 900_050]);
    expect(result.players.map((p) => p.versionKind)).toEqual(["base", "alternate"]);
    expect(result.diagnostics).toEqual([]);
  });

  it("keeps an owned copy and a loan copy of the same card version", () => {
    const owned = rawOutfielder({ assetId: 900_060, resourceId: 900_060 });
    const loan = rawMatchLoan(7, { assetId: 900_060, resourceId: 900_060 });
    const result = parseClub(clubDoc(owned, loan));

    expect(result.players).toHaveLength(2);
    expect(result.players.map((p) => p.loan === null)).toEqual([true, false]);
    expect(result.counts.duplicatesDropped).toBe(0);
  });
});

describe("parseClub: unknown fields", () => {
  it("aggregates unknown fields into one info diagnostic per field name", () => {
    const result = parseClub(
      clubDoc(rawOutfielder({ zNew: 1 }), rawOutfielder({ zNew: 2, aNew: "x" }), rawOutfielder()),
    );
    expect(result.diagnostics).toEqual([
      expect.objectContaining({ severity: "info", code: "UNKNOWN_FIELD", path: ["aNew"] }),
      expect.objectContaining({ severity: "info", code: "UNKNOWN_FIELD", path: ["zNew"] }),
    ]);
    expect(result.diagnostics[1]?.message).toContain("on 2 record(s)");
  });
});

describe("parseClub: completeness", () => {
  const twoCards = clubDoc(rawOutfielder(), rawGoalkeeper());

  it("is unknown without an expected total", () => {
    const result = parseClub(twoCards);
    expect(result.completeness).toEqual({
      status: "unknown",
      expectedTotal: null,
      observed: 2,
      missing: null,
    });
    expect(result.diagnostics).toEqual([]);
  });

  it("flags a partial import", () => {
    const result = parseClub(twoCards, { expectedTotal: 10 });
    expect(result.completeness).toEqual({
      status: "partial",
      expectedTotal: 10,
      observed: 2,
      missing: 8,
    });
    expect(result.diagnostics).toEqual([
      expect.objectContaining({ severity: "warning", code: "IMPORT_INCOMPLETE" }),
    ]);
  });

  it("recognises a complete import", () => {
    const result = parseClub(twoCards, { expectedTotal: 2 });
    expect(result.completeness.status).toBe("complete");
    expect(result.completeness.missing).toBe(0);
    expect(result.diagnostics).toEqual([]);
  });

  it("warns when more cards are seen than expected", () => {
    const result = parseClub(twoCards, { expectedTotal: 1 });
    expect(result.completeness.status).toBe("exceeds-expected");
    expect(result.diagnostics[0]?.code).toBe("IMPORT_EXCEEDS_EXPECTED");
  });

  it("counts rejected player records as observed but not duplicates or non-players", () => {
    const card = rawOutfielder();
    const result = parseClub(
      clubDoc(card, card, rawOutfielder({ rating: "bad" }), {
        id: 1_000_300_000,
        itemType: "staff",
      }),
      { expectedTotal: 2 },
    );
    expect(result.completeness).toMatchObject({ status: "complete", observed: 2 });
  });

  it("rejects an invalid expected total", () => {
    expect(() => assessCompleteness(1, -1)).toThrow(RangeError);
    expect(() => assessCompleteness(1, 1.5)).toThrow(RangeError);
  });
});
