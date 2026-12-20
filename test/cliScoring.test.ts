import { describe, expect, it } from "vitest";
import { EXIT_OK, EXIT_USAGE, runCli, type CliIO } from "../src/cli/run.js";
import { clubDoc, rawGoalkeeper } from "./fixtures/builders.js";
import { cardMeta, datasetDoc, EVIDENCE } from "./fixtures/metadata.js";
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

// Item 1: 90-rated, defensive profile; item 2: 84-rated finisher; both ST-eligible.
const CLUB = clubDoc(
  card(1, {
    rating: 90,
    baseTraits: undefined,
    iconTraits: undefined,
    preferredPosition: "ST",
    possiblePositions: ["ST", "CDM"],
    attributeArray: [70, 65, 80, 75, 90, 88],
  }),
  card(2, {
    rating: 84,
    preferredPosition: "ST",
    possiblePositions: ["ST"],
    attributeArray: [88, 87, 65, 84, 30, 75],
    baseTraits: [3],
  }),
  card(3, {
    rating: 86,
    preferredPosition: "CB",
    possiblePositions: ["CB"],
    attributeArray: [75, 40, 60, 55, 88, 85],
  }),
  rawGoalkeeper({ id: 4, assetId: 800_004, resourceId: 800_004 }),
);
const META = datasetDoc({
  cards: [
    cardMeta(2, {
      rating: 84,
      positions: { preferred: "ST", alternates: [] },
      faceAttributes: [88, 87, 65, 84, 30, 75],
      playStyles: { base: [3], plus: [] },
      roles: { plus: [], plusPlus: [] },
    }),
  ],
  codes: { playStyle: [{ code: 3, label: "Finesse Shot", evidence: EVIDENCE }] },
});

async function withStore(fn: (run: ReturnType<typeof harness>, store: string[]) => Promise<void>) {
  await withTempDir(async (dir) => {
    const run = harness({
      "club.json": CLUB,
      "meta.json": META,
      "lineup.json": {
        formation: "4-4-2",
        starters: [
          { slot: "GK", itemId: 4 },
          { slot: "LCB", itemId: 3 },
          { slot: "LST", itemId: 2 },
          { slot: "RST", itemId: 1 },
        ],
      },
    });
    const store = ["--store", dir];
    expect((await run("import", "club.json", ...store)).code).toBe(EXIT_OK);
    await fn(run, store);
  });
}

describe("CLI scoring", () => {
  it("lists profiles", async () => {
    const r = await harness({})("profiles");
    expect(r.code).toBe(EXIT_OK);
    for (const id of ["balanced", "counter", "possession", "defensive"])
      expect(r.stdout).toContain(id);
    expect(r.stdout).toContain("not measured gameplay");
    const json = JSON.parse((await harness({})("profiles", "--json")).stdout) as {
      profiles: unknown[];
    };
    expect(json.profiles).toHaveLength(4);
  });

  it("ranks a position with rating comparison, and the lower-rated finisher first", async () => {
    await withStore(async (run, store) => {
      const r = await run("rank", "ST", ...store);
      expect(r.code).toBe(EXIT_OK);
      expect(r.stdout).toMatch(/ 1 \( 2\) {2}2 /); // item 2: #1 here, #2 by rating
      expect(r.stdout).toContain("Ranked above their overall-rating position");
      expect(r.stdout).not.toMatch(/^\s+\d+ \(\s*\d+\)\s+3 /m); // CB-only card excluded
      const sens = await run("rank", "ST", "--sensitivity", ...store);
      expect(sens.stdout).toContain("Sensitivity (top 2)");
      const json = JSON.parse((await run("rank", "ST", "--json", ...store)).stdout) as {
        ranking: { entries: { score: { itemId: number } }[] };
      };
      expect(json.ranking.entries.map((e) => e.score.itemId)).toEqual([2, 1]);
    });
  });

  it("scores one card at all its eligible positions, with explanations", async () => {
    await withStore(async (run, store) => {
      const r = await run("score", "1", ...store);
      expect(r.stdout).toMatch(/^CDM .*\n.*\nST /m);
      expect(r.stdout).toContain("defending 0.35×90=31.5");
      expect(r.stdout).toContain("Limitations");
      const one = await run("score", "1", "--position", "cb", ...store);
      expect(one.stdout).toContain("(NOT ELIGIBLE)");
    });
  });

  it("compares players and explains the difference", async () => {
    await withStore(async (run, store) => {
      const r = await run("compare-players", "ST", "1", "2", ...store);
      expect(r.code).toBe(EXIT_OK);
      expect(r.stdout).toContain("Item 2 leads by 13.0 despite a 6-point lower overall rating");
      expect(r.stdout).toContain("(sum of the rows above)");
    });
  });

  it("ranks every position and reports coverage", async () => {
    await withStore(async (run, store) => {
      const all = await run("rank-all", ...store);
      expect(all.stdout).toContain("GK (1 eligible)");
      expect(all.stdout).toContain("LW (0 eligible)");
      const cov = await run("score-coverage", ...store);
      expect(cov.stdout).toMatch(
        /playstyles\s+(evaluated 1, unavailable 3|unavailable 3, evaluated 1)/,
      );
      expect(cov.stdout).toContain("never treated as weaknesses");
    });
  });

  it("uses verified metadata for enriched scores but keeps baselines comparable", async () => {
    await withStore(async (run, store) => {
      const json = JSON.parse(
        (await run("rank", "ST", "--metadata", "meta.json", "--json", ...store)).stdout,
      ) as {
        ranking: {
          enrichedComparable: boolean;
          entries: { score: { itemId: number; baselineScore: number; enrichedScore: number } }[];
        };
      };
      const finisher = json.ranking.entries.find((e) => e.score.itemId === 2)?.score;
      expect(finisher && finisher.enrichedScore - finisher.baselineScore).toBeCloseTo(1.5, 9); // Finesse Shot at ST
      expect(json.ranking.enrichedComparable).toBe(false);
      const warn = await run(
        "rank",
        "ST",
        "--metadata",
        "meta.json",
        "--rank-by",
        "enriched",
        ...store,
      );
      expect(warn.stdout).toContain("not comparable");
    });
  });

  it("supports tactical profiles, roles and weight adjustments", async () => {
    await withStore(async (run, store) => {
      expect((await run("rank", "ST", "--profile", "defensive", ...store)).stdout).toContain(
        "profile defensive",
      );
      expect((await run("rank", "ST", "--role", "target-forward", ...store)).stdout).toContain(
        "role target-forward",
      );
      expect((await run("rank", "ST", "--adjust", "pace=1.5", ...store)).stdout).toContain(
        "profile balanced+custom",
      );
    });
  });

  it("adds intrinsic scores to chemistry output without combining them", async () => {
    await withStore(async (run, store) => {
      const r = await run("chemistry", "lineup.json", "--score-profile", "balanced", ...store);
      expect(r.stdout).toContain("Intrinsic positional scores (profile balanced");
      expect(r.stdout).toMatch(/LST\s+ST\s+baseline\s+84\.\d\s+chemistry \d/);
      expect(r.stdout).toContain("Chemistry-adjusted score: not computed.");
      const json = JSON.parse(
        (await run("chemistry", "lineup.json", "--score-profile", "balanced", "--json", ...store))
          .stdout,
      ) as { intrinsicScores: { chemistryAdjustment: { supported: boolean } } };
      expect(json.intrinsicScores.chemistryAdjustment.supported).toBe(false);
      expect(
        (await run("chemistry", "lineup.json", "--score-profile", "nope", ...store)).code,
      ).toBe(EXIT_USAGE);
    });
  });

  it("reports PlayStyle evidence as inferred and scores none of it below the threshold", async () => {
    await withStore(async (run, store) => {
      const r = await run("playstyle-evidence", "--metadata", "meta.json", ...store);
      expect(r.code).toBe(EXIT_OK);
      expect(r.stdout).toContain("ALL INFERRED; none verified");
      // One reference card is far too little evidence: nothing is strong, so the
      // experimental enriched score equals the conservative one.
      const score = async (mode: string) =>
        (
          JSON.parse(
            (
              await run(
                "score",
                "2",
                "--position",
                "ST",
                "--metadata",
                "meta.json",
                "--score-mode",
                mode,
                "--json",
                ...store,
              )
            ).stdout,
          ) as { scores: { enrichedScore: number }[] }
        ).scores[0]?.enrichedScore;
      const conservative = await score("enhanced-conservative");
      expect(conservative).toEqual(expect.any(Number));
      expect(await score("enhanced-experimental")).toBe(conservative);
    });
  });

  it("rejects bad input", async () => {
    await withStore(async (run, store) => {
      expect((await run("rank", "XX", ...store)).code).toBe(EXIT_USAGE);
      expect((await run("rank", "ST", "--profile", "tiki", ...store)).code).toBe(EXIT_USAGE);
      expect((await run("rank", "ST", "--role", "libero", ...store)).code).toBe(EXIT_USAGE);
      expect((await run("rank", "ST", "--adjust", "pace=-1", ...store)).code).toBe(EXIT_USAGE);
      expect((await run("rank", "ST", "--rank-by", "vibes", ...store)).code).toBe(EXIT_USAGE);
      expect((await run("score", "999", ...store)).code).toBe(EXIT_USAGE);
      expect((await run("compare-players", "ST", "1", ...store)).code).toBe(EXIT_USAGE);
      expect((await run("score", "1", "--limit", "3", ...store)).code).toBe(EXIT_USAGE);
      expect(
        (await run("rank", "ST", "--metadata", "meta.json", "--score-mode", "vibes", ...store))
          .code,
      ).toBe(EXIT_USAGE);
      expect((await run("playstyle-evidence", ...store)).code).toBe(EXIT_USAGE);
    });
  });
});
