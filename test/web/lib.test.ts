/**
 * Frontend pure logic: filtering, search, sorting, pitch layout, request
 * building and status labels.
 */
import { describe, expect, it } from "vitest";
import { getFormation, FORMATIONS } from "../../src/chemistry/formations.js";
import type { CardMetadataDto, ClubCardDto } from "../../src/server/api.js";
import {
  activeFilterCount,
  EMPTY_FILTERS,
  filterCards,
  idOptions,
  matchesSearch,
  sortCards,
} from "../../web/src/lib/filters.js";
import { ageDays, jobStateLabel, resultLabel, signed } from "../../web/src/lib/format.js";
import { budgetFor, longerBudget, managerOf, toRequest } from "../../web/src/lib/jobs.js";
import { pitchLayout } from "../../web/src/lib/pitch.js";
import { DEFAULT_SETTINGS } from "../../web/src/lib/settings.js";

function noMetadata(over: Partial<CardMetadataDto> = {}): CardMetadataDto {
  const none = { status: "unavailable" as const, value: null, note: "no metadata" };
  const aff = { id: null, name: null, status: "unavailable" as const };
  return {
    name: none,
    shortName: none,
    versionName: none,
    club: aff,
    league: aff,
    nation: aff,
    heightCm: none,
    preferredFoot: none,
    skillMoves: none,
    weakFoot: none,
    accelerate: none,
    detailedAttributes: none,
    playStyles: none,
    roles: { plus: [], plusPlus: [] },
    source: null,
    modifiedFromReference: false,
    conflicts: [],
    ...over,
  };
}

function card(over: Partial<ClubCardDto> & { itemId: number }): ClubCardDto {
  return {
    ref: `#${String(over.itemId).slice(-6).padStart(6, "0")}`,
    name: null,
    shortName: null,
    rating: 80,
    preferred: "CM",
    alternates: [],
    eligible: ["CM"],
    isGoalkeeper: false,
    specialVersion: false,
    face: [],
    clubId: 1,
    leagueId: 10,
    nationId: 100,
    tradeability: "tradeable",
    loan: null,
    playStyles: [],
    playStylesPlus: [],
    rolesPlus: [],
    rolesPlusPlus: [],
    skillMovesCode: null,
    weakFootCode: null,
    classification: "unknown",
    scores: [{ position: "CM", score: 80 }],
    bestScore: { position: "CM", score: 80 },
    coverage: 0.2,
    locked: false,
    excluded: false,
    keyAttributes: [],
    metadata: noMetadata(),
    media: { portraitUrl: null, clubBadgeUrl: null, nationFlagUrl: null },
    ...over,
  };
}

const CARDS: ClubCardDto[] = [
  card({
    itemId: 4100000001,
    rating: 88,
    name: "Verified Alpha",
    eligible: ["ST", "CF"],
    preferred: "ST",
    scores: [
      { position: "ST", score: 91 },
      { position: "CF", score: 89 },
    ],
    bestScore: { position: "ST", score: 91 },
  }),
  card({
    itemId: 4100000002,
    rating: 85,
    leagueId: 11,
    specialVersion: true,
    tradeability: "untradeable",
    scores: [{ position: "CM", score: 86 }],
    bestScore: { position: "CM", score: 86 },
  }),
  card({
    itemId: 4100000003,
    rating: 85,
    nationId: 101,
    loan: { matchesRemaining: 3, expiresAt: null },
    tradeability: "untradeable",
    scores: [{ position: "CM", score: 84 }],
    bestScore: { position: "CM", score: 84 },
  }),
  card({
    itemId: 4100000004,
    rating: 70,
    clubId: 2,
    eligible: ["GK"],
    preferred: "GK",
    isGoalkeeper: true,
    scores: [{ position: "GK", score: 72 }],
    bestScore: { position: "GK", score: 72 },
    locked: true,
  }),
  card({ itemId: 4100000005, rating: 75, excluded: true }),
];

describe("filters", () => {
  it("searches verified names, local references and item IDs only", () => {
    const a = CARDS[0];
    if (!a) throw new Error();
    expect(matchesSearch(a, "alpha")).toBe(true);
    expect(matchesSearch(a, "#000001")).toBe(true);
    expect(matchesSearch(a, "000001")).toBe(true);
    expect(matchesSearch(a, "4100000001")).toBe(true);
    expect(matchesSearch(a, "beta")).toBe(false);
    // Unverified cards cannot be found by a guessed name.
    expect(
      filterCards(CARDS, { ...EMPTY_FILTERS, search: "verified" }).map((c) => c.itemId),
    ).toEqual([4100000001]);
  });

  it("filters by eligible position, league, nation, club, special, tradeability, loans and status", () => {
    const ids = (f: Partial<typeof EMPTY_FILTERS>) =>
      filterCards(CARDS, { ...EMPTY_FILTERS, ...f }).map((c) => c.itemId % 10);
    expect(ids({ position: "CF" })).toEqual([1]);
    expect(ids({ leagueId: 11 })).toEqual([2]);
    expect(ids({ nationId: 101 })).toEqual([3]);
    expect(ids({ clubId: 2 })).toEqual([4]);
    expect(ids({ special: "yes" })).toEqual([2]);
    expect(ids({ special: "no" })).toEqual([1, 3, 4, 5]);
    expect(ids({ tradeability: "untradeable" })).toEqual([2, 3]);
    expect(ids({ loans: "yes" })).toEqual([3]);
    expect(ids({ loans: "no" })).toEqual([1, 2, 4, 5]);
    expect(ids({ status: "locked" })).toEqual([4]);
    expect(ids({ status: "excluded" })).toEqual([5]);
    expect(ids({ tradeability: "untradeable", loans: "no" })).toEqual([2]);
    expect(activeFilterCount({ ...EMPTY_FILTERS, loans: "no", leagueId: 3 })).toBe(2);
    expect(activeFilterCount({ ...EMPTY_FILTERS, search: "x" })).toBe(0);
  });

  it("sorts by rating, best score and score at a position (ineligible last)", () => {
    const by = (
      key: "rating" | "score" | "position-score" | "ref",
      position = "",
      descending = true,
    ) => sortCards(CARDS, { key, position, descending }).map((c) => c.itemId % 10);
    expect(by("rating")).toEqual([1, 2, 3, 5, 4]);
    expect(by("score")).toEqual([1, 2, 3, 5, 4]);
    expect(by("position-score", "CM")).toEqual([2, 3, 5, 1, 4]);
    expect(by("position-score", "CM", false)).toEqual([5, 3, 2, 1, 4]);
    expect(by("ref", "", false)).toEqual([1, 2, 3, 4, 5]);
  });

  it("lists ID options by frequency", () => {
    expect(idOptions(CARDS, (c) => c.leagueId)).toEqual([
      { value: 10, count: 4, label: null },
      { value: 11, count: 1, label: null },
    ]);
  });

  it("labels ID options with known names", () => {
    const named = CARDS.map((c) =>
      c.leagueId === 11
        ? { ...c, metadata: noMetadata({ league: { id: 11, name: "Second", status: "verified" } }) }
        : c,
    );
    expect(
      idOptions(
        named,
        (c) => c.leagueId,
        (c) => c.metadata.league.name,
      ),
    ).toEqual([
      { value: 10, count: 4, label: null },
      { value: 11, count: 1, label: "Second" },
    ]);
  });

  it("finds players by short name, accent-free spelling, version and affiliation names", () => {
    const c = card({
      itemId: 4100000009,
      name: "Élodie Brûlé Vantorre",
      shortName: "Brûlé",
      metadata: noMetadata({
        versionName: { status: "verified", value: "Team of the Week", note: null },
        club: { id: 1, name: "Synthetic FC", status: "verified" },
        league: { id: 10, name: "Synthetic League", status: "verified" },
      }),
    });
    for (const q of [
      "brule",
      "BRÛLÉ",
      "vantorre",
      "team of the",
      "synthetic fc",
      "synthetic league",
    ])
      expect(matchesSearch(c, q)).toBe(true);
    expect(matchesSearch(c, "quillfeather")).toBe(false);
    // An inferred version name is not searchable.
    const inferred = card({
      itemId: 4100000010,
      metadata: noMetadata({
        versionName: { status: "inferred", value: "Hidden Version", note: "x" },
      }),
    });
    expect(matchesSearch(inferred, "hidden")).toBe(false);
  });
});

describe("pitch layout", () => {
  it("places the verified 4-3-3 sensibly", () => {
    const f = getFormation("4-3-3");
    if (!f) throw new Error();
    const p = new Map(pitchLayout(f.slots).map((x) => [x.slotId, x]));
    const at = (id: string) => {
      const v = p.get(id);
      if (!v) throw new Error(id);
      return v;
    };
    expect(at("GK").y).toBeGreaterThan(at("LCB").y);
    expect(at("LCB").y).toBeGreaterThan(at("CM").y);
    expect(at("CM").y).toBeGreaterThan(at("ST").y);
    expect(at("LB").x).toBeLessThan(at("LCB").x);
    expect(at("LCB").x).toBeLessThan(at("RCB").x);
    expect(at("RCB").x).toBeLessThan(at("RB").x);
    expect(at("LW").x).toBeLessThan(at("ST").x);
    expect(at("ST").x).toBe(50);
    expect(at("GK").x).toBe(50);
  });

  it("gives every slot of every formation a distinct on-pitch point", () => {
    for (const f of FORMATIONS) {
      const pts = pitchLayout(f.slots);
      expect(pts.map((x) => x.slotId)).toEqual(f.slots.map((s) => s.id));
      const keys = new Set(pts.map((x) => `${String(x.x)},${String(x.y)}`));
      expect(keys.size, f.id).toBe(11);
      for (const x of pts) {
        expect(x.x).toBeGreaterThanOrEqual(5);
        expect(x.x).toBeLessThanOrEqual(95);
      }
    }
  });
});

describe("optimizer requests", () => {
  const prefs = {
    locked: [7],
    excluded: [9],
    positionLocks: [
      { formationId: "4-3-3", slotId: "ST", itemId: 11 },
      { formationId: "4-4-2", slotId: "LM", itemId: 12 },
    ],
    classifications: {},
    budgets: { quick: 3000, standard: 10000, thorough: 30000 },
    checklistHidden: false,
    transferSettings: null,
  };

  it("uses the specified defaults", () => {
    const r = toRequest(DEFAULT_SETTINGS, prefs, null);
    if (typeof r === "string") throw new Error(r);
    expect(r).toMatchObject({
      formationIds: ["4-3-3"],
      allowUnverified: false,
      profileId: "balanced",
      objective: "balanced",
      chemistryWeight: 5,
      minChemistry: 0,
      includeActiveLoans: false,
      count: 1,
      timeLimitMs: 3000,
      manager: null,
      lockedItems: [7],
      excludedItems: [9],
      // Saved slot locks for the selected formation only.
      positionLocks: [{ slotId: "ST", itemId: 11 }],
      purpose: "main",
    });
  });

  it("maps search modes and search-longer budgets", () => {
    expect(budgetFor({ ...DEFAULT_SETTINGS, mode: "standard" }, prefs.budgets)).toBe(10000);
    expect(budgetFor({ ...DEFAULT_SETTINGS, mode: "thorough" }, prefs.budgets)).toBe(30000);
    expect(
      budgetFor({ ...DEFAULT_SETTINGS, mode: "custom", customSeconds: 7.5 }, prefs.budgets),
    ).toBe(7500);
    expect(
      budgetFor({ ...DEFAULT_SETTINGS, mode: "custom", customSeconds: 999 }, prefs.budgets),
    ).toBe(120000);
    expect(longerBudget(3000, prefs.budgets)).toBe(10000);
    expect(longerBudget(10000, prefs.budgets)).toBe(30000);
    expect(longerBudget(30000, prefs.budgets)).toBe(60000);
    expect(longerBudget(100000, prefs.budgets)).toBe(120000);
  });

  it("validates manager IDs", () => {
    expect(managerOf({ managerNation: "", managerLeague: "" })).toBeNull();
    expect(managerOf({ managerNation: "12", managerLeague: "" })).toEqual({
      nationId: 12,
      leagueId: null,
    });
    expect(managerOf({ managerNation: "x", managerLeague: "" })).toBe("invalid");
    expect(typeof toRequest({ ...DEFAULT_SETTINGS, managerLeague: "-1" }, prefs, null)).toBe(
      "string",
    );
  });
});

describe("labels", () => {
  it("never calls a stopped or limited search optimal", () => {
    expect(resultLabel({ status: "optimal", cancelled: false, gap: 0 }).text).toBe(
      "Optimal under the model",
    );
    expect(resultLabel({ status: "feasible", cancelled: true, gap: null }).text).toMatch(
      /stopped early/,
    );
    expect(resultLabel({ status: "feasible", cancelled: false, gap: 0.5 }).detail).toMatch(
      /0\.500/,
    );
    expect(
      resultLabel({ status: "no-solution-before-limit", cancelled: false, gap: null }).tone,
    ).toBe("bad");
    expect(jobStateLabel("terminated")).toMatch(/terminated/);
  });

  it("formats signed deltas without negative zero", () => {
    expect(signed(0.0001)).toBe("0.00");
    expect(signed(-0.0001)).toBe("0.00");
    expect(signed(1.234)).toBe("+1.23");
    expect(signed(-2, 0)).toBe("-2");
  });
});

describe("metadata freshness", () => {
  it("counts calendar days in local time, not 24-hour periods", () => {
    const now = new Date(2026, 11, 15, 20, 0);
    expect(ageDays(new Date(2026, 11, 15, 1, 0).toISOString(), now)).toBe(0);
    // 22 hours earlier but on the previous calendar day: yesterday, not today.
    expect(ageDays(new Date(2026, 11, 14, 22, 0).toISOString(), now)).toBe(1);
    expect(ageDays(new Date(2026, 11, 1, 12, 0).toISOString(), now)).toBe(14);
    expect(ageDays(null, now)).toBeNull();
    expect(ageDays("not a date", now)).toBeNull();
  });
});
