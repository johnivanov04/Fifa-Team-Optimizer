import { describe, expect, it } from "vitest";
import { enrichPlayer } from "../src/enrichment/enrich.js";
import { MetadataCatalog } from "../src/metadata/catalog.js";
import {
  authorizeImport,
  ImportNotAuthorizedError,
} from "../src/metadata/datafluxor/authorization.js";
import { buildDataFluxorDataset } from "../src/metadata/datafluxor/dataset.js";
import {
  InMemoryBudget,
  runImport,
  type DataFluxorTransport,
} from "../src/metadata/datafluxor/importer.js";
import { planImport, type ImportPlan } from "../src/metadata/datafluxor/planner.js";
import { toLoadedDataset } from "../src/metadata/providers.js";
import {
  dfCard,
  dfDetailEnvelope,
  dfDetailRecord,
  dfPage,
  dfPrices,
  fixtureLicense,
  PROVIDER_CARD_ID_BASE,
} from "./fixtures/datafluxor.js";
import { owned } from "./fixtures/metadata.js";
import { card } from "./fixtures/sync.js";

const NOW = new Date("2026-12-15T12:00:00Z");
const noSleep = () => Promise.resolve();

/** Serves synthetic responses by path prefix and records every request. */
function fixtureTransport(
  routes: (path: string) => { status: number; body: unknown },
  kind: DataFluxorTransport["kind"] = "synthetic-fixture",
) {
  const calls: string[] = [];
  const transport: DataFluxorTransport = {
    kind,
    get: (path) => {
      calls.push(path);
      return Promise.resolve(routes(path));
    },
  };
  return { transport, calls };
}

function authorize(
  plan: ImportPlan,
  strategy: "league-partitions" | "per-card",
  licenseConfig: unknown = fixtureLicense(),
) {
  const s = plan.strategies.find((x) => x.id === strategy);
  return authorizeImport({
    licenseConfig,
    now: NOW,
    transportKind: "synthetic-fixture",
    plannedRequests: s?.requests.upper ?? 0,
    remainingCredits: 990,
  });
}

const twoLeagues = () => owned(card(1), card(2), card(3, { leagueId: 6002 }));

describe("gated DataFluxor importer (synthetic transport only)", () => {
  it("imports via league partitions, keeping only the planned cards", async () => {
    const plan = planImport({ owned: twoLeagues(), now: NOW });
    const auth = authorize(plan, "league-partitions");
    if (!auth.ok) throw new Error(auth.reasons.join());
    const stranger = dfCard(99); // in the league, not in the club
    const { transport, calls } = fixtureTransport((path) =>
      path.includes("league_id=6001")
        ? { status: 200, body: dfPage([dfCard(1), dfCard(2), stranger]) }
        : { status: 200, body: dfPage([dfCard(3, { league_id: 6002 })]) },
    );
    const run = await runImport({
      authorization: auth.authorization,
      plan,
      strategy: "league-partitions",
      transport,
      budget: new InMemoryBudget(990),
      sleep: noSleep,
    });
    expect(calls).toHaveLength(2);
    expect(run).toMatchObject({
      requestsUsed: 2,
      found: [800_001, 800_002, 800_003],
      missing: [],
      truncatedPartitions: [],
      stoppedReason: null,
    });
    expect(run.records).toHaveLength(3);

    // End to end: records → dataset → enrichment.
    const built = buildDataFluxorDataset(run.records, {
      authorization: auth.authorization,
      retrievedAt: NOW,
    });
    const loaded = toLoadedDataset(built.dataset, "df.json");
    if (!loaded.ok) throw new Error("invalid");
    const [p1] = owned(card(1));
    if (!p1) throw new Error("fixture");
    const e = enrichPlayer(p1, new MetadataCatalog([loaded.loaded]));
    expect(e.fields.detailedAttributes.status).toBe("verified");
  });

  it("pages within the plan's limit and reports truncated partitions instead of paging on", async () => {
    const plan = planImport({ owned: owned(card(1)), now: NOW, maxPagesPerPartition: 2 });
    const auth = authorize(plan, "league-partitions");
    if (!auth.ok) throw new Error(auth.reasons.join());
    const { transport, calls } = fixtureTransport((path) => ({
      status: 200,
      body: dfPage(path.includes("offset=100") ? [dfCard(1)] : [dfCard(50)], { total: 250 }),
    }));
    const run = await runImport({
      authorization: auth.authorization,
      plan,
      strategy: "league-partitions",
      transport,
      budget: new InMemoryBudget(990),
      sleep: noSleep,
    });
    expect(calls).toEqual([
      expect.not.stringContaining("offset="),
      expect.stringContaining("&offset=100"),
    ]);
    expect(run.truncatedPartitions).toEqual([6001]);
    expect(run.found).toEqual([800_001]);
  });

  it("resolves ids, then fetches details, for the per-card strategy", async () => {
    const plan = planImport({ owned: owned(card(1), card(2)), now: NOW });
    const auth = authorize(plan, "per-card");
    if (!auth.ok) throw new Error(auth.reasons.join());
    const { transport, calls } = fixtureTransport((path) => {
      if (path.startsWith("/api/v1/fut/prices")) {
        return {
          status: 200,
          body: dfPrices([
            { ea_id: 800_001, card_id: PROVIDER_CARD_ID_BASE + 1 },
            { ea_id: 800_002, card_id: PROVIDER_CARD_ID_BASE + 2 },
          ]),
        };
      }
      const id = Number(path.split("/").pop()) - PROVIDER_CARD_ID_BASE;
      return { status: 200, body: dfDetailEnvelope(dfDetailRecord(id)) };
    });
    const run = await runImport({
      authorization: auth.authorization,
      plan,
      strategy: "per-card",
      transport,
      budget: new InMemoryBudget(990),
      sleep: noSleep,
    });
    expect(calls).toEqual([
      "/api/v1/fut/prices?ea_ids=800001,800002&platform=ps",
      `/api/v1/fut/cards/${PROVIDER_CARD_ID_BASE + 1}`,
      `/api/v1/fut/cards/${PROVIDER_CARD_ID_BASE + 2}`,
    ]);
    expect(run.found).toEqual([800_001, 800_002]);
  });

  it("stops at the first error without retrying", async () => {
    const plan = planImport({ owned: twoLeagues(), now: NOW });
    const auth = authorize(plan, "league-partitions");
    if (!auth.ok) throw new Error(auth.reasons.join());
    const { transport, calls } = fixtureTransport(() => ({ status: 429, body: {} }));
    const run = await runImport({
      authorization: auth.authorization,
      plan,
      strategy: "league-partitions",
      transport,
      budget: new InMemoryBudget(990),
      sleep: noSleep,
    });
    expect(calls).toHaveLength(1);
    expect(run.stoppedReason).toMatch(/HTTP 429.*without retrying/);
    expect(run.missing).toEqual([800_001, 800_002, 800_003]);
  });

  it("stops when the shared budget is exhausted, before sending", async () => {
    const plan = planImport({ owned: twoLeagues(), now: NOW });
    const auth = authorize(plan, "league-partitions");
    if (!auth.ok) throw new Error(auth.reasons.join());
    const { transport, calls } = fixtureTransport(() => ({ status: 200, body: dfPage([]) }));
    const budget = new InMemoryBudget(1);
    const run = await runImport({
      authorization: auth.authorization,
      plan,
      strategy: "league-partitions",
      transport,
      budget,
      sleep: noSleep,
    });
    expect(calls).toHaveLength(1);
    expect(budget.remaining).toBe(0);
    expect(run.stoppedReason).toMatch(/No requests remain/);
  });

  it("spaces requests at least 3.5 s apart", async () => {
    const plan = planImport({ owned: twoLeagues(), now: NOW });
    const auth = authorize(plan, "league-partitions");
    if (!auth.ok) throw new Error(auth.reasons.join());
    const waits: number[] = [];
    const { transport } = fixtureTransport(() => ({ status: 200, body: dfPage([]) }));
    await runImport({
      authorization: auth.authorization,
      plan,
      strategy: "league-partitions",
      transport,
      budget: new InMemoryBudget(990),
      sleep: (ms) => {
        waits.push(ms);
        return Promise.resolve();
      },
    });
    expect(waits).toEqual([3500]);
  });

  it("refuses to run without the gate, or on a transport the token does not cover", async () => {
    const plan = planImport({ owned: owned(card(1)), now: NOW });
    expect(authorize(plan, "league-partitions", null).ok).toBe(false);

    const auth = authorize(plan, "league-partitions");
    if (!auth.ok) throw new Error(auth.reasons.join());
    const { transport, calls } = fixtureTransport(
      () => ({ status: 200, body: dfPage([]) }),
      "network",
    );
    await expect(
      runImport({
        authorization: auth.authorization,
        plan,
        strategy: "league-partitions",
        transport,
        budget: new InMemoryBudget(990),
        sleep: noSleep,
      }),
    ).rejects.toThrow(ImportNotAuthorizedError);
    expect(calls).toEqual([]);

    // A test-only grant cannot authorize a network transport at all.
    const net = authorizeImport({
      licenseConfig: fixtureLicense(),
      now: NOW,
      transportKind: "network",
      plannedRequests: 1,
      remainingCredits: 990,
    });
    expect(net.ok).toBe(false);
  });
});
