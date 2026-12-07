/**
 * Regression fixtures for the in-game validation V1 (FC 27 Web App, 4-3-3).
 *
 * ANONYMIZED: every ID below is invented. Only the link structure of the
 * observed squad is reproduced (which starters share a club, league or
 * nation; positions; one Hall of FUT card; one manually observed record).
 * No real item, club, league or nation ID appears here.
 *
 * Observed values are from the user's in-game checks (2026-12-06). The
 * values marked "derived" were not individually reported: they follow from
 * the observed total and the rules the other values confirm.
 */
import { describe, expect, it } from "vitest";
import { calculateChemistry } from "../src/chemistry/engine.js";
import { getFormation } from "../src/chemistry/formations.js";
import { FC27_RULESET } from "../src/chemistry/rules.js";
import type {
  ChemistryCard,
  ChemistryProfile,
  Manager,
  StartingLineup,
} from "../src/chemistry/types.js";

// Invented IDs.
const CLUB = { A: 901, B: 902, C: 903, D: 904, E: 905, F: 906, SPECIAL: 907 } as const;
const LEAGUE = { L1: 911, L2: 912, L3: 913, W1: 914, W2: 915 } as const;
const NATION = { N1: 921, N2: 922, N3: 923, N4: 924, N5: 925, N6: 926, N7: 927, N8: 928 } as const;

const STANDARD: ChemistryProfile = { classification: "standard", basis: "declared" };
const HALL_OF_FUT: ChemistryProfile = { classification: "hall-of-fut", basis: "declared" };

let item = 1;
function card(
  clubId: number | null,
  leagueId: number | null,
  nationId: number,
  positions: string[],
  opts: { gender?: number; profile?: ChemistryProfile; observed?: boolean } = {},
): ChemistryCard {
  const observed = opts.observed ?? false;
  const id = item++;
  return {
    origin: observed ? "observed" : "snapshot",
    itemId: observed ? null : id,
    assetId: observed ? null : 100 + id,
    clubId,
    leagueId,
    nationId,
    genderCode: observed ? null : (opts.gender ?? 0),
    eligiblePositions: positions,
    profile: opts.profile ?? STANDARD,
    loan: null,
  };
}

// Link structure of the observed squad.
const SQUAD: Record<string, ChemistryCard> = {
  GK: card(CLUB.B, LEAGUE.L1, NATION.N1, ["GK"]),
  LB: card(CLUB.E, LEAGUE.W2, NATION.N2, ["LB", "CDM", "RM", "LM", "LW"], { gender: 1 }),
  LCB: card(CLUB.C, LEAGUE.L3, NATION.N3, ["CB"]),
  // Manually observed record: nation shared with LCB; club and league unknown.
  RCB: card(null, null, NATION.N3, ["CB"], { observed: true }),
  RB: card(CLUB.A, LEAGUE.L1, NATION.N4, ["RB", "CDM", "CM"]),
  LCM: card(CLUB.D, LEAGUE.L2, NATION.N5, ["CM", "LM", "CAM"]),
  CM: card(CLUB.F, LEAGUE.W1, NATION.N2, ["CM", "CAM"], { gender: 1 }),
  RCM: card(CLUB.D, LEAGUE.L2, NATION.N5, ["RB", "LB", "CDM", "CM"]),
  LW: card(CLUB.A, LEAGUE.L1, NATION.N6, ["LM", "ST", "LW"]),
  ST: card(CLUB.SPECIAL, LEAGUE.L2, NATION.N7, ["RM", "LM", "CAM", "RW", "ST", "LW"], {
    profile: HALL_OF_FUT,
  }),
  RW: card(CLUB.A, LEAGUE.L1, NATION.N8, ["RM", "CAM", "RW"]),
};

function lineup(swap?: [string, string]): StartingLineup {
  const formation = getFormation("4-3-3");
  if (!formation) throw new Error("4-3-3 missing");
  const slotFor = (slot: string) =>
    swap ? (slot === swap[0] ? swap[1] : slot === swap[1] ? swap[0] : slot) : slot;
  return {
    formation,
    assignments: Object.entries(SQUAD).map(([slot, c]) => ({ slotId: slotFor(slot), card: c })),
    substitutes: [],
    reserves: [],
  };
}

const perPlayer = (l: StartingLineup, manager: Manager | null = null) => {
  const r = calculateChemistry(l, { ruleset: FC27_RULESET, manager });
  return {
    total: r.total,
    points: Object.fromEntries(r.players.map((p) => [p.slotId, p.points])),
    r,
  };
};

describe("in-game validation V1 (anonymized regression)", () => {
  it("uses the verified 4-3-3 layout", () => {
    expect(getFormation("4-3-3")?.verification).toBe("verified");
  });

  it("baseline: 20/33, every player as observed", () => {
    const { total, points } = perPlayer(lineup());
    expect(total).toBe(20);
    expect(points).toEqual({
      GK: 1,
      LB: 1,
      LCB: 1,
      RCB: 1,
      RB: 2,
      LCM: 3,
      CM: 1,
      RCM: 3,
      LW: 2,
      ST: 3,
      RW: 2,
    });
  });

  it("X1 out of position (LW and LCM swapped): 12/33", () => {
    const { total, points, r } = perPlayer(lineup(["LW", "LCM"]));
    expect(total).toBe(12); // observed
    expect(points["RCM"]).toBe(0); // observed
    expect(points["LW"]).toBe(0); // observed out-of-position warning
    expect(points["LCM"]).toBe(0); // observed out-of-position warning
    // derived (not individually reported):
    expect(points).toMatchObject({ GK: 1, LB: 1, LCB: 1, RCB: 1, RB: 2, CM: 1, ST: 3, RW: 2 });
    expect(r.players.filter((p) => !p.inPosition).map((p) => p.slotId)).toEqual(["LCM", "LW"]);
  });

  it("X2 manager (shares N2 and L1): 24/33, every player as observed", () => {
    const { total, points, r } = perPlayer(lineup(), { nationId: NATION.N2, leagueId: LEAGUE.L1 });
    expect(total).toBe(24);
    expect(points).toEqual({
      GK: 2,
      LB: 1,
      LCB: 1,
      RCB: 1,
      RB: 3,
      LCM: 3,
      CM: 1,
      RCM: 3,
      LW: 3,
      ST: 3,
      RW: 3,
    });
    // The contradicted flat +1 reading would have given LB and CM 2 each (26).
    expect(r.alternative).toBeNull();
    expect(r.assumptions.join(" ")).not.toMatch(/Manager/);
  });

  it("is unaffected by how IDs are numbered (anonymization does not matter)", () => {
    const shift = (c: ChemistryCard): ChemistryCard => ({
      ...c,
      clubId: c.clubId === null ? null : c.clubId + 5_000,
      leagueId: c.leagueId === null ? null : c.leagueId + 5_000,
      nationId: c.nationId === null ? null : c.nationId + 5_000,
    });
    const shifted = {
      ...lineup(),
      assignments: lineup().assignments.map((a) => ({ ...a, card: shift(a.card) })),
    };
    expect(
      perPlayer(shifted, { nationId: NATION.N2 + 5_000, leagueId: LEAGUE.L1 + 5_000 }).total,
    ).toBe(24);
    expect(perPlayer(shifted).total).toBe(20);
  });
});
