/**
 * Scoring modes in the web app's pure logic: the cross-evaluation matrix,
 * comparability of lineups from different modes, and the stale-settings note.
 */
import { describe, expect, it } from "vitest";
import type { DisplayLineupDto, LineupMetricsDto, ScoringMode } from "../../src/server/api.js";
import { compareLineups, objectiveVariants, type CompareSide } from "../../web/src/lib/compare.js";
import { settingsConflicts } from "../../web/src/lib/conflicts.js";
import { crossMatrix, slotKey } from "../../web/src/lib/crossEval.js";

const metrics = (objective: number): LineupMetricsDto =>
  ({
    objective,
    meanPositionalScore: objective - 1,
    chemistry: 30,
    perSlot: [],
  }) as unknown as LineupMetricsDto;

describe("cross-evaluation matrix", () => {
  const modes: ScoringMode[] = ["baseline", "enhanced-conservative", "enhanced-experimental"];
  // value[row][col]
  const table: Record<string, Record<string, number>> = {
    baseline: { baseline: 89.127, "enhanced-conservative": 89.085, "enhanced-experimental": 92.6 },
    "enhanced-conservative": {
      baseline: 88.9,
      "enhanced-conservative": 89.181,
      "enhanced-experimental": 92.9,
    },
    "enhanced-experimental": {
      baseline: 88.5,
      "enhanced-conservative": 88.95,
      "enhanced-experimental": 93.36,
    },
  };
  const m = crossMatrix(
    modes.map((mode, i) => ({ mode, slotKey: `xi${String(i)}` })),
    modes,
    (r, c) => ({ metrics: metrics(table[r]?.[c] ?? NaN), error: null }),
  );

  it("marks the best XI per column and measures gaps only within a column", () => {
    modes.forEach((_, ci) => {
      const best = m.cells.filter((row) => row[ci]?.bestInColumn);
      expect(best).toHaveLength(1);
    });
    // Each mode's own recommendation is best in its own column here (the diagonal).
    modes.forEach((_, i) => {
      expect(m.cells[i]?.[i]?.bestInColumn).toBe(true);
    });
    expect(m.cells[0]?.[1]?.gapToBest).toBeCloseTo(89.085 - 89.181, 9);
    expect(m.cells[2]?.[0]?.gapToBest).toBeCloseTo(88.5 - 89.127, 9);
    for (const row of m.cells)
      for (const cell of row) expect(cell.gapToBest ?? 0).toBeLessThanOrEqual(0);
  });

  it("reports identical recommendations and tolerates failed evaluations", () => {
    const same = crossMatrix(
      [
        { mode: "baseline", slotKey: "a" },
        { mode: "enhanced-conservative", slotKey: "a" },
      ],
      ["baseline"],
      (r) =>
        r === "baseline" ? { metrics: metrics(1), error: null } : { metrics: null, error: "x" },
    );
    expect(same.identicalRows).toEqual([["baseline", "enhanced-conservative"]]);
    expect(same.cells[1]?.[0]).toMatchObject({ bestInColumn: false, gapToBest: null, error: "x" });
    expect(
      slotKey([
        { slotId: "B", itemId: 2 },
        { slotId: "A", itemId: 1 },
      ]),
    ).toBe(
      slotKey([
        { slotId: "A", itemId: 1 },
        { slotId: "B", itemId: 2 },
      ]),
    );
  });
});

const lineup = (mode: ScoringMode, score: number): DisplayLineupDto =>
  ({
    formation: { id: "4-3-3", verification: "verified", notes: null },
    slots: [
      { slotId: "ST", position: "ST", itemId: 1, rating: 90, positionalScore: score, chemistry: 3 },
    ],
    meanPositionalScore: score,
    chemistry: 30,
    objective: score + 5 * (30 / 33),
    scoringMode: mode,
    scoringReferenceId: mode === "baseline" ? null : "ref-x",
  }) as unknown as DisplayLineupDto;

const side = (label: string, l: DisplayLineupDto): CompareSide => ({
  label,
  lineup: l,
  profileId: "balanced",
  profileVersion: "v",
  profileName: "Balanced",
  objective: "balanced",
  chemistryWeight: 5,
  scoringMode: l.scoringMode,
  scoringReferenceId: l.scoringReferenceId,
});

describe("comparing lineups across scoring modes", () => {
  it("never compares scores or objectives from different modes or references", () => {
    const c = compareLineups(
      side("Baseline", lineup("baseline", 89)),
      side("Experimental", lineup("enhanced-experimental", 93)),
    );
    expect(c.scoresComparable).toBe(false);
    expect(c.objectivesComparable).toBe(false);
    expect(c.scoreDelta).toBeNull();
    expect(c.tradeoff).toMatch(/different scoring modes \(Baseline vs Enhanced experimental\)/);
    const otherRef = { ...lineup("enhanced-experimental", 93), scoringReferenceId: "ref-y" };
    const d = compareLineups(side("A", lineup("enhanced-experimental", 92)), side("B", otherRef));
    expect(d.scoresComparable).toBe(false);
    expect(d.tradeoff).toMatch(/different scoring references/);
    const same = compareLineups(
      side("A", lineup("enhanced-experimental", 92)),
      side("B", lineup("enhanced-experimental", 93)),
    );
    expect(same.scoreDelta).toBeCloseTo(1, 9);
  });

  it("objective comparisons keep the balanced weight even from the chemistry-adjusted setting", () => {
    // Regression: the base request built while chemistry-adjusted was selected
    // has weight 0; the balanced search must still use the configured weight.
    expect(objectiveVariants(true, 5)).toEqual([
      { objective: "balanced", chemistryWeight: 5 },
      { objective: "quality", chemistryWeight: 5 },
      { objective: "chemistry-first", chemistryWeight: 5 },
      { objective: "chemistry-adjusted", chemistryWeight: 0 },
    ]);
    expect(objectiveVariants(false, 5).map((v) => v.objective)).toEqual([
      "balanced",
      "quality",
      "chemistry-first",
    ]);
  });

  it("compares chemistry-adjusted scores only with the same style table", () => {
    const adj = (id: string | null, score: number): CompareSide => ({
      ...side("Adjusted", lineup("baseline", score)),
      objective: "chemistry-adjusted",
      chemistryWeight: 0,
      chemistryStylesId: id,
    });
    const plain = side("Balanced", lineup("baseline", 89));
    const mixed = compareLineups(plain, adj("cs-aaaaaaaaaaaa", 90));
    expect(mixed.scoresComparable).toBe(false);
    expect(mixed.objectivesComparable).toBe(false);
    expect(mixed.tradeoff).toMatch(/includes chemistry-style boosts/);
    expect(
      compareLineups(adj("cs-aaaaaaaaaaaa", 89), adj("cs-bbbbbbbbbbbb", 90)).scoresComparable,
    ).toBe(false);
    const same = compareLineups(adj("cs-aaaaaaaaaaaa", 89), adj("cs-aaaaaaaaaaaa", 90));
    expect(same.scoresComparable).toBe(true);
    expect(same.objectiveDelta).toBeCloseTo(1, 9);
  });

  it("flags a lineup shown under a different current scoring mode", () => {
    const prefs = { locked: [], excluded: [], positionLocks: [], classifications: {} };
    const l = lineup("enhanced-conservative", 90);
    expect(settingsConflicts(l, prefs, null, String, "enhanced-conservative")).toEqual([]);
    expect(settingsConflicts(l, prefs, null, String, "baseline")[0]).toMatch(
      /scored in Enhanced conservative mode; the current scoring mode is Baseline/,
    );
    // Older lineups without a mode count as baseline.
    const old = { ...l, scoringMode: undefined } as unknown as DisplayLineupDto;
    expect(settingsConflicts(old, prefs, null, String, "baseline")).toEqual([]);
  });
});
