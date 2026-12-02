import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EXIT_IMPORT_ERRORS, EXIT_OK, EXIT_USAGE, runCli, type CliIO } from "../src/cli/run.js";
import { clubDoc } from "./fixtures/builders.js";
import { card, nextTime, withTempDir } from "./fixtures/sync.js";

function harness(files: Record<string, unknown>, extra: Partial<CliIO> = {}) {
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
    ...extra,
  };
  const run = async (...argv: string[]) => {
    out.length = 0;
    err.length = 0;
    const code = await runCli(argv, io);
    return { code, stdout: out.join(""), stderr: err.join("") };
  };
  return { run };
}

const v1 = clubDoc(card(1), card(2, { rating: 84 }), card(3));
const v2 = clubDoc(card(1), card(2, { rating: 86 }), card(4));

describe("CLI import / snapshots / compare / status", () => {
  it("runs a full workflow", async () => {
    await withTempDir(async (dir) => {
      const { run } = harness({ "v1.json": v1, "v2.json": v2, "partial.json": clubDoc(card(1)) });
      const store = ["--store", dir];

      const never = await run("status", ...store);
      expect(never.code).toBe(EXIT_OK);
      expect(never.stdout).toContain("NEVER SYNCED");
      expect(never.stdout).toContain("live synchronization with EA is not available");

      const imp1 = await run("import", "v1.json", "--expected-total", "3", ...store);
      expect(imp1.code).toBe(EXIT_OK);
      expect(imp1.stdout).toContain("Outcome:       SUCCEEDED");
      expect(imp1.stdout).toContain("complete (3 of 3)");
      expect(imp1.stdout).toContain("now the latest complete snapshot");

      const imp2 = await run("import", "partial.json", "--expected-total", "3", ...store);
      expect(imp2.code).toBe(EXIT_OK);
      expect(imp2.stdout).toContain("not confirmed complete");
      expect(imp2.stdout).toContain("Latest complete snapshot remains");

      const imp3 = await run("import", "v2.json", "--expected-total", "3", ...store);
      expect(imp3.code).toBe(EXIT_OK);

      const list = await run("snapshots", ...store);
      expect(list.stdout.match(/^\* /gm)).toHaveLength(2);
      expect(list.stdout).toContain("partial (1 of 3, 2 missing)");

      const cmp = await run("compare", "latest-complete", "latest", ...store);
      expect(cmp.code).toBe(EXIT_OK);
      expect(cmp.stdout).toContain("Unchanged: 3"); // same snapshot compared with itself

      const [id1 = "", id2 = "", id3 = ""] = (await readdir(dir))
        .map((f) => f.replace(/\.json$/, ""))
        .sort();
      const full = await run("compare", id1, id3, ...store);
      expect(full.stdout).toContain("Removals: CONFIRMED");
      expect(full.stdout).toMatch(/Newly acquired \(1\)\n {2}item 4 /);
      expect(full.stdout).toMatch(/Removed \(1\)\n {2}item 3 /);
      expect(full.stdout).toContain("rating: 84 -> 86");

      const toPartial = await run("compare", id1, id2, ...store);
      expect(toPartial.stdout).toContain("Removals: NOT CONFIRMED");
      expect(toPartial.stdout).toContain("Not seen in target (status unknown) (2)");
      expect(toPartial.stdout).not.toMatch(/^Removed/m);

      const status = await run("status", ...store);
      expect(status.stdout).toContain("COMPLETE (latest import is a confirmed full club)");
    });
  });

  it("emits JSON for every command", async () => {
    await withTempDir(async (dir) => {
      const { run } = harness({ "v1.json": v1 });
      const imp = await run("import", "v1.json", "--store", dir, "--json");
      const parsed = JSON.parse(imp.stdout) as {
        complete: boolean;
        liveSync: boolean;
        snapshot: { id: string };
      };
      expect(parsed).toMatchObject({ complete: false, liveSync: false });
      expect(parsed).not.toHaveProperty("snapshot.players");

      const list = JSON.parse((await run("snapshots", "--store", dir, "--json")).stdout) as {
        snapshots: unknown[];
      };
      expect(list.snapshots).toHaveLength(1);

      const status = JSON.parse((await run("status", "--store", dir, "--json")).stdout) as {
        state: string;
        liveSyncAvailable: boolean;
      };
      expect(status).toMatchObject({ state: "partial", liveSyncAvailable: false });

      const cmp = JSON.parse(
        (await run("compare", parsed.snapshot.id, "latest", "--store", dir, "--json")).stdout,
      ) as { unchangedCount: number; removalsConfirmed: boolean };
      expect(cmp).toMatchObject({ unchangedCount: 3, removalsConfirmed: false });
    });
  });

  it("records a failed import and exits 1", async () => {
    await withTempDir(async (dir) => {
      const { run } = harness({});
      const r = await run("import", "missing.json", "--store", dir);
      expect(r.code).toBe(EXIT_IMPORT_ERRORS);
      expect(r.stdout).toContain("Outcome:       FAILED");
      expect(r.stdout).toContain("SOURCE_UNAVAILABLE");
      expect((await run("status", "--store", dir)).stdout).toContain("LAST ATTEMPT FAILED");
    });
  });

  it("records an import cancelled by the user as interrupted", async () => {
    await withTempDir(async (dir) => {
      const controller = new AbortController();
      controller.abort();
      const { run } = harness({ "v1.json": v1 }, { signal: controller.signal });
      const r = await run("import", "v1.json", "--store", dir);
      expect(r.code).toBe(EXIT_IMPORT_ERRORS);
      expect(r.stdout).toContain("Outcome:       INTERRUPTED");
    });
  });

  it("exits 1 when records were rejected, while still saving the snapshot", async () => {
    await withTempDir(async (dir) => {
      const { run } = harness({ "bad.json": clubDoc(card(1), card(2, { rating: "x" })) });
      const r = await run("import", "bad.json", "--store", dir);
      expect(r.code).toBe(EXIT_IMPORT_ERRORS);
      expect(r.stdout).toContain("1 rejected");
      expect(await readdir(dir)).toHaveLength(1);
    });
  });

  it("notes when card data is identical to an earlier snapshot", async () => {
    await withTempDir(async (dir) => {
      const { run } = harness({ "v1.json": v1 });
      await run("import", "v1.json", "--store", dir);
      expect((await run("import", "v1.json", "--store", dir)).stdout).toContain(
        "card data identical to snapshot",
      );
    });
  });

  it("lists store problems", async () => {
    await withTempDir(async (dir) => {
      const { run } = harness({ "v1.json": v1 });
      await run("import", "v1.json", "--store", dir);
      const { writeFile } = await import("node:fs/promises");
      await writeFile(join(dir, "20200101T000000000Z-abcd.json.tmp"), "{");
      const r = await run("snapshots", "--store", dir);
      expect(r.stdout).toContain("incomplete-write");
    });
  });
});

describe("CLI usage errors for new commands", () => {
  it.each([
    ["import without files", ["import"]],
    ["compare with one ref", ["compare", "latest"]],
    ["status with an argument", ["status", "extra"]],
    ["snapshots with an argument", ["snapshots", "extra"]],
    ["report-only option on import", ["import", "a.json", "--diagnostics", "5"]],
    ["store option on report", ["report", "a.json", "--store", "x"]],
    ["bad limit", ["compare", "a", "b", "--limit", "many"]],
  ])("exits 2 for %s", async (_label, argv) => {
    await withTempDir(async (dir) => {
      const { run } = harness({});
      const r = await run(
        ...argv,
        ...(argv.includes("--store") ? [] : argv[0] === "report" ? [] : ["--store", dir]),
      );
      expect(r.code).toBe(EXIT_USAGE);
      expect(r.stderr).not.toBe("");
    });
  });

  it("exits 2 for an unknown snapshot", async () => {
    await withTempDir(async (dir) => {
      const { run } = harness({});
      const r = await run("compare", "latest", "latest", "--store", dir);
      expect(r.code).toBe(EXIT_USAGE);
      expect(r.stderr).toContain('No snapshot matches "latest"');
    });
  });

  it("documents every command in help", async () => {
    const { run } = harness({});
    const r = await run("--help");
    for (const cmd of ["report", "import", "snapshots", "compare", "status"]) {
      expect(r.stdout).toContain(`fc27-club ${cmd}`);
    }
  });
});
