/**
 * Normalized owned-player record.
 *
 * Conventions:
 *  - `null` means "EA did not provide this value (or provided an invalid one)".
 *    It never means zero, false, or "none".
 *  - Numeric codes whose meaning is not confirmed are kept as raw numbers in
 *    fields suffixed `Code`/`Id`. Interpretation (names, star ratings, etc.)
 *    belongs to the metadata-enrichment phase, not the parser.
 *  - Arrays EA omits when empty (traits, roles) normalize to `[]`.
 */

/** Positions observed in EA data. Unknown codes are preserved as plain strings. */
export const KNOWN_POSITIONS = [
  "GK",
  "RB",
  "RWB",
  "CB",
  "LB",
  "LWB",
  "CDM",
  "CM",
  "CAM",
  "RM",
  "LM",
  "RW",
  "LW",
  "CF",
  "ST",
] as const;
export type KnownPosition = (typeof KNOWN_POSITIONS)[number];

const KNOWN_POSITION_SET: ReadonlySet<string> = new Set(KNOWN_POSITIONS);
export function isKnownPosition(value: string): value is KnownPosition {
  return KNOWN_POSITION_SET.has(value);
}

export interface OutfieldFaceAttributes {
  readonly kind: "outfield";
  readonly pace: number;
  readonly shooting: number;
  readonly passing: number;
  readonly dribbling: number;
  readonly defending: number;
  readonly physical: number;
}

export interface GoalkeeperFaceAttributes {
  readonly kind: "goalkeeper";
  readonly diving: number;
  readonly handling: number;
  readonly kicking: number;
  readonly reflexes: number;
  readonly speed: number;
  readonly positioning: number;
}

export type FaceAttributes = OutfieldFaceAttributes | GoalkeeperFaceAttributes;

/** Loan types seen in real data. Others are preserved verbatim. */
export const MATCH_LOAN = "MATCH_LOAN";
export const USER_TIME_LIMIT_LOAN = "USER_TIME_LIMIT_LOAN";

export interface LoanInfo {
  /** Raw `loansInfo.loanType`, or null if only the legacy `loans` counter was present. */
  readonly type: string | null;
  /** Raw `loansInfo.loanValue`; meaning depends on `type`. */
  readonly value: number | null;
  /** Matches left, for MATCH_LOAN only. */
  readonly matchesRemaining: number | null;
  /** Expiry as Unix epoch seconds, for USER_TIME_LIMIT_LOAN only. */
  readonly expiresAtEpochSeconds: number | null;
  /** Raw top-level `loans` field, when present. */
  readonly loansField: number | null;
}

export interface MarketInfo {
  readonly averagePrice: number | null;
  readonly minPrice: number | null;
  readonly maxPrice: number | null;
  readonly lastSalePrice: number | null;
  readonly discardValue: number | null;
  readonly untradeableDiscardValue: number | null;
}

/** "base" when resourceId === assetId; "alternate" for any other card version (specials). */
export type VersionKind = "base" | "alternate";

export type Tradeability = "tradeable" | "untradeable" | "unknown";

/**
 * EA fields that are preserved but whose meaning is not established well
 * enough to promote into the typed model. Keys keep EA's original names.
 */
export interface UndocumentedFields {
  readonly timestamp: number | null;
  readonly formation: string | null;
  readonly owners: number | null;
  readonly itemState: string | null;
  readonly injuryType: string | null;
  readonly injuryGames: number | null;
  readonly contract: number | null;
  readonly assists: number | null;
  readonly lifetimeAssists: number | null;
  readonly loyaltyBonus: number | null;
  readonly pile: number | null;
  readonly resourceGameYear: number | null;
  readonly statsArray: readonly number[] | null;
  readonly lifetimeStatsArray: readonly number[] | null;
  readonly rankId: number | null;
  readonly gradingScore: number | null;
  readonly isCollected: boolean | null;
  readonly groups: readonly number[] | null;
  readonly hyperCosmetics: Readonly<Record<string, unknown>> | null;
}

export interface OwnedPlayer {
  /** Unique owned-item ID (EA `id`). Unique within a club. */
  readonly itemId: number;
  /** Player identity shared by every version of the same player. */
  readonly assetId: number;
  /** Identifies a specific card version. */
  readonly resourceId: number;
  readonly guidAssetId: string | null;
  readonly versionKind: VersionKind;

  readonly rating: number;
  readonly isGoalkeeper: boolean;
  readonly positions: {
    readonly preferred: string;
    /** Eligible positions other than the preferred one, in EA order. */
    readonly alternates: readonly string[];
    /** All eligible positions in EA order (de-duplicated). */
    readonly eligible: readonly string[];
  };

  readonly attributes: {
    /** The original six values in EA order. */
    readonly raw: readonly [number, number, number, number, number, number];
    readonly face: FaceAttributes;
  };

  readonly affiliation: {
    readonly clubId: number | null;
    readonly leagueId: number | null;
    readonly nationId: number | null;
  };

  /** PlayStyle IDs from `baseTraits` / `iconTraits` (undecoded). */
  readonly playStyles: {
    readonly base: readonly number[];
    readonly plus: readonly number[];
  };

  /** Role IDs from `plusRoles` / `plusPlusRoles` (undecoded). */
  readonly roles: {
    readonly plus: readonly number[];
    readonly plusPlus: readonly number[];
  };

  /** EA `playStyle`: the equipped chemistry style ID. */
  readonly chemistryStyleId: number | null;
  /** EA `skillmoves` (raw code, not stars). */
  readonly skillMovesCode: number | null;
  /** EA `weakfootabilitytypecode` (raw code). */
  readonly weakFootCode: number | null;
  /** EA `preferredfoot` (raw code). */
  readonly preferredFootCode: number | null;
  /** EA `gender` (raw code). */
  readonly genderCode: number | null;

  readonly rarity: {
    /** EA `rareflag`. */
    readonly rareFlag: number | null;
    /** EA `cardsubtypeid`. */
    readonly cardSubtypeId: number | null;
  };

  readonly tradeability: Tradeability;
  /** Null when the card is not a loan. */
  readonly loan: LoanInfo | null;
  readonly market: MarketInfo;

  readonly undocumented: UndocumentedFields;
  /** Fields not recognised by this parser version, copied verbatim. */
  readonly unknownFields: Readonly<Record<string, unknown>>;
}
