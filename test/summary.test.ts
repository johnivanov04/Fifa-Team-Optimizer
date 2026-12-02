import { describe, expect, it } from "vitest";
import { summarizeClub } from "../src/analysis/summary.js";
import { parseClub } from "../src/parser/parseClub.js";
import {
  clubDoc,
  rawGoalkeeper,
  rawMatchLoan,
  rawOutfielder,
  rawSpecialCard,
  rawTimeLimitedLoan,
} from "./fixtures/builders.js";

function summarize(...items: unknown[]) {
  return summarizeClub(parseClub(clubDoc(...items)).players);
}

describe("summarizeClub", () => {
  it("returns zeroed stats for an empty club", () => {
    const s = summarizeClub([]);
    expect(s).toMatchObject({
      totalCards: 0,
      uniquePlayers: 0,
      uniqueCardVersions: 0,
      playersWithMultipleCards: 0,
      goalkeepers: 0,
      ratingDistribution: [],
      loans: { total: 0, byType: [] },
    });
  });

  it("distinguishes cards, players and card versions", () => {
    const s = summarize(
      rawOutfielder({ assetId: 1, resourceId: 1 }),
      rawSpecialCard({ assetId: 1, resourceId: 1 + 50_331_648 }),
      rawMatchLoan(5, { assetId: 1, resourceId: 1 }),
      rawGoalkeeper({ assetId: 2, resourceId: 2 }),
    );
    expect(s.totalCards).toBe(4);
    expect(s.uniquePlayers).toBe(2);
    expect(s.uniqueCardVersions).toBe(3);
    expect(s.playersWithMultipleCards).toBe(1);
    expect(s.goalkeepers).toBe(1);
    expect(s.versionKinds).toEqual({ base: 3, alternate: 1 });
  });

  it("sorts ratings highest first", () => {
    const s = summarize(
      rawOutfielder({ rating: 80 }),
      rawOutfielder({ rating: 90 }),
      rawOutfielder({ rating: 80 }),
    );
    expect(s.ratingDistribution).toEqual([
      { key: 90, count: 1 },
      { key: 80, count: 2 },
    ]);
  });

  it("counts preferred positions and every eligible position", () => {
    const s = summarize(
      rawOutfielder({ preferredPosition: "ST", possiblePositions: ["ST", "CF"] }),
      rawOutfielder({ preferredPosition: "CF", possiblePositions: ["CF", "ST", "CAM"] }),
      rawGoalkeeper(),
    );
    expect(s.preferredPositionDistribution).toEqual([
      { key: "CF", count: 1 },
      { key: "GK", count: 1 },
      { key: "ST", count: 1 },
    ]);
    expect(s.eligiblePositionDistribution).toEqual([
      { key: "CF", count: 2 },
      { key: "ST", count: 2 },
      { key: "CAM", count: 1 },
      { key: "GK", count: 1 },
    ]);
  });

  it("groups leagues by raw ID, including unknown", () => {
    const s = summarize(
      rawOutfielder({ leagueId: 13 }),
      rawOutfielder({ leagueId: 13 }),
      rawOutfielder({ leagueId: undefined }),
    );
    expect(s.leagueDistribution).toEqual([
      { key: 13, count: 2 },
      { key: null, count: 1 },
    ]);
  });

  it("counts tradeability and loans by type", () => {
    const s = summarize(
      rawOutfielder({ untradeable: false }),
      rawOutfielder({ untradeable: true }),
      rawOutfielder({ untradeable: undefined }),
      rawMatchLoan(3),
      rawMatchLoan(1),
      rawTimeLimitedLoan(1_800_000_000),
    );
    expect(s.tradeability).toEqual({ tradeable: 1, untradeable: 4, unknown: 1 });
    expect(s.loans).toEqual({
      total: 3,
      byType: [
        { key: "MATCH_LOAN", count: 2 },
        { key: "USER_TIME_LIMIT_LOAN", count: 1 },
      ],
    });
  });
});
