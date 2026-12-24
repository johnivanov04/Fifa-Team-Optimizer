/**
 * The imported real market through the API (Phase 7B-A), with a synthetic
 * club and a synthetic "real" market built by the DataFluxor adapter from
 * invented records: the two markets are chosen explicitly and never mixed,
 * the server never writes the real market, and plans and saved plans record
 * where their candidates came from.
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type {
  JobDto,
  MarketSummaryDto,
  SavedTransferPlanDto,
  SavedTransferPlanSummaryDto,
  TransferRequestDto,
  TransferViewDto,
} from "../../src/server/api.js";
import { buildRealMarket } from "../../src/transfers/datafluxorMarket.js";
import type { TransferRun } from "../../src/transfers/plan.js";
import { dfCard, dfDetails, dfPage } from "../fixtures/datafluxor.js";
import { enhancedMetadata, enhancedRawClub } from "../fixtures/enhancedClub.js";
import { api, startServer, tempDir, until, type TestServer } from "./helpers.js";

let s: TestServer;
let dir: { dir: string; cleanup: () => Promise<void> };

const REQ: TransferRequestDto = {
  snapshotId: null,
  formationId: "4-3-3",
  allowUnverified: false,
  profileId: "balanced",
  objective: "balanced",
  chemistryWeight: 5,
  scoringMode: "baseline",
  stylePolicy: "equipped",
  minChemistry: 0,
  includeActiveLoans: false,
  manager: null,
  strictChemistry: false,
  lockedItems: [],
  excludedItems: [],
  budget: 150_000,
  maxPurchases: 2,
  platform: "console",
  maxPriceAgeHours: 24,
  stalePolicy: "flag",
  task: "plan",
  priceBufferPct: 0,
  timeLimitMs: 60_000,
};

const raw = enhancedRawClub({ size: 60, seed: 43 });
const FACE = { pac: 95, sho: 95, pas: 95, dri: 95, def: 95, phy: 95 };
const consistent = Object.fromEntries(
  [
    "acceleration",
    "sprint_speed",
    "positioning",
    "finishing",
    "shot_power",
    "long_shots",
    "volleys",
    "penalties",
    "vision",
    "crossing",
    "fk_accuracy",
    "short_passing",
    "long_passing",
    "curve",
    "agility",
    "balance",
    "reactions",
    "ball_control",
    "dribbling",
    "composure",
    "interceptions",
    "heading_accuracy",
    "defensive_awareness",
    "standing_tackle",
    "sliding_tackle",
    "jumping",
    "stamina",
    "strength",
    "aggression",
  ].map((k) => [k, 95]),
);

/** Invented "real" listings: strong cards at a few positions, priced to fit the budget. */
function realMarket(nowIso: string, o: { exact?: boolean; icon?: boolean } = {}) {
  const cards = ["CB", "ST", "CM", "LW"].map((pos, i) =>
    dfCard(i + 1, {
      ea_id: 70_100_000 + i,
      player_id: 61_000 + i,
      card_id: 9_100_000 + i,
      name: `Synthetic Real ${String(i + 1)}`,
      rating: 95,
      position: pos,
      stats: FACE,
      details: dfDetails({ detailed_stats: consistent }),
      price: { lowest: 40_000 + i * 1000, at: nowIso, exact: o.exact ?? true },
      ...(o.icon === true && i === 1 ? { rarity_group: "icon" } : {}),
      price_pc: null,
      quotes: null,
    }),
  );
  return buildRealMarket({
    pages: [{ queryId: "p", confirmsPosition: null, retrievedAt: nowIso, body: dfPage(cards) }],
    prices: [],
    importId: "synthetic-import-1",
    importedAt: nowIso,
    requestsMade: 1,
    platforms: ["console"],
  }).dataset;
}

async function finished(start: { status: number; body: JobDto }): Promise<JobDto> {
  expect(start.status).toBe(202);
  return until(
    async () => {
      const r = await api<JobDto>(s.base, `/api/jobs/${start.body.id}`);
      return ["finished", "cancelled", "failed", "terminated"].includes(r.body.state)
        ? r.body
        : undefined;
    },
    120_000,
    50,
  );
}

async function plan(over: Partial<TransferRequestDto>): Promise<TransferViewDto<TransferRun>> {
  const job = await finished(
    await api<JobDto>(s.base, "/api/transfers", { body: { ...REQ, ...over } }),
  );
  expect(job.state, job.error ?? "").toBe("finished");
  const v = job.transfer;
  if (v?.run.kind !== "plan") throw new Error("expected a plan run");
  return { ...v, run: v.run };
}

const realFile = () => join(dir.dir, "market", "datafluxor", "market.json");
const sha = async (p: string) =>
  createHash("sha256")
    .update(await readFile(p))
    .digest("hex");

beforeAll(async () => {
  dir = await tempDir();
  await mkdir(join(dir.dir, "metadata"), { recursive: true });
  await writeFile(
    join(dir.dir, "metadata", "synthetic.json"),
    JSON.stringify(enhancedMetadata(raw)),
  );
  s = await startServer({ dataDir: dir.dir });
  await api(s.base, "/api/import", {
    body: { fileName: "club.json", content: JSON.stringify(raw), expectedTotal: 60 },
  });
});
afterAll(async () => {
  await s.close();
  await dir.cleanup();
});

describe("the imported real market through the API", () => {
  it("explains that a real market is imported with the command-line tool when there is none", async () => {
    const m = await api<MarketSummaryDto>(s.base, "/api/transfers/market?market=real");
    expect(m.body.available).toBe(false);
    expect(m.body.kind).toBe("real");
    expect(m.body.problem).toMatch(/command-line tool/);
    expect(m.body.problem).toMatch(/never contacts the provider/);
    const r = await api(s.base, "/api/transfers", { body: { ...REQ, market: "real" } });
    expect(r.status).toBe(409);
    expect((await api(s.base, "/api/transfers/market?market=both")).status).toBe(400);
    expect(
      (await api(s.base, "/api/transfers", { body: { ...REQ, market: "mixed" } })).status,
    ).toBe(400);
  });

  it("summarizes the real market's source, coverage and freshness", async () => {
    await mkdir(join(dir.dir, "market", "datafluxor"), { recursive: true });
    await writeFile(realFile(), JSON.stringify(realMarket(new Date().toISOString())));
    const m = await api<MarketSummaryDto>(s.base, "/api/transfers/market?market=real");
    expect(m.body).toMatchObject({ available: true, kind: "real", synthetic: false, accepted: 4 });
    expect(m.body.realImport).toMatchObject({
      importId: "synthetic-import-1",
      requestsMade: 1,
      priceSources: { "list-summary": 4 },
      primaryOnlyPositions: 4,
      withoutDetail: 0,
    });
    expect(m.body.realImport?.newestQuoteAt).not.toBeNull();
  });

  it("plans with real candidates only, labelled preliminary, and never with demonstration ones", async () => {
    await api(s.base, "/api/transfers/demo-market", {
      body: { snapshotId: null, platform: "console", size: 200 },
    });
    const before = await sha(realFile());
    const v = await plan({ market: "real" });
    expect(v.settings.market).toBe("real");
    expect(v.market.kind).toBe("real");
    expect(v.market.synthetic).toBe(false);
    expect(v.notes.join(" ")).toMatch(/PRELIMINARY/);
    expect(v.notes.join(" ")).toMatch(/already own outside the imported cards/);
    expect(v.notes.join(" ")).not.toMatch(/DEMONSTRATION DATA/);
    expect(v.run.plan.purchases.length).toBeGreaterThan(0);
    for (const c of Object.values(v.candidates)) {
      expect(c.provenance.source).toBe("datafluxor");
      expect(c.classification.basis).toBe("provider");
      expect(c.classification.applied).toBe(false);
      expect(c.positionsEvidence).toBe("primary-only");
      expect(c.price.source).toBe("list-summary");
    }
    expect(v.run.plan.checks.every((c) => c.ok)).toBe(true);

    const demo = await plan({ market: "demo" });
    expect(demo.market.synthetic).toBe(true);
    for (const c of Object.values(demo.candidates))
      expect(c.classification.basis).toBe("synthetic");
    // The server reads the real market and never writes it.
    expect(await sha(realFile())).toBe(before);
  });

  it("saves a real plan with its import, quotes and settings, marked as real", async () => {
    const v = await plan({ market: "real", budget: 50_000 });
    const saved = await api<SavedTransferPlanDto>(s.base, "/api/transfer-plans", {
      body: { name: "Real sample plan", jobId: v.jobId },
    });
    expect(saved.status).toBe(201);
    const list = await api<SavedTransferPlanSummaryDto[]>(s.base, "/api/transfer-plans");
    const row = list.body.find((p) => p.name === "Real sample plan");
    expect(row?.synthetic).toBe(false);
    const back = await api<SavedTransferPlanDto>(s.base, `/api/transfer-plans/${saved.body.id}`);
    expect(back.body.view.settings.market).toBe("real");
    expect(back.body.view.market.realImport?.importId).toBe("synthetic-import-1");
    for (const p of back.body.view.run.plan.purchases) {
      const c = back.body.view.candidates[String(p.key)];
      expect(c?.price.observedAt).toBeDefined();
      expect(c?.price.coins).toBe(p.price);
    }
  });

  it("defaults a real market to the provider's 15 minutes, stale quotes excluded and per-card reads", async () => {
    const now = Date.now();
    await writeFile(
      realFile(),
      JSON.stringify(realMarket(new Date(now - 5 * 60_000).toISOString())),
    );
    const m = await api<MarketSummaryDto>(s.base, "/api/transfers/market?market=real");
    expect(m.body).toMatchObject({
      accepted: 4,
      maxPriceAgeHours: 0.25,
      stalePolicy: "exclude",
      quoteQuality: "per-card",
      specialPolicy: "assume-standard",
      excludedInexact: 0,
      excludedSpecial: 0,
      emptyReason: null,
    });
    expect(Date.parse(m.body.evaluatedAt ?? "")).toBeGreaterThanOrEqual(now - 60_000);
    // The demonstration market keeps its own defaults.
    const d = await api<MarketSummaryDto>(s.base, "/api/transfers/market?market=demo");
    expect(d.body).toMatchObject({ maxPriceAgeHours: 24, stalePolicy: "flag" });

    const v = await plan({
      market: "real",
      maxPriceAgeHours: 0.25,
      stalePolicy: "exclude",
    });
    const notes = v.notes.join(" ");
    expect(notes).toMatch(/Quotes: the provider's per-card reads only/);
    expect(notes).toMatch(/may overestimate or underestimate chemistry/);
    expect(notes).toMatch(/Quote ages are measured at .*imported at/);
    expect(v.settings.quoteQuality).toBe("per-card");
    expect(
      (
        await api(s.base, "/api/transfers", {
          body: { ...REQ, market: "real", quoteQuality: "all" },
        })
      ).status,
    ).toBe(400);
    expect(
      (await api(s.base, "/api/transfers/market?market=real&specialPolicy=icons")).status,
    ).toBe(400);
  });

  it("shows an honest empty state when no quote is fresh enough, and never plans with stale or demonstration prices", async () => {
    await writeFile(
      realFile(),
      JSON.stringify(realMarket(new Date(Date.now() - 2 * 3_600_000).toISOString())),
    );
    const m = await api<MarketSummaryDto>(s.base, "/api/transfers/market?market=real");
    expect(m.body).toMatchObject({ available: true, accepted: 0, excludedStale: 4 });
    expect(m.body.emptyReason).toMatch(/4 with quotes older than 15 minutes/);
    expect(m.body.emptyReason).toMatch(/never used instead/);
    const r = await api<{ error: string }>(s.base, "/api/transfers", {
      body: { ...REQ, market: "real", maxPriceAgeHours: 0.25, stalePolicy: "exclude" },
    });
    expect(r.status).toBe(409);
    expect(JSON.stringify(r.body)).toMatch(/No usable real-market candidate/);
    // An explicit research override plans with the old quotes and flags them.
    const v = await plan({ market: "real", maxPriceAgeHours: 6, stalePolicy: "flag" });
    expect(v.market.synthetic).toBe(false);
    expect(v.notes.join(" ")).toMatch(/RESEARCH SETTINGS: quotes up to 6 hours old are allowed/);
    expect(v.run.plan.purchases.length).toBeGreaterThan(0);
  });

  it("leaves out players-list prices unless exploratory quotes are chosen, and can leave out unresolved special cards", async () => {
    const at = new Date(Date.now() - 60_000).toISOString();
    // A players-list price with nothing behind it is rejected at import, never kept.
    const bare = realMarket(at, { exact: false });
    expect(bare.candidates.filter((c) => c.price.platform === "console")).toEqual([]);
    // Players-list prices that the card's own per-card read supports.
    const base = realMarket(at);
    const supported = {
      ...base,
      candidates: base.candidates.map((c) => ({
        ...c,
        price: {
          ...c.price,
          exact: false,
          perCardRead: {
            lowest: c.price.coins,
            listings: 2,
            rangeMin: 1_000,
            rangeMax: 400_000,
            atRangeMax: false,
            withheld: false,
          },
        },
      })),
    };
    await writeFile(realFile(), JSON.stringify(supported));
    const perCard = await api<MarketSummaryDto>(s.base, "/api/transfers/market?market=real");
    expect(perCard.body).toMatchObject({ accepted: 0, excludedInexact: 4 });
    expect(perCard.body.emptyReason).toMatch(/4 priced only by a players-list price/);
    const any = await api<MarketSummaryDto>(
      s.base,
      "/api/transfers/market?market=real&quoteQuality=any",
    );
    expect(any.body).toMatchObject({ accepted: 4, excludedInexact: 0, emptyReason: null });
    const v = await plan({ market: "real", maxPriceAgeHours: 0.25, quoteQuality: "any" });
    expect(v.notes.join(" ")).toMatch(/EXPLORATORY QUOTES/);

    await writeFile(realFile(), JSON.stringify(realMarket(at, { icon: true })));
    const keep = await api<MarketSummaryDto>(s.base, "/api/transfers/market?market=real");
    expect(keep.body).toMatchObject({ accepted: 4, excludedSpecial: 0 });
    const drop = await api<MarketSummaryDto>(
      s.base,
      "/api/transfers/market?market=real&specialPolicy=exclude",
    );
    expect(drop.body).toMatchObject({ accepted: 3, excludedSpecial: 1 });
    const w = await plan({ market: "real", maxPriceAgeHours: 0.25, specialPolicy: "exclude" });
    for (const c of Object.values(w.candidates)) expect(c.classification.value).toBe("standard");
    expect(w.notes.join(" ")).toMatch(/1 candidate\(s\) whose special card type .* were left out/);
  });

  it("does not use a real market file that holds demonstration data", async () => {
    const demo = JSON.parse(
      await readFile(join(dir.dir, "market", "market.json"), "utf8"),
    ) as object;
    await writeFile(realFile(), JSON.stringify(demo));
    const m = await api<MarketSummaryDto>(s.base, "/api/transfers/market?market=real");
    expect(m.body.available).toBe(false);
    expect(m.body.problem).toMatch(/holds demonstration data/);
  });
});
