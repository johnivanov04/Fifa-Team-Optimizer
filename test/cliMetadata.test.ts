import { describe, expect, it } from "vitest";
import { EXIT_IMPORT_ERRORS, EXIT_OK, EXIT_USAGE, runCli, type CliIO } from "../src/cli/run.js";
import { clubDoc } from "./fixtures/builders.js";
import { cardMeta, datasetDoc, EVIDENCE, playerMeta } from "./fixtures/metadata.js";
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

const META = datasetDoc({
  players: [playerMeta(1)],
  cards: [cardMeta(1, { rating: 83 })],
  codes: { league: [{ code: 6001, label: "Synthetic League", evidence: EVIDENCE }] },
});
const FILES = {
  "club.json": clubDoc(card(1), card(2)),
  "meta.json": META,
  "broken.json": datasetDoc({ cards: [cardMeta(1, { skillMoves: 9 })] }),
};

async function withSnapshot(
  fn: (run: ReturnType<typeof harness>, store: string[]) => Promise<void>,
) {
  await withTempDir(async (dir) => {
    const run = harness(FILES);
    const store = ["--store", dir];
    expect((await run("import", "club.json", "--expected-total", "2", ...store)).code).toBe(
      EXIT_OK,
    );
    await fn(run, store);
  });
}

describe("CLI metadata commands", () => {
  it("loads and summarizes a dataset", async () => {
    const run = harness(FILES);
    const text = await run("metadata", "meta.json");
    expect(text.code).toBe(EXIT_OK);
    expect(text.stdout).toContain("Synthetic test data (synthetic), version 1");
    expect(text.stdout).toContain("License:    Test use only");
    expect(text.stdout).toContain("1 players, 1 cards, 1 code mappings, 0 formations");
    expect(text.stdout).toContain("league 1");

    const json = JSON.parse((await run("metadata", "meta.json", "--json")).stdout) as Record<
      string,
      unknown
    >;
    expect(json).toMatchObject({
      combined: { players: 1, cards: 1 },
      verifiedCodeMappings: { league: 1, nation: 0 },
    });
  });

  it("reports invalid and unreadable datasets", async () => {
    const run = harness(FILES);
    const invalid = await run("metadata", "broken.json");
    expect(invalid.code).toBe(EXIT_IMPORT_ERRORS);
    expect(invalid.stderr).toContain("cards.0.skillMoves");
    expect((await run("metadata", "nope.json")).code).toBe(EXIT_USAGE);
    expect((await run("metadata")).code).toBe(EXIT_USAGE);
  });

  it("enriches a snapshot and distinguishes verified, inferred and missing", async () => {
    await withSnapshot(async (run, store) => {
      const r = await run("enrich", "latest", "--metadata", "meta.json", ...store);
      expect(r.code).toBe(EXIT_OK);
      expect(r.stdout).toContain("Player identity matched: 1/2");
      expect(r.stdout).toContain("✓Test Player 1");
      expect(r.stdout).toContain("~3"); // reference skill moves: inferred
      expect(r.stdout).toContain("MODIFIED"); // owned 84 vs reference 83
      expect(r.stdout).toContain("Legend: ✓ verified   ~ inferred   – missing");

      const json = JSON.parse(
        (await run("enrich", "latest", "--metadata", "meta.json", "--json", ...store)).stdout,
      ) as {
        players: { owned: { rating: number }; fields: { name: { status: string } } }[];
      };
      expect(json.players.map((p) => p.fields.name.status).sort()).toEqual(["missing", "verified"]);
      expect(json.players.every((p) => p.owned.rating === 84)).toBe(true);
    });
  });

  it("works without metadata, reporting everything as missing or unresolved", async () => {
    await withSnapshot(async (run, store) => {
      const r = await run("coverage", "latest", ...store);
      expect(r.code).toBe(EXIT_OK);
      expect(r.stdout).toContain("Metadata: none loaded");
      expect(r.stdout).toContain("Numeric codes resolved:  0/");
    });
  });

  it("reports coverage, unresolved codes and conflicts", async () => {
    await withSnapshot(async (run, store) => {
      const m = ["--metadata", "meta.json", ...store];
      const coverage = await run("coverage", "latest", ...m);
      expect(coverage.stdout).toMatch(/league\s+2\s+2\s+2\s+1\s+0/);

      const unresolved = await run("unresolved", "latest", ...m);
      expect(unresolved.stdout).toContain("nation: 1 unresolved code(s)");
      expect(unresolved.stdout).toContain("7001 (2 cards)");
      expect(unresolved.stdout).not.toContain("league:");

      const conflicts = await run("conflicts", "latest", ...m);
      expect(conflicts.stdout).toMatch(/rating: owned 84, reference 83 \[synthetic\]/);
      expect(conflicts.stdout).toContain("1 × no player metadata");

      const json = JSON.parse((await run("conflicts", "latest", "--json", ...m)).stdout) as {
        conflicts: unknown[];
        missingFields: Record<string, { missing: number }>;
      };
      expect(json.conflicts).toHaveLength(1);
      expect(json.missingFields["name"]?.missing).toBe(1);

      const unresolvedJson = JSON.parse(
        (await run("unresolved", "latest", "--json", ...m)).stdout,
      ) as {
        unresolved: Record<string, unknown[]>;
      };
      expect(unresolvedJson.unresolved["league"]).toEqual([]);
    });
  });

  it("validates arguments and options", async () => {
    await withSnapshot(async (run, store) => {
      expect((await run("enrich", ...store)).code).toBe(EXIT_USAGE);
      expect((await run("enrich", "nope", ...store)).code).toBe(EXIT_USAGE);
      expect((await run("enrich", "latest", "--metadata", "broken.json", ...store)).code).toBe(
        EXIT_IMPORT_ERRORS,
      );
      expect((await run("import", "club.json", "--metadata", "meta.json", ...store)).code).toBe(
        EXIT_USAGE,
      );
      expect((await run("coverage", "latest", "--limit", "3", ...store)).code).toBe(EXIT_USAGE);
    });
  });

  it("lists the new commands in help", async () => {
    const help = await harness({})("--help");
    for (const cmd of ["metadata", "enrich", "coverage", "unresolved", "conflicts"]) {
      expect(help.stdout).toContain(`  ${cmd} `);
    }
    expect(help.stdout).toContain("No metadata source is bundled or downloaded");
  });
});
