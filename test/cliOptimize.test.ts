import { describe, expect, it } from "vitest";
import { EXIT_IMPORT_ERRORS, EXIT_OK, EXIT_USAGE, runCli, type CliIO } from "../src/cli/run.js";
import { clubDoc, rawGoalkeeper } from "./fixtures/builders.js";
import { datasetDoc, EVIDENCE } from "./fixtures/metadata.js";
import { card, nextTime, withTempDir } from "./fixtures/sync.js";
import { syntheticStylesBody, syntheticStyleTable } from "./fixtures/chemistryStyles.js";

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

// A synthetic 4-3-3 squad plus two extra strikers; all share league 6001 (fixture default).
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
  [12, "ST"],
];
const CLUB = clubDoc(
  rawGoalkeeper({ id: 1, assetId: 800_001, resourceId: 800_001 }),
  ...OUTFIELD.map(([n, pos]) => card(n, { preferredPosition: pos, possiblePositions: [pos] })),
  card(13, {
    preferredPosition: "ST",
    possiblePositions: ["ST"],
    attributeArray: [95, 95, 80, 90, 40, 85],
    loans: 3,
    loansInfo: { loanType: "MATCH_LOAN", loanValue: 3 },
  }),
);

async function withStore(fn: (run: ReturnType<typeof harness>, store: string[]) => Promise<void>) {
  await withTempDir(async (dir) => {
    const run = harness({
      "club.json": CLUB,
      "classes.json": { "1": "standard", "10": "hall-of-fut" },
      "bad-classes.json": { "1": "legend" },
      "styles.json": syntheticStyleTable(),
      "styles-response.json": { at: "2026-01-02T00:00:00.000Z", json: syntheticStylesBody() },
      "bad-styles.json": { data: { chemistry_styles: [{ ea_id: 1, type: "outfield" }] } },
      // Every outfield fixture card carries PlayStyle code 3; this verifies its name.
      "meta.json": datasetDoc({
        codes: { playStyle: [{ code: 3, label: "Finesse Shot", evidence: EVIDENCE }] },
      }),
    });
    const store = ["--store", dir];
    expect((await run("import", "club.json", ...store)).code).toBe(EXIT_OK);
    await fn(run, store);
  });
}

describe("CLI optimize", () => {
  it("optimizes the verified 4-3-3 by default and reports status, chemistry and searches", async () => {
    await withStore(async (run, store) => {
      const r = await run("optimize", "--count", "2", ...store);
      expect(r.code).toBe(EXIT_OK);
      expect(r.stdout).toContain("PROVEN OPTIMAL");
      expect(r.stdout).toContain("4-3-3 (layout verified)");
      expect(r.stdout).toMatch(/chemistry \d+\/33 \(provisional\)/);
      expect(r.stdout).toContain("INCOMPLETE: best among these cards only");
      expect(r.stdout).toContain("excluded: 1 loans");
      expect(r.stdout).toContain("not proven best in-game");
      expect(r.stdout).toMatch(/#2 {2}4-3-3/);
    });
  });

  it("emits JSON with separate positional scores, chemistry and objective", async () => {
    await withStore(async (run, store) => {
      const json = JSON.parse(
        (await run("optimize", "--json", "--count", "1", ...store)).stdout,
      ) as {
        status: string;
        lineups: {
          meanPositionalScore: number;
          chemistry: number;
          objective: number;
          slots: { positionalScore: number }[];
        }[];
        searches: { status: string; runtimeMs: number }[];
      };
      expect(json.status).toBe("optimal");
      const l = json.lineups[0];
      expect(l?.slots).toHaveLength(11);
      expect(l?.objective).toBeCloseTo(
        (l?.meanPositionalScore ?? 0) + (5 * (l?.chemistry ?? 0)) / 33,
        9,
      );
      expect(json.searches[0]?.status).toBe("optimal");
    });
  });

  it("supports loans, locks, exclusions, managers, classifications and explanations", async () => {
    await withStore(async (run, store) => {
      const loans = await run("optimize", "--loans", "active", "--count", "1", "--json", ...store);
      const loanSt = (
        JSON.parse(loans.stdout) as { lineups: { slots: { itemId: number; loan: boolean }[] }[] }
      ).lineups[0]?.slots.find((s) => s.itemId === 13);
      expect(loanSt?.loan).toBe(true);
      const excl = await run("optimize", "--exclude", "10", "--count", "1", "--json", ...store);
      expect(excl.stdout).not.toMatch(/"itemId": 10,/);
      const locked = await run(
        "optimize",
        "--lock-position",
        "ST=12",
        "--count",
        "1",
        "--json",
        ...store,
      );
      expect(locked.stdout).toMatch(/"slotId": "ST",\s+"position": "ST",\s+"itemId": 12/);
      const mgr = await run(
        "optimize",
        "--manager",
        "7001:6001",
        "--manager",
        "none",
        "--count",
        "1",
        ...store,
      );
      expect(mgr.stdout).toMatch(/manager: (nation 7001, league 6001|none)/);
      const cls = await run(
        "optimize",
        "--classifications",
        "classes.json",
        "--count",
        "1",
        "--explain",
        ...store,
      );
      expect(cls.stdout).toContain("hall-of-fut");
      expect(cls.stdout).toContain("Why:");
      expect(cls.stdout).toMatch(/Positional score \d+\.\d \(#\d+ of \d+ eligible for GK\)/);
    });
  });

  it("requires opt-in for unverified formations and reports infeasibility", async () => {
    await withStore(async (run, store) => {
      const blocked = await run("optimize", "--formation", "4-4-2", ...store);
      expect(blocked.code).toBe(EXIT_USAGE);
      expect(blocked.stderr).toContain("--allow-unverified");
      const allowed = await run("optimize", "--formation", "4-4-2", "--allow-unverified", ...store);
      expect(allowed.code).toBe(EXIT_IMPORT_ERRORS); // no LM/RM in this club
      expect(allowed.stdout).toContain("INFEASIBLE");
      expect(allowed.stdout).toMatch(/no eligible card for LM \(LM\)/);
      const strict = await run("optimize", "--strict-chemistry", ...store);
      expect(strict.code).toBe(EXIT_IMPORT_ERRORS);
    });
  });

  it("runs with --solver highs and auto, reporting the solver used", async () => {
    await withStore(async (run, store) => {
      const h = JSON.parse(
        (await run("optimize", "--solver", "highs", "--json", "--count", "2", ...store)).stdout,
      ) as {
        status: string;
        solver: string;
        gap: number;
        lineups: { objective: number; optimality: string }[];
      };
      const b = JSON.parse(
        (await run("optimize", "--solver", "branch-and-bound", "--json", "--count", "2", ...store))
          .stdout,
      ) as {
        solver: string;
        lineups: { objective: number }[];
      };
      expect(h.status).toBe("optimal");
      expect(h.solver).toBe("highs");
      expect(b.solver).toBe("branch-and-bound");
      h.lineups.forEach((l, i) => {
        expect(l.objective).toBeCloseTo(b.lineups[i]?.objective ?? NaN, 9);
      });
      expect(h.gap).toBeLessThanOrEqual(1e-6);
      const text = await run("optimize", "--solver", "auto", "--count", "1", ...store);
      expect(text.stdout).toContain("Solver: highs");
      expect((await run("optimize", "--solver", "cplex", ...store)).code).toBe(EXIT_USAGE);
    });
  });

  it("optimizes on enhanced scores only with metadata, leaving baseline the default", async () => {
    await withStore(async (run, store) => {
      interface Out {
        lineups: { scoreSource: string; slots: { slotId: string; positionalScore: number }[] }[];
      }
      const st = (o: Out) => o.lineups[0]?.slots.find((x) => x.slotId === "ST")?.positionalScore;
      const base = JSON.parse(
        (await run("optimize", "--json", "--count", "1", ...store)).stdout,
      ) as Out;
      expect(base.lineups[0]?.scoreSource).toBe("baseline");
      const enhanced = JSON.parse(
        (
          await run(
            "optimize",
            "--json",
            "--count",
            "1",
            "--score-source",
            "enhanced-conservative",
            "--metadata",
            "meta.json",
            ...store,
          )
        ).stdout,
      ) as Out;
      expect(enhanced.lineups[0]?.scoreSource).toBe("enhanced-conservative");
      // Finesse Shot is worth 1.5 at ST in the balanced profile; nothing else is known.
      expect((st(enhanced) ?? 0) - (st(base) ?? 0)).toBeCloseTo(1.5, 9);
    });
  });

  it("converts a saved chemistry-style response into a validated table", async () => {
    await withStore(async (run) => {
      const r = await run("chemistry-styles", "styles-response.json", "--json");
      expect(r.code).toBe(EXIT_OK);
      const t = JSON.parse(r.stdout) as {
        id: string;
        evidence: string;
        source: { retrievedAt: string };
      };
      expect(t.id).toBe(syntheticStyleTable().id);
      expect(t.evidence).toBe("provider");
      expect(t.source.retrievedAt).toBe("2026-01-02T00:00:00.000Z");
      const text = await run("chemistry-styles", "styles.json");
      expect(text.stdout).toMatch(/3 outfield, 1 goalkeeper/);
      expect(text.stdout).toMatch(/NOT verified in-game/);
      expect((await run("chemistry-styles", "bad-styles.json")).code).toBe(EXIT_IMPORT_ERRORS);
      expect((await run("chemistry-styles", "missing.json")).code).toBe(EXIT_USAGE);
    });
  });

  it("optimizes the chemistry-adjusted objective only with a table and metadata", async () => {
    await withStore(async (run, store) => {
      interface Out {
        lineups: {
          objective: number;
          scoreSource: string;
          chemistryStyleTableId: string | null;
          slots: {
            positionalScore: number;
            chemistryAdjustment: { applied: boolean; reason: string; delta: number } | null;
          }[];
        }[];
      }
      const r = await run(
        "optimize",
        "--json",
        "--count",
        "1",
        "--objective",
        "chemistry-adjusted",
        "--chemistry-styles",
        "styles.json",
        "--metadata",
        "meta.json",
        ...store,
      );
      expect(r.code, r.stderr).toBe(EXIT_OK);
      const out = JSON.parse(r.stdout) as Out;
      const l = out.lineups[0];
      expect(l?.scoreSource).toBe("baseline");
      expect(l?.chemistryStyleTableId).toBe(syntheticStyleTable().id);
      // The fixture cards' style ids are not in the synthetic table: no boosts, said so.
      for (const slot of l?.slots ?? []) {
        expect(slot.chemistryAdjustment?.applied).toBe(false);
        expect(slot.chemistryAdjustment?.delta).toBe(0);
      }
      const mean = (l?.slots ?? []).reduce((n, x) => n + x.positionalScore, 0) / 11;
      expect(l?.objective).toBeCloseTo(mean, 9);
      for (const args of [
        ["--objective", "chemistry-adjusted"],
        ["--objective", "chemistry-adjusted", "--chemistry-styles", "styles.json"],
        ["--objective", "chemistry-adjusted", "--metadata", "meta.json"],
        [
          "--objective",
          "chemistry-adjusted",
          "--chemistry-styles",
          "styles.json",
          "--metadata",
          "meta.json",
          "--chemistry-weight",
          "5",
        ],
        [
          "--objective",
          "chemistry-adjusted",
          "--chemistry-styles",
          "bad-styles.json",
          "--metadata",
          "meta.json",
        ],
      ])
        expect((await run("optimize", ...args, ...store)).code, args.join(" ")).toBe(EXIT_USAGE);
    });
  });

  it("takes a style policy for the chemistry-adjusted objective only", async () => {
    await withStore(async (run, store) => {
      const adjusted = [
        "--objective",
        "chemistry-adjusted",
        "--chemistry-styles",
        "styles.json",
        "--metadata",
        "meta.json",
      ];
      const r = await run(
        "optimize",
        "--json",
        "--count",
        "1",
        ...adjusted,
        "--style-policy",
        "optimize",
        ...store,
      );
      expect(r.code, r.stderr).toBe(EXIT_OK);
      const l = (
        JSON.parse(r.stdout) as {
          lineups: {
            stylePolicy: string;
            objectiveDescription: string;
            styleSummary: { policy: string } | null;
          }[];
        }
      ).lineups[0];
      expect(l?.stylePolicy).toBe("optimize");
      expect(l?.styleSummary?.policy).toBe("optimize");
      expect(l?.objectiveDescription).toMatch(/best compatible chemistry style/);
      const plain = await run("optimize", "--json", "--count", "1", ...adjusted, ...store);
      expect(
        (JSON.parse(plain.stdout) as { lineups: { stylePolicy: string }[] }).lineups[0]
          ?.stylePolicy,
      ).toBe("equipped");
      for (const args of [
        ["--style-policy", "optimize"],
        [...adjusted, "--style-policy", "best"],
      ])
        expect((await run("optimize", ...args, ...store)).code, args.join(" ")).toBe(EXIT_USAGE);
    });
  });

  it("rejects bad options", async () => {
    await withStore(async (run, store) => {
      for (const args of [
        ["--score-source", "vibes"],
        ["--score-source", "enhanced-conservative"],
        ["--score-source", "enhanced-experimental"],
        ["--metadata", "meta.json"],
        ["--objective", "vibes"],
        ["--loans", "all"],
        ["--min-chemistry", "40"],
        ["--manager", "x"],
        ["--lock-position", "ST:12"],
        ["--lock", "abc"],
        ["--chemistry-weight", "3", "--objective", "quality"],
        ["--classifications", "bad-classes.json"],
        ["--formation", "9-9-9"],
      ]) {
        expect((await run("optimize", ...args, ...store)).code, args.join(" ")).toBe(EXIT_USAGE);
      }
    });
  });
});
