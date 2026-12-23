/**
 * Chemistry-style policies in the web app's pure logic (Phase 4D): request
 * building, the chemistry-versus-quality frontier, and comparability of
 * lineups scored with equipped and with optimized styles.
 */
import { describe, expect, it } from "vitest";
import type {
  DisplayLineupDto,
  PreferencesDto,
  ResultRecordDto,
  StyleSummary,
} from "../../src/server/api.js";
import { compareLineups, type CompareSide } from "../../web/src/lib/compare.js";
import { FRONTIER_MINIMUMS, frontierRows, frontierVariants } from "../../web/src/lib/frontier.js";
import { toRequest } from "../../web/src/lib/jobs.js";
import { DEFAULT_SETTINGS } from "../../web/src/lib/settings.js";

const prefs: PreferencesDto = {
  locked: [],
  excluded: [],
  positionLocks: [],
  classifications: {},
  budgets: { quick: 3000, standard: 10000, thorough: 30000 },
  checklistHidden: false,
  transferSettings: null,
};

describe("requests", () => {
  it("equipped styles are the default; the policy is sent only with the chemistry-adjusted objective", () => {
    expect(DEFAULT_SETTINGS.stylePolicy).toBe("equipped");
    const plain = toRequest({ ...DEFAULT_SETTINGS, stylePolicy: "optimize" }, prefs, null);
    if (typeof plain === "string") throw new Error(plain);
    expect(plain.stylePolicy).toBe("equipped");
    const adj = toRequest(
      { ...DEFAULT_SETTINGS, objective: "chemistry-adjusted", stylePolicy: "optimize" },
      prefs,
      null,
    );
    if (typeof adj === "string") throw new Error(adj);
    expect(adj).toMatchObject({
      objective: "chemistry-adjusted",
      chemistryWeight: 0,
      stylePolicy: "optimize",
    });
  });
});

const lineup = (ids: number[], chemistry: number, mean: number, changes = 0): DisplayLineupDto =>
  ({
    formation: { id: "4-3-3", verification: "verified", notes: null },
    slots: ids.map((itemId, i) => ({
      slotId: `S${String(i)}`,
      position: "CM",
      itemId,
      rating: 85,
      positionalScore: mean,
      chemistry: 3,
    })),
    meanPositionalScore: mean,
    chemistry,
    objective: mean,
    scoringMode: "baseline",
    scoringReferenceId: null,
    styleSummary: { changes: Array<unknown>(changes).fill({}) } as unknown as StyleSummary,
  }) as unknown as DisplayLineupDto;

const record = (status: string, l: DisplayLineupDto | null, runtimeMs = 500): ResultRecordDto =>
  ({
    result: { status, runtimeMs },
    lineups: l ? [{ rank: 1, original: l, edited: null, steps: [] }] : [],
  }) as unknown as ResultRecordDto;

describe("chemistry-versus-quality frontier", () => {
  it("runs both policies at every minimum, chemistry-adjusted with no chemistry weight", () => {
    const v = frontierVariants();
    expect(FRONTIER_MINIMUMS).toEqual([0, 26, 28, 30, 31, 32, 33]);
    expect(v).toHaveLength(14);
    for (const x of v)
      expect(x.patch).toEqual({
        objective: "chemistry-adjusted",
        chemistryWeight: 0,
        minChemistry: x.minChemistry,
        stylePolicy: x.policy,
      });
    expect(new Set(v.map((x) => x.key)).size).toBe(14);
  });

  it("measures quality and XI changes against the same policy's unrestricted optimum", () => {
    const base = Array.from({ length: 11 }, (_, i) => i + 1);
    const rows = frontierRows([
      { key: "equipped:0", record: record("optimal", lineup(base, 26, 86.868, 11)) },
      {
        key: "equipped:30",
        record: record("optimal", lineup([...base.slice(0, 9), 50, 51], 30, 86.6, 9)),
      },
      { key: "equipped:33", record: record("infeasible", null) },
      { key: "optimize:0", record: record("optimal", lineup(base, 26, 87.115, 11)) },
      { key: "optimize:26", record: null },
    ]);
    expect(rows.map((r) => r.key)).toEqual([
      "equipped:0",
      "equipped:30",
      "equipped:33",
      "optimize:0",
      "optimize:26",
    ]);
    const r30 = rows[1];
    expect(r30?.deltaVsUnrestricted).toBeCloseTo(86.6 - 86.868, 12);
    expect(r30?.xiChanges).toBe(2);
    expect(r30?.styleChanges).toBe(9);
    expect(rows[2]).toMatchObject({ status: "infeasible", chemistry: null, quality: null });
    expect(rows[4]).toMatchObject({ status: "missing", quality: null });
    // Within a policy only: the optimized row is not measured against the equipped optimum.
    expect(rows[3]?.deltaVsUnrestricted).toBe(0);
  });
});

describe("comparing equipped and optimized styles", () => {
  const side = (policy: "equipped" | "optimize", score: number): CompareSide => ({
    label: policy,
    lineup: lineup([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], 26, score),
    profileId: "balanced",
    profileVersion: "v",
    profileName: "Balanced",
    objective: "chemistry-adjusted",
    chemistryWeight: 0,
    scoringMode: "baseline",
    scoringReferenceId: null,
    chemistryStylesId: "cs-aaaaaaaaaaaa",
    stylePolicy: policy,
  });

  it("does not compare scores across policies, and says why", () => {
    const c = compareLineups(side("equipped", 86.868), side("optimize", 87.115));
    expect(c.scoresComparable).toBe(false);
    expect(c.objectivesComparable).toBe(false);
    expect(c.tradeoff).toMatch(/equipped chemistry styles and the other with optimized/);
  });

  it("compares lineups of the same policy and table", () => {
    const c = compareLineups(side("optimize", 87.0), side("optimize", 87.115));
    expect(c.scoresComparable).toBe(true);
    expect(c.objectiveDelta).toBeCloseTo(0.115, 12);
    // A lineup saved before Phase 4D (no policy) counts as equipped.
    const old = Object.fromEntries(
      Object.entries(side("equipped", 86.8)).filter(([k]) => k !== "stylePolicy"),
    ) as unknown as CompareSide;
    expect(compareLineups(old, side("equipped", 86.868)).scoresComparable).toBe(true);
  });
});
