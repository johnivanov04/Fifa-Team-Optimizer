import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { calculateChemistry } from "../src/chemistry/engine.js";
import { FORMATIONS, getFormation, validateFormation } from "../src/chemistry/formations.js";
import {
  LineupFileError,
  parseLineupFile,
  resolveFormation,
  resolveLineup,
  toChemistryCard,
} from "../src/chemistry/lineupFile.js";
import { FC27_RULESET } from "../src/chemistry/rules.js";
import type { Formation, StartingLineup } from "../src/chemistry/types.js";
import { validateLineup, type ValidationOptions } from "../src/chemistry/validate.js";
import { cc, lineupOf, squad, STANDARD } from "./fixtures/chemistry.js";
import { owned } from "./fixtures/metadata.js";
import { card } from "./fixtures/sync.js";
import { rawMatchLoan, rawTimeLimitedLoan } from "./fixtures/builders.js";

const NOW = 1_800_000_000;
const OPTS: ValidationOptions = { loanPolicy: "allow-active", nowEpochSeconds: NOW };
const codes = (lineup: StartingLineup, opts: ValidationOptions = OPTS) =>
  validateLineup(lineup, opts).issues.map((i) => i.code);

describe("formation registry", () => {
  it("contains the requested formations", () => {
    expect(FORMATIONS.map((f) => f.id)).toEqual([
      "4-3-3",
      "4-3-3 (2)",
      "4-3-3 (3)",
      "4-3-3 (4)",
      "4-2-3-1",
      "4-2-3-1 (2)",
      "4-4-2",
      "4-4-2 (2)",
      "4-2-2-2",
      "4-2-4",
      "4-3-2-1",
      "4-3-1-2",
      "3-5-2",
      "3-4-2-1",
      "5-3-2",
    ]);
  });

  it.each(FORMATIONS.map((f) => [f.id, f] as const))("%s is structurally valid", (_id, f) => {
    expect(validateFormation(f)).toEqual([]);
    expect(f.slots.filter((s) => s.position === "GK")).toHaveLength(1);
    expect(new Set(f.slots.map((s) => s.id)).size).toBe(11);
  });

  it("marks only in-game-checked formations verified, with evidence, and explains disputes", () => {
    const verified = FORMATIONS.filter((f) => f.verification === "verified");
    expect(verified.map((f) => f.id)).toEqual(["4-3-3"]);
    for (const f of verified) expect(f.notes).toMatch(/Web App|in-game/);
    expect(getFormation("4-3-3")?.slots.map((s) => s.position)).toEqual([
      "GK",
      "LB",
      "CB",
      "CB",
      "RB",
      "CM",
      "CM",
      "CM",
      "LW",
      "ST",
      "RW",
    ]);
    for (const f of FORMATIONS.filter((x) => x.verification === "disputed")) {
      expect(f.notes).toBeTruthy();
    }
  });

  it.each([
    ["10 slots", (f: Formation) => ({ ...f, slots: f.slots.slice(0, 10) }), /exactly 11/],
    [
      "two goalkeepers",
      (f: Formation) => ({
        ...f,
        slots: f.slots.map((s, i) => (i === 1 ? { ...s, position: "GK" } : s)),
      }),
      /2 goalkeeper/,
    ],
    [
      "duplicate slot ID",
      (f: Formation) => ({
        ...f,
        slots: f.slots.map((s, i) => (i === 2 ? { ...s, id: "GK" } : s)),
      }),
      /used more than once/,
    ],
    [
      "unknown position",
      (f: Formation) => ({
        ...f,
        slots: f.slots.map((s, i) => (i === 3 ? { ...s, position: "LF2" } : s)),
      }),
      /unknown position/,
    ],
  ])("rejects a formation with %s", (_label, mutate, pattern) => {
    const base = getFormation("4-4-2");
    if (!base) throw new Error("fixture");
    expect(validateFormation(mutate(base)).join(" ")).toMatch(pattern);
  });
});

describe("lineup validation", () => {
  it("accepts a complete, unique, in-position lineup", () => {
    expect(
      validateLineup(
        lineupOf(
          "4-4-2",
          squad(0, () => ({})),
        ),
        OPTS,
      ),
    ).toEqual({ valid: true, issues: [] });
  });

  it("reports empty slots and unknown slots", () => {
    const lineup = lineupOf("4-4-2", squad(0, () => ({})).slice(0, 10));
    const withBadSlot: StartingLineup = {
      ...lineup,
      assignments: [...lineup.assignments, { slotId: "XX", card: cc() }],
    };
    expect(codes(withBadSlot)).toEqual(["UNKNOWN_SLOT", "EMPTY_SLOT"]);
  });

  it("reports a slot assigned twice", () => {
    const lineup = lineupOf(
      "4-4-2",
      squad(0, () => ({})),
    );
    const [first] = lineup.assignments;
    if (!first) throw new Error("fixture");
    expect(
      codes({
        ...lineup,
        assignments: [
          ...lineup.assignments,
          { slotId: first.slotId, card: cc({ positions: ["GK"] }) },
        ],
      }),
    ).toContain("SLOT_ASSIGNED_TWICE");
  });

  it("rejects duplicate owned items, including on the bench", () => {
    const cards = squad(0, () => ({}));
    const dup = { ...(cards[1] ?? cc()), eligiblePositions: ["LB"] };
    const lineup = lineupOf("4-4-2", cards);
    const v = validateLineup({ ...lineup, substitutes: [dup] }, OPTS);
    expect(v.valid).toBe(false);
    expect(v.issues.map((i) => i.code)).toEqual(["DUPLICATE_ITEM"]);
  });

  it("rejects two versions of the same player", () => {
    const cards = squad(0, () => ({}));
    cards[1] = cc({ assetId: 777 });
    cards[2] = cc({ assetId: 777 });
    expect(codes(lineupOf("4-4-2", cards))).toEqual(["DUPLICATE_PLAYER"]);
    const reserve = cc({ assetId: 777 });
    expect(
      codes({
        ...lineupOf(
          "4-4-2",
          squad(0, () => ({})),
        ),
        reserves: [reserve, cc({ assetId: 777 })],
      }),
    ).toEqual(["DUPLICATE_PLAYER"]);
  });

  it("warns about out-of-position players without invalidating the lineup", () => {
    const cards = squad(0, () => ({}));
    cards[0] = cc({ positions: ["ST"] });
    const v = validateLineup(lineupOf("4-4-2", cards), OPTS);
    expect(v).toMatchObject({
      valid: true,
      issues: [{ code: "OUT_OF_POSITION", severity: "warning", slotId: "GK" }],
    });
    // ...and chemistry can still be calculated for it.
    expect(
      calculateChemistry(lineupOf("4-4-2", cards), { ruleset: FC27_RULESET }).players[0]?.points,
    ).toBe(0);
  });

  describe("loans", () => {
    const withLoan = (loan: NonNullable<ReturnType<typeof cc>["loan"]>) => {
      const cards = squad(0, () => ({}));
      cards[3] = cc({ loan });
      return lineupOf("4-4-2", cards);
    };
    const matchLoan = (n: number) => ({
      type: "MATCH_LOAN",
      matchesRemaining: n,
      expiresAtEpochSeconds: null,
    });
    const timeLoan = (t: number) => ({
      type: "USER_TIME_LIMIT_LOAN",
      matchesRemaining: null,
      expiresAtEpochSeconds: t,
    });

    it("allow-active accepts live loans and rejects used-up ones", () => {
      expect(codes(withLoan(matchLoan(3)))).toEqual([]);
      expect(codes(withLoan(matchLoan(0)))).toEqual(["LOAN_EXPIRED"]);
      expect(codes(withLoan(timeLoan(NOW + 60)))).toEqual([]);
      expect(codes(withLoan(timeLoan(NOW)))).toEqual(["LOAN_EXPIRED"]);
      expect(
        codes(withLoan({ type: null, matchesRemaining: null, expiresAtEpochSeconds: null })),
      ).toEqual(["LOAN_STATUS_UNKNOWN"]);
    });

    it("disallow rejects every loan; allow accepts even expired ones", () => {
      expect(codes(withLoan(matchLoan(3)), { ...OPTS, loanPolicy: "disallow" })).toEqual([
        "LOAN_NOT_ALLOWED",
      ]);
      expect(codes(withLoan(matchLoan(0)), { ...OPTS, loanPolicy: "allow" })).toEqual([]);
    });

    it("loans do not change chemistry", () => {
      const a = squad(3, () => ({ club: 5 }));
      const b = a.map((c, i) => (i === 0 ? { ...c, loan: matchLoan(2) } : c));
      const calc = (cards: typeof a) =>
        calculateChemistry(lineupOf("4-4-2", cards), { ruleset: FC27_RULESET }).total;
      expect(calc(b)).toBe(calc(a));
    });
  });

  it("reports items missing from the snapshot", () => {
    expect(
      codes(
        lineupOf(
          "4-4-2",
          squad(0, () => ({})),
        ),
        { ...OPTS, missingItemIds: [42] },
      ),
    ).toEqual(["PLAYER_NOT_FOUND"]);
  });

  it("reports an invalid formation", () => {
    const lineup = lineupOf(
      "4-4-2",
      squad(0, () => ({})),
    );
    const broken = {
      ...lineup,
      formation: { ...lineup.formation, slots: lineup.formation.slots.slice(0, 10) },
    };
    expect(codes(broken)).toContain("INVALID_FORMATION");
  });
});

describe("lineup files", () => {
  const players = owned(
    ...Array.from({ length: 11 }, (_, i) =>
      card(i + 1, { preferredPosition: "CB", possiblePositions: ["CB"] }),
    ),
    rawMatchLoan(2, { id: 90, assetId: 990, resourceId: 990 }),
    rawTimeLimitedLoan(NOW - 10, { id: 91, assetId: 991, resourceId: 991 }),
  );
  const starters = (n = 11) =>
    getFormation("4-4-2")
      ?.slots.slice(0, n)
      .map((s, i) => ({ slot: s.id, itemId: i + 1 })) ?? [];

  it("parses, applies defaults and resolves against owned cards", () => {
    const file = parseLineupFile({ formation: "4-4-2", starters: starters(), substitutes: [90] });
    expect(file).toMatchObject({
      loanPolicy: "allow-active",
      manager: null,
      reserves: [],
      affiliatedClubs: [],
    });
    const r = resolveLineup(file, players);
    expect(r.lineup.assignments).toHaveLength(11);
    expect(r.lineup.substitutes.map((c) => c.itemId)).toEqual([90]);
    expect(r.missingItemIds).toEqual([]);
    expect(r.lineup.assignments[0]?.card.profile).toEqual({ classification: "unknown" });
  });

  it("applies declared and default classifications, and custom boosts", () => {
    const s = starters();
    const file = parseLineupFile({
      formation: "4-4-2",
      defaultClassification: "standard",
      starters: [
        { ...s[0], classification: "icon" },
        {
          ...s[1],
          classification: "custom-boost",
          contributions: { club: 2, league: 1, nation: 1, fullChemistryInPosition: false },
          note: "x",
        },
        ...s.slice(2),
      ],
    });
    const profiles = resolveLineup(file, players).lineup.assignments.map((a) => a.card.profile);
    expect(profiles[0]).toEqual({ classification: "icon", basis: "declared" });
    expect(profiles[1]).toMatchObject({
      classification: "custom-boost",
      contributions: { club: 2 },
    });
    expect(profiles[2]).toEqual({ classification: "standard", basis: "lineup-default" });
  });

  it("reports missing items instead of failing", () => {
    const s = starters();
    const file = parseLineupFile({
      formation: "4-4-2",
      starters: [...s.slice(0, 10), { slot: "RST", itemId: 12345 }],
    });
    const r = resolveLineup(file, players);
    expect(r.missingItemIds).toEqual([12345]);
    expect(
      validateLineup(r.lineup, { ...OPTS, missingItemIds: r.missingItemIds })
        .issues.filter((i) => i.severity === "error")
        .map((i) => i.code),
    ).toEqual(["EMPTY_SLOT", "PLAYER_NOT_FOUND"]);
  });

  it.each([
    ["unknown key", { formation: "4-4-2", starters: [], captain: 1 }],
    [
      "custom boost without note",
      {
        formation: "4-4-2",
        starters: [
          {
            slot: "GK",
            itemId: 1,
            classification: "custom-boost",
            contributions: { club: 2, league: 1, nation: 1, fullChemistryInPosition: false },
          },
        ],
      },
    ],
    [
      "unknown classification value",
      { formation: "4-4-2", starters: [{ slot: "GK", itemId: 1, classification: "legend" }] },
    ],
    ["bad loan policy", { formation: "4-4-2", starters: [], loanPolicy: "sometimes" }],
  ])("rejects a file with %s", (_label, data) => {
    expect(() => parseLineupFile(data)).toThrow(LineupFileError);
  });

  it("resolves inline formations as user-supplied and validates them", () => {
    const slots = getFormation("4-4-2")?.slots ?? [];
    expect(resolveFormation({ id: "mine", slots: [...slots] }).verification).toBe("user-supplied");
    expect(() => resolveFormation({ id: "bad", slots: slots.slice(0, 9) })).toThrow(/exactly 11/);
    expect(() => resolveFormation("9-9-9")).toThrow(/Unknown formation/);
  });
});

describe("independence from names and external data", () => {
  it("builds chemistry cards from IDs and positions only", () => {
    const [a] = owned(
      card(1, {
        marketAverage: 1,
        lastSalePrice: 5,
        statsArray: [9, 9, 9, 9, 9],
        mysteryField: "x",
      }),
    );
    const [b] = owned(
      card(1, { marketAverage: 999_999, lastSalePrice: 0, statsArray: [0, 0, 0, 0, 0] }),
    );
    if (!a || !b) throw new Error("fixture");
    expect(toChemistryCard(a, STANDARD)).toEqual(toChemistryCard(b, STANDARD));
    expect(Object.keys(toChemistryCard(a, STANDARD)).sort()).toEqual(
      [
        "assetId",
        "clubId",
        "eligiblePositions",
        "genderCode",
        "itemId",
        "leagueId",
        "loan",
        "nationId",
        "origin",
        "profile",
      ].sort(),
    );
  });

  it("chemistry modules import no metadata, enrichment, provider or I/O code", async () => {
    const dir = join(import.meta.dirname, "..", "src", "chemistry");
    for (const file of ["engine.ts", "rules.ts", "formations.ts", "validate.ts", "types.ts"]) {
      const text = await readFile(join(dir, file), "utf8");
      const imports = [...text.matchAll(/^(?:import|export)[^;]*?from\s+"([^"]+)"/gms)].map(
        (m) => m[1] ?? "",
      );
      for (const spec of imports) {
        expect(spec, `${file} imports ${spec}`).toMatch(/^\.\/|^\.\.\/domain\/player\.js$/);
      }
    }
  });
});
