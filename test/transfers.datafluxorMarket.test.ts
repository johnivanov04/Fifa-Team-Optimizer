/**
 * DataFluxor market adapter (Phase 7B-A) on synthetic responses shaped after
 * the documented schema. Every id, name and price is invented.
 */
import { describe, expect, it } from "vitest";
import { isDocumentedPath } from "../src/cli/datafluxorHttp.js";
import {
  buildRealMarket,
  PILOT_DEFAULTS,
  planMarketQueries,
  pricePaths,
  type PageObservation,
  type PriceObservation,
} from "../src/transfers/datafluxorMarket.js";
import {
  candidateOptimizerCards,
  candidateScoringCard,
  selectMarket,
  type MarketCandidate,
} from "../src/transfers/market.js";
import { generateDemoMarket } from "../src/transfers/demoMarket.js";
import { dfCard, dfDetails, dfGoalkeeper, dfPage } from "./fixtures/datafluxor.js";

const NOW = "2026-12-24T12:00:00.000Z";
const minutesAgo = (m: number) => new Date(Date.parse(NOW) - m * 60_000).toISOString();

/** Detailed stats that reproduce face stats exactly (every contributor = the face value). */
function consistentDetails(face: {
  pac: number;
  sho: number;
  pas: number;
  dri: number;
  def: number;
  phy: number;
}) {
  const v = (n: number) => n;
  return {
    acceleration: v(face.pac),
    sprint_speed: v(face.pac),
    positioning: v(face.sho),
    finishing: v(face.sho),
    shot_power: v(face.sho),
    long_shots: v(face.sho),
    volleys: v(face.sho),
    penalties: v(face.sho),
    vision: v(face.pas),
    crossing: v(face.pas),
    fk_accuracy: v(face.pas),
    short_passing: v(face.pas),
    long_passing: v(face.pas),
    curve: v(face.pas),
    agility: v(face.dri),
    balance: v(face.dri),
    reactions: v(face.dri),
    ball_control: v(face.dri),
    dribbling: v(face.dri),
    composure: v(face.dri),
    interceptions: v(face.def),
    heading_accuracy: v(face.def),
    defensive_awareness: v(face.def),
    standing_tackle: v(face.def),
    sliding_tackle: v(face.def),
    jumping: v(face.phy),
    stamina: v(face.phy),
    strength: v(face.phy),
    aggression: v(face.phy),
  };
}

const FACE = { pac: 80, sho: 75, pas: 82, dri: 84, def: 60, phy: 70 };

/** A market list record: documented price fields, consistent detail, unique ids. */
/** A per-card read in the documented `prices.*` shape (ResultV1FutPrice). */
function perCardRead(lowest: number, at: string, extra: Record<string, unknown> = {}) {
  return {
    market: "console",
    lowest,
    listings: lowest > 0 ? [lowest, lowest + 500] : [],
    range_min: lowest > 0 ? 10_000 : 0,
    range_max: lowest > 0 ? 300_000 : 0,
    observed_at: at,
    ...extra,
  };
}

function listCard(n: number, overrides: Record<string, unknown> = {}) {
  return dfCard(n, {
    ea_id: 70_000_000 + n,
    player_id: 60_000 + n,
    card_id: 9_000_000 + n,
    rating: 88,
    stats: FACE,
    details: dfDetails({ detailed_stats: consistentDetails(FACE) }),
    price: { lowest: 40_000 + n, at: minutesAgo(120), exact: true, stale: false },
    price_pc: { lowest: 50_000 + n, at: minutesAgo(200), exact: true, stale: false },
    quotes: null,
    // The provider's latest per-card reads (listings and EA price range).
    prices: {
      console: perCardRead(40_000 + n, minutesAgo(120)),
      pc: perCardRead(50_000 + n, minutesAgo(200)),
    },
    ...overrides,
  });
}

function page(
  queryId: string,
  cards: unknown[],
  confirmsPosition: string | null = null,
): PageObservation {
  return { queryId, confirmsPosition, retrievedAt: minutesAgo(5), body: dfPage(cards as never) };
}

function prices(
  platform: "console" | "pc",
  items: Record<string, unknown>[],
  requestedIds: number[],
  unresolved: unknown[] = [],
): PriceObservation {
  return {
    platform,
    retrievedAt: minutesAgo(2),
    requestedIds,
    body: { success: true, credit_cost: 1, data: { items, unresolved } },
  };
}

function priceItem(
  n: number,
  platform: "console" | "pc",
  price: number,
  extra: Record<string, unknown> = {},
) {
  return {
    ea_id: 70_000_000 + n,
    card_id: 9_000_000 + n,
    market: platform,
    platform: platform === "console" ? "ps" : "pc",
    price,
    observed_at: minutesAgo(3),
    age_seconds: 180,
    stale: false,
    pending: false,
    ...extra,
  };
}

function build(pages: PageObservation[], priceObs: PriceObservation[] = []) {
  return buildRealMarket({
    pages,
    prices: priceObs,
    importId: "test-import",
    importedAt: NOW,
    requestsMade: pages.length + priceObs.length,
    platforms: ["console", "pc"],
  });
}

const byId = (cs: readonly MarketCandidate[], id: string) => cs.find((c) => c.candidateId === id);

describe("DataFluxor market plan", () => {
  it("plans only documented catalogue and price paths, never the refresh endpoint", () => {
    const qs = planMarketQueries({ ...PILOT_DEFAULTS, leagues: [11, 22] });
    expect(qs).toHaveLength(PILOT_DEFAULTS.positions.length + 2 + 1);
    for (const q of qs) {
      expect(isDocumentedPath(q.path)).toBe(true);
      expect(q.path).not.toMatch(/refresh|updated_since/);
      expect(q.path).toContain("details=1");
      expect(q.path).toContain("priced=1");
    }
    expect(
      qs.filter((q) => q.confirmsPosition !== null).every((q) => q.path.includes("alt=1")),
    ).toBe(true);
  });

  it("batches price requests at 500 EA ids and keeps platforms apart", () => {
    const ids = Array.from({ length: 1001 }, (_, i) => 10_000 + i);
    const ps = pricePaths(ids, "console");
    const pc = pricePaths(ids, "pc");
    expect(ps).toHaveLength(3);
    expect(ps.every((p) => p.includes("platform=ps"))).toBe(true);
    expect(pc.every((p) => p.includes("platform=pc"))).toBe(true);
    for (const p of [...ps, ...pc]) {
      expect(isDocumentedPath(p)).toBe(true);
      const n = new URL(p, "http://x").searchParams.get("ea_ids")?.split(",").length ?? 0;
      expect(n).toBeLessThanOrEqual(500);
    }
    expect(pricePaths([5, 5, 0, -1], "console")[0]).toContain("ea_ids=5&");
  });
});

describe("DataFluxor market adapter", () => {
  it("normalizes identity, names, positions, attributes, PlayStyle names and prices", () => {
    const { dataset, report } = build(
      [page("pos-LW", [listCard(1, { position: "LM" })], "LW")],
      [prices("console", [priceItem(1, "console", 41_500)], [70_000_001])],
    );
    const c = byId(dataset.candidates, "df-70000001-console");
    expect(c).toBeDefined();
    expect(c?.resourceId).toBe(70_000_001);
    expect(c?.assetId).toBe(60_001);
    expect(c?.provenance.providerCardId).toBe(9_000_001);
    expect(c?.name).toBe("Synthetic Player 1");
    expect(c?.shortName).toBe("S. Player1");
    expect(c?.versionName).toBe("Gold");
    expect(c?.positions).toEqual({ preferred: "LM", eligible: ["LM", "LW"] });
    expect(c?.positionsEvidence).toBe("primary-and-filter");
    expect(c?.face).toMatchObject({ kind: "outfield", pace: 80, physical: 70 });
    expect(c?.detailed?.acceleration).toBe(80);
    expect(c?.playStyles).toEqual({
      base: [],
      plus: [],
      names: { base: ["Synthetic Style A", "Synthetic Style B"], plus: ["Synthetic Style C"] },
    });
    expect(c?.classification).toEqual({ value: "standard", basis: "provider" });
    expect(c?.chemistryStyleId).toBeNull();
    expect(c?.price).toMatchObject({
      coins: 41_500,
      platform: "console",
      source: "prices-endpoint",
      ageSecondsAtRetrieval: 180,
      kind: "quoted",
    });
    // PC has no endpoint read: the list summary price is used and labelled so.
    expect(byId(dataset.candidates, "df-70000001-pc")?.price).toMatchObject({
      coins: 50_001,
      platform: "pc",
      source: "list-summary",
    });
    expect(report.comparison.console).toMatchObject({ pairs: 1, identical: 0, endpointNewer: 1 });
    expect(report.prices.console.bySource["prices-endpoint"]).toBe(1);
    expect(report.prices.pc.bySource["list-summary"]).toBe(1);
    expect(dataset.synthetic).toBe(false);
  });

  it("never reads an unknown price as zero: nothing listed, pending and no-market are unknown", () => {
    const pages = [
      page("p", [
        listCard(1, { price: null, price_pc: null }),
        listCard(2, { price: { lowest: 0, at: minutesAgo(1) }, price_pc: null }),
        listCard(3, { price: null, price_pc: null }),
        listCard(4, {
          price: null,
          price_pc: { lowest: 15_000_000, at: minutesAgo(1) },
          price_pc_no_market: true,
        }),
      ]),
    ];
    const { dataset, report } = build(pages, [
      prices(
        "console",
        [priceItem(1, "console", 0), priceItem(3, "console", 900, { pending: true })],
        [70_000_001, 70_000_003],
      ),
      prices("pc", [priceItem(3, "pc", 0, { no_market: true })], [70_000_003]),
    ]);
    expect(dataset.candidates).toEqual([]);
    expect(report.prices.console.unknown).toBe(4);
    expect(report.prices.pc.unknown).toBe(4);
  });

  it("uses the dedicated price only for the same provider card, and never across platforms", () => {
    const { dataset, report } = build(
      [page("p", [listCard(1), listCard(2)])],
      [
        prices(
          "console",
          [
            priceItem(1, "console", 30_000, { card_id: 123 }), // another provider card
            priceItem(2, "pc", 99_000), // a PC read in a console response
          ],
          [70_000_001, 70_000_002],
          [{ ea_id: 70_000_009, status: "unknown" }],
        ),
      ],
    );
    expect(report.identity.priceCardIdMismatches).toBe(1);
    expect(report.identity.priceIdsUnresolved).toBe(1);
    expect(byId(dataset.candidates, "df-70000001-console")?.price.source).toBe("list-summary");
    expect(byId(dataset.candidates, "df-70000002-console")?.price.coins).toBe(40_002);
  });

  it("falls back to a list quote before the summary price", () => {
    const { dataset } = build([
      page("p", [
        listCard(1, {
          quotes: {
            ps: {
              market: "console",
              platform: "ps",
              price: 39_000,
              observed_at: minutesAgo(10),
              age_seconds: 600,
              stale: false,
              no_market: false,
            },
          },
        }),
      ]),
    ]);
    expect(byId(dataset.candidates, "df-70000001-console")?.price).toMatchObject({
      coins: 39_000,
      source: "list-quote",
      ageSecondsAtRetrieval: 600,
    });
  });

  it("records whether each quote is a per-card read or the players-list price", () => {
    const { dataset, report } = build(
      [page("p", [listCard(1), listCard(2), listCard(3, { price_pc: null })])],
      [
        prices(
          "console",
          [
            priceItem(1, "console", 41_000, { exact: true, price_source: "card" }),
            priceItem(2, "console", 42_500, { exact: false, price_source: "list" }),
          ],
          [70_000_001, 70_000_002, 70_000_003],
        ),
      ],
    );
    expect(byId(dataset.candidates, "df-70000001-console")?.price.exact).toBe(true);
    expect(byId(dataset.candidates, "df-70000002-console")?.price).toMatchObject({
      coins: 42_500,
      source: "prices-endpoint",
      exact: false,
      // The card's own per-card read is recorded beside the players-list price.
      perCardRead: { lowest: 40_002, listings: 2, rangeMin: 10_000, rangeMax: 300_000 },
    });
    // Card 3 has no endpoint read: the list summary's own flag is kept.
    expect(byId(dataset.candidates, "df-70000003-console")?.price).toMatchObject({
      source: "list-summary",
      exact: true,
    });
    expect(report.prices.console.inexact).toBe(1);
  });

  it("rejects players-list prices that the card's own per-card read does not support, without correcting them", () => {
    const { dataset, report } = build(
      [
        page("p", [
          // The last per-card read found nothing listed and no EA price range.
          listCard(1, { prices: { console: perCardRead(0, minutesAgo(3000)) } }),
          // A players-list price below the card's EA price range.
          listCard(2),
          // A supported players-list price.
          listCard(3),
          // A per-card read whose lowest listing sits at the EA maximum.
          listCard(4),
        ]),
      ],
      [
        prices(
          "console",
          [
            priceItem(1, "console", 750, { exact: false }),
            priceItem(2, "console", 750, { exact: false }),
            priceItem(3, "console", 45_000, { exact: false }),
            priceItem(4, "console", 300_000, {
              exact: true,
              listings: [300_000],
              price_range_min: 10_000,
              price_range_max: 300_000,
            }),
          ],
          [70_000_001, 70_000_002, 70_000_003, 70_000_004],
        ),
      ],
    );
    const reasons = (id: string) =>
      report.rejected.find((r) => r.ref.includes(id) && r.ref.endsWith("console"))?.reasons ?? [];
    expect(byId(dataset.candidates, "df-70000001-console")).toBeUndefined();
    expect(reasons("70000001").join(" ")).toMatch(/does not support \(nothing listed/);
    expect(byId(dataset.candidates, "df-70000002-console")).toBeUndefined();
    expect(reasons("70000002").join(" ")).toMatch(/outside the card's EA price range/);
    expect(byId(dataset.candidates, "df-70000003-console")?.price.coins).toBe(45_000);
    expect(byId(dataset.candidates, "df-70000004-console")).toBeUndefined();
    expect(reasons("70000004").join(" ")).toMatch(/EA maximum price/);
    expect(report.prices.console.unsupported).toEqual({
      "list-without-listing": 1,
      "list-outside-range": 1,
      "at-ea-maximum": 1,
    });
    // PC prices are judged by the PC per-card read, never the console one.
    expect(byId(dataset.candidates, "df-70000001-pc")?.price.coins).toBe(50_001);
  });

  it("rejects records it cannot identify, replaced copies, cards not in game and conflicting duplicates", () => {
    const { dataset, report } = build([
      page(
        "a",
        [
          listCard(1, { ea_id: 0 }),
          listCard(2, { replaced: true }),
          listCard(3, { in_game: false }),
          listCard(4),
          listCard(5),
          listCard(6, { position: "XX" }),
        ],
        "CM",
      ),
      page("b", [listCard(4, { rating: 91 }), listCard(5)], "CDM"),
    ]);
    const refs = report.rejected.map((r) => `${r.ref}: ${r.reasons.join("; ")}`).join("\n");
    expect(refs).toMatch(/EA 0\).*No exact EA item id/);
    expect(refs).toMatch(/replaced club-move copy/);
    expect(refs).toMatch(/not in game/);
    expect(refs).toMatch(/EA 70000004\).*different provider card, player or rating/);
    expect(refs).toMatch(/unknown position "XX"/);
    expect(report.identity.conflicts).toBe(1);
    // A consistent duplicate merges the positions each filter confirmed.
    expect(byId(dataset.candidates, "df-70000005-console")?.positions.eligible).toEqual([
      "CM",
      "CDM",
    ]);
    expect(dataset.candidates.map((c) => c.resourceId)).not.toContain(70_000_004);
  });

  it("drops detailed attributes that do not reproduce the face attributes, keeping the card", () => {
    const { dataset, report } = build([
      page("p", [listCard(1, { details: dfDetails() /* values unrelated to FACE */ })]),
    ]);
    expect(report.detailed.inconsistentDropped).toBe(1);
    expect(byId(dataset.candidates, "df-70000001-console")?.detailed).toBeNull();
    expect(report.warnings.join(" ")).toMatch(/do not reproduce the face attributes/);
  });

  it("keeps goalkeepers at GK only, and outfield cards never at GK", () => {
    const gk = dfGoalkeeper(7, {
      ea_id: 70_000_007,
      player_id: 60_007,
      card_id: 9_000_007,
      price: { lowest: 20_000, at: minutesAgo(30) },
      price_pc: null,
      quotes: null,
    });
    const { dataset } = build([page("gk", [gk], "GK"), page("cb", [gk, listCard(8)], "CB")]);
    const keeper = byId(dataset.candidates, "df-70000007-console");
    expect(keeper?.positions.eligible).toEqual(["GK"]);
    expect(keeper?.face.kind).toBe("goalkeeper");
    expect(keeper?.detailed).toMatchObject({ gkDiving: 85, gkReflexes: 87 });
    expect(byId(dataset.candidates, "df-70000008-console")?.positions.eligible).toEqual([
      "CM",
      "CB",
    ]);
  });

  it("reports a page that does not match the documented schema instead of reading it", () => {
    const { dataset, report } = build([
      { queryId: "bad", confirmsPosition: null, retrievedAt: NOW, body: { data: { cards: "x" } } },
    ]);
    expect(report.queries[0]?.problem).toMatch(/documented page schema/);
    expect(dataset.candidates).toEqual([]);
  });

  it("buckets price ages from the observation time", () => {
    const { report } = build([
      page("p", [
        listCard(1, { price: { lowest: 1000, at: minutesAgo(5) } }),
        listCard(2, { price: { lowest: 1000, at: minutesAgo(30) } }),
        listCard(3, { price: { lowest: 1000, at: minutesAgo(48 * 60) } }),
      ]),
    ]);
    expect(report.prices.console.ageBuckets).toMatchObject({
      "< 15 min": 1,
      "15-60 min": 1,
      "> 24 h": 1,
    });
  });
});

describe("real and demonstration markets", () => {
  const owned = { resourceIds: new Set<number>() };
  const policy = {
    platform: "console" as const,
    maxPriceAgeHours: 24,
    stale: "flag" as const,
    nowEpochMs: Date.parse(NOW),
  };

  it("never mixes synthetic and real candidates in one market", () => {
    const real = build([page("p", [listCard(1)])]).dataset;
    const demo = generateDemoMarket({
      seed: 1,
      size: 3,
      nowEpochMs: Date.parse(NOW),
      platform: "console",
      affiliations: [],
    });
    const mixedReal = selectMarket(
      { ...real, candidates: [...real.candidates, ...demo.candidates] },
      policy,
      owned,
    );
    const mixedDemo = selectMarket(
      { ...demo, candidates: [...demo.candidates, ...real.candidates] },
      policy,
      owned,
    );
    if (!mixedReal.ok || !mixedDemo.ok) throw new Error("dataset rejected");
    expect(mixedReal.market.accepted.map((a) => a.candidate.provenance.source)).toEqual([
      "datafluxor",
    ]);
    expect(mixedReal.market.rejected.flatMap((r) => r.reasons)).toContain(
      "a synthetic candidate in a real market",
    );
    expect(
      mixedDemo.market.accepted.every((a) => a.candidate.classification.basis === "synthetic"),
    ).toBe(true);
    expect(mixedDemo.market.rejected.flatMap((r) => r.reasons)).toContain(
      "a provider (real) candidate in a demonstration market",
    );
  });

  it("can leave out players-list prices, never demonstration quotes, and counts what it left out", () => {
    const real = build(
      [page("p", [listCard(1), listCard(2)])],
      [
        prices(
          "console",
          [
            priceItem(1, "console", 41_000, { exact: true }),
            priceItem(2, "console", 42_500, { exact: false }),
          ],
          [70_000_001, 70_000_002],
        ),
      ],
    ).dataset;
    const any = selectMarket(real, policy, owned);
    const perCard = selectMarket(real, { ...policy, quoteQuality: "per-card" }, owned);
    if (!any.ok || !perCard.ok) throw new Error("dataset rejected");
    expect(any.market.accepted).toHaveLength(2);
    expect(any.market.excludedInexact).toBe(0);
    expect(perCard.market.accepted.map((a) => a.candidate.candidateId)).toEqual([
      "df-70000001-console",
    ]);
    expect(perCard.market.excludedInexact).toBe(1);
    // A players-list price is never dropped as invalid: it stays an accepted quote under "any".
    expect(any.market.rejected).toEqual([]);
    const demo = generateDemoMarket({
      seed: 2,
      size: 4,
      nowEpochMs: Date.parse(NOW),
      platform: "console",
      affiliations: [],
    });
    const d = selectMarket(demo, { ...policy, quoteQuality: "per-card" }, owned);
    if (!d.ok) throw new Error("dataset rejected");
    expect(d.market.excludedInexact).toBe(0);
    expect(d.market.accepted).toHaveLength(4);
  });

  it("never treats an unflagged real quote as a per-card read, and judges stored quotes again", () => {
    const real = build([page("p", [listCard(1), listCard(2)])]).dataset;
    const [one, two] = real.candidates.filter((c) => c.price.platform === "console");
    if (!one || !two) throw new Error("fixture");
    const unflagged: Record<string, unknown> = { ...one.price };
    delete unflagged["exact"];
    const unsupported = {
      ...two.price,
      exact: false,
      perCardRead: { ...(two.price.perCardRead ?? {}), lowest: 0, listings: 0, rangeMax: 0 },
    };
    const edited = {
      ...real,
      candidates: [
        { ...one, price: unflagged },
        { ...two, price: unsupported },
      ],
    };
    const r = selectMarket(edited, { ...policy, quoteQuality: "per-card" }, owned);
    if (!r.ok) throw new Error("dataset rejected");
    expect(r.market.accepted).toEqual([]);
    expect(r.market.excludedInexact).toBe(1);
    expect(r.market.rejected.flatMap((x) => x.reasons).join(" ")).toMatch(/does not support/);
  });

  it("can leave out cards whose special chemistry type is unresolved", () => {
    const real = build([
      page("p", [
        listCard(1, { rarity_group: "icon" }),
        listCard(2, { rarity_group: "hero" }),
        listCard(3, { rarity_group: "promo" }),
        listCard(4, { rarity_group: "gold" }),
      ]),
    ]).dataset;
    const keep = selectMarket(real, policy, owned);
    const drop = selectMarket(real, { ...policy, special: "exclude" }, owned);
    if (!keep.ok || !drop.ok) throw new Error("dataset rejected");
    expect(keep.market.accepted).toHaveLength(4);
    expect(keep.market.excludedSpecial).toBe(0);
    expect(drop.market.accepted.map((a) => a.candidate.candidateId)).toEqual([
      "df-70000004-console",
    ]);
    expect(drop.market.excludedSpecial).toBe(3);
    const demo = generateDemoMarket({
      seed: 3,
      size: 4,
      nowEpochMs: Date.parse(NOW),
      platform: "console",
      affiliations: [],
    });
    const d = selectMarket(demo, { ...policy, special: "exclude" }, owned);
    if (!d.ok) throw new Error("dataset rejected");
    expect(d.market.excludedSpecial).toBe(0);
  });

  it("treats a real card version the user already owns as owned, not as a purchase", () => {
    const real = build([page("p", [listCard(1)])]).dataset;
    const r = selectMarket(real, policy, { resourceIds: new Set([70_000_001]) });
    if (!r.ok) throw new Error("dataset rejected");
    expect(r.market.accepted).toEqual([]);
    expect(r.market.alreadyOwned).toEqual(["df-70000001-console"]);
  });

  it("scores provider PlayStyle names only in experimental mode, only through the reference's mappings", () => {
    const c = byId(build([page("p", [listCard(1)])]).dataset.candidates, "df-70000001-console");
    if (!c) throw new Error("missing candidate");
    const inferred = new Map([
      [41, "Synthetic Style A"],
      [42, "Synthetic Style C"],
    ]);
    const exp = candidateScoringCard(c, {
      mode: "enhanced-experimental",
      inferredPlayStyles: inferred,
    });
    expect(exp.playStyles.base).toEqual([
      { code: 41, label: "Synthetic Style A", evidence: "inferred" },
    ]);
    expect(exp.playStyles.plus).toEqual([
      { code: 42, label: "Synthetic Style C", evidence: "inferred" },
    ]);
    const cons = candidateScoringCard(c, {
      mode: "enhanced-conservative",
      inferredPlayStyles: inferred,
    });
    expect(cons.playStyles).toEqual({ base: [], plus: [] });
    // A name two codes share is ambiguous and never scored.
    const ambiguous = candidateScoringCard(c, {
      mode: "enhanced-experimental",
      inferredPlayStyles: new Map([
        [41, "Synthetic Style A"],
        [43, "Synthetic Style A"],
      ]),
    });
    expect(ambiguous.playStyles.base).toEqual([]);
  });

  it("keeps the unknown listing style and the provider's card group out of chemistry", () => {
    const real = build([page("p", [listCard(1, { rarity_group: "icon" })])]).dataset;
    const r = selectMarket(real, policy, owned);
    if (!r.ok) throw new Error("dataset rejected");
    const [card] = candidateOptimizerCards(r.market.accepted, { mode: "baseline" });
    expect(card?.chemistry.profile).toEqual({ classification: "unknown" });
    expect(r.market.accepted[0]?.candidate.chemistryStyleId).toBeNull();
  });
});
