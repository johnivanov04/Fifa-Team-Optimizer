/**
 * Audit regressions (pure frontend logic): current-settings conflicts,
 * constraint-preserving re-optimization requests, and scoped chemistry claims.
 */
import { describe, expect, it } from "vitest";
import { getFormation } from "../../src/chemistry/formations.js";
import type { DisplaySlotDto, OptimizeRequestDto, ResultSummaryDto } from "../../src/server/api.js";
import { settingsConflicts } from "../../web/src/lib/conflicts.js";
import { currentSettingsRequest, keepChangesRequest } from "../../web/src/lib/jobs.js";
import { bestChemistry } from "../../web/src/lib/results.js";

const f = getFormation("4-3-3");
if (!f) throw new Error();
const SLOTS: DisplaySlotDto[] = f.slots.map((s, i) => ({
  slotId: s.id,
  position: s.position,
  itemId: 100 + i,
  rating: 85,
  positionalScore: 85,
  positionalRank: null,
  chemistry: 3,
  classification: "unknown",
  loan: false,
  why: null,
  edited: false,
}));
const LINEUP = {
  slots: SLOTS,
  formation: { id: "4-3-3", verification: "verified" as const, notes: null },
};
const at = (slotId: string) => SLOTS.find((s) => s.slotId === slotId)?.itemId ?? 0;
const PREFS = { locked: [], excluded: [], positionLocks: [], classifications: {} };
const name = (id: number) => `#${String(id)}`;

describe("3. current-settings conflicts", () => {
  it("reports nothing when settings still match", () => {
    expect(settingsConflicts(LINEUP, PREFS, {}, name)).toEqual([]);
    // Locks satisfied by the lineup are not conflicts.
    expect(
      settingsConflicts(
        LINEUP,
        {
          ...PREFS,
          locked: [at("ST")],
          positionLocks: [{ formationId: "4-3-3", slotId: "GK", itemId: at("GK") }],
        },
        {},
        name,
      ),
    ).toEqual([]);
  });

  it("flags XI cards excluded later, missing locked cards and broken slot locks", () => {
    const c = settingsConflicts(
      LINEUP,
      {
        ...PREFS,
        excluded: [at("CM")],
        locked: [999],
        positionLocks: [
          { formationId: "4-3-3", slotId: "ST", itemId: 998 },
          { formationId: "4-4-2", slotId: "ST", itemId: 997 }, // another formation: ignored
        ],
      },
      {},
      name,
    );
    expect(c).toHaveLength(3);
    expect(c[0]).toMatch(/#\d+ \(CM\) is now excluded/);
    expect(c[1]).toMatch(/#999 is locked into every XI but is not in this lineup/);
    expect(c[2]).toMatch(/ST is locked to #998, but this lineup has #\d+ there/);
  });

  it("flags changed declarations for XI cards only when the run's declarations are known", () => {
    const now = {
      ...PREFS,
      classifications: { [String(at("LW"))]: "icon" as const, "5555": "hero" as const },
    };
    expect(settingsConflicts(LINEUP, now, {}, name)).toEqual([
      expect.stringMatching(/classification of 1 card in this XI changed/),
    ]);
    expect(settingsConflicts(LINEUP, now, { [String(at("LW"))]: "icon" }, name)).toEqual([]);
    expect(settingsConflicts(LINEUP, now, null, name)).toEqual([]);
  });
});

const SETTINGS: OptimizeRequestDto = {
  snapshotId: "20261207T000000000Z-abcd",
  formationIds: ["4-3-3"],
  allowUnverified: false,
  profileId: "counter",
  objective: "balanced",
  chemistryWeight: 5,
  minChemistry: 28,
  includeActiveLoans: false,
  lockedItems: [at("RB")],
  excludedItems: [1, 2],
  positionLocks: [{ slotId: "GK", itemId: at("GK") }],
  manager: { nationId: 14, leagueId: 13 },
  count: 3,
  timeLimitMs: 10_000,
  strictChemistry: true,
  purpose: "main",
};

describe("2. re-optimizing keeps hard constraints", () => {
  const edited = {
    ...LINEUP,
    slots: SLOTS.map((s) => (s.slotId === "ST" ? { ...s, itemId: 777, edited: true } : s)),
  };

  it("keeps every original constraint, adds later locks/exclusions, and locks the changes", () => {
    const later = {
      locked: [at("LB")],
      excluded: [3],
      positionLocks: [
        { formationId: "4-3-3", slotId: "LW", itemId: at("LW") },
        { formationId: "4-4-2", slotId: "LM", itemId: 5 },
      ],
    };
    const r = keepChangesRequest(SETTINGS, edited, later);
    expect(r).toMatchObject({
      snapshotId: SETTINGS.snapshotId,
      formationIds: ["4-3-3"],
      profileId: "counter",
      minChemistry: 28,
      includeActiveLoans: false,
      strictChemistry: true,
      manager: { nationId: 14, leagueId: 13 },
      count: 1,
      purpose: "main",
    });
    expect([...r.lockedItems].sort()).toEqual([at("RB"), at("LB")].sort());
    expect([...r.excludedItems].sort()).toEqual([1, 2, 3]);
    expect([...r.positionLocks].sort((a, b) => a.slotId.localeCompare(b.slotId))).toEqual([
      { slotId: "GK", itemId: at("GK") },
      { slotId: "LW", itemId: at("LW") },
      { slotId: "ST", itemId: 777 },
    ]);
  });

  it("never drops an original slot lock when a different slot was edited", () => {
    const r = keepChangesRequest(SETTINGS, edited, { locked: [], excluded: [], positionLocks: [] });
    expect(r.positionLocks).toContainEqual({ slotId: "GK", itemId: at("GK") });
  });

  it("re-running with current settings replaces locks and exclusions but keeps the rest", () => {
    const r = currentSettingsRequest(SETTINGS, {
      locked: [9],
      excluded: [],
      positionLocks: [{ formationId: "4-3-3", slotId: "CM", itemId: 8 }],
    });
    expect(r).toMatchObject({
      minChemistry: 28,
      strictChemistry: true,
      profileId: "counter",
      count: 3,
    });
    expect(r.lockedItems).toEqual([9]);
    expect(r.excludedItems).toEqual([]);
    expect(r.positionLocks).toEqual([{ slotId: "CM", itemId: 8 }]);
  });
});

function summary(over: Partial<ResultSummaryDto>): ResultSummaryDto {
  return {
    id: "0000000000000001",
    savedAt: "2026-12-07T00:00:00.000Z",
    snapshotId: "s",
    profileName: "Balanced",
    scoringMode: "baseline",
    objective: "balanced",
    minChemistry: 0,
    purpose: "main",
    status: "optimal",
    formationId: "4-3-3",
    chemistry: 30,
    objectiveValue: 89,
    edited: false,
    chemistryScope: "A",
    scopeText: "4-3-3",
    ...over,
  };
}

describe("4. scoped best-chemistry claims", () => {
  it("ignores results from other scopes", () => {
    const r = bestChemistry(
      [
        summary({ chemistry: 30 }),
        summary({ chemistry: 33, objective: "chemistry-first", chemistryScope: "B" }),
        summary({ minChemistry: 33, status: "infeasible", chemistry: null, chemistryScope: "C" }),
      ],
      "A",
    );
    expect(r).toEqual({ best: 30, proven: false, fullInfeasible: false, runs: 1 });
  });

  it("is proven only by a completed chemistry-first search (or a proven 33/33) in scope", () => {
    expect(
      bestChemistry(
        [summary({ chemistry: 31, objective: "chemistry-first", status: "feasible" })],
        "A",
      ).proven,
    ).toBe(false);
    expect(
      bestChemistry([summary({ chemistry: 31, objective: "chemistry-first" })], "A").proven,
    ).toBe(true);
    expect(bestChemistry([summary({ chemistry: 33 })], "A").proven).toBe(true);
    // A proven lower value does not prove a higher heuristic one.
    expect(
      bestChemistry(
        [
          summary({ chemistry: 30, objective: "chemistry-first" }),
          summary({ chemistry: 31, status: "feasible" }),
        ],
        "A",
      ).proven,
    ).toBe(false);
  });

  it("reports full-chemistry infeasibility only within scope", () => {
    const r = bestChemistry(
      [
        summary({ chemistry: 31 }),
        summary({ minChemistry: 33, status: "infeasible", chemistry: null }),
      ],
      "A",
    );
    expect(r.fullInfeasible).toBe(true);
    expect(r.best).toBe(31);
  });
});
