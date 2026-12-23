/**
 * Phase 6C-A: each comparison kind keeps its own run, and late updates from an
 * earlier run or another kind never reach the comparison shown now.
 */
import { describe, expect, it } from "vitest";
import {
  comparisonContext,
  patchComparison,
  type ComparisonInputs,
  type ComparisonKind,
} from "../../web/src/lib/compare.js";

interface C {
  readonly id: number;
  readonly runs: readonly string[];
}

const INPUTS: ComparisonInputs = {
  formationIds: ["4-3-3"],
  profileName: "Balanced",
  scoringMode: "baseline",
  objective: "balanced",
  stylePolicy: "equipped",
  minChemistry: 0,
  includeActiveLoans: false,
};

describe("patchComparison", () => {
  const all: Partial<Record<ComparisonKind, C>> = {
    frontier: { id: 1, runs: ["a"] },
    modes: { id: 2, runs: [] },
  };

  it("updates only the comparison of that kind and run", () => {
    const next = patchComparison(all, "modes", 2, (c) => ({ ...c, runs: ["x"] }));
    expect(next.modes?.runs).toEqual(["x"]);
    expect(next.frontier).toBe(all.frontier);
  });

  it("ignores a late update from an earlier run of the same kind", () => {
    const next = patchComparison(all, "modes", 1, (c) => ({ ...c, runs: ["stale"] }));
    expect(next).toBe(all);
  });

  it("ignores an update for a kind that has no comparison", () => {
    const next = patchComparison(all, "objectives", 1, (c) => ({ ...c, runs: ["stale"] }));
    expect(next).toBe(all);
    expect(next.objectives).toBeUndefined();
  });
});

describe("comparisonContext", () => {
  it("records the fixed inputs and leaves out what the kind varies", () => {
    expect(comparisonContext("objectives", INPUTS)).toBe(
      "4-3-3 · Balanced · Baseline · no minimum chemistry · loans excluded",
    );
    expect(comparisonContext("profiles", INPUTS)).toBe(
      "4-3-3 · Baseline · Balanced · no minimum chemistry · loans excluded",
    );
    expect(comparisonContext("modes", { ...INPUTS, minChemistry: 30 })).toBe(
      "4-3-3 · Balanced · Balanced · min chemistry 30 · loans excluded",
    );
    expect(comparisonContext("frontier", { ...INPUTS, scoringMode: "enhanced-experimental" })).toBe(
      "4-3-3 · Balanced · Enhanced experimental · loans excluded",
    );
  });

  it("includes the style policy when the fixed objective is chemistry-adjusted", () => {
    expect(
      comparisonContext("modes", {
        ...INPUTS,
        objective: "chemistry-adjusted",
        stylePolicy: "optimize",
      }),
    ).toContain("Chemistry-adjusted (experimental) · Optimized styles (hypothetical)");
  });

  it("changes when a fixed input changes, so stale results can be flagged", () => {
    expect(comparisonContext("modes", INPUTS)).not.toBe(
      comparisonContext("modes", { ...INPUTS, includeActiveLoans: true }),
    );
  });
});
