import { describe, expect, it } from "vitest";
import { EXIT_IMPORT_ERRORS, EXIT_OK, EXIT_USAGE, runCli } from "../src/cli/run.js";
import {
  clubDoc,
  rawGoalkeeper,
  rawMatchLoan,
  rawOutfielder,
  rawSpecialCard,
} from "./fixtures/builders.js";

function harness(files: Record<string, string>) {
  const out: string[] = [];
  const err: string[] = [];
  const io = {
    readFile: (path: string): Promise<string> => {
      const content = files[path];
      return content === undefined
        ? Promise.reject(new Error("ENOENT: no such file"))
        : Promise.resolve(content);
    },
    stdout: (t: string) => out.push(t),
    stderr: (t: string) => err.push(t),
  };
  return { io, stdout: () => out.join(""), stderr: () => err.join("") };
}

const sampleClub = JSON.stringify(
  clubDoc(
    rawOutfielder({ rating: 84, untradeable: false }),
    rawSpecialCard({ rating: 89 }),
    rawGoalkeeper({ rating: 86, untradeable: false }),
    rawMatchLoan(7, { rating: 84 }),
  ),
);

describe("runCli report", () => {
  it("prints a text report for a valid club", async () => {
    const h = harness({ "club.json": sampleClub });
    const code = await runCli(["report", "club.json"], h.io);
    const text = h.stdout();

    expect(code).toBe(EXIT_OK);
    expect(h.stderr()).toBe("");
    expect(text).toMatch(/Cards imported:\s+4/);
    expect(text).toMatch(/Unique players:\s+4/);
    expect(text).toMatch(/Tradeable:\s+2 \(50\.0%\)/);
    expect(text).toMatch(/Untradeable:\s+2 \(50\.0%\)/);
    expect(text).toMatch(/Loan cards:\s+1/);
    expect(text).toMatch(/MATCH_LOAN\s+1/);
    expect(text).toMatch(/Goalkeepers:\s+1/);
    expect(text).toMatch(/Completeness:\s+unknown/);
    expect(text).toContain("Rating distribution");
    expect(text).toContain("League distribution");
    expect(text).toMatch(/Errors: 0\s+Warnings: 0\s+Info: 0/);
  });

  it("reports partial completeness when an expected total is given", async () => {
    const h = harness({ "club.json": sampleClub });
    const code = await runCli(["report", "club.json", "--expected-total", "10"], h.io);
    expect(code).toBe(EXIT_OK);
    expect(h.stdout()).toContain("PARTIAL: 4 of 10 (6 missing, 40.0% coverage)");
    expect(h.stdout()).toContain("IMPORT_INCOMPLETE");
  });

  it("emits valid JSON with --json", async () => {
    const h = harness({ "club.json": sampleClub });
    const code = await runCli(["report", "club.json", "--json", "--expected-total", "4"], h.io);
    expect(code).toBe(EXIT_OK);
    const report = JSON.parse(h.stdout()) as {
      counts: { imported: number };
      completeness: { status: string };
      summary: { totalCards: number };
      diagnostics: unknown[];
    };
    expect(report.counts.imported).toBe(4);
    expect(report.completeness.status).toBe("complete");
    expect(report.summary.totalCards).toBe(4);
    expect(report.diagnostics).toEqual([]);
  });

  it("merges multiple page files", async () => {
    const card = rawOutfielder();
    const h = harness({
      "p1.json": JSON.stringify(clubDoc(card)),
      "p2.json": JSON.stringify(clubDoc(card, rawGoalkeeper())),
    });
    const code = await runCli(["report", "p1.json", "p2.json"], h.io);
    expect(code).toBe(EXIT_OK);
    expect(h.stdout()).toMatch(/Cards imported:\s+2/);
    expect(h.stdout()).toMatch(/Duplicate IDs dropped:\s+1/);
  });

  it("exits 1 and lists errors when records are rejected", async () => {
    const h = harness({
      "club.json": JSON.stringify(clubDoc(rawOutfielder(), rawOutfielder({ rating: "x" }))),
    });
    const code = await runCli(["report", "club.json"], h.io);
    expect(code).toBe(EXIT_IMPORT_ERRORS);
    expect(h.stdout()).toMatch(/Records rejected:\s+1/);
    expect(h.stdout()).toMatch(/ERROR\s+INVALID_ITEM \[club\.json#1 item \d+ rating\]/);
  });

  it("limits listed diagnostics", async () => {
    const records = Array.from({ length: 5 }, () => rawOutfielder({ leagueId: undefined }));
    const h = harness({ "club.json": JSON.stringify(clubDoc(...records)) });
    await runCli(["report", "club.json", "--diagnostics", "2"], h.io);
    expect(h.stdout()).toContain("... 3 more (use --diagnostics all)");

    const all = harness({ "club.json": JSON.stringify(clubDoc(...records)) });
    await runCli(["report", "club.json", "--diagnostics", "all"], all.io);
    expect(all.stdout()).not.toContain("more (use --diagnostics all)");
  });

  it("lists errors before warnings and infos", async () => {
    const h = harness({
      "club.json": JSON.stringify(
        clubDoc(rawOutfielder({ extra: 1 }), rawOutfielder({ leagueId: undefined }), null),
      ),
    });
    await runCli(["report", "club.json"], h.io);
    const lines = h
      .stdout()
      .split("\n")
      .filter((l) => /^\s+(ERROR|WARNING|INFO)\s/.test(l));
    expect(lines.map((l) => l.trim().split(/\s+/)[0])).toEqual(["ERROR", "WARNING", "INFO"]);
  });
});

describe("runCli usage errors", () => {
  it.each([
    ["no command", []],
    ["unknown command", ["analyse", "x.json"]],
    ["no files", ["report"]],
    ["bad expected total", ["report", "club.json", "--expected-total", "-3"]],
    ["non-numeric expected total", ["report", "club.json", "--expected-total", "abc"]],
    ["bad diagnostics limit", ["report", "club.json", "--diagnostics", "lots"]],
    ["unknown flag", ["report", "club.json", "--nope"]],
  ])("exits 2 for %s", async (_label, argv) => {
    const h = harness({ "club.json": sampleClub });
    expect(await runCli(argv, h.io)).toBe(EXIT_USAGE);
    expect(h.stderr()).not.toBe("");
    expect(h.stdout()).toBe("");
  });

  it("exits 2 for an unreadable file", async () => {
    const h = harness({});
    expect(await runCli(["report", "missing.json"], h.io)).toBe(EXIT_USAGE);
    expect(h.stderr()).toContain("Cannot read missing.json");
  });

  it("exits 2 for invalid JSON", async () => {
    const h = harness({ "club.json": "{ itemData: [" });
    expect(await runCli(["report", "club.json"], h.io)).toBe(EXIT_USAGE);
    expect(h.stderr()).toContain("Invalid JSON in club.json");
  });

  it("exits 1 for JSON that is not a club response", async () => {
    const h = harness({ "club.json": JSON.stringify({ hello: "world" }) });
    expect(await runCli(["report", "club.json"], h.io)).toBe(EXIT_IMPORT_ERRORS);
    expect(h.stdout()).toContain("INVALID_DOCUMENT");
  });

  it("prints help", async () => {
    const h = harness({});
    expect(await runCli(["--help"], h.io)).toBe(EXIT_OK);
    expect(h.stdout()).toContain("Usage: fc27-club report");
  });
});
