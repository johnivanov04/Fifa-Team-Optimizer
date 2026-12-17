/**
 * `datafluxor-import` end to end with a mocked fetch and synthetic records.
 * No request leaves the process.
 */
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EXIT_OK, EXIT_USAGE, runCli, type CliIO } from "../src/cli/run.js";
import { CREDIT_COST_HEADER } from "../src/cli/datafluxorHttp.js";
import { clubDoc } from "./fixtures/builders.js";
import { dfCard, dfPage, fixtureLicense } from "./fixtures/datafluxor.js";
import { card, nextTime, withTempDir } from "./fixtures/sync.js";

const KEY = "synthetic-test-key-0123456789";

/** A synthetic, non-fixture grant (club-scoped scopes only), as a real config would be. */
const LICENSE = fixtureLicense({
  fixtureOnly: undefined,
  licensor: "Synthetic Provider",
  documentRef: "synthetic support response",
  supportReference: "SYN-0001",
  grantedAt: undefined,
});

function cleaned(doc: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(doc).filter(([, v]) => v !== undefined));
}

interface Harness {
  run: (...argv: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;
  calls: string[];
  dir: string;
  args: string[];
}

async function withImport(
  respond: (url: string) => Response,
  fn: (h: Harness) => Promise<void>,
  opts: { env?: Record<string, string> } = {},
) {
  await withTempDir(async (dir) => {
    const memory: Record<string, string> = {
      "club.json": JSON.stringify(clubDoc(card(1), card(2), card(3, { leagueId: 6002 }))),
    };
    const calls: string[] = [];
    const out: string[] = [];
    const err: string[] = [];
    const io: CliIO = {
      readFile: (p) => (p in memory ? Promise.resolve(memory[p] ?? "") : readFile(p, "utf8")),
      stdout: (t) => out.push(t),
      stderr: (t) => err.push(t),
      now: nextTime,
      datafluxor: {
        env: opts.env ?? { DATAFLUXOR_API_KEY: KEY },
        sleep: () => Promise.resolve(),
        fetch: (input: string | URL | Request) => {
          const url = input instanceof Request ? input.url : input.toString();
          calls.push(url);
          return Promise.resolve(respond(url));
        },
      },
    };
    const run = async (...argv: string[]) => {
      out.length = 0;
      err.length = 0;
      const code = await runCli(argv, io);
      return { code, stdout: out.join(""), stderr: err.join("") };
    };
    const store = join(dir, "snapshots");
    const license = join(dir, "license.json");
    await writeFile(license, JSON.stringify(cleaned(LICENSE)));
    expect((await run("import", "club.json", "--expected-total", "3", "--store", store)).code).toBe(
      EXIT_OK,
    );
    const args = [
      "--store",
      store,
      "--license",
      license,
      "--cache-dir",
      join(dir, "datafluxor"),
      "--metadata-dir",
      join(dir, "metadata"),
    ];
    await fn({ run, calls, dir, args });
  });
}

function page(url: string): Response {
  const league = new URL(url).searchParams.get("league_id");
  const cards =
    league === "6001"
      ? [dfCard(1), dfCard(2), dfCard(99)] // 99 is not owned: never cached
      : [dfCard(3, { league_id: 6002, league: "Second League" })];
  return new Response(JSON.stringify(dfPage(cards)), {
    status: 200,
    headers: { "content-type": "application/json", [CREDIT_COST_HEADER]: "1" },
  });
}

describe("CLI datafluxor-import", () => {
  it("makes no request without a ledger, an approval covering the plan, or a key", async () => {
    await withImport(page, async ({ run, calls, args }) => {
      let r = await run("datafluxor-import", ...args, "--approve-requests", "10");
      expect(r.code).not.toBe(EXIT_OK);
      expect(r.stderr).toMatch(/No request ledger/);

      expect((await run("datafluxor-import", ...args, "--init-allowance", "990")).code).toBe(
        EXIT_OK,
      );
      r = await run("datafluxor-import", ...args);
      expect(r.code).toBe(EXIT_USAGE);
      expect(r.stderr).toMatch(/--approve-requests \d+/);

      r = await run("datafluxor-import", ...args, "--approve-requests", "1");
      expect(r.code).toBe(EXIT_USAGE);
      expect(r.stderr).toMatch(/does not cover it/);
      expect(calls).toEqual([]);
    });
    await withImport(
      page,
      async ({ run, calls, args }) => {
        await run("datafluxor-import", ...args, "--init-allowance", "990");
        const r = await run("datafluxor-import", ...args, "--approve-requests", "10");
        expect(r.stderr).toMatch(/DATAFLUXOR_API_KEY is not set/);
        expect(calls).toEqual([]);
      },
      { env: {} },
    );
  });

  it("is blocked by the license gate without a grant, and for a test-only grant", async () => {
    await withImport(page, async ({ run, calls, args, dir }) => {
      await run("datafluxor-import", ...args, "--init-allowance", "990");
      await writeFile(join(dir, "license.json"), JSON.stringify(fixtureLicense()));
      const r = await run("datafluxor-import", ...args, "--approve-requests", "10");
      expect(r.stderr).toMatch(/blocked/);
      expect(r.stderr).toMatch(/fixtureOnly/);
      const missing = args.map((a) => (a.endsWith("license.json") ? join(dir, "none.json") : a));
      expect(
        (await run("datafluxor-import", ...missing, "--approve-requests", "10")).stderr,
      ).toMatch(/blocked/);
      expect(calls).toEqual([]);
    });
  });

  it("imports club-scoped records, writes the dataset, and reuses the cache next time", async () => {
    await withImport(page, async ({ run, calls, args, dir }) => {
      await run("datafluxor-import", ...args, "--init-allowance", "990");
      const plan = JSON.parse((await run("import-plan", ...args.slice(0, 6), "--json")).stdout) as {
        plan: { strategies: { id: string; requests: { upper: number } }[] };
        ledger: { remaining: number };
        networkImportAvailable: boolean;
      };
      expect(plan.ledger.remaining).toBe(990);
      expect(plan.networkImportAvailable).toBe(true);
      const upper = plan.plan.strategies.find((s) => s.id === "league-partitions")?.requests.upper;
      expect(upper).toBeGreaterThan(0);

      const r = await run("datafluxor-import", ...args, "--approve-requests", String(upper));
      expect(r.stderr).toBe("");
      expect(r.code).toBe(EXIT_OK);
      expect(calls).toHaveLength(2);
      expect(r.stdout).toMatch(/Found 3\/3/);
      expect(r.stdout).toMatch(/Ledger credits remaining: 988/);

      const cache = JSON.parse(await readFile(join(dir, "datafluxor", "records.json"), "utf8")) as {
        records: { resourceId: number; record: Record<string, unknown> }[];
      };
      expect(cache.records.map((x) => x.resourceId)).toEqual([800_001, 800_002, 800_003]);
      // Prices and artwork references never enter the cache.
      expect(JSON.stringify(cache)).not.toMatch(/price|image_url|has_image|assets|quotes/);

      const dataset = JSON.parse(
        await readFile(join(dir, "metadata", "datafluxor.json"), "utf8"),
      ) as {
        provenance: { sourceId: string; license: string };
        codes: { league?: { code: number; label: string }[] };
      };
      expect(dataset.provenance.sourceId).toBe("datafluxor");
      expect(dataset.provenance.license).toMatch(/SYN-0001|synthetic support response/);
      expect(dataset.codes.league?.map((l) => [l.code, l.label])).toEqual([
        [6001, "Synthetic League"],
        [6002, "Second League"],
      ]);

      const saved = await readFile(join(dir, "datafluxor", "responses", "000001.json"), "utf8");
      expect(saved).not.toContain(KEY);
      // Saved copies are club-scoped: card 99 (not owned), prices and artwork are dropped.
      const savedDoc = JSON.parse(saved) as {
        body: { data: { cards: { ea_id: number }[]; returned: number } };
        clubScoped: { keptRecords: number; droppedRecords: number };
      };
      expect(savedDoc.body.data.cards.map((c) => c.ea_id)).toEqual([800_001, 800_002]);
      expect(savedDoc.body.data.returned).toBe(3);
      expect(savedDoc.clubScoped).toEqual({ keptRecords: 2, droppedRecords: 1 });
      expect(saved).not.toMatch(/price|image_url|has_image|"assets"|quotes/);
      const ledger = await readFile(join(dir, "datafluxor", "request-ledger.json"), "utf8");
      expect(ledger).not.toContain(KEY);

      // Second run: everything is cached and fresh, so nothing is requested.
      const again = await run("datafluxor-import", ...args, "--approve-requests", "5");
      expect(again.code).toBe(EXIT_OK);
      expect(again.stdout).toMatch(/Nothing to fetch/);
      expect(calls).toHaveLength(2);
    });
  });

  it("stops on an authentication error without retrying", async () => {
    await withImport(
      () => new Response(JSON.stringify({ success: false }), { status: 401 }),
      async ({ run, calls, args, dir }) => {
        await run("datafluxor-import", ...args, "--init-allowance", "990");
        const r = await run("datafluxor-import", ...args, "--approve-requests", "10");
        expect(r.code).not.toBe(EXIT_OK);
        expect(r.stdout).toMatch(/HTTP 401/);
        expect(calls).toHaveLength(1);
        const ledger = JSON.parse(
          await readFile(join(dir, "datafluxor", "request-ledger.json"), "utf8"),
        ) as { used: number };
        expect(ledger.used).toBe(1);
      },
    );
  });

  it("rebuilds from saved responses with no request, caching only owned cards", async () => {
    await withImport(page, async ({ run, calls, args, dir }) => {
      const saved = join(dir, "saved.json");
      await writeFile(
        saved,
        JSON.stringify({
          at: "2026-12-14T10:00:00.000Z",
          status: 200,
          json: dfPage([dfCard(1), dfCard(99)]),
        }),
      );
      const r = await run("datafluxor-import", ...args, "--from-saved", saved);
      expect(r.code).toBe(EXIT_OK);
      expect(r.stdout).toMatch(/Cached 1 new/);
      expect(r.stdout).toMatch(/1 record\(s\) for cards you do not own were not cached/);
      expect(r.stdout).toMatch(/Requests made: 0/);
      expect(calls).toEqual([]);
      const cache = JSON.parse(await readFile(join(dir, "datafluxor", "records.json"), "utf8")) as {
        records: { resourceId: number; retrievedAt: string; origin: string }[];
      };
      expect(cache.records).toEqual([
        expect.objectContaining({
          resourceId: 800_001,
          retrievedAt: "2026-12-14T10:00:00.000Z",
          origin: "saved:saved.json",
        }),
      ]);
      // The saved-response path needs a grant too.
      await writeFile(join(dir, "license.json"), JSON.stringify({ provider: "datafluxor" }));
      expect((await run("datafluxor-import", ...args, "--from-saved", saved)).stderr).toMatch(
        /blocked/,
      );
    });
  });
});
