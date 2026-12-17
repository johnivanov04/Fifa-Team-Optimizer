import { describe, expect, it } from "vitest";
import {
  planImport,
  type ImportPlan,
  type StrategyId,
} from "../src/metadata/datafluxor/planner.js";
import { owned } from "./fixtures/metadata.js";
import { card } from "./fixtures/sync.js";

const NOW = new Date("2026-12-15T12:00:00Z");

/** Documented /cards and /prices query parameters (OpenAPI 1.4.0). */
const DOCUMENTED = new Set([
  "q",
  "group",
  "rarity_id",
  "pos",
  "alt",
  "league_id",
  "nation_id",
  "club_id",
  "player_id",
  "min_rating",
  "max_rating",
  "market",
  "min_price",
  "max_price",
  "priced",
  "holo",
  "include_replaced",
  "include_unavailable",
  "signature",
  "added_since",
  "sort",
  "offset",
  "limit",
  "details",
  "ea_ids",
  "platform",
]);

const club = () =>
  owned(
    card(1, { rating: 84 }),
    card(2, { rating: 88 }),
    card(3, { rating: 86 }),
    card(4, { leagueId: 6002, rating: 90 }),
    card(5, { leagueId: undefined }),
    // A second copy of card 1's version.
    card(6, { assetId: 800_001, resourceId: 800_001 }),
  );

const strategy = (plan: ImportPlan, id: StrategyId) => {
  const s = plan.strategies.find((x) => x.id === id);
  if (!s) throw new Error(id);
  return s;
};

describe("offline import planner", () => {
  it("counts distinct versions and partitions them by owned league and rating range", () => {
    const plan = planImport({ owned: club(), now: NOW });
    expect(plan.counts).toEqual({
      ownedItems: 6,
      distinctVersions: 5,
      cachedFresh: 0,
      cachedStale: 0,
      toFetch: 5,
      withoutLeague: 1,
    });
    expect(plan.partitions).toEqual([
      { leagueId: 6001, minRating: 84, maxRating: 88, targets: [800_001, 800_002, 800_003] },
      { leagueId: 6002, minRating: 90, maxRating: 90, targets: [800_004] },
    ]);
  });

  it("estimates per-card cost exactly and partition cost as a range", () => {
    const plan = planImport({ owned: club(), now: NOW, maxPagesPerPartition: 3 });
    // 5 details + 1 id-resolution batch.
    expect(strategy(plan, "per-card").requests).toEqual({ lower: 6, upper: 6 });
    // 2 partitions (1-3 pages each) + 1 card without a league (1 detail + 1 batch).
    expect(strategy(plan, "league-partitions").requests).toEqual({ lower: 4, upper: 8 });
  });

  it("recommends the cheapest club-scoped strategy that covers every card", () => {
    const plan = planImport({ owned: club(), now: NOW });
    expect(plan.recommended).toBe("league-partitions");
    expect(plan.minDurationSeconds).toBe(21); // 6 requests, 3.5 s apart
  });

  it("batches id resolution in 500s for large clubs", () => {
    const many = owned(...Array.from({ length: 501 }, (_, i) => card(i + 1)));
    const plan = planImport({ owned: many, now: NOW });
    expect(strategy(plan, "per-card").requests.upper).toBe(503);
    expect(strategy(plan, "league-partitions").requests).toEqual({ lower: 1, upper: 2 });
  });

  it("skips fresh cached versions and refetches stale ones", () => {
    const cached = new Map([
      [800_001, "2026-12-10T00:00:00Z"],
      [800_002, "2026-10-01T00:00:00Z"],
    ]);
    const plan = planImport({ owned: club(), now: NOW, cached, maxAgeDays: 30 });
    expect(plan.counts).toMatchObject({ cachedFresh: 1, cachedStale: 1, toFetch: 4 });
    expect(plan.targets).not.toContain(800_001);
    expect(plan.targets).toContain(800_002);
  });

  it("needs no requests when everything is cached", () => {
    const cached = new Map(
      [800_001, 800_002, 800_003, 800_004, 800_005].map((id) => [id, "2026-12-14T00:00:00Z"]),
    );
    const plan = planImport({ owned: club(), now: NOW, cached });
    expect(plan.counts.toFetch).toBe(0);
    expect(plan.recommended).toBeNull();
    expect(plan.minDurationSeconds).toBe(0);
  });

  it("offers bulk strategies only with catalogue counts, and never recommends them", () => {
    const without = planImport({ owned: club(), now: NOW });
    expect(strategy(without, "full-catalogue").available).toBe(false);
    expect(strategy(without, "gold-and-special").available).toBe(false);

    const tiny = planImport({
      owned: club(),
      now: NOW,
      catalogue: { total: 150, byGroup: { gold: 90, promo: 40, icon: 10, hero: 5 } },
    });
    expect(strategy(tiny, "full-catalogue").requests.upper).toBe(2);
    expect(strategy(tiny, "full-catalogue").scopes).toContain("catalogue-mirror");
    expect(strategy(tiny, "gold-and-special")).toMatchObject({
      requests: { upper: 2 },
      coverage: "partial",
    });
    expect(tiny.recommended).toBe("league-partitions");
    expect(tiny.notes.join(" ")).toMatch(/catalogue-mirror/);
  });

  it("checks the plan against the remaining credits", () => {
    expect(planImport({ owned: club(), now: NOW, remainingCredits: 990 }).withinBudget).toBe(true);
    expect(planImport({ owned: club(), now: NOW, remainingCredits: 3 }).withinBudget).toBe(false);
    expect(planImport({ owned: club(), now: NOW }).withinBudget).toBeNull();
  });

  it("plans only documented query parameters, with details enabled and 100 per page", () => {
    const plan = planImport({
      owned: club(),
      now: NOW,
      catalogue: { total: 1000, byGroup: { gold: 1, promo: 1, icon: 1, hero: 1 } },
    });
    for (const s of plan.strategies) {
      for (const r of s.planned) {
        expect(r.method).toBe("GET");
        const query = r.path.split("?")[1] ?? "";
        for (const pair of query.split("&").filter(Boolean)) {
          expect(DOCUMENTED.has(pair.split("=")[0] ?? "")).toBe(true);
        }
        if (r.path.startsWith("/api/v1/fut/cards?")) {
          expect(r.path).toContain("details=1");
          expect(r.path).toContain("limit=100");
        }
      }
    }
    expect(strategy(plan, "league-partitions").planned[0]?.path).toBe(
      "/api/v1/fut/cards?league_id=6001&min_rating=84&max_rating=88&sort=rating_desc&limit=100&details=1",
    );
  });

  it("rejects invalid options", () => {
    expect(() => planImport({ owned: club(), now: NOW, maxPagesPerPartition: 0 })).toThrow(
      RangeError,
    );
  });
});
