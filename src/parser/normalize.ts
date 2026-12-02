/**
 * Converts one raw EA club item into a normalized `OwnedPlayer`.
 *
 * Pure function: no I/O, no shared state. Club-level concerns (duplicates,
 * completeness, aggregation of unknown fields) live in `parseClub.ts`.
 */
import type { z } from "zod";
import type { Diagnostic, DiagnosticCode, DiagnosticSeverity } from "../domain/diagnostics.js";
import {
  isKnownPosition,
  MATCH_LOAN,
  USER_TIME_LIMIT_LOAN,
  type FaceAttributes,
  type LoanInfo,
  type OwnedPlayer,
  type Tradeability,
} from "../domain/player.js";
import {
  EXPECTED_OPTIONAL_FIELDS,
  KNOWN_ITEM_FIELDS,
  OPTIONAL_ITEM_SHAPE,
  RequiredItemSchema,
  type OptionalItemField,
  type RawLoanInfo,
} from "../raw/schema.js";
import { isPlainObject, toPath } from "./util.js";

export interface ItemContext {
  readonly source: string;
  readonly index: number;
}

export type NormalizeOutcome =
  | {
      readonly status: "imported";
      readonly player: OwnedPlayer;
      readonly diagnostics: readonly Diagnostic[];
      /** Names of unrecognised fields on this record (also kept on the player). */
      readonly unknownFieldNames: readonly string[];
    }
  | {
      readonly status: "rejected";
      readonly itemId: number | null;
      readonly diagnostics: readonly Diagnostic[];
    }
  | {
      readonly status: "skipped";
      readonly itemId: number | null;
      readonly itemType: string;
      readonly diagnostics: readonly Diagnostic[];
    };

type OptionalValues = {
  [K in OptionalItemField]?: z.infer<(typeof OPTIONAL_ITEM_SHAPE)[K]>;
};

const OPTIONAL_FIELD_NAMES = Object.keys(OPTIONAL_ITEM_SHAPE) as OptionalItemField[];
const MAX_FACE_ATTRIBUTE = 99;

/** Reads the EA item ID if it is a usable (positive, safe) integer. */
export function readItemId(record: unknown): number | null {
  if (!isPlainObject(record)) return null;
  const id = record["id"];
  return typeof id === "number" && Number.isSafeInteger(id) && id > 0 ? id : null;
}

export function normalizeItem(input: unknown, ctx: ItemContext): NormalizeOutcome {
  const diagnostics: Diagnostic[] = [];
  const itemId = readItemId(input);

  const report = (
    severity: DiagnosticSeverity,
    code: DiagnosticCode,
    message: string,
    path?: readonly (string | number)[],
  ): void => {
    diagnostics.push({
      severity,
      code,
      message,
      source: ctx.source,
      index: ctx.index,
      ...(itemId !== null ? { itemId } : {}),
      ...(path !== undefined ? { path } : {}),
    });
  };

  if (!isPlainObject(input)) {
    const kind = input === null ? "null" : Array.isArray(input) ? "array" : typeof input;
    report("error", "INVALID_ITEM", `Record is not an object (got ${kind}).`);
    return { status: "rejected", itemId, diagnostics };
  }

  const itemType = input["itemType"];
  if (typeof itemType === "string" && itemType !== "player") {
    report("warning", "NON_PLAYER_ITEM", `Skipped non-player item (itemType "${itemType}").`, [
      "itemType",
    ]);
    return { status: "skipped", itemId, itemType, diagnostics };
  }

  const required = RequiredItemSchema.safeParse(input);
  if (!required.success) {
    for (const issue of required.error.issues) {
      const path = toPath(issue.path);
      const where = path.length > 0 ? path.join(".") : "(record)";
      report("error", "INVALID_ITEM", `Required field ${where}: ${issue.message}`, path);
    }
    return { status: "rejected", itemId, diagnostics };
  }
  const core = required.data;

  // --- Optional fields: validate one by one; bad values become absent. ---
  const opt: OptionalValues = {};
  for (const key of OPTIONAL_FIELD_NAMES) {
    const value = input[key];
    if (value === undefined) {
      if (EXPECTED_OPTIONAL_FIELDS.has(key)) {
        report("warning", "MISSING_EXPECTED_FIELD", `Missing field ${key}.`, [key]);
      }
      continue;
    }
    const parsed = OPTIONAL_ITEM_SHAPE[key].safeParse(value);
    if (parsed.success) {
      (opt as Record<string, unknown>)[key] = parsed.data;
    } else {
      const issue = parsed.error.issues[0];
      const detail = issue ? issue.message : "invalid value";
      const subPath = issue ? toPath(issue.path) : [];
      report("warning", "INVALID_FIELD", `Field ${key} ignored: ${detail}.`, [key, ...subPath]);
    }
  }

  // --- Unknown fields: preserve verbatim. ---
  const unknownFields: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (!KNOWN_ITEM_FIELDS.has(key)) unknownFields[key] = value;
  }

  // --- Positions ---
  const preferred = core.preferredPosition;
  const eligible: string[] = [];
  for (const pos of core.possiblePositions) {
    if (eligible.includes(pos)) {
      report("warning", "DUPLICATE_POSITION", `Position ${pos} listed more than once.`, [
        "possiblePositions",
      ]);
    } else {
      eligible.push(pos);
    }
  }
  if (!eligible.includes(preferred)) {
    report(
      "warning",
      "PREFERRED_POSITION_NOT_ELIGIBLE",
      `Preferred position ${preferred} is not in possiblePositions; treating it as eligible.`,
      ["preferredPosition"],
    );
    eligible.unshift(preferred);
  }
  for (const pos of eligible) {
    if (!isKnownPosition(pos)) {
      report("warning", "UNKNOWN_POSITION", `Unrecognised position code "${pos}".`, [
        "possiblePositions",
      ]);
    }
  }
  const isGoalkeeper = preferred === "GK";

  // --- Face attributes ---
  const [a0, a1, a2, a3, a4, a5] = core.attributeArray as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  core.attributeArray.forEach((v, i) => {
    if (v > MAX_FACE_ATTRIBUTE) {
      report(
        "warning",
        "ATTRIBUTE_OUT_OF_RANGE",
        `Face attribute ${i} is ${v} (expected 0-${MAX_FACE_ATTRIBUTE}).`,
        ["attributeArray", i],
      );
    }
  });
  const face: FaceAttributes = isGoalkeeper
    ? {
        kind: "goalkeeper",
        diving: a0,
        handling: a1,
        kicking: a2,
        reflexes: a3,
        speed: a4,
        positioning: a5,
      }
    : {
        kind: "outfield",
        pace: a0,
        shooting: a1,
        passing: a2,
        dribbling: a3,
        defending: a4,
        physical: a5,
      };

  // --- Loan ---
  const loan = normalizeLoan(
    opt.loansInfo,
    opt.loans,
    Object.hasOwn(input, "loansInfo") || Object.hasOwn(input, "loans"),
    report,
  );

  const tradeability: Tradeability =
    opt.untradeable === undefined ? "unknown" : opt.untradeable ? "untradeable" : "tradeable";

  const player: OwnedPlayer = {
    itemId: core.id,
    assetId: core.assetId,
    resourceId: core.resourceId,
    guidAssetId: opt.guidAssetId ?? null,
    versionKind: core.resourceId === core.assetId ? "base" : "alternate",
    rating: core.rating,
    isGoalkeeper,
    positions: {
      preferred,
      alternates: eligible.filter((p) => p !== preferred),
      eligible,
    },
    attributes: { raw: [a0, a1, a2, a3, a4, a5], face },
    affiliation: {
      clubId: opt.teamid ?? null,
      leagueId: opt.leagueId ?? null,
      nationId: opt.nation ?? null,
    },
    playStyles: { base: opt.baseTraits ?? [], plus: opt.iconTraits ?? [] },
    roles: { plus: opt.plusRoles ?? [], plusPlus: opt.plusPlusRoles ?? [] },
    chemistryStyleId: opt.playStyle ?? null,
    skillMovesCode: opt.skillmoves ?? null,
    weakFootCode: opt.weakfootabilitytypecode ?? null,
    preferredFootCode: opt.preferredfoot ?? null,
    genderCode: opt.gender ?? null,
    rarity: { rareFlag: opt.rareflag ?? null, cardSubtypeId: opt.cardsubtypeid ?? null },
    tradeability,
    loan,
    market: {
      averagePrice: opt.marketAverage ?? null,
      minPrice: opt.marketDataMinPrice ?? null,
      maxPrice: opt.marketDataMaxPrice ?? null,
      lastSalePrice: opt.lastSalePrice ?? null,
      discardValue: opt.discardValue ?? null,
      untradeableDiscardValue: opt.untradableDiscardValue ?? null,
    },
    undocumented: {
      timestamp: opt.timestamp ?? null,
      formation: opt.formation ?? null,
      owners: opt.owners ?? null,
      itemState: opt.itemState ?? null,
      injuryType: opt.injuryType ?? null,
      injuryGames: opt.injuryGames ?? null,
      contract: opt.contract ?? null,
      assists: opt.assists ?? null,
      lifetimeAssists: opt.lifetimeAssists ?? null,
      loyaltyBonus: opt.loyaltyBonus ?? null,
      pile: opt.pile ?? null,
      resourceGameYear: opt.resourceGameYear ?? null,
      statsArray: opt.statsArray ?? null,
      lifetimeStatsArray: opt.lifetimeStatsArray ?? null,
      rankId: opt.rankId ?? null,
      gradingScore: opt.gradingScore ?? null,
      isCollected: opt.isCollected ?? null,
      groups: opt.groups ?? null,
      hyperCosmetics: opt.hyperCosmetics ?? null,
    },
    unknownFields,
  };

  return {
    status: "imported",
    player,
    diagnostics,
    unknownFieldNames: Object.keys(unknownFields),
  };
}

function normalizeLoan(
  info: RawLoanInfo | undefined,
  loansField: number | undefined,
  loanKeysPresent: boolean,
  report: (
    severity: DiagnosticSeverity,
    code: DiagnosticCode,
    message: string,
    path?: readonly (string | number)[],
  ) => void,
): LoanInfo | null {
  // A card with loan keys that failed validation is still a loan; don't let a
  // malformed payload silently turn a loan into an owned card.
  if (!loanKeysPresent) return null;

  const type = info?.loanType ?? null;
  const value = info?.loanValue ?? null;
  let matchesRemaining: number | null = null;
  let expiresAtEpochSeconds: number | null = null;

  if (type === MATCH_LOAN) {
    if (value !== null && Number.isInteger(value) && value >= 0) {
      matchesRemaining = value;
    } else {
      report("warning", "LOAN_INCONSISTENT", `MATCH_LOAN has invalid loanValue ${value}.`, [
        "loansInfo",
        "loanValue",
      ]);
    }
    if (loansField !== undefined && loansField !== value) {
      report(
        "warning",
        "LOAN_INCONSISTENT",
        `loans (${loansField}) disagrees with loansInfo.loanValue (${value}).`,
        ["loans"],
      );
    }
  } else if (type === USER_TIME_LIMIT_LOAN) {
    if (value !== null && Number.isInteger(value) && value > 0) {
      expiresAtEpochSeconds = value;
    } else {
      report(
        "warning",
        "LOAN_INCONSISTENT",
        `USER_TIME_LIMIT_LOAN has invalid loanValue ${value}.`,
        ["loansInfo", "loanValue"],
      );
    }
  } else if (type !== null) {
    report(
      "info",
      "UNKNOWN_LOAN_TYPE",
      `Unrecognised loan type "${type}"; value kept uninterpreted.`,
      ["loansInfo", "loanType"],
    );
  } else {
    report(
      "warning",
      "LOAN_INCONSISTENT",
      "Loan fields present but loansInfo is missing or invalid; loan type unknown.",
      ["loansInfo"],
    );
  }

  return {
    type,
    value,
    matchesRemaining,
    expiresAtEpochSeconds,
    loansField: loansField ?? null,
  };
}
