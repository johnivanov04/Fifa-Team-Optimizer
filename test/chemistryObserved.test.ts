/**
 * Manually observed validation records: cards seen in-game that are not in
 * the snapshot. They carry no fabricated IDs and are kept distinct from
 * snapshot cards throughout.
 */
import { describe, expect, it } from "vitest";
import { calculateChemistry } from "../src/chemistry/engine.js";
import { LineupFileError, parseLineupFile, resolveLineup } from "../src/chemistry/lineupFile.js";
import { FC27_RULESET } from "../src/chemistry/rules.js";
import { validateLineup } from "../src/chemistry/validate.js";
import { owned } from "./fixtures/metadata.js";
import { card } from "./fixtures/sync.js";

// 4-4-2 slots with positions; card n has nation 7000 + n so nothing links by default.
const SLOTS: [string, string][] = [
  ["GK", "GK"],
  ["LB", "LB"],
  ["LCB", "CB"],
  ["RCB", "CB"],
  ["RB", "RB"],
  ["LM", "LM"],
  ["LCM", "CM"],
  ["RCM", "CM"],
  ["RM", "RM"],
  ["LST", "ST"],
  ["RST", "ST"],
];
const players = owned(
  ...SLOTS.map(([, pos], i) =>
    card(i + 1, {
      preferredPosition: pos,
      possiblePositions: [pos],
      teamid: 5000 + i,
      leagueId: 6000 + i,
      nation: 7000 + i,
    }),
  ),
);
const starters = SLOTS.map(([slot], i) => ({ slot, itemId: i + 1, classification: "standard" }));
const observedRCB = (nation: unknown = { sameAsItem: 3 }) => ({
  slot: "RCB",
  observed: {
    label: "Synthetic CB",
    rating: 86,
    positions: ["CB"],
    club: null,
    league: null,
    nation,
    classification: "standard",
    evidence: "synthetic test observation",
  },
});
const lineupWithObserved = (nation?: unknown) =>
  parseLineupFile({
    formation: "4-4-2",
    starters: starters.map((s) => (s.slot === "RCB" ? observedRCB(nation) : s)),
  });

describe("observed validation records", () => {
  it("resolves without fabricating IDs and takes only referenced values", () => {
    const r = resolveLineup(lineupWithObserved(), players);
    const rcb = r.lineup.assignments.find((a) => a.slotId === "RCB")?.card;
    expect(rcb).toMatchObject({
      origin: "observed",
      itemId: null,
      assetId: null,
      clubId: null,
      leagueId: null,
      nationId: 7002, // same as item 3 (the LCB)
      genderCode: null,
      eligiblePositions: ["CB"],
      loan: null,
    });
    expect(r.observedRecords).toEqual([
      {
        slotId: "RCB",
        label: "Synthetic CB",
        rating: 86,
        positions: ["CB"],
        evidence: "synthetic test observation",
        sources: { club: null, league: null, nation: 3 },
      },
    ]);
    expect(r.missingItemIds).toEqual([]);
  });

  it("links through the referenced value and is reported as provisional", () => {
    const r = resolveLineup(lineupWithObserved(), players);
    const result = calculateChemistry(r.lineup, { ruleset: FC27_RULESET });
    // LCB and observed RCB share a nation: count 2 → +1 each; nothing else links.
    expect(result.total).toBe(2);
    const rcb = result.players.find((p) => p.slotId === "RCB");
    expect(rcb).toMatchObject({ origin: "observed", itemId: null, points: 1 });
    expect(rcb?.assumptions).toEqual([
      "No club ID; club link not counted.",
      "No league ID; league link not counted.",
    ]);
    expect(result.provisional).toBe(true);
    expect(result.assumptions.join(" ")).toMatch(/manually observed records/);
  });

  it("counts nothing when the observed value is unknown", () => {
    const r = resolveLineup(lineupWithObserved(null), players);
    expect(calculateChemistry(r.lineup, { ruleset: FC27_RULESET }).total).toBe(0);
  });

  it("is flagged by validation but does not invalidate the lineup", () => {
    const r = resolveLineup(lineupWithObserved(), players);
    const v = validateLineup(r.lineup, { loanPolicy: "allow-active", nowEpochSeconds: 0 });
    expect(v.valid).toBe(true);
    expect(v.issues).toEqual([
      expect.objectContaining({ code: "OBSERVED_RECORD", severity: "warning" }),
    ]);
  });

  it("reports a reference to an item missing from the snapshot", () => {
    const r = resolveLineup(lineupWithObserved({ sameAsItem: 999 }), players);
    expect(r.missingItemIds).toEqual([999]);
    expect(r.lineup.assignments.find((a) => a.slotId === "RCB")?.card.nationId).toBeNull();
  });

  it.each([
    ["no evidence", { ...observedRCB().observed, evidence: undefined }],
    ["a raw numeric nation ID", { ...observedRCB().observed, nation: { id: 54 } }],
    ["fabricated item ID", { ...observedRCB().observed, itemId: 123 }],
    ["no positions", { ...observedRCB().observed, positions: [] }],
  ])("rejects an observed record with %s", (_label, observed) => {
    expect(() =>
      parseLineupFile({ formation: "4-4-2", starters: [{ slot: "RCB", observed }] }),
    ).toThrow(LineupFileError);
  });
});
