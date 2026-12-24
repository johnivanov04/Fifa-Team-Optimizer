/**
 * The transfers command on a real (imported) market (Phase 7B-A2): the
 * provider's 15-minute freshness with stale quotes excluded and per-card
 * reads only by default, an honest empty result instead of stale prices,
 * explicit historical evaluation (--as-of), and the special-card option.
 * The "real" market here is synthetic data in the real-market format.
 */
import { describe, expect, it } from "vitest";
import { EXIT_NO_CANDIDATES, EXIT_OK, EXIT_USAGE, runCli, type CliIO } from "../src/cli/run.js";
import { generateDemoMarket } from "../src/transfers/demoMarket.js";
import type { MarketCandidate } from "../src/transfers/market.js";
import { clubDoc, rawGoalkeeper } from "./fixtures/builders.js";
import { card, nextTime, withTempDir } from "./fixtures/sync.js";

const NOW = Date.parse("2026-12-24T18:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();

const CLUB = clubDoc(
  rawGoalkeeper({ id: 1, assetId: 800_001, resourceId: 800_001 }),
  ...(
    [
      [2, "LB"],
      [3, "CB"],
      [4, "CB"],
      [5, "RB"],
      [6, "CM"],
      [7, "CM"],
      [8, "CM"],
      [9, "LW"],
      [10, "ST"],
      [11, "RW"],
    ] as const
  ).map(([n, pos]) => card(n, { preferredPosition: pos, possiblePositions: [pos] })),
);

/**
 * Synthetic candidates in the real-market format, all observed at `observedAt`.
 * Every third quote is a supported players-list price; every fourth card is
 * labelled an Icon by the "provider".
 */
function realMarket(observedAt: number) {
  const demo = generateDemoMarket({
    seed: 5,
    size: 90,
    nowEpochMs: NOW,
    platform: "console",
    affiliations: [{ clubId: 5001, leagueId: 6001, nationId: 7001 }],
  });
  return {
    ...demo,
    synthetic: false,
    source: "Synthetic data in the real-market format (test)",
    import: {
      provider: "test",
      importId: "test-import",
      importedAt: iso(observedAt + 60_000),
      requestsMade: 1,
      platforms: ["console"],
      note: "synthetic test data",
    },
    candidates: (demo.candidates as MarketCandidate[]).map((c, i) => ({
      ...c,
      classification: { value: i % 4 === 0 ? "icon" : "standard", basis: "provider" },
      provenance: { source: "test-provider", note: null },
      price: {
        ...c.price,
        observedAt: iso(observedAt),
        source: "prices-endpoint",
        exact: i % 3 !== 0,
        perCardRead: {
          lowest: c.price.coins,
          listings: 3,
          rangeMin: 1,
          rangeMax: c.price.coins * 4,
          atRangeMax: false,
          withheld: false,
        },
      },
    })),
  };
}

function harness(files: Record<string, unknown>) {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIO = {
    readFile: (path) => {
      const v = files[path];
      return v === undefined
        ? Promise.reject(new Error("ENOENT: no such file"))
        : Promise.resolve(JSON.stringify(v));
    },
    stdout: (t) => out.push(t),
    stderr: (t) => err.push(t),
    now: () => new Date(NOW),
  };
  return async (...argv: string[]) => {
    out.length = 0;
    err.length = 0;
    const code = await runCli(argv, io);
    return { code, stdout: out.join(""), stderr: err.join("") };
  };
}

async function withClub(fn: (store: string[]) => Promise<void>): Promise<void> {
  await withTempDir(async (dir) => {
    expect(
      await runCli(["import", "club.json", "--store", dir], {
        readFile: () => Promise.resolve(JSON.stringify(CLUB)),
        stdout: () => undefined,
        stderr: () => undefined,
        now: nextTime,
      }),
    ).toBe(EXIT_OK);
    await fn(["--store", dir]);
  });
}

interface JsonMarket {
  accepted: number;
  excludedStale: number;
  excludedInexact: number;
  excludedSpecial: number;
  maxPriceAgeHours: number;
  stalePolicy: string;
  quoteQuality: string;
  special: string;
  asOf: string | null;
}

describe("transfers on a real market", () => {
  it("defaults to 15-minute freshness, stale quotes excluded and per-card reads only", async () => {
    await withClub(async (store) => {
      const run = harness({ "club.json": CLUB, "market.json": realMarket(NOW - 5 * 60_000) });
      const r = await run(
        "transfers",
        "--market",
        "market.json",
        "--budget",
        "200000",
        "--json",
        ...store,
      );
      expect(r.code, r.stderr).toBe(EXIT_OK);
      const m = (JSON.parse(r.stdout) as { market: JsonMarket }).market;
      expect(m).toMatchObject({
        maxPriceAgeHours: 0.25,
        stalePolicy: "exclude",
        quoteQuality: "per-card",
        special: "assume-standard",
        asOf: null,
        excludedStale: 0,
        excludedSpecial: 0,
      });
      expect(m.excludedInexact).toBeGreaterThan(0);
      expect(m.accepted).toBeGreaterThan(0);
      // Exploratory mode adds back exactly the players-list prices.
      const any = JSON.parse(
        (
          await run(
            "transfers",
            "--market",
            "market.json",
            "--budget",
            "200000",
            "--quotes",
            "any",
            "--json",
            ...store,
          )
        ).stdout,
      ) as { market: JsonMarket };
      expect(any.market.accepted).toBe(m.accepted + m.excludedInexact);
      const text = await run(
        "transfers",
        "--market",
        "market.json",
        "--budget",
        "200000",
        ...store,
      );
      expect(text.stdout).toMatch(/Quotes: per-card reads only; older than 15 min excluded/);
      expect(text.stdout).toMatch(
        /scored for chemistry as standard cards \(may over- or underestimate/,
      );
      expect(text.stdout).not.toMatch(/HISTORICAL/);
    });
  });

  it("plans nothing when no quote is fresh enough, and never falls back to stale prices", async () => {
    await withClub(async (store) => {
      const run = harness({ "club.json": CLUB, "market.json": realMarket(NOW - 60 * 60_000) });
      const r = await run("transfers", "--market", "market.json", "--budget", "200000", ...store);
      expect(r.code).toBe(EXIT_NO_CANDIDATES);
      expect(r.stdout).toBe("");
      expect(r.stderr).toMatch(
        /No usable real-market candidates on console: \d+ with quotes older than 0\.25 h as of 2026-12-24T18:00:00\.000Z; \d+ priced only by a players-list price/,
      );
      expect(r.stderr).toMatch(/never used instead/);
    });
  });

  it("evaluates historical quotes only when asked, and says so", async () => {
    await withClub(async (store) => {
      const observed = NOW - 60 * 60_000;
      const run = harness({ "club.json": CLUB, "market.json": realMarket(observed) });
      const asOf = iso(observed + 5 * 60_000);
      const r = await run(
        "transfers",
        "--market",
        "market.json",
        "--budget",
        "200000",
        "--as-of",
        asOf,
        ...store,
      );
      expect(r.code, r.stderr).toBe(EXIT_OK);
      expect(r.stdout).toMatch(new RegExp(`HISTORICAL: quote ages are as of ${asOf}`));
      const j = await run(
        "transfers",
        "--market",
        "market.json",
        "--budget",
        "200000",
        "--as-of",
        asOf,
        "--json",
        ...store,
      );
      const parsed = JSON.parse(j.stdout) as {
        market: JsonMarket;
        candidates: Record<string, { ageHours: number; candidate: MarketCandidate }>;
      };
      expect(parsed.market.asOf).toBe(asOf);
      // The stored observation time is kept; only the age is measured as of --as-of.
      for (const a of Object.values(parsed.candidates)) {
        expect(a.candidate.price.observedAt).toBe(iso(observed));
        expect(a.ageHours).toBeCloseTo(5 / 60, 6);
      }
      // An explicit stale override plans with the old quotes and flags them.
      const flagged = await run(
        "transfers",
        "--market",
        "market.json",
        "--budget",
        "200000",
        "--stale",
        "flag",
        ...store,
      );
      expect(flagged.code, flagged.stderr).toBe(EXIT_OK);
      expect(flagged.stdout).toMatch(/STALE/);
      expect(
        (
          await run(
            "transfers",
            "--market",
            "market.json",
            "--budget",
            "1",
            "--as-of",
            "yesterday",
            ...store,
          )
        ).code,
      ).toBe(EXIT_USAGE);
    });
  });

  it("includes supported players-list prices only in exploratory mode, and can leave out unresolved special cards", async () => {
    await withClub(async (store) => {
      const run = harness({ "club.json": CLUB, "market.json": realMarket(NOW - 5 * 60_000) });
      const common = [
        "transfers",
        "--market",
        "market.json",
        "--budget",
        "200000",
        "--json",
        ...store,
      ];
      const any = JSON.parse((await run(...common, "--quotes", "any")).stdout) as {
        market: JsonMarket;
      };
      expect(any.market).toMatchObject({ quoteQuality: "any", excludedInexact: 0 });
      const special = JSON.parse((await run(...common, "--special", "exclude")).stdout) as {
        market: JsonMarket;
        candidates: Record<string, { candidate: MarketCandidate }>;
      };
      expect(special.market.special).toBe("exclude");
      expect(special.market.excludedSpecial).toBeGreaterThan(0);
      for (const a of Object.values(special.candidates))
        expect(a.candidate.classification.value).toBe("standard");
      expect((await run(...common, "--special", "icons")).code).toBe(EXIT_USAGE);
    });
  });
});
