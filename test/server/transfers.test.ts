/**
 * Transfers through the API (Phase 7A), with a synthetic club and the
 * synthetic demonstration market: plans are hypothetical (the snapshot, the
 * results and the squads are untouched), agree with the lineup optimizer on
 * the owned-only XI, and are labelled as demonstration data.
 */
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type {
  JobDto,
  MarketSummaryDto,
  OptimizeRequestDto,
  ResultRecordDto,
  SavedTransferPlanDto,
  SavedTransferPlanSummaryDto,
  TransferRequestDto,
  TransferViewDto,
} from "../../src/server/api.js";
import type { FrontierRun, TransferRun } from "../../src/transfers/plan.js";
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
  maxPurchases: 3,
  platform: "console",
  maxPriceAgeHours: 24,
  stalePolicy: "flag",
  task: "plan",
  priceBufferPct: 0,
  timeLimitMs: 60_000,
};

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

async function run(over: Partial<TransferRequestDto>): Promise<TransferViewDto> {
  const job = await finished(
    await api<JobDto>(s.base, "/api/transfers", { body: { ...REQ, ...over } }),
  );
  expect(job.state, job.error ?? "").toBe("finished");
  if (!job.transfer) throw new Error("no transfer view");
  return job.transfer;
}

async function plan(over: Partial<TransferRequestDto> = {}): Promise<TransferViewDto<TransferRun>> {
  const v = await run({ ...over, task: "plan" });
  if (v.run.kind !== "plan") throw new Error("expected a plan run");
  return { ...v, run: v.run };
}

async function frontier(
  over: Partial<TransferRequestDto> = {},
): Promise<TransferViewDto<FrontierRun>> {
  const v = await run({ timeLimitMs: 240_000, ...over, task: "frontier" });
  if (v.run.kind !== "frontier") throw new Error("expected a frontier run");
  return { ...v, run: v.run };
}

async function hashDir(path: string): Promise<string> {
  const h = createHash("sha256");
  for (const n of (await readdir(path)).sort()) {
    h.update(n);
    h.update(await readFile(join(path, n)));
  }
  return h.digest("hex");
}

const raw = enhancedRawClub({ size: 60, seed: 41 });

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

describe("transfers through the API", () => {
  it("fails closed without market data", async () => {
    const m = await api<MarketSummaryDto>(s.base, "/api/transfers/market?platform=console");
    expect(m.body.available).toBe(false);
    expect(m.body.problem).toMatch(/No market data/);
    const r = await api(s.base, "/api/transfers", { body: REQ });
    expect(r.status).toBe(409);
  });

  it("writes a demonstration market that says it is synthetic", async () => {
    const r = await api<MarketSummaryDto>(s.base, "/api/transfers/demo-market", {
      body: { snapshotId: null, platform: "console", size: 300 },
    });
    expect(r.status).toBe(201);
    expect(r.body.synthetic).toBe(true);
    expect(r.body.source).toMatch(/Synthetic demonstration/);
    expect(r.body.accepted).toBeGreaterThan(200);
    expect(r.body.otherPlatform).toBeGreaterThan(0);
    expect(r.body.rejected).toBe(0);
    const pc = await api<MarketSummaryDto>(s.base, "/api/transfers/market?platform=pc");
    expect(pc.body.accepted).toBe(r.body.otherPlatform);
    const strict = await api<MarketSummaryDto>(
      s.base,
      "/api/transfers/market?platform=console&maxPriceAgeHours=12&stalePolicy=exclude",
    );
    expect(strict.body.excludedStale).toBeGreaterThan(0);
    expect(strict.body.accepted + strict.body.excludedStale).toBe(r.body.accepted);
  });

  it("plans are hypothetical, verified, labelled, and agree with the lineup optimizer", async () => {
    const snapDir = join(dir.dir, "snapshots");
    const before = await hashDir(snapDir);
    const v = await plan();
    const p = v.run.plan;
    expect(p.status).toBe("optimal");
    expect(p.proof).toEqual({ objective: "proven", cheapest: "proven" });
    expect(p.source).toBe("search");
    // Stage timing is reported, within the one shared limit.
    expect(p.phases.ownedOnly?.limitMs).toBeGreaterThan(0);
    expect(p.phases.maximize?.wallMs).toBeGreaterThan(0);
    expect(p.phases.cheapest).not.toBeNull();
    expect(p.timing.limitMs).toBe(REQ.timeLimitMs);
    expect(p.timing.totalMs).toBeLessThanOrEqual(REQ.timeLimitMs);
    expect(p.checks.length).toBeGreaterThan(8);
    expect(p.checks.every((c) => c.ok)).toBe(true);
    expect(p.spend.coins).toBeLessThanOrEqual(REQ.budget);
    expect(p.spend.purchases).toBeLessThanOrEqual(REQ.maxPurchases);
    expect(p.purchases.length).toBeGreaterThan(0);
    for (const b of p.purchases) {
      expect(b.key).toBeLessThan(0);
      const c = v.candidates[String(b.key)];
      expect(c?.name).toMatch(/^Demo Player/);
      expect(c?.price.kind).toBe("quoted");
      expect(c?.price.coins).toBe(b.price);
      expect(c?.price.platform).toBe("console");
    }
    expect(v.notes.join(" ")).toMatch(/DEMONSTRATION DATA/);
    expect(v.notes.join(" ")).toMatch(/not the whole transfer market/);
    expect(v.notes.join(" ")).toMatch(/nothing is sold/);
    // Owned cards of both XIs are described; purchases never pose as owned items.
    for (const sl of p.original?.slots ?? []) expect(v.cards[String(sl.itemId)]).toBeDefined();
    expect(v.run.sensitivity.map((x) => x.increase)).toEqual([0.1, 0.2, 0.3]);

    // The owned-only XI equals the ordinary optimizer's best lineup with the same settings.
    const opt: OptimizeRequestDto = {
      snapshotId: null,
      formationIds: ["4-3-3"],
      allowUnverified: false,
      profileId: "balanced",
      objective: "balanced",
      chemistryWeight: 5,
      minChemistry: 0,
      includeActiveLoans: false,
      lockedItems: [],
      excludedItems: [],
      positionLocks: [],
      manager: null,
      count: 1,
      timeLimitMs: 30_000,
      strictChemistry: false,
      scoringMode: "baseline",
    };
    const lineupJob = await finished(await api<JobDto>(s.base, "/api/optimize", { body: opt }));
    const record = (await api<ResultRecordDto>(s.base, `/api/results/${lineupJob.id}`)).body;
    expect(p.original?.objective).toBeCloseTo(record.lineups[0]?.original.objective ?? NaN, 9);

    // Nothing about the owned club changed; the transfer job is no lineup result.
    expect(await hashDir(snapDir)).toBe(before);
    const results = (await api<{ id: string }[]>(s.base, "/api/results")).body;
    expect(results.some((r) => r.id === v.jobId)).toBe(false);

    // Saving keeps it as a hypothetical plan, apart from squads.
    const saved = await api<SavedTransferPlanDto>(s.base, "/api/transfer-plans", {
      body: { name: "Demo plan", jobId: v.jobId },
    });
    expect(saved.status).toBe(201);
    expect(saved.body.hypothetical).toBe(true);
    const list = (await api<SavedTransferPlanSummaryDto[]>(s.base, "/api/transfer-plans")).body;
    expect(list.map((x) => [x.name, x.synthetic, x.coins])).toEqual([
      ["Demo plan", true, p.spend.coins],
    ]);
    const again = await api<SavedTransferPlanDto>(s.base, `/api/transfer-plans/${saved.body.id}`);
    expect(again.body.view.run.plan.spend).toEqual(p.spend);
    expect((await api<unknown[]>(s.base, "/api/squads")).body).toEqual([]);
    expect(await hashDir(snapDir)).toBe(before);
    const del = await api(s.base, `/api/transfer-plans/${saved.body.id}`, { method: "DELETE" });
    expect(del.status).toBe(204);
  }, 240_000);

  it("the budget frontier is its own job: monotone, independent of a plan, not savable", async () => {
    // Progress names the stage while it runs.
    const start = await api<JobDto>(s.base, "/api/transfers", {
      body: { ...REQ, task: "frontier", timeLimitMs: 240_000 },
    });
    expect(start.status).toBe(202);
    const labels = new Set<string>();
    const done = await until(
      async () => {
        const r = await api<JobDto>(s.base, `/api/jobs/${start.body.id}`);
        if (r.body.progress?.stage) labels.add(r.body.progress.stage.label);
        return ["finished", "cancelled", "failed", "terminated"].includes(r.body.state)
          ? r.body
          : undefined;
      },
      300_000,
      20,
    );
    expect(done.state).toBe("finished");
    expect([...labels].some((l) => /^Budget [\d,]+: /.test(l))).toBe(true);
    const f = await frontier();
    const rows = f.run.rows;
    expect(rows.map((r) => r.budget)).toEqual([
      0, 25_000, 50_000, 100_000, 150_000, 250_000, 500_000, 1_000_000,
    ]);
    expect(f.run.notComputed).toEqual([]);
    let prev = -Infinity;
    for (const r of rows) {
      const obj = r.plan.proposed?.objective ?? -Infinity;
      expect(obj).toBeGreaterThanOrEqual(prev - 1e-6);
      expect(r.plan.spend.budgeted).toBeLessThanOrEqual(r.budget);
      expect(r.dominated).toBe(false);
      prev = obj;
    }
    expect(rows[0]?.plan.spend.coins).toBe(0);
    // The same budget planned on its own reaches the same (proven) objective.
    const p = (await plan()).run.plan;
    const row = rows.find((r) => r.budget === REQ.budget);
    if (row?.plan.status === "optimal" && p.status === "optimal")
      expect(row.plan.proposed?.objective).toBeCloseTo(p.proposed?.objective ?? NaN, 6);
    const save = await api(s.base, "/api/transfer-plans", {
      body: { name: "Frontier", jobId: f.jobId },
    });
    expect(save.status).toBe(400);
    // A single plan may not use a frontier's longer limit.
    const long = await api(s.base, "/api/transfers", {
      body: { ...REQ, timeLimitMs: 240_000 },
    });
    expect(long.status).toBe(400);
  }, 400_000);

  it("a price buffer is enforced on rounded-up prices; quotes stay unchanged", async () => {
    const v = await plan({ priceBufferPct: 10 });
    const p = v.run.plan;
    expect(p.budget.priceBuffer).toBeCloseTo(0.1, 12);
    expect(p.checks.every((c) => c.ok)).toBe(true);
    for (const b of p.purchases) {
      expect(v.candidates[String(b.key)]?.price.coins).toBe(b.price);
      expect(b.budgeted).toBe(Math.ceil(Math.round(b.price * 1.1 * 1e6) / 1e6));
    }
    expect(p.spend.coins).toBe(p.purchases.reduce((n, b) => n + b.price, 0));
    expect(p.spend.budgeted).toBe(p.purchases.reduce((n, b) => n + b.budgeted, 0));
    expect(p.spend.budgeted).toBeLessThanOrEqual(REQ.budget);
    expect(p.spend.remaining).toBe(REQ.budget - p.spend.budgeted);
    expect(v.notes.join(" ")).toMatch(/Safety buffer 10%/);
  });

  it("zero budget spends nothing and keeps the owned XI", async () => {
    const v = await plan({ budget: 0 });
    expect(v.run.plan.purchases).toEqual([]);
    expect(v.run.plan.change.objective).toBeCloseTo(0, 9);
    expect(v.run.plan.proof.cheapest).toBe("nothing-bought");
    expect(v.run.plan.phases.cheapest).toBeNull();
  });

  it("keeps locked owned cards and the purchase limit", async () => {
    const first = await plan();
    const keep = first.run.plan.displaced[0];
    if (keep === undefined) return;
    const v = await plan({ lockedItems: [keep], maxPurchases: 1 });
    expect(v.run.plan.proposed?.slots.some((x) => x.itemId === keep)).toBe(true);
    expect(v.run.plan.spend.purchases).toBeLessThanOrEqual(1);
  });

  it("enhanced scoring reuses the frozen reference for candidates", async () => {
    const v = await plan({ scoringMode: "enhanced-conservative" });
    expect(v.run.plan.status).toBe("optimal");
    expect(v.scoring.referenceId).toMatch(/^ref-/);
    expect(v.notes.join(" ")).toMatch(/was not rebuilt for the candidates/);
    expect(v.run.plan.checks.every((c) => c.ok)).toBe(true);
  });

  it("never replaces a market file that is not demonstration data", async () => {
    const file = join(dir.dir, "market", "market.json");
    const data = JSON.parse(await readFile(file, "utf8")) as { synthetic: boolean };
    await writeFile(file, JSON.stringify({ ...data, synthetic: false, source: "test quotes" }));
    const r = await api(s.base, "/api/transfers/demo-market", {
      body: { snapshotId: null, platform: "console", size: 50 },
    });
    expect(r.status).toBe(409);
    // Nor is it used as the demonstration market (Phase 7B-A: the markets never stand in for each other).
    const notDemo = await api<MarketSummaryDto>(s.base, "/api/transfers/market");
    expect(notDemo.body.available).toBe(false);
    expect(notDemo.body.problem).toMatch(/does not hold demonstration data/);
    const refused = await api(s.base, "/api/transfers", { body: { ...REQ, budget: 50_000 } });
    expect(refused.status).toBe(409);
    await writeFile(file, "{not json");
    const m = await api<MarketSummaryDto>(s.base, "/api/transfers/market");
    expect(m.body.available).toBe(false);
  });

  it("rejects bad requests", async () => {
    for (const body of [
      { ...REQ, budget: -1 },
      { ...REQ, maxPurchases: 12 },
      { ...REQ, platform: "mobile" },
      { ...REQ, objective: "chemistry-adjusted" },
      { ...REQ, stylePolicy: "optimize" },
    ]) {
      const r = await api(s.base, "/api/transfers", { body });
      expect(r.status).toBe(400);
    }
  });
});
