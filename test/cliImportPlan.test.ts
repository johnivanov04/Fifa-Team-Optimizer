import { describe, expect, it } from "vitest";
import { EXIT_OK, EXIT_USAGE, runCli, type CliIO } from "../src/cli/run.js";
import { DEFAULT_LICENSE_PATH } from "../src/metadata/datafluxor/license.js";
import { clubDoc } from "./fixtures/builders.js";
import { fixtureLicense } from "./fixtures/datafluxor.js";
import { cardMeta, datasetDoc, provenance } from "./fixtures/metadata.js";
import { card, nextTime, withTempDir } from "./fixtures/sync.js";

function harness(files: Record<string, unknown>) {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIO = {
    readFile: (path) => {
      const v = files[path];
      return v === undefined
        ? Promise.reject(new Error("ENOENT: no such file"))
        : Promise.resolve(typeof v === "string" ? v : JSON.stringify(v));
    },
    stdout: (t) => out.push(t),
    stderr: (t) => err.push(t),
    now: nextTime,
  };
  return async (...argv: string[]) => {
    out.length = 0;
    err.length = 0;
    const code = await runCli(argv, io);
    return { code, stdout: out.join(""), stderr: err.join("") };
  };
}

const FILES: Record<string, unknown> = {
  "club.json": clubDoc(card(1), card(2), card(3, { leagueId: 6002 })),
  "catalogue.json": { total: 21_000, byGroup: { gold: 2500, promo: 1400, icon: 380, hero: 250 } },
  "bad-catalogue.json": { total: -1 },
  // A real-provider cache covering card 1 (fresh: same day as the test clock).
  "cache.json": datasetDoc({
    provenance: provenance({ sourceId: "datafluxor", retrievedAt: "2026-11-01T00:00:00Z" }),
    cards: [cardMeta(1)],
  }),
  // A synthetic dataset must never count as cache.
  "synthetic.json": datasetDoc({
    provenance: provenance({ sourceId: "datafluxor-synthetic" }),
    cards: [cardMeta(2)],
  }),
  "test-license.json": fixtureLicense(),
};

async function withClub(fn: (run: ReturnType<typeof harness>, store: string[]) => Promise<void>) {
  await withTempDir(async (dir) => {
    const run = harness(FILES);
    const store = ["--store", dir];
    expect((await run("import", "club.json", "--expected-total", "3", ...store)).code).toBe(
      EXIT_OK,
    );
    await fn(run, store);
  });
}

describe("CLI import-plan", () => {
  it("prints an offline plan and a blocked license gate by default", async () => {
    await withClub(async (run, store) => {
      const r = await run("import-plan", ...store, "--remaining-credits", "990");
      expect(r.code).toBe(EXIT_OK);
      expect(r.stdout).toContain("To fetch:                3");
      expect(r.stdout).toContain("League partitions:       2");
      expect(r.stdout).toContain("Recommended: league-partitions.");
      expect(r.stdout).toContain("fits");
      expect(r.stdout).toContain(
        "GET /api/v1/fut/cards?league_id=6001&min_rating=84&max_rating=84",
      );
      expect(r.stdout).toContain("License gate: BLOCKED");
      expect(r.stdout).toContain("No license configuration found");
      expect(r.stdout).toContain("makes no API requests");
    });
  });

  it("reports JSON with zero requests made and no network import", async () => {
    await withClub(async (run, store) => {
      const r = await run("import-plan", ...store, "--json");
      const body = JSON.parse(r.stdout) as Record<string, unknown>;
      expect(body).toMatchObject({
        requestsMade: 0,
        networkImportAvailable: false,
        license: { allowed: false },
        plan: { counts: { toFetch: 3 }, recommended: "league-partitions" },
      });
    });
  });

  it("uses real DataFluxor datasets as cache, never synthetic ones", async () => {
    await withClub(async (run, store) => {
      const r = await run(
        "import-plan",
        ...store,
        "--metadata",
        "cache.json",
        "--metadata",
        "synthetic.json",
        "--max-age-days",
        "3650",
        "--json",
      );
      const body = JSON.parse(r.stdout) as { plan: { counts: Record<string, number> } };
      expect(body.plan.counts).toMatchObject({ cachedFresh: 1, toFetch: 2 });
    });
  });

  it("keeps a test-only license blocked for real imports", async () => {
    await withClub(async (run, store) => {
      const r = await run("import-plan", ...store, "--license", "test-license.json");
      expect(r.stdout).toContain("License gate: BLOCKED");
      expect(r.stdout).toContain("test-only");
    });
  });

  it("estimates bulk strategies from catalogue counts but does not recommend them", async () => {
    await withClub(async (run, store) => {
      const r = await run("import-plan", ...store, "--catalogue", "catalogue.json");
      expect(r.stdout).toMatch(
        /full-catalogue\s+210\s+all cards\s+\[needs catalogue-mirror scope\]/,
      );
      expect(r.stdout).toMatch(/gold-and-special\s+46\s+partial/);
      expect(r.stdout).toContain("Recommended: league-partitions.");
    });
  });

  it("rejects bad options and inputs", async () => {
    await withClub(async (run, store) => {
      expect((await run("import-plan", ...store, "--catalogue", "bad-catalogue.json")).code).toBe(
        EXIT_USAGE,
      );
      expect((await run("import-plan", ...store, "--catalogue", "missing.json")).code).toBe(
        EXIT_USAGE,
      );
      expect((await run("import-plan", ...store, "--max-pages", "0")).code).toBe(EXIT_USAGE);
      expect((await run("import-plan", ...store, "extra")).code).toBe(EXIT_USAGE);
      expect((await run("import-plan", ...store, "--limit", "3")).code).toBe(EXIT_USAGE);
    });
  });

  it("documents the command and the default license path", async () => {
    const r = await harness({})("--help");
    expect(r.stdout).toContain("import-plan");
    expect(r.stdout).toContain(DEFAULT_LICENSE_PATH);
  });
});
