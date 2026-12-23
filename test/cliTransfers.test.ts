/**
 * The `transfers` and `market-demo` commands (Phase 7A): synthetic club and
 * synthetic market only; nothing is written except market-demo's --out file.
 */
import { describe, expect, it } from "vitest";
import { EXIT_OK, EXIT_USAGE, runCli, type CliIO } from "../src/cli/run.js";
import { clubDoc, rawGoalkeeper } from "./fixtures/builders.js";
import { card, nextTime, withTempDir } from "./fixtures/sync.js";
import { generateDemoMarket } from "../src/transfers/demoMarket.js";

const NOW = Date.parse("2026-12-22T12:00:00Z");

const OUTFIELD: [number, string][] = [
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
];
const CLUB = clubDoc(
  rawGoalkeeper({ id: 1, assetId: 800_001, resourceId: 800_001 }),
  ...OUTFIELD.map(([n, pos]) => card(n, { preferredPosition: pos, possiblePositions: [pos] })),
);

const market = generateDemoMarket({
  seed: 3,
  size: 120,
  nowEpochMs: NOW,
  platform: "console",
  affiliations: [{ clubId: 5001, leagueId: 6001, nationId: 7001 }],
});

function harness(files: Record<string, unknown>) {
  const out: string[] = [];
  const err: string[] = [];
  const written = new Map<string, string>();
  const io: CliIO = {
    readFile: (path) => {
      const v = files[path];
      return v === undefined
        ? Promise.reject(new Error("ENOENT: no such file"))
        : Promise.resolve(typeof v === "string" ? v : JSON.stringify(v));
    },
    writeFile: (path, text) => {
      written.set(path, text);
      return Promise.resolve();
    },
    stdout: (t) => out.push(t),
    stderr: (t) => err.push(t),
    now: () => new Date(NOW),
  };
  const run = async (...argv: string[]) => {
    out.length = 0;
    err.length = 0;
    const code = await runCli(argv, io);
    return { code, stdout: out.join(""), stderr: err.join("") };
  };
  return { run, written };
}

describe("transfers command", () => {
  it("plans within the budget, labels demonstration data, and reports independently checked results", async () => {
    await withTempDir(async (dir) => {
      const { run } = harness({ "club.json": CLUB, "market.json": market });
      const store = ["--store", dir];
      // The import needs a monotonic clock; the store's own timestamps come from nextTime.
      expect(
        await runCli(["import", "club.json", ...store], {
          readFile: () => Promise.resolve(JSON.stringify(CLUB)),
          stdout: () => undefined,
          stderr: () => undefined,
          now: nextTime,
        }),
      ).toBe(EXIT_OK);
      const text = await run(
        "transfers",
        "--market",
        "market.json",
        "--budget",
        "100000",
        ...store,
      );
      expect(text.code, text.stderr).toBe(EXIT_OK);
      expect(text.stdout).toMatch(/DEMONSTRATION DATA/);
      expect(text.stdout).toMatch(/PROVEN OPTIMAL within the supplied candidates/);
      expect(text.stdout).toMatch(/Independent checks passed/);
      expect(text.stdout).toMatch(/nothing is sold/);

      expect(text.stdout).toMatch(
        /Objective: proven best within the budget; spend: proven cheapest/,
      );
      expect(text.stdout).toMatch(/Search stages:/);
      expect(text.stdout).toMatch(/validation .* total .* of a shared 10\.0 s limit/);

      const planJson = await run(
        "transfers",
        "--market",
        "market.json",
        "--budget",
        "100000",
        "--max-purchases",
        "2",
        "--price-buffer",
        "10",
        "--json",
        ...store,
      );
      expect(planJson.code, planJson.stderr).toBe(EXIT_OK);
      const p = JSON.parse(planJson.stdout) as {
        kind: string;
        market: { synthetic: boolean };
        plan: {
          budget: { priceBuffer: number };
          spend: { coins: number; budgeted: number; purchases: number };
          purchases: { price: number; budgeted: number }[];
          checks: { ok: boolean }[];
        };
        sensitivity: unknown[];
      };
      expect(p.kind).toBe("plan");
      expect(p.market.synthetic).toBe(true);
      expect(p.plan.budget.priceBuffer).toBeCloseTo(0.1, 12);
      expect(p.plan.spend.budgeted).toBeLessThanOrEqual(100_000);
      for (const b of p.plan.purchases) expect(b.budgeted).toBe(Math.ceil(b.price * 1.1 - 1e-9));
      expect(p.plan.spend.purchases).toBeLessThanOrEqual(2);
      expect(p.plan.checks.every((c) => c.ok)).toBe(true);
      expect(p.sensitivity).toHaveLength(3);

      // The frontier is a separate run.
      const json = await run(
        "transfers",
        "--market",
        "market.json",
        "--budget",
        "100000",
        "--max-purchases",
        "2",
        "--frontier",
        "--budgets",
        "0,50000,100000",
        "--json",
        ...store,
      );
      expect(json.code, json.stderr).toBe(EXIT_OK);
      const r = JSON.parse(json.stdout) as {
        kind: string;
        rows: {
          budget: number;
          noGain: boolean;
          dominated: boolean;
          plan: { proposed: { objective: number } | null; spend: { budgeted: number } };
        }[];
      };
      expect(r.kind).toBe("frontier");
      expect(r.rows.map((f) => f.budget)).toEqual([0, 50_000, 100_000]);
      const objs = r.rows.map((f) => f.plan.proposed?.objective ?? -Infinity);
      expect(objs[1]).toBeGreaterThanOrEqual((objs[0] ?? 0) - 1e-6);
      expect(objs[2]).toBeGreaterThanOrEqual((objs[1] ?? 0) - 1e-6);
      expect(r.rows.some((f) => f.dominated)).toBe(false);
      const text2 = await run(
        "transfers",
        "--market",
        "market.json",
        "--budget",
        "100000",
        "--frontier",
        "--budgets",
        "0,100000",
        ...store,
      );
      expect(text2.stdout).toMatch(/average\/10k {2}marginal\/10k/);
      expect(text2.stdout).toMatch(/it need not fall as the budget grows/);
      expect(
        (
          await run(
            "transfers",
            "--market",
            "market.json",
            "--budget",
            "1",
            "--price-buffer",
            "7",
            ...store,
          )
        ).code,
      ).toBe(EXIT_USAGE);

      // Fail closed: missing options, a bad platform, an invalid market.
      expect((await run("transfers", "--budget", "1", ...store)).code).toBe(EXIT_USAGE);
      expect((await run("transfers", "--market", "market.json", ...store)).code).toBe(EXIT_USAGE);
      expect(
        (
          await run(
            "transfers",
            "--market",
            "market.json",
            "--budget",
            "1",
            "--platform",
            "x",
            ...store,
          )
        ).code,
      ).toBe(EXIT_USAGE);
      expect(
        (await run("transfers", "--market", "club.json", "--budget", "1", ...store)).code,
      ).toBe(EXIT_USAGE);
    });
  }, 120_000);
});

describe("market-demo command", () => {
  it("writes only the requested file, marked synthetic", async () => {
    await withTempDir(async (dir) => {
      const { run, written } = harness({ "club.json": CLUB });
      await runCli(["import", "club.json", "--store", dir], {
        readFile: () => Promise.resolve(JSON.stringify(CLUB)),
        stdout: () => undefined,
        stderr: () => undefined,
        now: nextTime,
      });
      const r = await run("market-demo", "--out", "m.json", "--size", "30", "--store", dir);
      expect(r.code, r.stderr).toBe(EXIT_OK);
      expect([...written.keys()]).toEqual(["m.json"]);
      const data = JSON.parse(written.get("m.json") ?? "{}") as {
        synthetic: boolean;
        candidates: unknown[];
      };
      expect(data.synthetic).toBe(true);
      expect(data.candidates).toHaveLength(30);
      expect(r.stdout).toMatch(/DEMONSTRATION DATA/);
      expect((await run("market-demo", "--store", dir)).code).toBe(EXIT_USAGE);
    });
  });
});
