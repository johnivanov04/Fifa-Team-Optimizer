/**
 * Property-style invariants over pseudo-random lineups (seeded, reproducible).
 */
import { describe, expect, it } from "vitest";
import { calculateChemistry } from "../src/chemistry/engine.js";
import { FORMATIONS } from "../src/chemistry/formations.js";
import { FC27_RULESET } from "../src/chemistry/rules.js";
import type {
  ChemistryCard,
  ChemistryProfile,
  Manager,
  StartingLineup,
} from "../src/chemistry/types.js";
import { HERO, ICON, rng, STANDARD } from "./fixtures/chemistry.js";

const PROFILES: ChemistryProfile[] = [STANDARD, STANDARD, STANDARD, STANDARD, ICON, HERO];

function randomLineup(seed: number): { lineup: StartingLineup; manager: Manager | null } {
  const r = rng(seed);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)] as T;
  const formation = pick(FORMATIONS);
  const positions = [...new Set(formation.slots.map((s) => s.position))];
  const assignments = formation.slots.map((slot, i) => {
    // Small ID pools so links happen often.
    const eligible = r() < 0.85 ? [slot.position] : [pick(positions)];
    const card: ChemistryCard = {
      origin: "snapshot",
      itemId: seed * 100 + i,
      assetId: seed * 100 + i,
      clubId: 1 + Math.floor(r() * 4),
      leagueId: 10 + Math.floor(r() * 3),
      nationId: 20 + Math.floor(r() * 4),
      genderCode: 0,
      eligiblePositions: eligible,
      profile: pick(PROFILES),
      loan: null,
    };
    return { slotId: slot.id, card };
  });
  const manager =
    r() < 0.5 ? { nationId: 20 + Math.floor(r() * 4), leagueId: 10 + Math.floor(r() * 3) } : null;
  return { lineup: { formation, assignments, substitutes: [], reserves: [] }, manager };
}

const SEEDS = Array.from({ length: 200 }, (_, i) => i + 1);
const calc = (lineup: StartingLineup, manager: Manager | null) =>
  calculateChemistry(lineup, { ruleset: FC27_RULESET, manager });

describe("chemistry invariants", () => {
  it("total is the sum of 0..3 player scores, at most 33; out-of-position scores 0", () => {
    for (const seed of SEEDS) {
      const { lineup, manager } = randomLineup(seed);
      const res = calc(lineup, manager);
      expect(res.total).toBe(res.players.reduce((n, p) => n + p.points, 0));
      expect(res.total).toBeLessThanOrEqual(33);
      for (const p of res.players) {
        expect(p.points).toBeGreaterThanOrEqual(0);
        expect(p.points).toBeLessThanOrEqual(3);
        if (!p.inPosition) expect(p.points).toBe(0);
      }
    }
  });

  it("is deterministic and independent of assignment order", () => {
    for (const seed of SEEDS.slice(0, 50)) {
      const { lineup, manager } = randomLineup(seed);
      const reversed = { ...lineup, assignments: [...lineup.assignments].reverse() };
      expect(calc(lineup, manager)).toEqual(calc(lineup, manager));
      expect(calc(reversed, manager)).toEqual(calc(lineup, manager));
    }
  });

  it("swapping players between slots of the same position changes nothing per player", () => {
    let swaps = 0;
    for (const seed of SEEDS) {
      const { lineup, manager } = randomLineup(seed);
      const slots = lineup.formation.slots;
      const pair = slots.flatMap((a, i) =>
        slots
          .slice(i + 1)
          .filter((b) => b.position === a.position)
          .map((b) => [a.id, b.id] as const),
      )[0];
      if (!pair) continue;
      swaps++;
      const [x, y] = pair;
      const swapped = {
        ...lineup,
        assignments: lineup.assignments.map((a) =>
          a.slotId === x ? { ...a, slotId: y } : a.slotId === y ? { ...a, slotId: x } : a,
        ),
      };
      const before = calc(lineup, manager);
      const after = calc(swapped, manager);
      expect(after.total).toBe(before.total);
      const byItem = (r: typeof before): Record<string, number> =>
        Object.fromEntries(r.players.map((p) => [String(p.itemId), p.points]));
      expect(byItem(after)).toEqual(byItem(before));
    }
    expect(swaps).toBeGreaterThan(100);
  });

  it("relabelling IDs consistently changes nothing", () => {
    for (const seed of SEEDS.slice(0, 50)) {
      const { lineup, manager } = randomLineup(seed);
      const relabel = (id: number | null) => (id === null ? null : id * 7 + 1_000);
      const mapped: StartingLineup = {
        ...lineup,
        assignments: lineup.assignments.map((a) => ({
          ...a,
          card: {
            ...a.card,
            clubId: relabel(a.card.clubId),
            leagueId: relabel(a.card.leagueId),
            nationId: relabel(a.card.nationId),
          },
        })),
      };
      const m = manager && {
        nationId: relabel(manager.nationId),
        leagueId: relabel(manager.leagueId),
      };
      expect(calc(mapped, m).players.map((p) => p.points)).toEqual(
        calc(lineup, manager).players.map((p) => p.points),
      );
    }
  });

  it("a threshold-count manager never lowers anyone's chemistry", () => {
    for (const seed of SEEDS) {
      const { lineup, manager } = randomLineup(seed);
      if (!manager) continue;
      const without = calc(lineup, null).players;
      calc(lineup, manager).players.forEach((p, i) => {
        expect(p.points).toBeGreaterThanOrEqual(without[i]?.points ?? 0);
      });
    }
  });

  it("benching an out-of-position player never changes others' chemistry", () => {
    for (const seed of SEEDS) {
      const { lineup, manager } = randomLineup(seed);
      const before = calc(lineup, manager);
      const oop = before.players.find((p) => !p.inPosition);
      if (!oop) continue;
      const removed = {
        ...lineup,
        assignments: lineup.assignments.filter((a) => a.slotId !== oop.slotId),
      };
      expect(calc(removed, manager).total).toBe(before.total);
    }
  });
});
