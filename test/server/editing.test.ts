/**
 * Manual lineup editing: replacement rules, whole-squad recalculation with
 * the real engines, and the rule that edits never carry an optimality claim.
 */
import { describe, expect, it } from "vitest";
import { calculateChemistry } from "../../src/chemistry/engine.js";
import { FC27_RULESET } from "../../src/chemistry/rules.js";
import type { OwnedPlayer } from "../../src/domain/player.js";
import { toOptimizerCards } from "../../src/optimizer/input.js";
import { optimizeLineups } from "../../src/optimizer/optimize.js";
import { parseClub } from "../../src/parser/parseClub.js";
import { getScoringProfile } from "../../src/scoring/profiles.js";
import type { ScoringProfile } from "../../src/scoring/types.js";
import type { LineupSlotRef } from "../../src/server/api.js";
import {
  applyReplacement,
  displayEdited,
  displayFromSolver,
  EDITED_NOTE,
  evaluate,
  inspect,
  replaySteps,
  slotsOf,
  type LineupContext,
  type ReplacementRules,
} from "../../src/server/lineupService.js";
import { syntheticRawClub } from "../fixtures/rawClub.js";
import { f433 } from "./helpers.js";

function balanced(): ScoringProfile {
  const p = getScoringProfile("balanced");
  if (!p) throw new Error("profile");
  return p;
}
const BALANCED = balanced();
const NOW = 1_800_000_000;

function club(): OwnedPlayer[] {
  return [...parseClub(syntheticRawClub({ size: 60, seed: 7 })).players];
}

function ctxOf(players: readonly OwnedPlayer[]): LineupContext {
  return {
    players,
    declared: new Map(),
    formation: f433(),
    manager: null,
    profile: BALANCED,
    objective: "balanced",
    chemistryWeight: 5,
    nowEpochSeconds: NOW,
    loanPolicy: "exclude",
  };
}

const NO_RULES: ReplacementRules = {
  loanPolicy: "exclude",
  strictChemistry: false,
  minChemistry: 0,
  excluded: new Set(),
  lockedInXi: new Set(),
  slotLocks: new Map(),
};

/** The proven-optimal XI for the synthetic club (the optimizer as reference). */
function solved(players: readonly OwnedPlayer[]) {
  const r = optimizeLineups({
    cards: toOptimizerCards(players),
    formations: [f433()],
    scoringProfile: BALANCED,
    objective: { mode: "balanced", chemistryWeight: 5 },
    nowEpochSeconds: NOW,
    ruleset: FC27_RULESET,
    count: 1,
    limits: { timeMs: 20_000 },
  });
  const l = r.lineups[0];
  if (!l) throw new Error("no lineup");
  return l;
}

const PLAYERS = club();
const SOLVED = solved(PLAYERS);
const ORIGINAL = displayFromSolver(SOLVED, { mode: "baseline", referenceId: null });
const SLOTS = slotsOf(ORIGINAL);
const byId = new Map(PLAYERS.map((p) => [p.itemId, p]));
const inXi = new Set(SLOTS.map((s) => s.itemId));
const itemAt = (slotId: string) => SLOTS.find((s) => s.slotId === slotId)?.itemId ?? 0;

/** An eligible, allowed bench card for a slot position. */
function benchFor(position: string, extra: (p: OwnedPlayer) => boolean = () => true): OwnedPlayer {
  const p = PLAYERS.find(
    (x) =>
      !inXi.has(x.itemId) && x.positions.eligible.includes(position) && x.loan === null && extra(x),
  );
  if (!p) throw new Error(`no bench card for ${position}`);
  return p;
}

describe("evaluation matches the optimizer", () => {
  it("recomputes the solver's lineup to the same chemistry, mean score and objective", () => {
    const m = evaluate(ctxOf(PLAYERS), SLOTS);
    expect(m.chemistry).toBe(SOLVED.chemistry);
    expect(m.meanPositionalScore).toBeCloseTo(SOLVED.meanPositionalScore, 9);
    expect(m.objective).toBeCloseTo(SOLVED.objective, 9);
    expect(SOLVED.optimality).toBe("optimal");
  });

  it("keeps the solver's claim in display form", () => {
    expect(ORIGINAL.origin).toBe("solver");
    expect(ORIGINAL.optimality).toBe("optimal");
    expect(ORIGINAL.slots.every((s) => !s.edited)).toBe(true);
  });
});

describe("applying a replacement", () => {
  it("recalculates chemistry for the whole squad, not just the changed slot", () => {
    const ctx = ctxOf(PLAYERS);
    // A ST from a different league and nation than the current ST, so teammates' links change.
    const st = byId.get(itemAt("ST"));
    const cand = benchFor(
      "ST",
      (p) =>
        p.affiliation.leagueId !== st?.affiliation.leagueId &&
        p.affiliation.nationId !== st?.affiliation.nationId,
    );
    const next = applyReplacement(ctx, SLOTS, "ST", cand.itemId, NO_RULES);
    const edited = displayEdited(ctx, ORIGINAL, next);
    if (!edited) throw new Error("expected an edit");

    // Independent engine run over the full edited XI.
    const cards = new Map(toOptimizerCards(PLAYERS).map((c) => [c.itemId, c]));
    const engine = calculateChemistry(
      {
        formation: f433(),
        assignments: next.map((s) => {
          const c = cards.get(s.itemId);
          if (!c) throw new Error("card");
          return { slotId: s.slotId, card: c.chemistry };
        }),
        substitutes: [],
        reserves: [],
      },
      { ruleset: FC27_RULESET },
    );
    expect(edited.chemistry).toBe(engine.total);
    for (const s of edited.slots) {
      expect(s.chemistry, s.slotId).toBe(engine.players.find((p) => p.slotId === s.slotId)?.points);
    }
    expect(edited.slots.reduce((n, s) => n + s.chemistry, 0)).toBe(edited.chemistry);
    // At least one teammate's chemistry changed (squad-wide effect).
    const changedOthers = edited.slots.filter(
      (s) =>
        s.slotId !== "ST" &&
        s.chemistry !== ORIGINAL.slots.find((o) => o.slotId === s.slotId)?.chemistry,
    );
    expect(changedOthers.length).toBeGreaterThan(0);
    const mean = edited.slots.reduce((n, s) => n + s.positionalScore, 0) / 11;
    expect(edited.meanPositionalScore).toBeCloseTo(mean, 9);
    expect(edited.objective).toBeCloseTo(mean + (5 * edited.chemistry) / 33, 9);
  });

  it("never carries an optimality claim after an edit", () => {
    const ctx = ctxOf(PLAYERS);
    const cand = benchFor("CM");
    const edited = displayEdited(
      ctx,
      ORIGINAL,
      applyReplacement(ctx, SLOTS, "CM", cand.itemId, NO_RULES),
    );
    expect(edited?.origin).toBe("edited");
    expect(edited?.optimality).toBe("edited");
    expect(edited?.notes).toEqual([EDITED_NOTE]);
    expect(edited?.slots.filter((s) => s.edited).map((s) => s.slotId)).toEqual(["CM"]);
    expect(edited?.slots.every((s) => s.positionalRank === null && s.why === null)).toBe(true);
    // The optimum cannot be beaten by one swap.
    expect(edited?.objective ?? Infinity).toBeLessThanOrEqual(ORIGINAL.objective + 1e-9);
  });

  it("returns null (original claim applies) when edits lead back to the original XI", () => {
    const ctx = ctxOf(PLAYERS);
    const cand = benchFor("CM");
    const steps = [
      { slotId: "CM", toItemId: cand.itemId },
      { slotId: "CM", toItemId: itemAt("CM") },
    ];
    expect(displayEdited(ctx, ORIGINAL, replaySteps(SLOTS, steps))).toBeNull();
    expect(displayEdited(ctx, ORIGINAL, SLOTS)).toBeNull();
  });
});

describe("invalid replacements are prevented", () => {
  const ctx = ctxOf(PLAYERS);
  const attempt =
    (slotId: string, itemId: number, rules: ReplacementRules = NO_RULES) =>
    () =>
      applyReplacement(ctx, SLOTS, slotId, itemId, rules);

  it("rejects ineligible positions", () => {
    const gk = PLAYERS.find((p) => p.isGoalkeeper && !inXi.has(p.itemId));
    expect(attempt("ST", gk?.itemId ?? 0)).toThrow(/Not eligible for ST/);
  });

  it("rejects a card already in the XI (duplicate item)", () => {
    // The LCB card is also eligible at CB, so only the duplicate rule can stop it.
    expect(attempt("RCB", itemAt("LCB"))).toThrow(/Already in the XI at LCB/);
    expect(attempt("ST", itemAt("ST"))).toThrow(/Already in this slot/);
  });

  it("rejects another version of a player already in the XI (duplicate player)", () => {
    const st = byId.get(itemAt("ST"));
    if (!st) throw new Error();
    const twin: OwnedPlayer = { ...st, itemId: 3_199_999_999, resourceId: st.resourceId + 1 };
    const players = [...PLAYERS, twin];
    expect(() => applyReplacement(ctxOf(players), SLOTS, "LW", twin.itemId, NO_RULES)).toThrow(
      /Not eligible|Another version/,
    );
    const lwTwin: OwnedPlayer = {
      ...twin,
      positions: { preferred: "LW", alternates: [], eligible: ["LW"] },
    };
    expect(() =>
      applyReplacement(ctxOf([...PLAYERS, lwTwin]), SLOTS, "LW", lwTwin.itemId, NO_RULES),
    ).toThrow(/Another version of this player/);
  });

  it("rejects excluded cards, loans under the exclude policy and undeclared cards in strict mode", () => {
    const cand = benchFor("CM");
    expect(attempt("CM", cand.itemId, { ...NO_RULES, excluded: new Set([cand.itemId]) })).toThrow(
      /Excluded from optimization/,
    );
    const loan = PLAYERS.find((p) => p.loan !== null && !inXi.has(p.itemId));
    if (!loan) throw new Error("no loan");
    const pos = loan.positions.preferred;
    const slot = f433().slots.find((s) => s.position === pos)?.id ?? "";
    expect(attempt(slot, loan.itemId)).toThrow(/Loan cards are excluded/);
    expect(() =>
      applyReplacement(ctx, SLOTS, slot, loan.itemId, { ...NO_RULES, loanPolicy: "active" }),
    ).not.toThrow();
    expect(attempt("CM", cand.itemId, { ...NO_RULES, strictChemistry: true })).toThrow(
      /No declared classification/,
    );
  });

  it("rejects replacing a locked slot or a card locked into every XI", () => {
    const cand = benchFor("CM");
    expect(
      attempt("CM", cand.itemId, { ...NO_RULES, slotLocks: new Map([["CM", itemAt("CM")]]) }),
    ).toThrow(/CM is locked/);
    expect(
      attempt("CM", cand.itemId, { ...NO_RULES, lockedInXi: new Set([itemAt("CM")]) }),
    ).toThrow(/locked into every XI/);
  });

  it("rejects unknown slots and cards", () => {
    expect(attempt("XX", 1)).toThrow(/Unknown slot/);
    expect(attempt("ST", 42)).toThrow(/not in this snapshot/);
  });
});

describe("inspection lists replacements with reasons", () => {
  it("lists eligible bench cards strongest first, with blocked reasons and recalculated effects", () => {
    const ctx = ctxOf(PLAYERS);
    const cand = benchFor("CM");
    const r = inspect(ctx, SLOTS, "CM", { ...NO_RULES, excluded: new Set([cand.itemId]) });
    expect(r.eligibleCount).toBeGreaterThan(0);
    expect(r.alternatives.length).toBe(Math.min(40, r.eligibleCount));
    for (const a of r.alternatives) expect(inXi.has(a.itemId)).toBe(false);
    const scores = r.alternatives.map((a) => a.score);
    expect([...scores].sort((a, b) => b - a)).toEqual(scores);
    expect(r.alternatives.find((a) => a.itemId === cand.itemId)?.blocked).toMatch(/Excluded/);
    // Effects agree with evaluating the swapped XI directly.
    const first = r.alternatives.find((a) => a.blocked === null);
    if (!first) throw new Error("no allowed alternative");
    const swapped: LineupSlotRef[] = SLOTS.map((s) =>
      s.slotId === "CM" ? { slotId: "CM", itemId: first.itemId } : s,
    );
    const m = evaluate(ctx, swapped);
    expect(first.deltaChemistry).toBe(m.chemistry - SOLVED.chemistry);
    expect(first.deltaObjective).toBeCloseTo(m.objective - SOLVED.objective, 9);
  });
});
