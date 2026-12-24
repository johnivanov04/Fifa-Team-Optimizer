/**
 * Market candidates (Phase 7A): validation fails closed, platforms never mix,
 * stale quotes are flagged, and candidates never pass as owned cards.
 */
import { describe, expect, it } from "vitest";
import { generateDemoMarket, DEMO_ASSET_BASE } from "../src/transfers/demoMarket.js";
import {
  candidateOptimizerCards,
  candidateProfile,
  candidateScoringCard,
  scaledPrice,
  selectMarket,
  type MarketCandidate,
  type MarketPolicy,
} from "../src/transfers/market.js";
import { faceConsistency } from "../src/scoring/faceModel.js";
import { scorePlayer } from "../src/scoring/engine.js";
import { BALANCED } from "../src/scoring/profiles.js";
import { syntheticStyleTable, STRIKER } from "./fixtures/chemistryStyles.js";

const NOW = Date.parse("2026-12-22T12:00:00Z");
const policy = (over: Partial<MarketPolicy> = {}): MarketPolicy => ({
  platform: "console",
  maxPriceAgeHours: 24,
  stale: "flag",
  nowEpochMs: NOW,
  ...over,
});
const demo = (size = 40) =>
  generateDemoMarket({
    seed: 7,
    size,
    nowEpochMs: NOW,
    platform: "console",
    affiliations: [{ clubId: 1, leagueId: 10, nationId: 20 }],
  });
const one = (over: Partial<MarketCandidate> = {}): MarketCandidate => {
  const c = demo(1).candidates[0];
  if (!c) throw new Error("fixture");
  return {
    ...c,
    price: { ...c.price, platform: "console", observedAt: "2026-12-22T10:00:00Z" },
    ...over,
  };
};
const dataset = (candidates: unknown[]) => ({
  schemaVersion: 1,
  synthetic: true,
  source: "test",
  generatedAt: "2026-12-22T00:00:00Z",
  candidates,
});
const select = (candidates: unknown[], over: Partial<MarketPolicy> = {}, owned?: number[]) => {
  const r = selectMarket(dataset(candidates), policy(over), {
    resourceIds: new Set(owned ?? []),
  });
  if (!r.ok) throw new Error(r.problems.join("; "));
  return r.market;
};

describe("demonstration market", () => {
  it("is labelled synthetic, deterministic, and every candidate validates", () => {
    const a = demo();
    expect(a.synthetic).toBe(true);
    expect(a.source).toMatch(/Synthetic demonstration/);
    expect(demo()).toEqual(a);
    const m = select([...a.candidates]);
    expect(m.rejected).toEqual([]);
    expect(m.accepted.length + m.otherPlatform).toBe(40);
    expect(m.otherPlatform).toBeGreaterThan(0);
    for (const c of a.candidates) {
      expect(c.name).toMatch(/^Demo Player \d+$/);
      expect(c.assetId).toBeGreaterThan(DEMO_ASSET_BASE);
      if (c.detailed) expect(faceConsistency(c.face, c.detailed).consistent).toBe(true);
    }
  });
});

describe("validation fails closed", () => {
  const cases: [string, unknown, RegExp][] = [
    ["missing price", { ...one(), price: { ...one().price, coins: undefined } }, /coins/],
    ["negative price", one({ price: { ...one().price, coins: -5 } }), /positive/],
    ["zero price", one({ price: { ...one().price, coins: 0 } }), /never 0/],
    ["fractional price", one({ price: { ...one().price, coins: 10.5 } }), /whole number/],
    ["unknown identity", { ...one(), resourceId: 0 }, /resourceId/],
    ["missing asset", { ...one(), assetId: undefined }, /assetId/],
    [
      "unknown position",
      one({ positions: { preferred: "XX", eligible: ["XX"] } }),
      /unknown positions/,
    ],
    [
      "goalkeeper face on an outfield card",
      one({
        face: {
          kind: "goalkeeper",
          diving: 80,
          handling: 80,
          kicking: 80,
          reflexes: 80,
          speed: 50,
          positioning: 80,
        },
        detailed: null,
      }),
      /goalkeeper vs outfield/,
    ],
    [
      "incompatible detailed attributes",
      { ...one(), detailed: { ...one().detailed, acceleration: 40, sprintSpeed: 40 } },
      /incompatible detailed attributes/,
    ],
    [
      "future observation",
      one({ price: { ...one().price, observedAt: "2027-01-05T00:00:00Z" } }),
      /future/,
    ],
    ["not a quote", { ...one(), price: { ...one().price, kind: "guaranteed" } }, /kind/],
  ];
  for (const [name, candidate, reason] of cases)
    it(`rejects ${name}`, () => {
      const m = select([candidate]);
      expect(m.accepted).toEqual([]);
      expect(m.rejected[0]?.reasons.join(" ")).toMatch(reason);
    });

  it("rejects duplicate candidate IDs and a version listed twice", () => {
    const a = one();
    const m = select([a, a, { ...a, candidateId: "other" }]);
    expect(m.accepted).toHaveLength(1);
    // The exact copy is both a duplicate ID and a duplicate version; the renamed copy only the latter.
    expect(m.rejected.map((r) => r.reasons)).toEqual([
      ["duplicate candidate ID", "the same card version is listed twice for this platform"],
      ["the same card version is listed twice for this platform"],
    ]);
  });

  it("rejects a malformed dataset outright", () => {
    expect(selectMarket({ schemaVersion: 2 }, policy()).ok).toBe(false);
    expect(selectMarket(dataset([]), policy({ maxPriceAgeHours: 0 })).ok).toBe(false);
  });
});

describe("platforms, freshness and ownership", () => {
  it("keeps prices of another platform out", () => {
    const pc = one({ candidateId: "pc", price: { ...one().price, platform: "pc" } });
    const m = select([one(), pc]);
    expect(m.accepted.map((a) => a.candidate.candidateId)).toEqual([one().candidateId]);
    expect(m.otherPlatform).toBe(1);
    expect(
      select([one(), pc], { platform: "pc" }).accepted.map((a) => a.candidate.candidateId),
    ).toEqual(["pc"]);
  });

  it("flags stale quotes, or excludes them under that policy", () => {
    const old = one({ price: { ...one().price, observedAt: "2026-12-20T12:00:00Z" } });
    const flagged = select([old]);
    expect(flagged.accepted[0]?.stale).toBe(true);
    expect(flagged.accepted[0]?.ageHours).toBeCloseTo(48, 9);
    expect(select([old], { maxPriceAgeHours: 72 }).accepted[0]?.stale).toBe(false);
    const excluded = select([old], { stale: "exclude" });
    expect(excluded.accepted).toEqual([]);
    expect(excluded.excludedStale).toBe(1);
  });

  /** A real (provider) candidate: real markets reject synthetic ones. */
  const real = () => one({ classification: { value: "standard", basis: "provider" } });

  it("does not offer a real card version the club already owns", () => {
    const r = selectMarket({ ...dataset([real()]), synthetic: false }, policy(), {
      resourceIds: new Set([real().resourceId]),
    });
    if (!r.ok) throw new Error(r.problems.join("; "));
    expect(r.market.accepted).toEqual([]);
    expect(r.market.alreadyOwned).toEqual([real().candidateId]);
  });

  it("rejects a synthetic candidate that shares any identity with an owned card", () => {
    for (const owned of [
      { resourceIds: new Set([one().resourceId]) },
      { resourceIds: new Set<number>(), assetIds: new Set([one().assetId]) },
    ]) {
      const r = selectMarket(dataset([one()]), policy(), owned);
      if (!r.ok) throw new Error(r.problems.join("; "));
      expect(r.market.accepted).toEqual([]);
      expect(r.market.alreadyOwned).toEqual([]);
      expect(r.market.rejected[0]?.reasons.join(" ")).toMatch(
        /shares an identity with an owned card/,
      );
    }
    // A real candidate of an owned player (another version) stays available.
    const otherVersion = selectMarket({ ...dataset([real()]), synthetic: false }, policy(), {
      resourceIds: new Set<number>(),
      assetIds: new Set([real().assetId]),
    });
    if (!otherVersion.ok) throw new Error(otherVersion.problems.join("; "));
    expect(otherVersion.market.accepted).toHaveLength(1);
  });
});

describe("candidates as optimizer cards", () => {
  it("get negative solver keys and a market origin, never an owned item ID", () => {
    const m = select([...demo(10).candidates]);
    const cards = candidateOptimizerCards(m.accepted, { mode: "baseline" });
    cards.forEach((c, i) => {
      expect(c.itemId).toBe(-(i + 1));
      expect(c.chemistry.origin).toBe("market");
      expect(c.chemistry.itemId).toBeNull();
      expect(c.scoring.itemId).toBeNull();
      expect(c.loan).toBeNull();
      expect(c.purchase?.price).toBe(m.accepted[i]?.candidate.price.coins);
    });
    const dearer = candidateOptimizerCards(m.accepted, { mode: "baseline", priceFactor: 1.1 });
    expect(dearer[0]?.purchase?.price).toBe(
      scaledPrice(m.accepted[0]?.candidate.price.coins ?? 0, 1.1),
    );
  });

  it("never activates a provider's classification claim", () => {
    expect(candidateProfile(one({ classification: { value: "hero", basis: "provider" } }))).toEqual(
      {
        classification: "unknown",
      },
    );
    expect(candidateProfile(one({ classification: { value: "hero", basis: "declared" } }))).toEqual(
      {
        classification: "hero",
        basis: "declared",
      },
    );
  });

  it("uses the same evidence rules as owned cards in each scoring mode", () => {
    const c = one({ playStyles: { base: [7], plus: [] } });
    const names = new Map([[7, "Power Shot"]]);
    const base = candidateScoringCard(c, { mode: "baseline", inferredPlayStyles: names });
    expect(base.detailed).toBeNull();
    expect(base.playStyles.base).toEqual([{ code: 7, label: null }]);
    const cons = candidateScoringCard(c, {
      mode: "enhanced-conservative",
      inferredPlayStyles: names,
    });
    expect(cons.detailed).toEqual(c.detailed);
    expect(cons.playStyles.base).toEqual([{ code: 7, label: null }]);
    const exp = candidateScoringCard(c, {
      mode: "enhanced-experimental",
      inferredPlayStyles: names,
    });
    expect(exp.playStyles.base).toEqual([{ code: 7, label: "Power Shot", evidence: "inferred" }]);
    expect(exp.roles).toEqual({ plus: [], plusPlus: [] });
    expect(scorePlayer(base, "ST", BALANCED).baselineScore).toBe(
      scorePlayer(cons, "ST", BALANCED).baselineScore,
    );
  });

  it("assumes the listed chemistry style, or none, and never prices one in", () => {
    const table = syntheticStyleTable();
    const none = candidateScoringCard(one(), { mode: "baseline", chemistryStyles: table });
    expect(none.chemistryStyle?.styleId).toBeNull();
    expect(
      scorePlayer(none, "ST", BALANCED, { chemistryLevel: 3 }).chemistryAdjustment?.baselineDelta,
    ).toBe(0);
    const listed = candidateScoringCard(one({ chemistryStyleId: STRIKER }), {
      mode: "baseline",
      chemistryStyles: table,
    });
    expect(listed.chemistryStyle?.styleId).toBe(STRIKER);
    expect(
      scorePlayer(listed, "ST", BALANCED, { chemistryLevel: 3 }).chemistryAdjustment?.applied,
    ).toBe(true);
  });
});
