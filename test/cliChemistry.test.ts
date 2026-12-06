import { describe, expect, it } from "vitest";
import { EXIT_IMPORT_ERRORS, EXIT_OK, EXIT_USAGE, runCli, type CliIO } from "../src/cli/run.js";
import { clubDoc } from "./fixtures/builders.js";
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

// 4-4-2 slot order and positions.
const SLOTS: [string, string][] = [
  ["GK", "GK"],
  ["LB", "LB"],
  ["LCB", "CB"],
  ["RCB", "CB"],
  ["RB", "RB"],
  ["LM", "LM"],
  ["LCM", "CM"],
  ["RCM", "CM"],
  ["RM", "RM"],
  ["LST", "ST"],
  ["RST", "ST"],
];
// Cards 1-11 fit their slots; all share club 5001 (fixture default), league 6001, nation 7001.
const cards = SLOTS.map(([, pos], i) =>
  card(i + 1, { preferredPosition: pos, possiblePositions: [pos] }),
);
const starters = SLOTS.map(([slot], i) => ({ slot, itemId: i + 1 }));

const FILES = {
  "club.json": clubDoc(...cards, card(12, { preferredPosition: "ST", possiblePositions: ["ST"] })),
  "lineup.json": { formation: "4-4-2", starters, defaultClassification: "standard" },
  "unknown.json": { formation: "4-4-2", starters },
  "oop.json": {
    formation: "4-4-2",
    defaultClassification: "standard",
    starters: [{ slot: "GK", itemId: 12 }, ...starters.slice(1)],
  },
  "dup.json": { formation: "4-4-2", starters, substitutes: [3], defaultClassification: "standard" },
  "bad.json": { formation: "4-4-2", starters, captain: 1 },
  "manager.json": {
    formation: "4-4-2",
    starters,
    defaultClassification: "standard",
    manager: { nationId: 7001, leagueId: 6001 },
  },
};

async function withStore(fn: (run: ReturnType<typeof harness>, store: string[]) => Promise<void>) {
  await withTempDir(async (dir) => {
    const run = harness(FILES);
    const store = ["--store", dir];
    expect((await run("import", "club.json", ...store)).code).toBe(EXIT_OK);
    await fn(run, store);
  });
}

describe("CLI formations", () => {
  it("lists formations with slot IDs and verification status", async () => {
    const r = await harness({})("formations");
    expect(r.code).toBe(EXIT_OK);
    expect(r.stdout).toContain("4-2-2-2");
    expect(r.stdout).toContain("LCDM=CDM");
    expect(r.stdout).toMatch(/Unverified slot layouts \(15 of 15\)/);
    const json = JSON.parse((await harness({})("formations", "--json")).stdout) as {
      formations: unknown[];
    };
    expect(json.formations).toHaveLength(15);
  });
});

describe("CLI chemistry", () => {
  it("calculates a full-chemistry lineup", async () => {
    await withStore(async (run, store) => {
      const r = await run("chemistry", "lineup.json", ...store);
      expect(r.code).toBe(EXIT_OK);
      expect(r.stdout).toContain("Squad chemistry: 33 / 33");
      expect(r.stdout).not.toContain("PROVISIONAL");
      expect(r.stdout).toContain("Lineup: valid");
      expect(r.stdout).toContain("5001 ×11 +3");
      expect(r.stdout).toContain("not been validated in-game");
    });
  });

  it("marks undeclared classifications provisional", async () => {
    await withStore(async (run, store) => {
      const r = await run("chemistry", "unknown.json", ...store);
      expect(r.stdout).toContain("33 / 33   PROVISIONAL");
      expect(r.stdout).toMatch(
        /11 in-position starter\(s\) have no declared chemistry classification/,
      );
    });
  });

  it("reports out-of-position players but still calculates", async () => {
    await withStore(async (run, store) => {
      const r = await run("chemistry", "oop.json", ...store);
      expect(r.code).toBe(EXIT_OK); // a warning, not an error
      expect(r.stdout).toContain("OUT OF POS");
      expect(r.stdout).toContain("Squad chemistry: 30 / 33"); // 10 club-mates still ≥ 7
    });
  });

  it("fails validation for duplicate items but still prints the result", async () => {
    await withStore(async (run, store) => {
      const r = await run("chemistry", "dup.json", ...store);
      expect(r.code).toBe(EXIT_IMPORT_ERRORS);
      expect(r.stdout).toContain("Lineup: INVALID");
      expect(r.stdout).toContain("DUPLICATE_ITEM");
    });
  });

  it("supports a manager from the file, flags, or none", async () => {
    await withStore(async (run, store) => {
      const fromFile = await run("chemistry", "manager.json", ...store);
      expect(fromFile.stdout).toContain(
        "Manager:   nation 7001, league 6001 (rule: threshold-count)",
      );
      const flags = await run(
        "chemistry",
        "lineup.json",
        "--manager-nation",
        "1",
        "--manager-league",
        "2",
        ...store,
      );
      expect(flags.stdout).toContain("Manager:   nation 1, league 2");
      const none = await run("chemistry", "manager.json", "--no-manager", ...store);
      expect(none.stdout).toContain("Manager:   none");
      expect(
        (await run("chemistry", "manager.json", "--no-manager", "--manager-nation", "1", ...store))
          .code,
      ).toBe(EXIT_USAGE);
    });
  });

  it("emits JSON with validation, per-player results and no parity claim", async () => {
    await withStore(async (run, store) => {
      const json = JSON.parse(
        (await run("chemistry", "lineup.json", "--json", ...store)).stdout,
      ) as {
        chemistry: { total: number; players: unknown[]; provisional: boolean };
        validation: { valid: boolean };
        inGameParityVerified: boolean;
      };
      expect(json.chemistry.total).toBe(33);
      expect(json.chemistry.players).toHaveLength(11);
      expect(json.validation.valid).toBe(true);
      expect(json.inGameParityVerified).toBe(false);
    });
  });

  it("rejects bad input", async () => {
    await withStore(async (run, store) => {
      expect((await run("chemistry", "bad.json", ...store)).code).toBe(EXIT_USAGE);
      expect((await run("chemistry", "nope.json", ...store)).code).toBe(EXIT_USAGE);
      expect((await run("chemistry", ...store)).code).toBe(EXIT_USAGE);
      expect((await run("chemistry", "lineup.json", "--loan-policy", "maybe", ...store)).code).toBe(
        EXIT_USAGE,
      );
      expect((await run("chemistry", "lineup.json", "--snapshot", "1999", ...store)).code).toBe(
        EXIT_USAGE,
      );
      expect((await run("chemistry", "lineup.json", "--metadata", "x", ...store)).code).toBe(
        EXIT_USAGE,
      );
    });
  });
});
