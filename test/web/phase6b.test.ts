/**
 * Phase 6B frontend logic: presets, slot-lock merging, lineup comparison
 * accuracy and the compact pitch layout.
 */
import { describe, expect, it } from "vitest";
import { FORMATIONS, getFormation } from "../../src/chemistry/formations.js";
import type { DisplayLineupDto, DisplaySlotDto } from "../../src/server/api.js";
import { compareLineups, type CompareSide } from "../../web/src/lib/compare.js";
import { locksFor, toRequest } from "../../web/src/lib/jobs.js";
import { pitchLayout } from "../../web/src/lib/pitch.js";
import {
  activePreset,
  applyPreset,
  DEFAULT_SETTINGS,
  PRESETS,
} from "../../web/src/lib/settings.js";

const PREFS = {
  locked: [],
  excluded: [],
  positionLocks: [
    { formationId: "4-3-3", slotId: "ST", itemId: 11 },
    { formationId: "4-3-3", slotId: "GK", itemId: 1 },
  ],
  classifications: {},
  budgets: { quick: 3000, standard: 10000, thorough: 30000 },
  checklistHidden: false,
  transferSettings: null,
};

describe("presets", () => {
  it("only change profile, objective, weight and minimum chemistry", () => {
    const custom = {
      ...DEFAULT_SETTINGS,
      mode: "thorough" as const,
      count: 3,
      includeActiveLoans: true,
    };
    for (const p of PRESETS) {
      const s = applyPreset(custom, p.id);
      expect(s.mode).toBe("thorough");
      expect(s.count).toBe(3);
      expect(s.includeActiveLoans).toBe(true);
      expect(s.formationIds).toEqual(["4-3-3"]);
      expect(activePreset(s)).toBe(p.id);
    }
  });

  it("map to the expected optimizer settings", () => {
    const req = (id: (typeof PRESETS)[number]["id"]) => {
      const r = toRequest(applyPreset(DEFAULT_SETTINGS, id), PREFS, null);
      if (typeof r === "string") throw new Error(r);
      return r;
    };
    expect(req("balanced")).toMatchObject({
      profileId: "balanced",
      objective: "balanced",
      chemistryWeight: 5,
      minChemistry: 0,
    });
    // Full chemistry is a hard requirement, never a softer objective.
    expect(req("full-chemistry")).toMatchObject({ objective: "balanced", minChemistry: 33 });
    expect(req("max-quality")).toMatchObject({ objective: "quality", minChemistry: 0 });
    expect(req("counter")).toMatchObject({ profileId: "counter", objective: "balanced" });
    expect(req("possession")).toMatchObject({ profileId: "possession", objective: "balanced" });
    expect(req("defensive")).toMatchObject({ profileId: "defensive", objective: "balanced" });
  });

  it("recognise the defaults as the balanced preset and custom settings as none", () => {
    expect(activePreset(DEFAULT_SETTINGS)).toBe("balanced");
    expect(activePreset({ ...DEFAULT_SETTINGS, chemistryWeight: 7 })).toBeNull();
  });
});

describe("slot locks", () => {
  it("uses saved locks for the selected formation; temporary locks win", () => {
    expect(locksFor(DEFAULT_SETTINGS, PREFS)).toEqual([
      { slotId: "ST", itemId: 11 },
      { slotId: "GK", itemId: 1 },
    ]);
    expect(locksFor({ formationIds: ["4-4-2"] }, PREFS)).toEqual([]);
    // A temporary lock on the same slot, or of the same card, replaces the saved one.
    expect(locksFor(DEFAULT_SETTINGS, PREFS, [{ slotId: "ST", itemId: 99 }])).toEqual([
      { slotId: "GK", itemId: 1 },
      { slotId: "ST", itemId: 99 },
    ]);
    expect(locksFor(DEFAULT_SETTINGS, PREFS, [{ slotId: "CM", itemId: 11 }])).toEqual([
      { slotId: "GK", itemId: 1 },
      { slotId: "CM", itemId: 11 },
    ]);
  });
});

function lineup(
  items: number[],
  chem: number[],
  scores: number[],
  over: Partial<DisplayLineupDto> = {},
): DisplayLineupDto {
  const f = getFormation("4-3-3");
  if (!f) throw new Error();
  const slots: DisplaySlotDto[] = f.slots.map((s, i) => ({
    slotId: s.id,
    position: s.position,
    itemId: items[i] ?? 0,
    rating: 80 + (i % 5),
    positionalScore: scores[i] ?? 80,
    positionalRank: null,
    chemistry: chem[i] ?? 3,
    classification: "unknown",
    loan: false,
    why: null,
    edited: false,
  }));
  const chemistry = slots.reduce((n, s) => n + s.chemistry, 0);
  const mean = slots.reduce((n, s) => n + s.positionalScore, 0) / 11;
  return {
    scoringMode: "baseline",
    scoringReferenceId: null,
    rank: 1,
    origin: "solver",
    optimality: "optimal",
    formation: { id: "4-3-3", verification: "verified", notes: null },
    manager: null,
    slots,
    meanPositionalScore: mean,
    chemistry,
    objective: mean + (5 * chemistry) / 33,
    objectiveDescription: "",
    profileId: "balanced",
    profileVersion: "2026-12-06",
    chemistryProvisional: true,
    chemistryAssumptions: [],
    valid: true,
    issues: [],
    notes: [],
    ...over,
  };
}

const side = (
  label: string,
  l: DisplayLineupDto,
  over: Partial<CompareSide> = {},
): CompareSide => ({
  label,
  lineup: l,
  profileId: "balanced",
  profileVersion: "2026-12-06",
  profileName: "Balanced",
  objective: "balanced",
  chemistryWeight: 5,
  scoringMode: "baseline",
  scoringReferenceId: null,
  ...over,
});

const IDS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];

describe("lineup comparison", () => {
  const a = lineup(
    IDS,
    [3, 3, 3, 3, 3, 3, 3, 2, 3, 3, 3],
    [80, 81, 82, 83, 84, 85, 86, 87, 88, 89, 90],
  );
  // B swaps two players (CM and ST): more quality, less chemistry.
  const bIds = [1, 2, 3, 4, 5, 6, 77, 8, 9, 99, 11];
  const b = lineup(
    bIds,
    [2, 2, 3, 3, 3, 3, 2, 2, 3, 2, 3],
    [80, 81, 82, 83, 84, 85, 90, 87, 88, 95, 90],
  );

  it("finds shared, entering and leaving players and per-slot differences", () => {
    const c = compareLineups(side("A", a), side("B", b));
    expect(c.shared.length).toBe(9);
    expect([...c.entering].sort((x, y) => x - y)).toEqual([77, 99]);
    expect([...c.leaving].sort((x, y) => x - y)).toEqual([7, 10]);
    expect(c.slots.filter((s) => !s.same).map((s) => s.slotId)).toEqual(["CM", "ST"]);
    expect(c.chemistryDelta).toBe(b.chemistry - a.chemistry);
    expect(c.scoreDelta).toBeCloseTo(b.meanPositionalScore - a.meanPositionalScore, 12);
    expect(c.objectiveDelta).toBeCloseTo(b.objective - a.objective, 12);
  });

  it("explains the quality/chemistry trade-off", () => {
    const c = compareLineups(side("A", a), side("B", b));
    expect(c.chemistryDelta).toBeLessThan(0);
    expect(c.scoreDelta).toBeGreaterThan(0);
    expect(c.tradeoff).toMatch(/^A trades individual quality for squad chemistry/);
    expect(c.tradeoff).toMatch(/5\/33/);
    expect(c.tradeoff).toMatch(/modelling assumption/);
  });

  it("never compares scores or objectives across tactical profiles", () => {
    const c = compareLineups(
      side("A", a),
      side("B", b, { profileId: "counter", profileName: "Counter" }),
    );
    expect(c.scoresComparable).toBe(false);
    expect(c.scoreDelta).toBeNull();
    expect(c.objectiveDelta).toBeNull();
    expect(c.chemistryDelta).toBe(b.chemistry - a.chemistry);
    expect(c.tradeoff).toMatch(/different tactical profiles/);
  });

  it("compares scores but not objectives across objective modes", () => {
    const c = compareLineups(side("A", a), side("B", b, { objective: "quality" }));
    expect(c.scoreDelta).not.toBeNull();
    expect(c.objectiveDelta).toBeNull();
    const w = compareLineups(side("A", a), side("B", b, { chemistryWeight: 8 }));
    expect(w.objectiveDelta).toBeNull();
  });

  it("reports no trade-off when one lineup dominates", () => {
    const better = lineup(
      IDS,
      [3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3],
      [90, 81, 82, 83, 84, 85, 86, 87, 88, 89, 90],
    );
    expect(compareLineups(side("A", a), side("B", better)).tradeoff).toMatch(
      /B is at least as good/,
    );
    expect(compareLineups(side("A", a), side("B", a)).tradeoff).toMatch(/same chemistry/);
  });
});

describe("compact pitch layout", () => {
  it("keeps every slot inside the pitch with room for cards", () => {
    for (const f of FORMATIONS) {
      for (const p of pitchLayout(f.slots)) {
        expect(p.y, `${f.id} ${p.slotId}`).toBeGreaterThanOrEqual(10);
        expect(p.y, `${f.id} ${p.slotId}`).toBeLessThanOrEqual(90);
      }
    }
  });

  it("gives every card in the verified 4-3-3 its own footprint (no overlap)", () => {
    const f = getFormation("4-3-3");
    if (!f) throw new Error();
    const pts = pitchLayout(f.slots);
    // Card footprint as a share of the pitch: about 19.5% wide, 15% tall.
    for (const p of pts)
      for (const q of pts) {
        if (p.slotId >= q.slotId) continue;
        const apart = Math.abs(p.x - q.x) >= 19.5 || Math.abs(p.y - q.y) >= 15;
        expect(apart, `${p.slotId} vs ${q.slotId}`).toBe(true);
      }
  });
});
