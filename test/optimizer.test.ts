/**
 * Lineup optimizer tests. Exact results are checked against an independent
 * brute-force reference (test/fixtures/optimizer.ts), never against the solver.
 */
import { describe, expect, it } from "vitest";
import { calculateChemistry } from "../src/chemistry/engine.js";
import { FC27_RULESET } from "../src/chemistry/rules.js";
import type { ChemistryProfile } from "../src/chemistry/types.js";
import { optimizeLineups } from "../src/optimizer/optimize.js";
import { compile, setChemistry } from "../src/optimizer/search.js";
import type { OptimizationResult } from "../src/optimizer/types.js";
import { bruteForce, F433, oc, request, rng, smallPool } from "./fixtures/optimizer.js";

const W = 5 / 33;
const ids = (r: OptimizationResult, i = 0) =>
  (r.lineups[i]?.slots.map((s) => s.itemId) ?? []).sort((a, b) => a - b).join(",");

/** Every hard constraint, checked independently of the solver. */
function assertValid(r: OptimizationResult, minChem = 0) {
  for (const l of r.lineups) {
    expect(l.slots).toHaveLength(11);
    expect(new Set(l.slots.map((s) => s.itemId)).size).toBe(11);
    expect(l.validation.valid).toBe(true);
    expect(l.validation.issues.filter((i) => i.code === "OUT_OF_POSITION")).toEqual([]);
    expect(l.chemistry).toBeGreaterThanOrEqual(minChem);
  }
}

describe("exact optimum matches brute force", () => {
  const seeds = [1, 2, 3, 4, 5, 6];

  it.each(seeds)("balanced objective, seed %i", (seed) => {
    const pool = smallPool(seed);
    const brute = bruteForce(pool, F433(), { wc: W });
    const r = optimizeLineups(request(pool, { count: 3 }));
    expect(r.status).toBe("optimal");
    assertValid(r);
    const want = brute.sets.slice(0, 3);
    expect(r.lineups.map((l) => l.objective)).toHaveLength(want.length);
    r.lineups.forEach((l, i) => {
      expect(l.objective).toBeCloseTo(want[i]?.objective ?? NaN, 9);
    });
    expect(ids(r)).toBe(want[0]?.ids);
  });

  it.each(seeds.slice(0, 3))("quality and chemistry-first objectives, seed %i", (seed) => {
    const pool = smallPool(seed);
    const quality = optimizeLineups(request(pool, { objective: { mode: "quality" }, count: 1 }));
    expect(quality.lineups[0]?.objective).toBeCloseTo(
      bruteForce(pool, F433(), { wc: 0 }).sets[0]?.objective ?? NaN,
      9,
    );
    const chemFirst = optimizeLineups(
      request(pool, { objective: { mode: "chemistry-first" }, count: 1 }),
    );
    const bf = bruteForce(pool, F433(), { wc: 1000 }).sets[0];
    expect(chemFirst.lineups[0]?.chemistry).toBe(bf?.chemistry);
    expect(chemFirst.lineups[0]?.meanPositionalScore).toBeCloseTo(bf?.mean ?? NaN, 9);
  });

  it.each(seeds.slice(0, 4))("minimum chemistry, seed %i", (seed) => {
    const pool = smallPool(seed);
    const free = bruteForce(pool, F433(), { wc: W });
    const target = Math.min(33, (free.sets[0]?.chemistry ?? 0) + 3);
    const brute = bruteForce(pool, F433(), { wc: W, minChemistry: target });
    const r = optimizeLineups(request(pool, { minChemistry: target, count: 1 }));
    if (brute.sets.length === 0) {
      expect(r.status).toBe("infeasible");
      expect(r.lineups).toEqual([]);
    } else {
      expect(r.status).toBe("optimal");
      assertValid(r, target);
      expect(r.lineups[0]?.objective).toBeCloseTo(brute.sets[0]?.objective ?? NaN, 9);
    }
  });

  it("with a manager", () => {
    const pool = smallPool(9);
    const manager = { nationId: 21, leagueId: 10 };
    const brute = bruteForce(pool, F433(), { wc: W, manager });
    const r = optimizeLineups(request(pool, { managers: [manager], count: 1 }));
    expect(r.lineups[0]?.objective).toBeCloseTo(brute.sets[0]?.objective ?? NaN, 9);
    expect(r.lineups[0]?.manager).toEqual(manager);
  });

  it("chooses the better of several candidate managers (or none)", () => {
    const pool = smallPool(10);
    const managers = [null, { nationId: 21, leagueId: 10 }, { nationId: 99, leagueId: 99 }];
    const best = Math.max(
      ...managers.map(
        (m) => bruteForce(pool, F433(), { wc: W, manager: m }).sets[0]?.objective ?? -1,
      ),
    );
    const r = optimizeLineups(request(pool, { managers, count: 1 }));
    expect(r.lineups[0]?.objective).toBeCloseTo(best, 9);
  });

  it("rating-only optimization matches brute force on ratings", () => {
    const pool = smallPool(11);
    const r = optimizeLineups(request(pool, { scoreSource: "rating", count: 1 }));
    expect(r.lineups[0]?.objective).toBeCloseTo(
      bruteForce(pool, F433(), { wc: W, scoreSource: "rating" }).sets[0]?.objective ?? NaN,
      9,
    );
  });
});

describe("chemistry-dependent selection", () => {
  // Ten players share league 50; two STs: a lone 90 vs an 84 in league 50.
  // Hand calc: with the 84 ST all 11 share the league (count 11 → +3 each = 33).
  // With the 90 ST, ten share it (count 10 → +3 for 10 = 30; ST 0).
  //   84 ST: mean = (10×80 + 84)/11 = 80.364, chem 33 → objective 80.364 + 5 = 85.364
  //   90 ST: mean = (10×80 + 90)/11 = 80.909, chem 30 → objective 80.909 + 4.545 = 85.455
  // So with weight 5 the 90 still wins, but with weight 10 the 84 wins:
  //   84: 80.364 + 10 = 90.364; 90: 80.909 + 9.091 = 90.000.
  const core = ["GK", "LB", "CB", "CB", "RB", "CM", "CM", "CM", "LW", "RW"].map((pos) =>
    oc({ positions: [pos], value: 80, league: 50 }),
  );
  const loneStar = oc({ positions: ["ST"], value: 90 });
  const linked = oc({ positions: ["ST"], value: 84, league: 50 });

  it("keeps the stronger player when chemistry is worth less", () => {
    const r = optimizeLineups(request([...core, loneStar, linked], { count: 1 }));
    expect(r.lineups[0]?.slots.find((s) => s.position === "ST")?.itemId).toBe(loneStar.itemId);
    expect(r.lineups[0]?.objective).toBeCloseTo(890 / 11 + (5 * 30) / 33, 9);
  });

  it("picks a lower-scoring player when chemistry is worth more", () => {
    const r = optimizeLineups(
      request([...core, loneStar, linked], {
        objective: { mode: "balanced", chemistryWeight: 10 },
        count: 1,
      }),
    );
    const st = r.lineups[0]?.slots.find((s) => s.position === "ST");
    expect(st?.itemId).toBe(linked.itemId);
    expect(r.lineups[0]?.chemistry).toBe(33);
    expect(st?.alternative).toMatchObject({ itemId: loneStar.itemId, deltaChemistry: -3 });
    // Swap back to the 90 ST: (890/11 + 10×30/33) − (884/11 + 10) ≈ −0.364.
    expect(st?.alternative?.deltaObjective).toBeCloseTo(
      890 / 11 + (10 * 30) / 33 - (884 / 11 + 10),
      9,
    );
    expect(st?.why).toMatch(/Chosen over a higher-scoring card/);
  });

  it("solver chemistry agrees with the Phase 3 engine on random sets", () => {
    const r = rng(42);
    const profiles: ChemistryProfile[] = [
      { classification: "standard", basis: "declared" },
      { classification: "unknown" },
      { classification: "hero", basis: "declared" },
      { classification: "hall-of-fut", basis: "declared" },
      { classification: "icon", basis: "declared" },
      {
        classification: "custom-boost",
        basis: "declared",
        contributions: { club: 2, league: 1, nation: 1, fullChemistryInPosition: false },
        note: "synthetic",
      },
    ];
    const f = F433();
    for (let trial = 0; trial < 200; trial++) {
      const cards = f.slots.map((s) =>
        oc({
          positions: [s.position],
          club: 1 + Math.floor(r() * 4),
          league: 10 + Math.floor(r() * 3),
          nation: 20 + Math.floor(r() * 4),
          profile: profiles[Math.floor(r() * profiles.length)] ?? { classification: "unknown" },
        }),
      );
      const manager =
        r() < 0.5
          ? { nationId: 20 + Math.floor(r() * 4), leagueId: 10 + Math.floor(r() * 3) }
          : null;
      const affiliations = r() < 0.3 ? [[1, 2]] : [];
      const p = compile({
        formation: f,
        cards: cards.map((c) => {
          const prof = c.chemistry.profile;
          const rule =
            prof.classification === "custom-boost"
              ? { club: 2, nation: 1, league: 1, every: 0, full: false }
              : prof.classification === "icon"
                ? { club: 1, nation: 1, league: 0, every: 1, full: true }
                : prof.classification === "hero" || prof.classification === "hall-of-fut"
                  ? { club: 1, nation: 1, league: 1, every: 0, full: true }
                  : { club: 1, nation: 1, league: 1, every: 0, full: false };
          return {
            itemId: c.itemId,
            assetId: c.assetId,
            clubId: c.chemistry.clubId,
            leagueId: c.chemistry.leagueId,
            nationId: c.chemistry.nationId,
            contributions: rule,
            scoreFor: () => 80,
          };
        }),
        ruleset: FC27_RULESET,
        affiliations,
        manager,
      });
      const engine = calculateChemistry(
        {
          formation: f,
          assignments: f.slots.map((s, i) => ({
            slotId: s.id,
            card: (cards[i] ?? oc({ positions: [] })).chemistry,
          })),
          substitutes: [],
          reserves: [],
        },
        { ruleset: FC27_RULESET, manager, affiliations },
      );
      expect(
        setChemistry(
          p,
          cards.map((_, i) => i),
        ).total,
      ).toBe(engine.total);
    }
  });
});

describe("hard constraints", () => {
  it("never uses two versions of the same player", () => {
    const pool = smallPool(3);
    const twin = oc({ positions: ["ST", "LW", "RW"], value: 99, assetId: pool[13]?.assetId ?? 0 });
    const r = optimizeLineups(request([...pool, twin], { count: 3 }));
    assertValid(r);
    for (const l of r.lineups) {
      const assets = l.slots.map(
        (s) => [...pool, twin].find((c) => c.itemId === s.itemId)?.assetId,
      );
      expect(new Set(assets).size).toBe(11);
    }
  });

  it("respects locks and position locks, matching brute force; relaxing never lowers the optimum", () => {
    const pool = smallPool(5);
    const free = optimizeLineups(request(pool, { count: 1 }));
    const notChosen = pool.find(
      (c) =>
        c.chemistry.eligiblePositions.includes("CM") &&
        !free.lineups[0]?.slots.some((s) => s.itemId === c.itemId),
    );
    if (!notChosen) throw new Error("fixture");
    const locked = optimizeLineups(request(pool, { lockedItems: [notChosen.itemId], count: 1 }));
    expect(locked.lineups[0]?.slots.map((s) => s.itemId)).toContain(notChosen.itemId);
    expect(locked.lineups[0]?.objective).toBeCloseTo(
      bruteForce(pool, F433(), { wc: W, locked: [notChosen.itemId] }).sets[0]?.objective ?? NaN,
      9,
    );
    expect(locked.lineups[0]?.objective ?? Infinity).toBeLessThanOrEqual(
      (free.lineups[0]?.objective ?? 0) + 1e-9,
    );

    const positionLock = { itemId: notChosen.itemId, slotId: "RCM" };
    const pl = optimizeLineups(request(pool, { positionLocks: [positionLock], count: 1 }));
    expect(pl.lineups[0]?.slots.find((s) => s.slotId === "RCM")?.itemId).toBe(notChosen.itemId);
    expect(pl.lineups[0]?.objective).toBeCloseTo(
      bruteForce(pool, F433(), { wc: W, positionLocks: [positionLock] }).sets[0]?.objective ?? NaN,
      9,
    );
  });

  it("excludes cards", () => {
    const pool = smallPool(6);
    const free = optimizeLineups(request(pool, { count: 1 }));
    const firstId = free.lineups[0]?.slots[0]?.itemId ?? 0;
    const r = optimizeLineups(request(pool, { excludedItems: [firstId], count: 1 }));
    expect(r.lineups[0]?.slots.map((s) => s.itemId)).not.toContain(firstId);
    expect(r.pool.excludedUser).toBe(1);
  });

  it("applies the loan policy: excluded by default, active allowed on request, expired never", () => {
    const pool = smallPool(7);
    const star = (loan: {
      matchesRemaining: number | null;
      expiresAtEpochSeconds: number | null;
    }) => oc({ positions: ["GK"], face: [99, 99, 99, 99, 99, 99], loan });
    const active = star({ matchesRemaining: 3, expiresAtEpochSeconds: null });
    const expired = star({ matchesRemaining: null, expiresAtEpochSeconds: 1_700_000_000 });
    const cards = [...pool, active, expired];
    const def = optimizeLineups(request(cards, { count: 1 }));
    expect(def.lineups[0]?.slots.some((s) => s.loan)).toBe(false);
    expect(def.pool.excludedLoans).toBe(2);
    const allow = optimizeLineups(request(cards, { loanPolicy: "active", count: 1 }));
    expect(allow.lineups[0]?.slots.find((s) => s.position === "GK")?.itemId).toBe(active.itemId);
    expect(allow.lineups[0]?.slots.map((s) => s.itemId)).not.toContain(expired.itemId);
    expect(allow.pool.excludedLoans).toBe(1);
  });

  it("strict chemistry mode drops undeclared classifications", () => {
    const pool = smallPool(8).map((c, i) =>
      i === 0
        ? { ...c, chemistry: { ...c.chemistry, profile: { classification: "unknown" as const } } }
        : c,
    );
    const r = optimizeLineups(request(pool, { strictChemistry: true, count: 1 }));
    expect(r.pool.excludedStrict).toBe(1);
    expect(r.lineups[0]?.slots.map((s) => s.itemId)).not.toContain(pool[0]?.itemId);
  });
});

describe("infeasible, invalid and limited searches", () => {
  it("proves infeasibility when the minimum chemistry cannot be reached", () => {
    const pool = smallPool(2).map((c, i) => ({
      ...c,
      chemistry: { ...c.chemistry, clubId: 500 + i, leagueId: 600 + i, nationId: 700 + i },
    }));
    const r = optimizeLineups(request(pool, { minChemistry: 1, count: 1 }));
    expect(r.status).toBe("infeasible");
    expect(r.problems.join(" ")).toMatch(/no lineup satisfies the constraints/);
  });

  it("explains pre-check infeasibility", () => {
    const noGk = smallPool(1).filter((c) => !c.chemistry.eligiblePositions.includes("GK"));
    const r = optimizeLineups(request(noGk, { count: 1 }));
    expect(r.status).toBe("infeasible");
    expect(r.problems.join(" ")).toMatch(/no eligible card for GK \(GK\)/);
    expect(r.searches[0]?.termination).toBe("precheck");
  });

  it.each([
    ["minimum chemistry 34", { minChemistry: 34 }, /0 to 33/],
    [
      "negative chemistry weight",
      { objective: { mode: "balanced" as const, chemistryWeight: -1 } },
      /non-negative/,
    ],
    ["unknown locked item", { lockedItems: [1] }, /not in the club/],
    ["no formation", { formations: [] }, /No formation/],
  ])("rejects an invalid request: %s", (_label, extra, pattern) => {
    const r = optimizeLineups(request(smallPool(1), extra));
    expect(r.status).toBe("invalid-request");
    expect(r.problems.join(" ")).toMatch(pattern);
  });

  it("rejects a card that is both locked and excluded", () => {
    const pool = smallPool(1);
    const id = pool[0]?.itemId ?? 0;
    const r = optimizeLineups(request(pool, { lockedItems: [id], excludedItems: [id] }));
    expect(r.status).toBe("invalid-request");
    expect(r.problems.join(" ")).toMatch(/both locked and excluded/);
  });

  it("never reports a node-limited search as optimal or infeasible", () => {
    const pool = smallPool(4);
    const r = optimizeLineups(request(pool, { limits: { maxNodes: 3, timeMs: 60_000 }, count: 1 }));
    expect(["feasible", "no-solution-before-limit"]).toContain(r.status);
    expect(r.searches[0]?.termination).toBe("node-limit");
    for (const l of r.lineups) expect(l.optimality).toBe("feasible");
    const brute = bruteForce(pool, F433(), { wc: W }).sets[0]?.objective ?? 0;
    // A heuristic or partial result never exceeds the true optimum, and the bound is valid.
    expect(r.lineups[0]?.objective ?? -Infinity).toBeLessThanOrEqual(brute + 1e-9);
    expect(r.searches[0]?.upperBound ?? Infinity).toBeGreaterThanOrEqual(brute - 1e-9);
  });
});

describe("alternatives, ties and determinism", () => {
  it("returns the k best distinct lineups, never slot-swap duplicates, and no invented extras", () => {
    const pool = smallPool(3);
    const brute = bruteForce(pool, F433(), { wc: W });
    const r = optimizeLineups(request(pool, { count: 8 }));
    const keys = r.lineups.map((_, i) => ids(r, i));
    expect(new Set(keys).size).toBe(keys.length);
    expect(r.lineups).toHaveLength(Math.min(8, brute.sets.length));
    r.lineups.forEach((l, i) => {
      expect(l.objective).toBeCloseTo(brute.sets[i]?.objective ?? NaN, 9);
    });
    // A tiny pool with exactly one feasible XI yields one lineup, not five.
    const exact = ["GK", "LB", "CB", "CB", "RB", "CM", "CM", "CM", "LW", "ST", "RW"].map((pos) =>
      oc({ positions: [pos] }),
    );
    const one = optimizeLineups(request(exact, { count: 5 }));
    expect(one.lineups).toHaveLength(1);
    expect(one.warnings.join(" ")).toMatch(/Only 1 distinct lineup/);
  });

  it("enforces a minimum number of different players between alternatives", () => {
    const r = optimizeLineups(request(smallPool(5), { count: 3, minDifferentPlayers: 3 }));
    for (let i = 0; i < r.lineups.length; i++) {
      for (let j = 0; j < i; j++) {
        const a = new Set(r.lineups[j]?.slots.map((s) => s.itemId));
        expect(r.lineups[i]?.slots.filter((s) => !a.has(s.itemId)).length).toBeGreaterThanOrEqual(
          3,
        );
      }
    }
  });

  it("is deterministic under input reordering and flags close scores", () => {
    const base = smallPool(1);
    const a = optimizeLineups(request(base, { count: 3 }));
    const b = optimizeLineups(request([...base].reverse(), { count: 3 }));
    a.lineups.forEach((l, i) => {
      expect(l.objective).toBeCloseTo(b.lineups[i]?.objective ?? NaN, 9);
    });
    expect([0, 1, 2].map((i) => ids(a, i))).toEqual([0, 1, 2].map((i) => ids(b, i)));
    const close = a.lineups
      .slice(1)
      .filter((l) => (a.lineups[0]?.objective ?? 0) - l.objective < 1);
    for (const l of close) expect(l.notes.join(" ")).toMatch(/practically uncertain/);
  });

  it("chooses among identical-value cards by lowest item IDs", () => {
    const core = ["GK", "LB", "CB", "CB", "RB", "CM", "CM", "CM", "LW", "RW"].map((pos) =>
      oc({ positions: [pos], value: 80, league: 50 }),
    );
    const twinA = oc({ positions: ["ST"], value: 85, league: 50, itemId: 2 });
    const twinB = oc({ positions: ["ST"], value: 85, league: 50, itemId: 1 });
    const r = optimizeLineups(request([...core, twinA, twinB], { count: 2 }));
    expect(r.lineups[0]?.slots.find((s) => s.position === "ST")?.itemId).toBe(1);
    expect(r.lineups[1]?.objective).toBe(r.lineups[0]?.objective);
  });
});

describe("results and explanations", () => {
  it("reports scores, chemistry and objective consistently", () => {
    const pool = smallPool(6);
    const r = optimizeLineups(
      request(pool, { count: 1, club: { observed: 16, expectedTotal: 40 } }),
    );
    const l = r.lineups[0];
    if (!l) throw new Error("no lineup");
    const mean = l.slots.reduce((n, s) => n + s.positionalScore, 0) / 11;
    expect(l.meanPositionalScore).toBeCloseTo(mean, 12);
    expect(l.chemistry).toBe(l.slots.reduce((n, s) => n + s.chemistry, 0));
    expect(l.objective).toBeCloseTo(mean + (5 * l.chemistry) / 33, 12);
    expect(l.objectiveDescription).toBe("mean positional score + 5 × chemistry / 33");
    expect(l.formation).toMatchObject({ id: "4-3-3", verification: "verified" });
    expect(r.club.complete).toBe(false);
    expect(r.warnings.join(" ")).toMatch(/incomplete \(16 of 40 cards\)/);
    for (const s of l.slots) {
      expect(s.why).toMatch(/Positional score/);
      if (s.alternative) {
        // The swap's chemistry is recalculated by the engine, not assumed.
        const swapped = l.slots.map((x) =>
          x.slotId === s.slotId ? s.alternative?.itemId : x.itemId,
        );
        const cards = swapped.map((id) => pool.find((c) => c.itemId === id));
        const engine = calculateChemistry(
          {
            formation: F433(),
            assignments: F433().slots.map((slot, i) => ({
              slotId: slot.id,
              card: (cards[i] ?? oc({ positions: [] })).chemistry,
            })),
            substitutes: [],
            reserves: [],
          },
          { ruleset: FC27_RULESET },
        ).total;
        expect(s.alternative.deltaChemistry).toBe(engine - l.chemistry);
      }
    }
  });

  it("marks provisional chemistry and lists assumptions", () => {
    const pool = smallPool(2).map((c) => ({
      ...c,
      chemistry: { ...c.chemistry, profile: { classification: "unknown" as const } },
    }));
    const r = optimizeLineups(request(pool, { count: 1 }));
    expect(r.lineups[0]?.chemistryProvisional).toBe(true);
    expect(r.lineups[0]?.chemistryAssumptions.join(" ")).toMatch(
      /no declared chemistry classification/,
    );
    expect(r.lineups[0]?.slots.every((s) => s.classification === "unknown")).toBe(true);
  });

  it("handles special chemistry profiles exactly (Hero / Hall of FUT / ICON)", () => {
    const pool = smallPool(12);
    pool[13] = {
      ...(pool[13] ?? oc({ positions: ["ST"] })),
      chemistry: {
        ...(pool[13] ?? oc({ positions: ["ST"] })).chemistry,
        profile: { classification: "hall-of-fut", basis: "declared" },
      },
    };
    pool[14] = {
      ...(pool[14] ?? oc({ positions: ["ST"] })),
      chemistry: {
        ...(pool[14] ?? oc({ positions: ["ST"] })).chemistry,
        profile: { classification: "icon", basis: "declared" },
      },
    };
    const brute = bruteForce(pool, F433(), { wc: W });
    const r = optimizeLineups(request(pool, { count: 1 }));
    expect(r.lineups[0]?.objective).toBeCloseTo(brute.sets[0]?.objective ?? NaN, 9);
  });
});
