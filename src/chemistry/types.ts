/**
 * Chemistry domain model (Phase 3).
 *
 * The engine works on raw club / league / nation IDs and declared chemistry
 * profiles. It never sees player names, providers or reference metadata, and
 * it never infers Icon / Hero / campaign status from rarity codes.
 */

// --- formations ------------------------------------------------------------------

export interface FormationSlot {
  /** Stable, unique within the formation (e.g. "LCB", "RCDM"). */
  readonly id: string;
  /** Position code a player must be eligible for, e.g. "CB". */
  readonly position: string;
}

export type FormationVerification =
  /** Slot layout confirmed in-game or by EA for FC 27. */
  | "verified"
  /** Listed for FC 27 by community sources; layout consistent but not confirmed. */
  | "community"
  /** Sources disagree about the slot layout; the layout used is one candidate. */
  | "disputed"
  /** Defined by the user (e.g. inline in a lineup file). */
  | "user-supplied";

export interface Formation {
  readonly id: string;
  readonly name: string;
  /** Exactly 11 slots, exactly one GK. */
  readonly slots: readonly FormationSlot[];
  readonly verification: FormationVerification;
  readonly notes?: string;
}

// --- chemistry profiles ----------------------------------------------------------

export type ChemistryClassification =
  | "standard"
  | "icon"
  | "hero"
  | "hall-of-fut"
  /** A card with explicitly declared boosted contributions (campaign items etc.). */
  | "custom-boost"
  /** Not declared. Calculated as standard, and the result is marked provisional. */
  | "unknown";

/** Who asserted the classification. Never derived from rarity IDs. */
export type ClassificationBasis = "declared" | "lineup-default";

export interface ContributionOverride {
  /** Increments added to the card's club count (standard card: 1). */
  readonly club: number;
  /** Increments added to the card's league count (standard card: 1). */
  readonly league: number;
  /** Increments added to the card's nation count (standard card: 1). */
  readonly nation: number;
  /** Receives maximum chemistry whenever it plays in position. */
  readonly fullChemistryInPosition: boolean;
}

export type ChemistryProfile =
  | {
      readonly classification: "standard" | "icon" | "hero" | "hall-of-fut";
      readonly basis: ClassificationBasis;
    }
  | {
      readonly classification: "custom-boost";
      readonly basis: ClassificationBasis;
      readonly contributions: ContributionOverride;
      /** Free-text reason, e.g. the promo whose rules were checked in-game. */
      readonly note: string;
    }
  | { readonly classification: "unknown" };

// --- lineup ----------------------------------------------------------------------

/**
 * "snapshot": an owned card from an imported club snapshot.
 * "observed": a card the user recorded by hand (e.g. from an in-game screen)
 * that is not in any snapshot. It has no item or asset ID.
 */
/** "market": a hypothetical transfer candidate (Phase 7A), never an owned card. */
export type CardOrigin = "snapshot" | "observed" | "market";

/** The minimal card view the engine needs. */
export interface ChemistryCard {
  readonly origin: CardOrigin;
  /** Owned item ID; null for observed records and market candidates. */
  readonly itemId: number | null;
  /** Underlying player identity (two versions of one player share it); null only for observed records. */
  readonly assetId: number | null;
  readonly clubId: number | null;
  readonly leagueId: number | null;
  readonly nationId: number | null;
  /** Raw EA gender code, used only to flag possible men's/women's club affiliation. */
  readonly genderCode: number | null;
  readonly eligiblePositions: readonly string[];
  readonly profile: ChemistryProfile;
  readonly loan: {
    readonly type: string | null;
    readonly matchesRemaining: number | null;
    readonly expiresAtEpochSeconds: number | null;
  } | null;
}

export interface AssignedPlayer {
  readonly slotId: string;
  readonly card: ChemistryCard;
}

export interface StartingLineup {
  readonly formation: Formation;
  readonly assignments: readonly AssignedPlayer[];
  /** Substitutes and reserves never affect chemistry; kept for validation. */
  readonly substitutes: readonly ChemistryCard[];
  readonly reserves: readonly ChemistryCard[];
}

export interface Manager {
  readonly nationId: number | null;
  /** Active league (after any Manager League consumable). */
  readonly leagueId: number | null;
}

// --- rulesets --------------------------------------------------------------------

/**
 * "observed": reproduced in an in-game validation (see docs/chemistry-rules.md).
 * Observation covers only the cases exercised; the statement says which.
 */
export type EvidenceLevel = "official" | "observed" | "community" | "assumption";

export interface RuleEvidence {
  readonly id: string;
  readonly statement: string;
  readonly level: EvidenceLevel;
  readonly source: string;
  /** True when sources disagree about this rule. */
  readonly disputed: boolean;
}

export interface ProfileRule {
  readonly fullChemistryInPosition: boolean;
  readonly club: number;
  readonly nation: number;
  /** "own": increments the card's own league; "every-league": +n to every league in the XI. */
  readonly league: { readonly mode: "own" | "every-league"; readonly amount: number };
}

/**
 * "threshold-count": the manager adds one increment to the nation and league
 * counts. "direct-point": a starter sharing the manager's nation or league
 * gets +1 chemistry (at most +1 per player).
 */
export type ManagerMode = "threshold-count" | "direct-point";

export interface ChemistryRuleset {
  readonly id: string;
  readonly version: string;
  readonly gameYear: number;
  /** Player counts needed for 1, 2 and 3 points, ascending. */
  readonly thresholds: {
    readonly club: readonly number[];
    readonly league: readonly number[];
    readonly nation: readonly number[];
  };
  readonly maxPlayerChemistry: number;
  readonly managerMode: ManagerMode;
  /** The other manager interpretation, evaluated for comparison while disputed. */
  readonly alternativeManagerMode: ManagerMode | null;
  readonly profiles: {
    readonly standard: ProfileRule;
    readonly icon: ProfileRule;
    readonly hero: ProfileRule;
    readonly "hall-of-fut": ProfileRule;
  };
  readonly evidence: readonly RuleEvidence[];
}

/** Verified groups of club IDs that link as one club (e.g. men's and women's teams). */
export type ClubAffiliations = readonly (readonly number[])[];

// --- results ---------------------------------------------------------------------

export interface LinkDetail {
  /** Raw ID (for clubs: the affiliation group's lowest ID). Null when the card has none. */
  readonly id: number | null;
  /** Total increments for this ID among in-position starters (and manager). */
  readonly count: number;
  /** Highest threshold reached, or null. */
  readonly thresholdReached: number | null;
  readonly points: number;
}

export interface PlayerChemistryResult {
  readonly slotId: string;
  readonly position: string;
  /** Null when the slot is empty or holds an observed record. */
  readonly itemId: number | null;
  /** Null when the slot is empty. */
  readonly origin: CardOrigin | null;
  readonly inPosition: boolean;
  readonly classification: ChemistryClassification;
  readonly club: LinkDetail;
  readonly league: LinkDetail;
  readonly nation: LinkDetail;
  /** Points from the manager ("direct-point" mode only; 0 otherwise). */
  readonly managerPoints: number;
  /** True when the manager raised this player's league or nation count. */
  readonly managerCounted: boolean;
  /** Description of any special-card effect applied. */
  readonly special: string | null;
  /** Club + league + nation (+ manager) before the cap. */
  readonly uncappedPoints: number;
  readonly points: number;
  readonly assumptions: readonly string[];
}

export interface GroupBreakdown {
  readonly id: number;
  readonly count: number;
  /** Slot IDs of the in-position starters contributing. */
  readonly contributors: readonly string[];
  readonly managerContributes: boolean;
  readonly points: number;
}

export interface SquadChemistryResult {
  readonly rulesetId: string;
  readonly rulesetVersion: string;
  readonly formationId: string;
  readonly total: number;
  readonly maxTotal: number;
  readonly players: readonly PlayerChemistryResult[];
  readonly breakdown: {
    readonly clubs: readonly GroupBreakdown[];
    readonly leagues: readonly GroupBreakdown[];
    readonly nations: readonly GroupBreakdown[];
  };
  readonly manager: Manager | null;
  readonly managerMode: ManagerMode;
  /** True when unresolved inputs or disputed rules could change the result. */
  readonly provisional: boolean;
  readonly assumptions: readonly string[];
  readonly warnings: readonly string[];
  /** Result under the alternative manager interpretation, when it differs. */
  readonly alternative: {
    readonly managerMode: ManagerMode;
    readonly total: number;
    readonly differingSlots: readonly string[];
  } | null;
}
