/**
 * Reference metadata model (Phase 2).
 *
 * Three levels of identity are kept apart:
 *  - PlayerMetadata: the real person (EA `assetId`), shared by every card version.
 *  - CardMetadata: one card version (EA `resourceId`) as published by a source.
 *  - OwnedPlayer (domain/player.ts): the user's individual item, which may have
 *    been modified (Evolutions, upgrades) and always takes precedence.
 *
 * Every value here comes from a dataset with declared provenance. This module
 * contains no player data and no numeric-code mappings of its own.
 */

/** Lookup domains for numeric codes found in EA club data. */
export const CODE_DOMAINS = [
  "nation",
  "league",
  "club",
  "playStyle",
  "playStylePlus",
  "role",
  "rolePlus",
  "rolePlusPlus",
  "chemistryStyle",
  "rarity",
  "preferredFoot",
  "skillMoves",
  "weakFoot",
] as const;
export type CodeDomain = (typeof CODE_DOMAINS)[number];

/**
 * Why a code mapping is believed. Required on every mapping: a mapping
 * without evidence is not accepted.
 */
export interface MappingEvidence {
  /** Where the mapping was confirmed (document, page title, in-game screen). */
  readonly source: string;
  /** How it was confirmed, e.g. "matched owned card X in-game against item ID". */
  readonly method: string;
  /** ISO date (YYYY-MM-DD) on which it was confirmed. */
  readonly verifiedAt: string;
  readonly note?: string;
}

export interface CodeMapping {
  readonly code: number;
  readonly label: string;
  /**
   * Optional numeric meaning, e.g. star count for skillMoves/weakFoot.
   * Never derived from the code by an assumed offset.
   */
  readonly value?: number;
  readonly evidence: MappingEvidence;
}

/** Names of the detailed in-game attributes (the game's public UI labels). */
export const DETAILED_ATTRIBUTES = [
  "acceleration",
  "sprintSpeed",
  "positioning",
  "finishing",
  "shotPower",
  "longShots",
  "volleys",
  "penalties",
  "vision",
  "crossing",
  "freeKickAccuracy",
  "shortPassing",
  "longPassing",
  "curve",
  "agility",
  "balance",
  "reactions",
  "ballControl",
  "dribbling",
  "composure",
  "interceptions",
  "headingAccuracy",
  "defensiveAwareness",
  "standingTackle",
  "slidingTackle",
  "jumping",
  "stamina",
  "strength",
  "aggression",
  "gkDiving",
  "gkHandling",
  "gkKicking",
  "gkPositioning",
  "gkReflexes",
] as const;
export type DetailedAttribute = (typeof DETAILED_ATTRIBUTES)[number];
export type DetailedAttributes = Readonly<Partial<Record<DetailedAttribute, number>>>;

export type PreferredFoot = "left" | "right";
/** Card classification relevant to chemistry rules. */
export type CardClassification = "standard" | "icon" | "hero";

/** Base player identity, keyed by EA assetId. */
export interface PlayerMetadata {
  readonly assetId: number;
  readonly name: {
    readonly display: string;
    readonly first?: string;
    readonly last?: string;
    readonly common?: string;
  };
  readonly heightCm?: number;
  readonly bodyType?: string;
  readonly nationId?: number;
  readonly preferredFoot?: PreferredFoot;
}

/** One card version, keyed by EA resourceId. */
export interface CardMetadata {
  readonly resourceId: number;
  /** Must match the owned card's assetId, or the record is treated as a wrong match. */
  readonly assetId: number;
  /** Source's name for the version, e.g. "Team of the Week". */
  readonly versionName?: string;
  readonly classification?: CardClassification;
  readonly rating?: number;
  readonly positions?: { readonly preferred: string; readonly alternates: readonly string[] };
  /** Six face attributes in EA order (PAC SHO PAS DRI DEF PHY, or GK equivalents). */
  readonly faceAttributes?: readonly [number, number, number, number, number, number];
  readonly detailedAttributes?: DetailedAttributes;
  readonly skillMoves?: number;
  readonly weakFoot?: number;
  /** EA PlayStyle codes (same numbering as the owned card's baseTraits/iconTraits). */
  readonly playStyles?: { readonly base: readonly number[]; readonly plus: readonly number[] };
  /**
   * PlayStyle names as published by the source, for sources that name
   * PlayStyles instead of using EA codes. Never compared with owned codes as
   * if they were the same thing: equal counts do not prove equal identities.
   */
  readonly playStyleNames?: { readonly base: readonly string[]; readonly plus: readonly string[] };
  readonly roles?: { readonly plus: readonly number[]; readonly plusPlus: readonly number[] };
  /** When this card's reference data was retrieved (ISO), if the source tracks it per card. */
  readonly retrievedAt?: string;
  /** AcceleRATE type as published by the source (e.g. "CONTROLLED"). */
  readonly accelerateType?: string;
  readonly affiliation?: {
    readonly clubId?: number;
    readonly leagueId?: number;
    readonly nationId?: number;
  };
}

export interface FormationDefinition {
  readonly id: string;
  readonly name: string;
  /** Exactly 11 position codes, goalkeeper first. */
  readonly positions: readonly string[];
}

/** Where a dataset came from and on what terms. Required for every dataset. */
export interface MetadataProvenance {
  /** Stable identifier of the source, e.g. "user-curated" or a licensor's name. */
  readonly sourceId: string;
  readonly sourceName: string;
  /** The terms under which this data may be used, as stated by the source. */
  readonly license: string;
  /** Dataset version as published by the source. */
  readonly datasetVersion: string;
  /** ISO timestamp when the data was obtained. */
  readonly retrievedAt: string;
  readonly gameYear?: number;
  readonly notes?: string;
}

export const METADATA_SCHEMA_VERSION = 1;

export interface MetadataDataset {
  readonly schemaVersion: typeof METADATA_SCHEMA_VERSION;
  readonly provenance: MetadataProvenance;
  readonly players: readonly PlayerMetadata[];
  readonly cards: readonly CardMetadata[];
  readonly codes: Readonly<Partial<Record<CodeDomain, readonly CodeMapping[]>>>;
  readonly formations: readonly FormationDefinition[];
}

/** Identifies a loaded dataset in enrichment results. */
export interface DatasetRef {
  readonly sourceId: string;
  readonly datasetVersion: string;
  /** File basename or provider page label; never a full path. */
  readonly sourceRef: string;
  readonly contentHash: string;
}
