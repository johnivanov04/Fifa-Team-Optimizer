/**
 * `datafluxor-market-import` end to end with a mocked fetch and synthetic
 * responses. No request leaves the process.
 */
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CREDIT_COST_HEADER } from "../src/cli/datafluxorHttp.js";
import { planPilot } from "../src/cli/datafluxorMarketImport.js";
import { EXIT_OK, EXIT_USAGE, runCli, type CliIO } from "../src/cli/run.js";
import { clubDoc } from "./fixtures/builders.js";
import { dfCard, dfPage, fixtureLicense } from "./fixtures/datafluxor.js";
import { card, nextTime, withTempDir } from "./fixtures/sync.js";

const KEY = "synthetic-test-key-0123456789";

function license(scopes: string[]): Record<string, unknown> {
  const doc = fixtureLicense({
    licensor: "Synthetic Provider",
    documentRef: "synthetic support response",
    scopes,
  });
  delete doc["fixtureOnly"];
  delete doc["grantedAt"];
  return doc;
}
const MARKET_SCOPES = [
  "api-access",
  "local-storage",
  "derived-metrics",
  "market-candidates",
  "market-prices",
];

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", [CREDIT_COST_HEADER]: "1" },
  });
}

/** Synthetic catalogue pages and price reads. */
function provider(url: string): Response {
  const u = new URL(url);
  if (u.pathname.endsWith("/prices")) {
    const platform = u.searchParams.get("platform");
    const ids = (u.searchParams.get("ea_ids") ?? "").split(",").map(Number);
    return json({
      success: true,
      credit_cost: 1,
      data: {
        items: ids.map((ea_id) => ({
          ea_id,
          card_id: ea_id + 1_000_000,
          market: platform === "pc" ? "pc" : "console",
          price: platform === "pc" ? 25_000 : 20_000,
          observed_at: "2026-12-24T11:59:00.000Z",
          age_seconds: 60,
          pending: false,
        })),
        unresolved: [],
      },
    });
  }
  const pos = u.searchParams.get("pos") ?? "";
  const seed = pos === "" ? 50 : pos.charCodeAt(0);
  const cards = [1, 2].map((k) =>
    dfCard(seed * 10 + k, {
      ea_id: 70_000_000 + seed * 10 + k,
      card_id: 71_000_000 + seed * 10 + k,
      player_id: 60_000 + seed * 10 + k,
      position: pos === "GK" ? "CM" : "CM",
      price: { lowest: 21_000, at: "2026-12-24T10:00:00.000Z" },
      price_pc: null,
      quotes: null,
    }),
  );
  return json(dfPage(cards));
}

interface Harness {
  run: (...argv: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;
  calls: string[];
  dir: string;
  args: string[];
}

async function withMarket(
  respond: (url: string) => Response,
  fn: (h: Harness) => Promise<void>,
  opts: { env?: Record<string, string>; scopes?: string[] } = {},
) {
  await withTempDir(async (dir) => {
    const memory: Record<string, string> = {
      "club.json": JSON.stringify(clubDoc(card(1), card(2), card(3))),
    };
    const calls: string[] = [];
    const out: string[] = [];
    const err: string[] = [];
    let clock = Date.parse("2026-12-24T12:00:00.000Z");
    const io: CliIO = {
      readFile: (p) => (p in memory ? Promise.resolve(memory[p] ?? "") : readFile(p, "utf8")),
      stdout: (t) => out.push(t),
      stderr: (t) => err.push(t),
      now: () => {
        nextTime();
        clock += 1_000;
        return new Date(clock);
      },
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
    await writeFile(
      join(dir, "license.json"),
      JSON.stringify(license(opts.scopes ?? MARKET_SCOPES)),
    );
    expect((await run("import", "club.json", "--expected-total", "3", "--store", store)).code).toBe(
      EXIT_OK,
    );
    const args = [
      "--store",
      store,
      "--license",
      join(dir, "license.json"),
      "--cache-dir",
      join(dir, "datafluxor"),
      "--market-dir",
      join(dir, "market"),
      "--leagues",
      "6001",
    ];
    await fn({ run, calls, dir, args });
  });
}

const ledgerOf = async (dir: string) =>
  JSON.parse(await readFile(join(dir, "datafluxor", "request-ledger.json"), "utf8")) as {
    used: number;
    entries: { outcome: string; path: string }[];
  };

describe("CLI datafluxor-market-import", () => {
  const MAX = planPilot([6001]).maxRequests;

  it("plans without sending: dry run, missing approval, short approval, missing key", async () => {
    await withMarket(provider, async ({ run, calls, args }) => {
      let r = await run("datafluxor-market-import", ...args, "--dry-run");
      expect(r.code).toBe(EXIT_OK);
      expect(r.stdout).toMatch(new RegExp(`hard maximum ${String(MAX)} requests`));
      expect(r.stdout).toMatch(/no request was made/i);
      r = await run("datafluxor-market-import", ...args);
      expect(r.code).toBe(EXIT_USAGE);
      expect(r.stderr).toMatch(new RegExp(`--approve-requests ${String(MAX)}`));
      r = await run("datafluxor-market-import", ...args, "--approve-requests", String(MAX - 1));
      expect(r.code).toBe(EXIT_USAGE);
      expect(r.stderr).toMatch(/does not cover it/);
      expect(calls).toEqual([]);
    });
    await withMarket(
      provider,
      async ({ run, calls, args }) => {
        await run("datafluxor-import", ...args.slice(0, 6), "--init-allowance", "100");
        const r = await run("datafluxor-market-import", ...args, "--approve-requests", String(MAX));
        expect(r.stderr).toMatch(/DATAFLUXOR_API_KEY is not set/);
        expect(calls).toEqual([]);
      },
      { env: {} },
    );
  });

  it("is blocked without the market scopes, or when the plan exceeds the ledger's credits", async () => {
    await withMarket(
      provider,
      async ({ run, calls, args, dir }) => {
        await run("datafluxor-import", ...args.slice(0, 6), "--init-allowance", "100");
        const r = await run("datafluxor-market-import", ...args, "--approve-requests", String(MAX));
        expect(r.stderr).toMatch(/blocked/);
        expect(r.stderr).toMatch(/market-candidates, market-prices/);
        expect(calls).toEqual([]);
        expect((await ledgerOf(dir)).used).toBe(0);
      },
      { scopes: ["api-access", "local-storage", "derived-metrics"] },
    );
    await withMarket(provider, async ({ run, calls, args }) => {
      await run("datafluxor-import", ...args.slice(0, 6), "--init-allowance", String(MAX - 1));
      const r = await run("datafluxor-market-import", ...args, "--approve-requests", String(MAX));
      expect(r.stderr).toMatch(/exceeds|only \d+ credits remain/);
      expect(calls).toEqual([]);
    });
  });

  it("imports within the approved budget, counts every request and saves no artwork or key", async () => {
    await withMarket(provider, async ({ run, calls, args, dir }) => {
      await run("datafluxor-import", ...args.slice(0, 6), "--init-allowance", "100");
      const r = await run("datafluxor-market-import", ...args, "--approve-requests", String(MAX));
      expect(r.code).toBe(EXIT_OK);
      const pages = planPilot([6001]).cardQueries.length;
      // Every page, then one console and one PC batch (fewer than 500 ids).
      expect(calls).toHaveLength(pages + 2);
      expect(calls.every((u) => !u.includes(KEY))).toBe(true);
      expect(calls.some((u) => u.includes("refresh"))).toBe(false);
      const ledger = await ledgerOf(dir);
      expect(ledger.used).toBe(pages + 2);
      expect(ledger.entries.every((e) => e.outcome === "ok")).toBe(true);
      expect(r.stdout).toMatch(/succeeded, 0 failed/);
      expect(r.stdout).toMatch(/Ledger credits remaining: \d+/);

      const market = JSON.parse(await readFile(join(dir, "market", "market.json"), "utf8")) as {
        synthetic: boolean;
        candidates: { price: { source: string; platform: string } }[];
        import: { requestsMade: number };
      };
      expect(market.synthetic).toBe(false);
      expect(market.import.requestsMade).toBe(pages + 2);
      expect(market.candidates.length).toBeGreaterThan(0);
      expect(market.candidates.every((c) => c.price.source === "prices-endpoint")).toBe(true);
      const saved = join(dir, "datafluxor", "market-responses");
      const [importDir] = await readdir(saved);
      const files = await readdir(join(saved, importDir ?? ""));
      expect(files).toHaveLength(pages + 2);
      const text = await readFile(join(saved, importDir ?? "", files[0] ?? ""), "utf8");
      expect(text).not.toContain(KEY);
      expect(text).not.toMatch(/"assets"|"has_image"|"image_url"/);
      expect(text).toMatch(/"query"/);

      // Rebuilding from the saved responses makes no request and yields the same market.
      const before = calls.length;
      const rebuilt = await run(
        "datafluxor-market-import",
        ...args,
        "--from-saved",
        join(saved, importDir ?? ""),
        "--market-dir",
        join(dir, "rebuilt"),
      );
      expect(rebuilt.code).toBe(EXIT_OK);
      expect(calls).toHaveLength(before);
      const again = JSON.parse(await readFile(join(dir, "rebuilt", "market.json"), "utf8")) as {
        candidates: unknown[];
      };
      expect(again.candidates).toEqual(market.candidates);
    });
  });

  it("stops at an authentication error, counts the failed attempt and keeps the previous market", async () => {
    await withMarket(
      () => json({ success: false, error: { code: "UNAUTHORIZED" } }, 401),
      async ({ run, calls, args, dir }) => {
        await run("datafluxor-import", ...args.slice(0, 6), "--init-allowance", "100");
        const previous = JSON.stringify({ marker: "previous valid market" });
        await writeFile(join(dir, "market.json.tmp"), previous);
        const { mkdir, rename } = await import("node:fs/promises");
        await mkdir(join(dir, "market"), { recursive: true });
        await rename(join(dir, "market.json.tmp"), join(dir, "market", "market.json"));
        const r = await run("datafluxor-market-import", ...args, "--approve-requests", String(MAX));
        expect(r.code).not.toBe(EXIT_OK);
        expect(calls).toHaveLength(1);
        expect(r.stdout).toMatch(/0 succeeded, 1 failed/);
        expect(r.stdout).toMatch(/NOT replaced/);
        const ledger = await ledgerOf(dir);
        expect(ledger.used).toBe(1);
        expect(ledger.entries[0]?.outcome).toBe("http-error");
        expect(await readFile(join(dir, "market", "market.json"), "utf8")).toBe(previous);
        const archived = await readdir(join(dir, "market", "imports"));
        expect(archived.some((f) => f.endsWith(".partial.json"))).toBe(true);
      },
    );
  });

  it("stops on a response that does not match the documented schema", async () => {
    await withMarket(
      () => json({ success: true, data: { unexpected: true } }),
      async ({ run, calls, args, dir }) => {
        await run("datafluxor-import", ...args.slice(0, 6), "--init-allowance", "100");
        const r = await run("datafluxor-market-import", ...args, "--approve-requests", String(MAX));
        expect(r.code).not.toBe(EXIT_OK);
        expect(r.stdout).toMatch(/does not match the documented card page schema/);
        expect(calls).toHaveLength(1);
        expect((await ledgerOf(dir)).used).toBe(1);
      },
    );
  });
});
