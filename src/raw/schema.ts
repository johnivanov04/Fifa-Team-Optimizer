/**
 * Zod schemas for the raw EA FC Ultimate Team club payload.
 *
 * These describe the wire format exactly as EA returns it (field names and
 * numeric codes untouched). Interpretation happens in `src/parser/normalize.ts`.
 *
 * Fields are split into three groups so the parser can degrade gracefully:
 *
 *  - REQUIRED: without these a record cannot be used for anything downstream
 *    (identity, rating, positions, face attributes). A record failing any of
 *    them is rejected with an error diagnostic.
 *  - OPTIONAL: validated individually. A missing or malformed optional field
 *    produces a warning and is treated as absent; the record is still imported.
 *  - Anything else is an unknown field, preserved verbatim on the normalized
 *    record and reported as an info diagnostic.
 */
import { z } from "zod";

const positiveId = z.number().int().positive();
const code = z.number().int();
const nonNegativeInt = z.number().int().nonnegative();
const idList = z.array(code);

export const RawLoanInfoSchema = z.looseObject({
  loanType: z.string().min(1),
  loanValue: z.number(),
});
export type RawLoanInfo = z.infer<typeof RawLoanInfoSchema>;

/** Fields a record must have (and have valid) to be imported. */
export const REQUIRED_ITEM_SHAPE = {
  id: positiveId,
  itemType: z.string().min(1),
  assetId: positiveId,
  resourceId: positiveId,
  rating: z.number().int().min(1).max(99),
  preferredPosition: z.string().min(1),
  possiblePositions: z.array(z.string().min(1)).min(1),
  /** Six face stats. Outfield: PAC SHO PAS DRI DEF PHY. GK: DIV HAN KIC REF SPD POS. */
  attributeArray: z.array(nonNegativeInt).length(6),
};

/** Fields that are validated individually and may be absent. */
export const OPTIONAL_ITEM_SHAPE = {
  guidAssetId: z.string().min(1),
  timestamp: nonNegativeInt,
  formation: z.string(),
  untradeable: z.boolean(),
  owners: nonNegativeInt,
  discardValue: nonNegativeInt,
  untradableDiscardValue: nonNegativeInt,
  itemState: z.string(),
  cardsubtypeid: code,
  lastSalePrice: nonNegativeInt,
  injuryType: z.string(),
  injuryGames: nonNegativeInt,
  contract: nonNegativeInt,
  teamid: code,
  rareflag: code,
  /** Despite the name, this is the equipped chemistry style ID (not PlayStyles). */
  playStyle: code,
  leagueId: code,
  assists: nonNegativeInt,
  lifetimeAssists: nonNegativeInt,
  loyaltyBonus: code,
  pile: code,
  nation: code,
  marketDataMinPrice: nonNegativeInt,
  marketDataMaxPrice: nonNegativeInt,
  marketAverage: nonNegativeInt,
  resourceGameYear: code,
  statsArray: z.array(z.number()),
  lifetimeStatsArray: z.array(z.number()),
  skillmoves: code,
  weakfootabilitytypecode: code,
  preferredfoot: code,
  rankId: code,
  gender: code,
  /** PlayStyle IDs. EA omits the key when the list is empty. */
  baseTraits: idList,
  /** PlayStyle+ IDs. EA omits the key when the list is empty. */
  iconTraits: idList,
  /** Role+ IDs. EA omits the key when the list is empty. */
  plusRoles: idList,
  /** Role++ IDs. EA omits the key when the list is empty. */
  plusPlusRoles: idList,
  gradingScore: z.number(),
  isCollected: z.boolean(),
  groups: idList,
  /** Present on match-limited loans only; mirrors loansInfo.loanValue in observed data. */
  loans: nonNegativeInt,
  loansInfo: RawLoanInfoSchema,
  hyperCosmetics: z.record(z.string(), z.unknown()),
};

export type OptionalItemField = keyof typeof OPTIONAL_ITEM_SHAPE;
export type RequiredItemField = keyof typeof REQUIRED_ITEM_SHAPE;

/**
 * Optional fields observed on every card in real data. Their absence is
 * reported as a warning because it likely signals an API change or a
 * truncated record, even though the record can still be imported.
 */
export const EXPECTED_OPTIONAL_FIELDS: ReadonlySet<OptionalItemField> = new Set([
  "guidAssetId",
  "untradeable",
  "cardsubtypeid",
  "teamid",
  "rareflag",
  "playStyle",
  "leagueId",
  "nation",
  "skillmoves",
  "weakfootabilitytypecode",
  "preferredfoot",
  "gender",
]);

export const RequiredItemSchema = z.looseObject(REQUIRED_ITEM_SHAPE);

/** Full schema of one raw club item, for typing and documentation. */
export const RawClubItemSchema = z.looseObject({
  ...REQUIRED_ITEM_SHAPE,
  ...z.object(OPTIONAL_ITEM_SHAPE).partial().shape,
});
export type RawClubItem = z.infer<typeof RawClubItemSchema>;

export const KNOWN_ITEM_FIELDS: ReadonlySet<string> = new Set([
  ...Object.keys(REQUIRED_ITEM_SHAPE),
  ...Object.keys(OPTIONAL_ITEM_SHAPE),
]);

/**
 * Top-level club response. Only the envelope is validated here; items are
 * validated one by one so a single bad record cannot sink the whole import.
 */
export const RawClubDocumentSchema = z.looseObject({
  itemData: z.array(z.unknown()),
});
export type RawClubDocument = z.infer<typeof RawClubDocumentSchema>;
