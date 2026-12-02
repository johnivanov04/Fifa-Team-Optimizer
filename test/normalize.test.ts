import { describe, expect, it } from "vitest";
import type { Diagnostic } from "../src/domain/diagnostics.js";
import type { OwnedPlayer } from "../src/domain/player.js";
import { normalizeItem, readItemId, type NormalizeOutcome } from "../src/parser/normalize.js";
import { RawClubItemSchema } from "../src/raw/schema.js";
import {
  compact,
  rawGoalkeeper,
  rawMatchLoan,
  rawOutfielder,
  rawSpecialCard,
  rawTimeLimitedLoan,
  type RawRecord,
} from "./fixtures/builders.js";

const ctx = { source: "test", index: 0 };

function normalize(input: unknown): NormalizeOutcome {
  return normalizeItem(
    input && typeof input === "object" ? compact(input as RawRecord) : input,
    ctx,
  );
}

function imported(input: RawRecord): { player: OwnedPlayer; diagnostics: readonly Diagnostic[] } {
  const outcome = normalize(input);
  if (outcome.status !== "imported") {
    throw new Error(
      `expected import, got ${outcome.status}: ${JSON.stringify(outcome.diagnostics)}`,
    );
  }
  return outcome;
}

const codes = (diags: readonly Diagnostic[]): string[] => diags.map((d) => d.code);

describe("normalizeItem: normal cards", () => {
  it("normalizes a complete base outfield card with no diagnostics", () => {
    const raw = rawOutfielder({ id: 1_000_000_123 });
    const { player, diagnostics } = imported(raw);

    expect(diagnostics).toEqual([]);
    expect(player).toMatchObject({
      itemId: 1_000_000_123,
      assetId: 900_001,
      resourceId: 900_001,
      guidAssetId: "00000000-0000-4000-8000-000000000001",
      versionKind: "base",
      rating: 84,
      isGoalkeeper: false,
      positions: { preferred: "CM", alternates: ["CDM"], eligible: ["CM", "CDM"] },
      affiliation: { clubId: 5001, leagueId: 6001, nationId: 7001 },
      playStyles: { base: [3, 7], plus: [12] },
      roles: { plus: [20], plusPlus: [131] },
      chemistryStyleId: 250,
      skillMovesCode: 2,
      weakFootCode: 3,
      preferredFootCode: 1,
      genderCode: 0,
      rarity: { rareFlag: 0, cardSubtypeId: 2 },
      tradeability: "tradeable",
      loan: null,
      market: {
        averagePrice: 1500,
        minPrice: 500,
        maxPrice: 10_000,
        lastSalePrice: 0,
        discardValue: 600,
        untradeableDiscardValue: 600,
      },
      unknownFields: {},
    });
    expect(player.attributes.raw).toEqual([70, 71, 82, 80, 65, 72]);
    expect(player.attributes.face).toEqual({
      kind: "outfield",
      pace: 70,
      shooting: 71,
      passing: 82,
      dribbling: 80,
      defending: 65,
      physical: 72,
    });
  });

  it("preserves undocumented fields verbatim under their EA names", () => {
    const { player } = imported(rawOutfielder({ groups: [4, 12], hyperCosmetics: { "1": 0 } }));
    expect(player.undocumented).toMatchObject({
      timestamp: 1_700_000_000,
      formation: "f442",
      owners: 1,
      itemState: "free",
      contract: 7,
      pile: 7,
      loyaltyBonus: 1,
      resourceGameYear: 2027,
      statsArray: [0, 0, 0, 0, 0],
      rankId: 0,
      gradingScore: 2000,
      isCollected: true,
      groups: [4, 12],
      hyperCosmetics: { "1": 0 },
    });
  });

  it("marks untradeable cards", () => {
    expect(imported(rawOutfielder({ untradeable: true })).player.tradeability).toBe("untradeable");
  });

  it("produces a record that satisfies the full raw schema (fixture sanity)", () => {
    expect(RawClubItemSchema.safeParse(compact(rawOutfielder())).success).toBe(true);
    expect(RawClubItemSchema.safeParse(compact(rawSpecialCard())).success).toBe(true);
    expect(RawClubItemSchema.safeParse(compact(rawGoalkeeper())).success).toBe(true);
    expect(RawClubItemSchema.safeParse(compact(rawMatchLoan(3))).success).toBe(true);
  });
});

describe("normalizeItem: special cards", () => {
  it("classifies resourceId != assetId as an alternate version and keeps both IDs", () => {
    const { player, diagnostics } = imported(rawSpecialCard());
    expect(diagnostics).toEqual([]);
    expect(player.versionKind).toBe("alternate");
    expect(player.assetId).toBe(900_002);
    expect(player.resourceId).toBe(900_002 + 50_331_648);
    expect(player.rarity).toEqual({ rareFlag: 33, cardSubtypeId: 1 });
  });

  it("normalizes an omitted plusRoles array to [] and keeps a long Role++ list", () => {
    const { player } = imported(rawSpecialCard());
    expect(player.roles.plus).toEqual([]);
    expect(player.roles.plusPlus).toEqual([101, 102, 103, 104]);
  });
});

describe("normalizeItem: goalkeepers", () => {
  it("maps the six face values to goalkeeper attributes", () => {
    const { player, diagnostics } = imported(rawGoalkeeper());
    expect(diagnostics).toEqual([]);
    expect(player.isGoalkeeper).toBe(true);
    expect(player.attributes.face).toEqual({
      kind: "goalkeeper",
      diving: 85,
      handling: 83,
      kicking: 75,
      reflexes: 87,
      speed: 50,
      positioning: 84,
    });
    expect(player.positions).toEqual({ preferred: "GK", alternates: [], eligible: ["GK"] });
    expect(player.playStyles).toEqual({ base: [30], plus: [] });
    expect(player.chemistryStyleId).toBe(273);
  });

  it("handles a goalkeeper with PlayStyle+ but no base PlayStyles", () => {
    const { player } = imported(rawGoalkeeper({ baseTraits: undefined, iconTraits: [35] }));
    expect(player.playStyles).toEqual({ base: [], plus: [35] });
  });
});

describe("normalizeItem: positions", () => {
  it("keeps alternate positions in EA order, excluding the preferred one", () => {
    const { player } = imported(
      rawOutfielder({ preferredPosition: "LM", possiblePositions: ["LW", "LM", "CAM", "RM"] }),
    );
    expect(player.positions).toEqual({
      preferred: "LM",
      alternates: ["LW", "CAM", "RM"],
      eligible: ["LW", "LM", "CAM", "RM"],
    });
  });

  it("warns and adds the preferred position when it is missing from possiblePositions", () => {
    const { player, diagnostics } = imported(
      rawOutfielder({ preferredPosition: "ST", possiblePositions: ["CF", "LW"] }),
    );
    expect(codes(diagnostics)).toEqual(["PREFERRED_POSITION_NOT_ELIGIBLE"]);
    expect(player.positions.eligible).toEqual(["ST", "CF", "LW"]);
    expect(player.positions.alternates).toEqual(["CF", "LW"]);
  });

  it("collapses repeated positions with a warning", () => {
    const { player, diagnostics } = imported(
      rawOutfielder({ possiblePositions: ["CM", "CDM", "CM"] }),
    );
    expect(codes(diagnostics)).toEqual(["DUPLICATE_POSITION"]);
    expect(player.positions.eligible).toEqual(["CM", "CDM"]);
  });

  it("preserves unknown position codes but warns", () => {
    const { player, diagnostics } = imported(rawOutfielder({ possiblePositions: ["CM", "XYZ"] }));
    expect(codes(diagnostics)).toEqual(["UNKNOWN_POSITION"]);
    expect(player.positions.alternates).toEqual(["XYZ"]);
  });
});

describe("normalizeItem: loans", () => {
  it("interprets MATCH_LOAN value as matches remaining", () => {
    const { player, diagnostics } = imported(rawMatchLoan(7));
    expect(diagnostics).toEqual([]);
    expect(player.loan).toEqual({
      type: "MATCH_LOAN",
      value: 7,
      matchesRemaining: 7,
      expiresAtEpochSeconds: null,
      loansField: 7,
    });
    expect(player.undocumented.isCollected).toBeNull();
  });

  it("interprets USER_TIME_LIMIT_LOAN value as an expiry timestamp", () => {
    const { player, diagnostics } = imported(rawTimeLimitedLoan(1_800_000_000));
    expect(diagnostics).toEqual([]);
    expect(player.loan).toEqual({
      type: "USER_TIME_LIMIT_LOAN",
      value: 1_800_000_000,
      matchesRemaining: null,
      expiresAtEpochSeconds: 1_800_000_000,
      loansField: null,
    });
  });

  it("warns when loans and loansInfo disagree", () => {
    const { player, diagnostics } = imported(rawMatchLoan(5, { loans: 3 }));
    expect(codes(diagnostics)).toEqual(["LOAN_INCONSISTENT"]);
    expect(player.loan?.matchesRemaining).toBe(5);
    expect(player.loan?.loansField).toBe(3);
  });

  it("preserves an unknown loan type without interpreting its value", () => {
    const { player, diagnostics } = imported(
      rawOutfielder({ loansInfo: { loanType: "FUTURE_LOAN", loanValue: 42 } }),
    );
    expect(codes(diagnostics)).toEqual(["UNKNOWN_LOAN_TYPE"]);
    expect(player.loan).toEqual({
      type: "FUTURE_LOAN",
      value: 42,
      matchesRemaining: null,
      expiresAtEpochSeconds: null,
      loansField: null,
    });
  });

  it("still flags a card as a loan when loansInfo is malformed", () => {
    const { player, diagnostics } = imported(rawOutfielder({ loansInfo: { loanType: 5 } }));
    expect(codes(diagnostics)).toEqual(["INVALID_FIELD", "LOAN_INCONSISTENT"]);
    expect(player.loan).not.toBeNull();
    expect(player.loan?.type).toBeNull();
  });

  it("treats a bare loans counter as a loan of unknown type", () => {
    const { player, diagnostics } = imported(rawOutfielder({ loans: 4 }));
    expect(codes(diagnostics)).toEqual(["LOAN_INCONSISTENT"]);
    expect(player.loan).toMatchObject({ type: null, loansField: 4, matchesRemaining: null });
  });

  it("warns on a negative MATCH_LOAN value", () => {
    const { player, diagnostics } = imported(
      rawOutfielder({ loansInfo: { loanType: "MATCH_LOAN", loanValue: -1 } }),
    );
    expect(codes(diagnostics)).toEqual(["LOAN_INCONSISTENT"]);
    expect(player.loan?.matchesRemaining).toBeNull();
  });
});

describe("normalizeItem: missing and invalid optional fields", () => {
  it("normalizes omitted trait/role arrays to [] without warnings", () => {
    const { player, diagnostics } = imported(
      rawOutfielder({
        baseTraits: undefined,
        iconTraits: undefined,
        plusRoles: undefined,
        plusPlusRoles: undefined,
      }),
    );
    expect(diagnostics).toEqual([]);
    expect(player.playStyles).toEqual({ base: [], plus: [] });
    expect(player.roles).toEqual({ plus: [], plusPlus: [] });
  });

  it("leaves a missing market average as null, never 0", () => {
    const { player, diagnostics } = imported(rawOutfielder({ marketAverage: undefined }));
    expect(diagnostics).toEqual([]);
    expect(player.market.averagePrice).toBeNull();
  });

  it("warns for each missing expected field and uses null", () => {
    const { player, diagnostics } = imported(
      rawOutfielder({ untradeable: undefined, leagueId: undefined, skillmoves: undefined }),
    );
    expect(codes(diagnostics)).toEqual([
      "MISSING_EXPECTED_FIELD",
      "MISSING_EXPECTED_FIELD",
      "MISSING_EXPECTED_FIELD",
    ]);
    expect(diagnostics.map((d) => d.path)).toEqual([["untradeable"], ["leagueId"], ["skillmoves"]]);
    expect(player.tradeability).toBe("unknown");
    expect(player.affiliation.leagueId).toBeNull();
    expect(player.skillMovesCode).toBeNull();
  });

  it("imports a card containing only the required fields", () => {
    const minimal = {
      id: 1_000_009_999,
      itemType: "player",
      assetId: 900_100,
      resourceId: 900_100,
      rating: 80,
      preferredPosition: "CB",
      possiblePositions: ["CB"],
      attributeArray: [60, 40, 55, 58, 82, 80],
    };
    const outcome = normalize(minimal);
    expect(outcome.status).toBe("imported");
    expect(outcome.diagnostics.every((d) => d.code === "MISSING_EXPECTED_FIELD")).toBe(true);
    expect(outcome.diagnostics).toHaveLength(12);
  });

  it("drops a malformed optional field with a warning but keeps the card", () => {
    const { player, diagnostics } = imported(
      rawOutfielder({ marketAverage: "1500", baseTraits: [1, "two"], untradeable: null }),
    );
    expect(codes(diagnostics)).toEqual(["INVALID_FIELD", "INVALID_FIELD", "INVALID_FIELD"]);
    expect(diagnostics.map((d) => d.path?.[0])).toEqual([
      "untradeable",
      "marketAverage",
      "baseTraits",
    ]);
    expect(diagnostics[2]?.path).toEqual(["baseTraits", 1]);
    expect(player.market.averagePrice).toBeNull();
    expect(player.playStyles.base).toEqual([]);
    expect(player.tradeability).toBe("unknown");
  });
});

describe("normalizeItem: unknown fields", () => {
  it("preserves unrecognised fields verbatim", () => {
    const outcome = normalize(rawOutfielder({ newEaField: { nested: [1, 2] }, otherFlag: true }));
    expect(outcome.status).toBe("imported");
    if (outcome.status !== "imported") return;
    expect(outcome.player.unknownFields).toEqual({
      newEaField: { nested: [1, 2] },
      otherFlag: true,
    });
    expect(outcome.unknownFieldNames).toEqual(["newEaField", "otherFlag"]);
    expect(outcome.diagnostics).toEqual([]);
  });
});

describe("normalizeItem: attribute checks", () => {
  it("warns on face attributes above 99 but keeps the value", () => {
    const { player, diagnostics } = imported(
      rawOutfielder({ attributeArray: [70, 71, 82, 80, 65, 120] }),
    );
    expect(codes(diagnostics)).toEqual(["ATTRIBUTE_OUT_OF_RANGE"]);
    expect(diagnostics[0]?.path).toEqual(["attributeArray", 5]);
    expect(player.attributes.raw[5]).toBe(120);
  });
});

describe("normalizeItem: malformed records", () => {
  it.each([
    ["null", null],
    ["a number", 42],
    ["a string", "player"],
    ["an array", [1, 2, 3]],
  ])("rejects %s", (_label, input) => {
    const outcome = normalizeItem(input, ctx);
    expect(outcome.status).toBe("rejected");
    expect(codes(outcome.diagnostics)).toEqual(["INVALID_ITEM"]);
    expect(outcome.diagnostics[0]?.severity).toBe("error");
  });

  it("rejects a record missing its item id, reporting the field", () => {
    const outcome = normalize(rawOutfielder({ id: undefined }));
    expect(outcome.status).toBe("rejected");
    expect(outcome.diagnostics.map((d) => d.path)).toEqual([["id"]]);
    expect(outcome.diagnostics[0]?.itemId).toBeUndefined();
  });

  it("rejects a wrong-length attribute array and includes the item id", () => {
    const raw = rawOutfielder({ attributeArray: [1, 2, 3] });
    const outcome = normalize(raw);
    expect(outcome.status).toBe("rejected");
    if (outcome.status !== "rejected") return;
    expect(outcome.itemId).toBe(raw["id"]);
    expect(outcome.diagnostics[0]).toMatchObject({
      severity: "error",
      code: "INVALID_ITEM",
      itemId: raw["id"],
      path: ["attributeArray"],
      source: "test",
      index: 0,
    });
  });

  it("reports every failing required field", () => {
    const outcome = normalize(rawOutfielder({ rating: "88", possiblePositions: [], assetId: -1 }));
    expect(outcome.status).toBe("rejected");
    expect(outcome.diagnostics.map((d) => d.path?.[0]).sort()).toEqual([
      "assetId",
      "possiblePositions",
      "rating",
    ]);
  });

  it.each([
    ["rating 0", { rating: 0 }],
    ["rating 100", { rating: 100 }],
    ["fractional id", { id: 1.5 }],
    ["unsafe integer id", { id: 2 ** 60 }],
    ["missing itemType", { itemType: undefined }],
    ["empty preferred position", { preferredPosition: "" }],
  ])("rejects %s", (_label, overrides) => {
    expect(normalize(rawOutfielder(overrides)).status).toBe("rejected");
  });

  it("skips non-player items with a warning instead of rejecting them", () => {
    const outcome = normalize({ id: 1_000_100_000, itemType: "training", resourceId: 5 });
    expect(outcome.status).toBe("skipped");
    if (outcome.status !== "skipped") return;
    expect(outcome.itemType).toBe("training");
    expect(outcome.itemId).toBe(1_000_100_000);
    expect(outcome.diagnostics[0]).toMatchObject({ severity: "warning", code: "NON_PLAYER_ITEM" });
  });
});

describe("readItemId", () => {
  it("reads only positive safe integers", () => {
    expect(readItemId({ id: 12 })).toBe(12);
    expect(readItemId({ id: "12" })).toBeNull();
    expect(readItemId({ id: 0 })).toBeNull();
    expect(readItemId({ id: 2 ** 60 })).toBeNull();
    expect(readItemId(null)).toBeNull();
    expect(readItemId([12])).toBeNull();
  });
});
