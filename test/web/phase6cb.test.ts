/**
 * Phase 6C-B (consumer UI) pure helpers: navigation aliases, the Overview's
 * choice of result and checklist, the Transfers page's own persisted
 * settings and validation messages, readable attribute names, and the
 * manager picker's choices. Synthetic data only.
 */
import { describe, expect, it } from "vitest";
import type { CardMetadataDto, ClubCardDto, ResultSummaryDto } from "../../src/server/api.js";
import {
  attributeName,
  choiceText,
  managerChoices,
  matchChoice,
} from "../../web/src/lib/labels.js";
import { NAV_ITEMS, pageFromHash } from "../../web/src/lib/nav.js";
import {
  checklist,
  checklistDone,
  isExperimental,
  pickOverviewResult,
} from "../../web/src/lib/overview.js";
import { DEFAULT_SETTINGS } from "../../web/src/lib/settings.js";
import {
  budgetProblem,
  DEFAULT_TRANSFER_LINEUP,
  DEFAULT_TRANSFER_SETTINGS,
  lineupFrom,
  planBlockedReason,
  readTransferSettings,
  transferRequest,
  writeTransferSettings,
} from "../../web/src/lib/transfers.js";

describe("navigation", () => {
  it("keeps the original routes and accepts the new names as aliases", () => {
    expect(pageFromHash("#/optimizer")).toBe("optimizer");
    expect(pageFromHash("#/squads")).toBe("squads");
    expect(pageFromHash("#/squad-builder")).toBe("optimizer");
    expect(pageFromHash("#/saved")).toBe("squads");
    expect(pageFromHash("#/Transfers")).toBe("transfers");
    expect(pageFromHash("")).toBe("overview");
    expect(pageFromHash("#/nonsense")).toBe("overview");
  });

  it("relabels the optimizer and saved pages without changing their ids", () => {
    const label = Object.fromEntries(NAV_ITEMS.map((n) => [n.page, n.label]));
    expect(label).toEqual({
      overview: "Overview",
      club: "My Club",
      optimizer: "Squad Builder",
      transfers: "Transfers",
      squads: "Saved",
    });
  });

  it("uses phone labels that are part of the full label (the accessible name)", () => {
    for (const n of NAV_ITEMS) expect(n.label).toContain(n.short);
  });
});

function summary(over: Partial<ResultSummaryDto>): ResultSummaryDto {
  return {
    id: "r",
    savedAt: "2026-12-07T00:00:00.000Z",
    snapshotId: "snap-new",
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

describe("Overview result", () => {
  it("treats enhanced scoring and the chemistry-adjusted goal as experimental", () => {
    expect(isExperimental({ scoringMode: "baseline", objective: "balanced" })).toBe(false);
    expect(isExperimental({ scoringMode: "baseline", objective: "chemistry-first" })).toBe(false);
    expect(isExperimental({ scoringMode: "enhanced-conservative", objective: "balanced" })).toBe(
      true,
    );
    expect(isExperimental({ scoringMode: "baseline", objective: "chemistry-adjusted" })).toBe(true);
  });

  it("never switches to an experimental result just because it is newer", () => {
    const pick = pickOverviewResult(
      [
        summary({ id: "std", savedAt: "2026-12-07T10:00:00.000Z" }),
        summary({
          id: "exp",
          savedAt: "2026-12-08T10:00:00.000Z",
          objective: "chemistry-adjusted",
        }),
      ],
      "snap-new",
    );
    expect(pick.standard?.id).toBe("std");
    expect(pick.newerExperimental?.id).toBe("exp");
  });

  it("prefers the current import, then the newest standard result", () => {
    const results = [
      summary({ id: "old-import", savedAt: "2026-12-09T00:00:00.000Z", snapshotId: "snap-old" }),
      summary({ id: "current", savedAt: "2026-12-07T00:00:00.000Z" }),
    ];
    expect(pickOverviewResult(results, "snap-new").standard?.id).toBe("current");
    expect(pickOverviewResult(results, "snap-other").standard?.id).toBe("old-import");
  });

  it("ignores comparisons and results without a lineup, and is honest when none exists", () => {
    const pick = pickOverviewResult(
      [
        summary({ id: "cmp", purpose: "comparison" }),
        summary({ id: "inf", status: "infeasible", chemistry: null }),
        summary({ id: "exp", scoringMode: "enhanced-experimental" }),
      ],
      "snap-new",
    );
    expect(pick.standard).toBeNull();
    expect(pick.newerExperimental?.id).toBe("exp");
    expect(pickOverviewResult([], null)).toEqual({ standard: null, newerExperimental: null });
  });

  it("builds a checklist that stays until every required step is done", () => {
    const base = {
      hasClub: true,
      complete: false,
      imported: 91,
      expectedTotal: 554,
      results: 3,
      squads: 1,
      transferPlans: 0,
    };
    const steps = checklist(base);
    expect(steps.map((s) => s.id)).toEqual(["import", "complete", "build", "save", "transfers"]);
    expect(steps.find((s) => s.id === "complete")?.label).toContain("91 of 554");
    expect(checklistDone(steps)).toBe(false);
    // The transfers step is optional.
    expect(checklistDone(checklist({ ...base, complete: true }))).toBe(true);
    expect(checklistDone(checklist({ ...base, complete: true, squads: 0 }))).toBe(false);
  });
});

describe("Transfers settings", () => {
  it("start from the application defaults, not the Squad Builder's settings", () => {
    const { transfer, lineup } = readTransferSettings(null);
    expect(transfer).toEqual({ ...DEFAULT_TRANSFER_SETTINGS, searchMs: 60_000 });
    expect(lineup).toEqual(DEFAULT_TRANSFER_LINEUP);
    expect(lineup).toEqual(lineupFrom(DEFAULT_SETTINGS));
    expect(lineup.scoringMode).toBe("baseline");
    expect(lineup.objective).toBe("balanced");
    expect(lineup.minChemistry).toBe(0);
  });

  it("round-trip through their saved form", () => {
    const transfer = { ...DEFAULT_TRANSFER_SETTINGS, budget: 250_000, priceBufferPct: 10 as const };
    const lineup = {
      ...DEFAULT_TRANSFER_LINEUP,
      formationIds: ["4-4-2"],
      objective: "chemistry-adjusted" as const,
      stylePolicy: "optimize" as const,
      minChemistry: 28,
      managerNation: "14",
    };
    expect(readTransferSettings(writeTransferSettings(transfer, lineup))).toEqual({
      transfer,
      lineup,
    });
  });

  it("fall back field by field when the saved form is damaged or invalid", () => {
    expect(readTransferSettings("{not json")).toEqual(readTransferSettings(null));
    const r = readTransferSettings(
      JSON.stringify({
        transfer: { budget: -5, maxPurchases: 3.5, platform: "xbox", priceBufferPct: 7 },
        lineup: {
          formationIds: ["4-3-3", "4-4-2"],
          objective: "max",
          scoringMode: "magic",
          minChemistry: 40,
          managerNation: "12a",
          profileId: "possession",
        },
      }),
    );
    expect(r.transfer).toEqual({ ...DEFAULT_TRANSFER_SETTINGS, searchMs: 60_000 });
    expect(r.lineup).toEqual({ ...DEFAULT_TRANSFER_LINEUP, profileId: "possession" });
  });

  it("copy the Squad Builder's settings only on request, and send their own", () => {
    const squad = {
      ...DEFAULT_SETTINGS,
      formationIds: ["3-5-2"],
      scoringMode: "enhanced-experimental" as const,
      minChemistry: 30,
      count: 3,
    };
    const copied = lineupFrom(squad);
    expect(copied.formationIds).toEqual(["3-5-2"]);
    expect(copied.scoringMode).toBe("enhanced-experimental");
    expect("count" in copied).toBe(false);
    const req = transferRequest(
      DEFAULT_TRANSFER_LINEUP,
      DEFAULT_TRANSFER_SETTINGS,
      { locked: [], excluded: [] },
      null,
      null,
    );
    expect("problem" in req ? null : req.formationId).toBe("4-3-3");
    expect("problem" in req ? null : req.scoringMode).toBe("baseline");
  });

  it("explain invalid budgets and blocked searches in words", () => {
    expect(budgetProblem("150k")).toBeNull();
    expect(budgetProblem("150,000")).toBeNull();
    expect(budgetProblem("")).toMatch(/Enter how many coins/);
    expect(budgetProblem("-5")).toMatch(/cannot be negative/);
    expect(budgetProblem("lots")).toMatch(/Use whole coins/);
    expect(budgetProblem("500m")).toMatch(/at most 100m/);
    const ok = {
      ready: true,
      running: false,
      frontierRunning: false,
      marketAvailable: true,
      budgetValid: true,
    };
    expect(planBlockedReason(ok)).toBeNull();
    expect(planBlockedReason({ ...ok, marketAvailable: false })).toMatch(/demonstration market/);
    expect(planBlockedReason({ ...ok, budgetValid: false })).toMatch(/budget/);
    expect(planBlockedReason({ ...ok, frontierRunning: true })).toMatch(/one search runs/);
  });
});

describe("labels", () => {
  it("turns attribute keys into readable names", () => {
    expect(attributeName("gkPositioning")).toBe("GK Positioning");
    expect(attributeName("sprintSpeed")).toBe("Sprint Speed");
    expect(attributeName("defensive_awareness")).toBe("Defensive Awareness");
    expect(attributeName("PAC")).toBe("PAC");
    expect(attributeName("pace")).toBe("Pace");
  });

  function cardWith(
    itemId: number,
    nation: [number, string | null],
    league: [number, string | null],
  ): ClubCardDto {
    const none = { status: "unavailable" as const, value: null, note: null };
    const aff = (id: number, name: string | null) => ({
      id,
      name,
      status: name === null ? ("unavailable" as const) : ("verified" as const),
    });
    const metadata: CardMetadataDto = {
      name: none,
      shortName: none,
      versionName: none,
      club: aff(1, null),
      league: aff(...league),
      nation: aff(...nation),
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
    };
    return {
      itemId,
      nationId: nation[0],
      leagueId: league[0],
      metadata,
    } as unknown as ClubCardDto;
  }

  it("lists only named manager nations and leagues, by name, with exact ids", () => {
    const cards = [
      cardWith(1, [7, "Zeeland"], [50, "Alpha League"]),
      cardWith(2, [7, "Zeeland"], [51, null]),
      cardWith(3, [8, "Ändora"], [50, "Alpha League"]),
      cardWith(4, [9, null], [50, "Alpha League"]),
    ];
    const { nations, leagues } = managerChoices(cards);
    expect(nations).toEqual([
      { id: 8, name: "Ändora", count: 1 },
      { id: 7, name: "Zeeland", count: 2 },
    ]);
    expect(leagues).toEqual([{ id: 50, name: "Alpha League", count: 3 }]);
    expect(matchChoice(nations, "andora")?.id).toBe(8);
    expect(matchChoice(nations, " zeeland ")?.id).toBe(7);
    expect(matchChoice(nations, "Zee")).toBeNull();
    expect(choiceText(nations, "7")).toBe("Zeeland");
    // An id without a known name is never given one.
    expect(choiceText(nations, "9")).toBe("");
  });
});
