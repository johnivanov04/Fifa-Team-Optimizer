/**
 * Chemistry engine tests. Every expected value is computed by hand from the
 * FC 27 thresholds (club 2/4/7, nation 2/5/8, league 3/5/8; cap 3), never
 * produced by the engine itself.
 */
import { describe, expect, it } from "vitest";
import { calculateChemistry } from "../src/chemistry/engine.js";
import { FC27_RULESET, checkRuleset, tierPoints } from "../src/chemistry/rules.js";
import type { ChemistryRuleset, Manager, StartingLineup } from "../src/chemistry/types.js";
import { cc, HERO, HOF, ICON, lineupOf, squad, STANDARD, UNKNOWN } from "./fixtures/chemistry.js";

const calc = (
  lineup: StartingLineup,
  manager: Manager | null = null,
  ruleset: ChemistryRuleset = FC27_RULESET,
) => calculateChemistry(lineup, { ruleset, manager });
const total = (lineup: StartingLineup, manager: Manager | null = null) =>
  calc(lineup, manager).total;

describe("ruleset", () => {
  it("encodes the FC 27 thresholds and passes its own consistency check", () => {
    expect(FC27_RULESET.thresholds).toEqual({
      club: [2, 4, 7],
      nation: [2, 5, 8],
      league: [3, 5, 8],
    });
    expect(FC27_RULESET.maxPlayerChemistry).toBe(3);
    expect(checkRuleset(FC27_RULESET)).toEqual([]);
  });

  it("detects inconsistent rulesets", () => {
    const bad: ChemistryRuleset = {
      ...FC27_RULESET,
      thresholds: { club: [4, 2], nation: [], league: [0, 5, 8] },
      alternativeManagerMode: "threshold-count",
    };
    expect(checkRuleset(bad)).toHaveLength(4);
  });

  it.each([
    [0, 0],
    [1, 0],
    [2, 1],
    [3, 1],
    [4, 2],
    [6, 2],
    [7, 3],
    [20, 3],
  ])("club tier for count %i is %i", (count, points) => {
    expect(tierPoints(count, [2, 4, 7])).toBe(points);
  });
});

// n players sharing one ID (everything else unique): each gets tier(n).
// Expected totals = n × tier(n), worked out by hand per table.
describe("threshold boundaries (n players share one ID, all else unique)", () => {
  it.each([
    [1, 0],
    [2, 2], // 2 × 1
    [3, 3], // 3 × 1
    [4, 8], // 4 × 2
    [6, 12], // 6 × 2
    [7, 21], // 7 × 3
    [11, 33], // 11 × 3
  ])("club: %i sharing → total %i", (n, expected) => {
    expect(
      total(
        lineupOf(
          "4-4-2",
          squad(n, () => ({ club: 7 })),
        ),
      ),
    ).toBe(expected);
  });

  it.each([
    [1, 0],
    [2, 2], // 2 × 1
    [4, 4], // 4 × 1
    [5, 10], // 5 × 2
    [7, 14], // 7 × 2
    [8, 24], // 8 × 3
  ])("nation: %i sharing → total %i", (n, expected) => {
    expect(
      total(
        lineupOf(
          "4-4-2",
          squad(n, () => ({ nation: 7 })),
        ),
      ),
    ).toBe(expected);
  });

  it.each([
    [2, 0],
    [3, 3], // 3 × 1
    [4, 4], // 4 × 1
    [5, 10], // 5 × 2
    [7, 14], // 7 × 2
    [8, 24], // 8 × 3
  ])("league: %i sharing → total %i", (n, expected) => {
    expect(
      total(
        lineupOf(
          "4-4-2",
          squad(n, () => ({ league: 7 })),
        ),
      ),
    ).toBe(expected);
  });
});

describe("zero, maximum and combined chemistry", () => {
  it("gives 0 to a squad with no shared IDs", () => {
    const r = calc(
      lineupOf(
        "4-3-3",
        squad(0, () => ({})),
      ),
    );
    expect(r.total).toBe(0);
    expect(r.players.every((p) => p.points === 0 && p.inPosition)).toBe(true);
  });

  it("reaches the maximum of 33 and never exceeds 3 per player", () => {
    const r = calc(
      lineupOf(
        "4-3-3",
        squad(11, () => ({ club: 1, league: 2, nation: 3 })),
      ),
    );
    expect(r.total).toBe(33);
    expect(r.maxTotal).toBe(33);
    expect(r.players.every((p) => p.points === 3 && p.uncappedPoints === 9)).toBe(true);
  });

  it("combines club, league and nation tiers in a mixed squad", () => {
    // Hand calculation:
    //  p1-p4  club A(4)=+2, league L1(7)=+2, nation N1(5)=+2 → 6 → 3 each = 12
    //  p5-p6  club B(2)=+1, L1=+2, N2(2)=+1               → 4 → 3 each = 6
    //  p7     club C(1)=0,  L1=+2, N1=+2                  → 4 → 3      = 3
    //  p8-p9  L2(3)=+1, N3(2)=+1                          → 2 each     = 4
    //  p10    L2=+1, N4(1)=0                              → 1          = 1
    //  p11    L3(1)=0, N5(1)=0                            → 0
    //  total 26
    const cards = [
      ...Array.from({ length: 4 }, () => cc({ club: 1, league: 11, nation: 21 })),
      cc({ club: 2, league: 11, nation: 22 }),
      cc({ club: 2, league: 11, nation: 22 }),
      cc({ club: 3, league: 11, nation: 21 }),
      cc({ league: 12, nation: 23 }),
      cc({ league: 12, nation: 23 }),
      cc({ league: 12, nation: 24 }),
      cc({ league: 13, nation: 25 }),
    ];
    const r = calc(lineupOf("4-4-2", cards));
    expect(r.players.map((p) => p.points)).toEqual([3, 3, 3, 3, 3, 3, 3, 2, 2, 1, 0]);
    expect(r.total).toBe(26);
    const [first] = r.players;
    expect(first).toMatchObject({
      club: { id: 1, count: 4, thresholdReached: 4, points: 2 },
      league: { id: 11, count: 7, thresholdReached: 5, points: 2 },
      nation: { id: 21, count: 5, thresholdReached: 5, points: 2 },
      uncappedPoints: 6,
    });
    expect(r.breakdown.leagues[0]).toMatchObject({ id: 11, count: 7, points: 2 });
    // 4-4-2 slot order: GK LB LCB RCB RB LM LCM RCM RM LST RST → p5, p6 are RB, LM.
    expect(r.breakdown.clubs.find((c) => c.id === 2)).toMatchObject({
      count: 2,
      contributors: ["RB", "LM"],
    });
  });

  it("treats missing IDs as no link and says so", () => {
    const r = calc(
      lineupOf(
        "4-4-2",
        squad(2, () => ({ club: null, nation: 5 })),
      ),
    );
    expect(r.total).toBe(2); // nation pair only
    expect(r.players[0]?.assumptions).toContain("No club ID; club link not counted.");
  });
});

describe("positions", () => {
  it("gives 0 to an out-of-position player and removes his contributions", () => {
    // 7 club-mates; the 7th is a CB-only player placed at ST.
    // In position: count 6 → +2 for six players = 12; out of position: 0.
    const cards = squad(7, (i) => (i === 6 ? { club: 9, positions: ["CB"] } : { club: 9 }));
    const lineup = lineupOf("4-4-2", [
      ...cards.slice(0, 6),
      cc(),
      cc(),
      cc(),
      cc(),
      cards[6] ?? cc(),
    ]);
    const r = calc(lineup);
    expect(r.total).toBe(12);
    const st = r.players.find((p) => p.slotId === "RST");
    expect(st).toMatchObject({ inPosition: false, points: 0, club: { count: 0, points: 0 } });
    expect(r.warnings.join(" ")).toMatch(/out of position for ST/);
  });

  it("counts alternate positions as in position", () => {
    // 4-3-3 (2) slot 6 is CDM. A CB/CDM card there is in position and links
    // with its club-mate in goal: club count 2 → +1 each.
    const cards = squad(0, () => ({}));
    cards[0] = cc({ club: 4 });
    cards[6] = cc({ club: 4, positions: ["CB", "CDM"] });
    const r = calc(lineupOf("4-3-3 (2)", cards));
    expect(r.players[6]).toMatchObject({ slotId: "CDM", inPosition: true, points: 1 });
    expect(r.total).toBe(2);
    // The same card at a CM slot is out of position.
    const moved = [...cards];
    moved[5] = cards[6];
    moved[6] = cc({ positions: ["CDM"] });
    expect(calc(lineupOf("4-3-3 (2)", moved)).players[5]).toMatchObject({
      inPosition: false,
      points: 0,
    });
  });

  it("scores empty slots as 0 with a warning", () => {
    const lineup = lineupOf("4-4-2", squad(10, () => ({ club: 3 })).slice(0, 10));
    const r = calc(lineup);
    expect(r.total).toBe(30); // 10 club-mates: count 10 → +3 each
    expect(r.players.at(-1)).toMatchObject({ itemId: null, points: 0 });
    expect(r.warnings.join(" ")).toMatch(/is empty/);
  });
});

describe("manager", () => {
  const nationPair = () =>
    lineupOf(
      "4-4-2",
      squad(2, () => ({ nation: 50, league: null })),
    );
  // A ruleset that still evaluates the historical "direct-point" reading, to
  // keep the dispute-reporting mechanism covered.
  const WITH_ALT: ChemistryRuleset = { ...FC27_RULESET, alternativeManagerMode: "direct-point" };

  it("FC 27 uses threshold-count and no longer evaluates the contradicted alternative", () => {
    expect(FC27_RULESET.managerMode).toBe("threshold-count");
    expect(FC27_RULESET.alternativeManagerMode).toBeNull();
    expect(FC27_RULESET.evidence.find((e) => e.id === "manager")).toMatchObject({
      level: "observed",
      disputed: false,
    });
  });

  it("threshold-count: a league increment that crosses a threshold (observed case)", () => {
    // 4 share league 60 (count 4 → +1). Manager league 60 → count 5 → +2.
    const lineup = lineupOf(
      "4-4-2",
      squad(4, () => ({ league: 60 })),
    );
    expect(total(lineup)).toBe(4);
    const r = calc(lineup, { nationId: null, leagueId: 60 });
    expect(r.total).toBe(8);
    expect(r.players[0]).toMatchObject({
      league: { count: 5, points: 2 },
      managerCounted: true,
      managerPoints: 0,
    });
    expect(r.breakdown.leagues[0]).toMatchObject({ id: 60, managerContributes: true });
    expect(r.provisional).toBe(false);
  });

  it("threshold-count: a nation increment that crosses no threshold (observed case)", () => {
    // Nation pair: count 2 → 3, still +1 each = 2. Not provisional.
    const r = calc(nationPair(), { nationId: 50, leagueId: null });
    expect(r.total).toBe(2);
    expect(r.alternative).toBeNull();
    expect(r.provisional).toBe(false);
  });

  it("flags a league increment that crosses no threshold as not yet observed", () => {
    // One player in league 70: count 1+1 = 2 < 3 → 0 under threshold-count.
    const r = calc(
      lineupOf(
        "4-4-2",
        squad(1, () => ({ league: 70 })),
      ),
      { nationId: null, leagueId: 70 },
    );
    expect(r.total).toBe(0);
    expect(r.provisional).toBe(true);
    expect(r.assumptions.join(" ")).toMatch(/flat \+1-for-league reading would differ/);
  });

  it("flags a nation increment that raises a tier as not yet observed", () => {
    // 4 share nation 90 and league 91: base +1/+1 = 2 each.
    // Manager 90/91: nation 5 → +2, league 5 → +2 → capped 3 each = 12.
    const lineup = lineupOf(
      "4-4-2",
      squad(4, () => ({ nation: 90, league: 91 })),
    );
    const r = calc(lineup, { nationId: 90, leagueId: 91 });
    expect(r.total).toBe(12);
    expect(r.alternative).toBeNull();
    expect(r.provisional).toBe(true);
    expect(r.assumptions.join(" ")).toMatch(
      /nation increment raises a nation tier \(slots GK, LB, LCB, RCB\)/,
    );
  });

  it("can still report a disputed alternative when a ruleset declares one", () => {
    // threshold-count: 2; direct-point: +1 + 1 = 2 each = 4.
    const r = calculateChemistry(nationPair(), {
      ruleset: WITH_ALT,
      manager: { nationId: 50, leagueId: null },
    });
    expect(r.total).toBe(2);
    expect(r.alternative).toEqual({
      managerMode: "direct-point",
      total: 4,
      differingSlots: ["GK", "LB"],
    });
    expect(r.provisional).toBe(true);
    expect(r.assumptions.join(" ")).toMatch(/Manager rule is disputed/);
  });

  it("direct-point gives at most +1 even when sharing nation and league", () => {
    const ruleset: ChemistryRuleset = {
      ...FC27_RULESET,
      managerMode: "direct-point",
      alternativeManagerMode: null,
    };
    const lineup = lineupOf(
      "4-4-2",
      squad(1, () => ({ nation: 80, league: 81 })),
    );
    const r = calc(lineup, { nationId: 80, leagueId: 81 }, ruleset);
    expect(r.players[0]).toMatchObject({ managerPoints: 1, points: 1 });
    expect(r.total).toBe(1);
  });

  it("has no alternative and is not provisional without a manager", () => {
    const r = calc(nationPair());
    expect(r.alternative).toBeNull();
    expect(r.provisional).toBe(false);
  });
});

describe("special cards (FC 27 rules)", () => {
  it("ICON: full chemistry in position", () => {
    const r = calc(lineupOf("4-4-2", [cc({ profile: ICON })]));
    expect(r.players[0]).toMatchObject({ points: 3, special: "icon: full chemistry in position" });
  });

  it("ICON: contributes +1 nation (not +2 as before FC 27)", () => {
    // 3 standards nation 5 + ICON nation 5 → count 4 → +1 each (3), ICON 3. Total 6.
    // Under the old +2 rule the count would be 5 → +2 each → 9.
    const cards = [
      ...squad(3, () => ({ nation: 5 })).slice(0, 3),
      cc({ nation: 5, profile: ICON }),
    ];
    expect(total(lineupOf("4-4-2", [...cards, ...squad(0, () => ({})).slice(0, 7)]))).toBe(6);
  });

  it("ICON: +1 to every league in the XI", () => {
    // 2 in league 100, 2 in league 200, ICON in its own league 999.
    // Each league count 2 + 1 = 3 → +1 for the four standards = 4; ICON 3 → 7.
    const cards = [
      cc({ league: 100 }),
      cc({ league: 100 }),
      cc({ league: 200 }),
      cc({ league: 200 }),
      cc({ league: 999, profile: ICON }),
    ];
    const r = calc(lineupOf("4-4-2", [...cards, ...squad(0, () => ({})).slice(0, 6)]));
    expect(r.total).toBe(7);
    // Slots: GK, LB (league 100), LCB, RCB (league 200), RB (ICON).
    expect(r.breakdown.leagues.find((l) => l.id === 100)).toMatchObject({
      count: 3,
      contributors: ["GK", "LB", "RB"],
    });
  });

  it("ICON: two ICONs add +2 to every league, including otherwise unlinked players", () => {
    // Each ICON adds +1 to every league in the XI. With two ICONs, every
    // standard player's league count is 1 + 2 = 3 → +1:
    //   1 standard (league 300) + 8 unlinked standards = 9 × 1 = 9; ICONs 3 + 3 = 6. Total 15.
    const cards = [cc({ league: 300 }), cc({ profile: ICON }), cc({ profile: ICON })];
    expect(total(lineupOf("4-4-2", [...cards, ...squad(0, () => ({})).slice(0, 8)]))).toBe(15);
  });

  it("ICON out of position: 0 chemistry and no contributions", () => {
    const icon = cc({ league: 999, profile: ICON, positions: ["ST"] });
    const cards = [icon, cc({ league: 100 }), cc({ league: 100 })]; // icon sits in GK slot
    const r = calc(lineupOf("4-4-2", [...cards, ...squad(0, () => ({})).slice(0, 8)]));
    expect(r.players[0]).toMatchObject({ inPosition: false, points: 0 });
    expect(r.total).toBe(0); // league 100 count stays 2 < 3
  });

  it("Hero: full chemistry, +1 league (not +2), +1 nation", () => {
    // 3 standards league 400 + Hero league 400 → count 4 → +1 each = 3; Hero 3 → 6.
    // Old +2 rule: count 5 → +2 each → 9.
    const cards = [
      cc({ league: 400 }),
      cc({ league: 400 }),
      cc({ league: 400 }),
      cc({ league: 400, profile: HERO }),
    ];
    expect(total(lineupOf("4-4-2", [...cards, ...squad(0, () => ({})).slice(0, 7)]))).toBe(6);
    // 1 standard nation 500 + Hero nation 500 → count 2 → +1; Hero 3 → 4.
    const pair = [cc({ nation: 500 }), cc({ nation: 500, profile: HERO })];
    expect(total(lineupOf("4-4-2", [...pair, ...squad(0, () => ({})).slice(0, 9)]))).toBe(4);
  });

  it("Hero: does not add to other leagues", () => {
    const cards = [cc({ league: 600 }), cc({ league: 600 }), cc({ league: 601, profile: HERO })];
    expect(total(lineupOf("4-4-2", [...cards, ...squad(0, () => ({})).slice(0, 8)]))).toBe(3);
  });

  it("Hall of FUT follows the Hero rules", () => {
    const cards = [
      cc({ league: 400 }),
      cc({ league: 400 }),
      cc({ league: 400 }),
      cc({ league: 400, profile: HOF }),
    ];
    const r = calc(lineupOf("4-4-2", [...cards, ...squad(0, () => ({})).slice(0, 7)]));
    expect(r.total).toBe(6);
    expect(r.players[3]?.special).toBe("hall-of-fut: full chemistry in position");
  });

  it("custom boost: declared contributions count toward thresholds", () => {
    // Boosted card club +2 with 2 standard club-mates → count 4 → +2 each = 6.
    const boosted = cc({
      club: 700,
      profile: {
        classification: "custom-boost",
        basis: "declared",
        contributions: { club: 2, league: 1, nation: 1, fullChemistryInPosition: false },
        note: "synthetic",
      },
    });
    const cards = [boosted, cc({ club: 700 }), cc({ club: 700 })];
    const r = calc(lineupOf("4-4-2", [...cards, ...squad(0, () => ({})).slice(0, 8)]));
    expect(r.total).toBe(6);
    expect(r.provisional).toBe(true);
    expect(r.assumptions.join(" ")).toMatch(/user-declared boosted/);
  });

  it("custom boost with full chemistry in position", () => {
    const boosted = cc({
      profile: {
        classification: "custom-boost",
        basis: "declared",
        contributions: { club: 1, league: 1, nation: 1, fullChemistryInPosition: true },
        note: "synthetic",
      },
    });
    expect(calc(lineupOf("4-4-2", [boosted])).players[0]?.points).toBe(3);
  });

  it("flags a special card sharing a club with standard starters", () => {
    const cards = [cc({ club: 800, profile: HERO }), cc({ club: 800 })];
    const r = calc(lineupOf("4-4-2", [...cards, ...squad(0, () => ({})).slice(0, 9)]));
    expect(r.total).toBe(4); // pair count 2 → +1; Hero 3
    expect(r.assumptions.join(" ")).toMatch(/hero shares club 800/);
  });
});

describe("classifications", () => {
  it("never treats an unknown classification as verified standard", () => {
    const declared = calc(
      lineupOf(
        "4-4-2",
        squad(11, () => ({ club: 1, profile: STANDARD })),
      ),
    );
    const unknown = calc(
      lineupOf(
        "4-4-2",
        squad(11, () => ({ club: 1, profile: UNKNOWN })),
      ),
    );
    expect(unknown.total).toBe(declared.total); // calculated like standard...
    expect(declared.provisional).toBe(false);
    expect(unknown.provisional).toBe(true); // ...but marked provisional
    expect(unknown.assumptions.join(" ")).toMatch(/11 in-position starter\(s\) have no declared/);
    expect(unknown.players.every((p) => p.classification === "unknown")).toBe(true);
  });

  it("ignores unknown classifications of out-of-position players", () => {
    const cards = squad(1, () => ({ profile: UNKNOWN, positions: ["ST"] })); // in GK slot
    expect(calc(lineupOf("4-4-2", cards)).provisional).toBe(false);
  });
});

describe("affiliated clubs", () => {
  // 3 men's players club 10, 1 women's player club 20.
  const cards = () => [
    cc({ club: 10 }),
    cc({ club: 10 }),
    cc({ club: 10 }),
    cc({ club: 20, gender: 1 }),
  ];
  const lineup = () => lineupOf("4-4-2", [...cards(), ...squad(0, () => ({})).slice(0, 7)]);

  it("without a verified mapping, counts clubs separately and flags the gap", () => {
    const r = calc(lineup());
    expect(r.total).toBe(3); // club 10 count 3 → +1 ×3
    expect(r.provisional).toBe(true);
    expect(r.assumptions.join(" ")).toMatch(/no verified affiliation covers clubs/);
  });

  it("with a verified mapping, links the clubs as one", () => {
    const r = calculateChemistry(lineup(), { ruleset: FC27_RULESET, affiliations: [[10, 20]] });
    expect(r.total).toBe(8); // group count 4 → +2 ×4
    expect(r.players[3]).toMatchObject({ club: { id: 10, count: 4, points: 2 } });
    expect(r.assumptions.join(" ")).not.toMatch(/affiliation/);
  });
});
