/**
 * Positional scoring model (Phase 4).
 *
 * Scores are HEURISTIC suitability estimates built from configurable,
 * subjective weights. They are not measured gameplay performance and not
 * any partner site's rating formula. See docs/meta-scoring.md.
 *
 * The engine depends only on the card view below: no player names, no
 * providers, no chemistry or optimizer code.
 */
import type { FaceAttributes } from "../domain/player.js";
import type { DetailedAttribute, DetailedAttributes } from "../metadata/model.js";
import type { AttributeBoost, ChemistryLevel, ChemistryStyle } from "./chemistryStyles.js";

export const SCORING_POSITIONS = [
  "GK",
  "CB",
  "LB",
  "RB",
  "LWB",
  "RWB",
  "CDM",
  "CM",
  "CAM",
  "LM",
  "RM",
  "LW",
  "RW",
  "CF",
  "ST",
] as const;
export type ScoringPosition = (typeof SCORING_POSITIONS)[number];

export const OUTFIELD_FACE = [
  "pace",
  "shooting",
  "passing",
  "dribbling",
  "defending",
  "physical",
] as const;
export const GOALKEEPER_FACE = [
  "diving",
  "handling",
  "kicking",
  "reflexes",
  "speed",
  "positioning",
] as const;
export type OutfieldFace = (typeof OUTFIELD_FACE)[number];
export type GoalkeeperFace = (typeof GOALKEEPER_FACE)[number];
export type FaceAttribute = OutfieldFace | GoalkeeperFace;

export type FaceWeights = Readonly<Partial<Record<FaceAttribute, number>>>;
export type DetailedWeights = Readonly<Partial<Record<DetailedAttribute, number>>>;

/** How a statement in a profile is supported. */
export type AssumptionKind = "official" | "community" | "subjective" | "engineering";

export interface ScoringAssumption {
  readonly id: string;
  readonly kind: AssumptionKind;
  readonly statement: string;
  readonly source?: string;
}

/** A tactical role variant of a position (e.g. ST "Target Forward"). */
export interface TacticalRoleProfile {
  readonly id: string;
  /** Role name as it would appear in a verified role-code mapping label. */
  readonly name: string;
  /** Multipliers applied to the position's face weights, then renormalized. */
  readonly faceMultipliers: FaceWeights;
}

export interface PositionScoringProfile {
  readonly position: ScoringPosition;
  /** Non-negative, summing to 1. GK uses goalkeeper keys; others outfield keys. */
  readonly faceWeights: FaceWeights;
  /** Non-negative, summing to 1. Used only when verified detailed attributes exist. */
  readonly detailedWeights: DetailedWeights;
  /** PlayStyle label → points (PlayStyle+ earns `playStylePlusMultiplier` ×). */
  readonly playStyleBonuses: Readonly<Record<string, number>>;
  /** First role is the default (no multipliers). */
  readonly roles: readonly TacticalRoleProfile[];
  /** Whether skill moves / weak foot / height are considered at this position. */
  readonly considers: {
    readonly skillMoves: boolean;
    readonly weakFoot: boolean;
    readonly height: boolean;
  };
}

export interface ScoringProfile {
  readonly id: string;
  readonly version: string;
  readonly name: string;
  readonly description: string;
  readonly positions: Readonly<Record<ScoringPosition, PositionScoringProfile>>;
  /**
   * Frozen centring reference for the enhanced detailed adjustment (see
   * faceModel.ts). Absent: no centring (raw adjustment).
   */
  readonly detailedReference?: DetailedReference;
  readonly bonuses: {
    /** Cap on total PlayStyle points. */
    readonly playStyleCap: number;
    readonly playStylePlusMultiplier: number;
    readonly rolePlus: number;
    readonly rolePlusPlus: number;
    /** Points per star above (or below) 3, for skill moves and weak foot. */
    readonly perStarAboveThree: number;
    /** Points per 10 cm above (or below) the reference height, capped. */
    readonly heightPer10cm: number;
    readonly heightReferenceCm: number;
    readonly heightCap: number;
    /**
     * Blend α (0-1) of the position-specific sub-attribute mix into each face
     * category in enhanced scoring (0 = EA's own mix, i.e. the baseline).
     */
    readonly detailedBlend: number;
  };
  readonly assumptions: readonly ScoringAssumption[];
}

// --- input ---------------------------------------------------------------------

/**
 * Mean within-category mix gap per position and face category over a frozen
 * reference population: gap_c = mean over cards of Σ_k (t_ck − a_ck) · d_k.
 * The centring offset for any face weights w, role and blend α is then
 * Σ_c w_c · α · gap_c, so one table serves every profile, role and blend.
 */
export interface DetailedReference {
  /** Identifies the reference (recorded with every enhanced result). */
  readonly id: string;
  readonly gaps: Readonly<
    Partial<Record<ScoringPosition, Readonly<Partial<Record<OutfieldFace, number>>>>>
  >;
}

/** A numeric code with its label, or null when unresolved. */
export interface CodeRef {
  readonly code: number;
  readonly label: string | null;
  /**
   * How the label is known: a verified code mapping (the default), or an
   * inferred one admitted only by the enhanced-experimental mode.
   */
  readonly evidence?: "verified" | "inferred";
}

/**
 * Scoring modes. "baseline" ranks by face attributes only (the default);
 * the enhanced modes rank by the enriched score of a card built with
 * `toScoringCard(owned, enriched, { mode })`.
 */
export const SCORING_MODES = [
  "baseline",
  "enhanced-conservative",
  "enhanced-experimental",
] as const;
export type ScoringMode = (typeof SCORING_MODES)[number];

/** The card view the scoring engine needs. */
export interface ScoringCard {
  readonly itemId: number | null;
  readonly rating: number;
  readonly eligiblePositions: readonly string[];
  readonly face: FaceAttributes;
  /** Only verified detailed attributes (exact card version, unmodified); else null. */
  readonly detailed: DetailedAttributes | null;
  readonly playStyles: { readonly base: readonly CodeRef[]; readonly plus: readonly CodeRef[] };
  readonly roles: { readonly plus: readonly CodeRef[]; readonly plusPlus: readonly CodeRef[] };
  /** Verified star values only; null when unknown. */
  readonly skillMoves: number | null;
  readonly weakFoot: number | null;
  readonly heightCm: number | null;
  /** Why a component's input was withheld by the scoring mode (shown instead of "no data"). */
  readonly exclusions?: Readonly<Partial<Record<ComponentId, string>>>;
  /**
   * The equipped chemistry style and what its boosts may be applied to. Used
   * only when a chemistry level is requested (chemistry-adjusted objective).
   */
  readonly chemistryStyle?: ChemistryStyleView;
}

/** A card's equipped chemistry style, resolved against one style table. */
export interface ChemistryStyleView {
  readonly tableId: string;
  readonly maxAttribute: number;
  /** The owned card's equipped style id (EA `playStyle`), or null when none is recorded. */
  readonly styleId: number | null;
  /** Null when the id is not in the table. */
  readonly style: ChemistryStyle | null;
  /**
   * Unboosted detailed attributes the boosts apply to (the engine uses them
   * only if they reproduce the card's face attributes), or null.
   */
  readonly detailed: DetailedAttributes | null;
  /** Why `detailed` is null. */
  readonly withheld?: string;
}

/** A boosted attribute with what one point of it is worth at the scored position. */
export interface WeightedBoost extends AttributeBoost {
  /** Points per attribute point in the face-attribute (baseline) score. */
  readonly baselineWeight: number;
  /** Points per attribute point in the enriched score (includes the sub-attribute mix). */
  readonly enrichedWeight: number;
}

/**
 * Positional score at one individual chemistry level, with the equipped
 * style's boosts. Provider-sourced boosts: not verified in-game.
 */
export interface ChemistryAdjustment {
  readonly level: ChemistryLevel;
  readonly tableId: string | null;
  readonly styleId: number | null;
  readonly styleName: string | null;
  /**
   * True when `styleId` is not the card's equipped style: a recommendation
   * scored as if applied (the card itself is never changed).
   */
  readonly hypothetical: boolean;
  /** Whether the boosts could be evaluated (false: no boost, see `reason`). */
  readonly applied: boolean;
  readonly reason: string;
  readonly boosts: readonly WeightedBoost[];
  /** Boosted attributes the card has no base value for (not scored, never estimated). */
  readonly unscored: readonly DetailedAttribute[];
  readonly baselineDelta: number;
  readonly enrichedDelta: number;
  /** Adjusted scores: the unadjusted score plus the delta, clamped to 0-100. */
  readonly baselineScore: number | null;
  readonly enrichedScore: number | null;
}

// --- output --------------------------------------------------------------------

export type ComponentId =
  | "eligibility"
  | "attributes"
  | "detailed-attributes"
  | "playstyles"
  | "roles"
  | "skill-moves"
  | "weak-foot"
  | "physical"
  | "chemistry-style";

export type ComponentStatus = "evaluated" | "partial" | "unavailable" | "not-applicable";

export interface ScoreTerm {
  readonly key: string;
  readonly weight: number;
  readonly value: number;
  /** weight × value (or the bonus points for non-attribute terms). */
  readonly contribution: number;
  /** For mapped-code terms (PlayStyles): the evidence behind the label. */
  readonly evidence?: "verified" | "inferred";
  /** For PlayStyle terms: whether the code is a PlayStyle+. */
  readonly plus?: boolean;
}

export interface ScoreComponent {
  readonly id: ComponentId;
  readonly status: ComponentStatus;
  /** Points this component adds to the enriched score (0 when not evaluated). */
  readonly points: number;
  /**
   * Which evidence the points rest on: verified data; provider values that pass
   * a consistency check against the owned card (not individually verified);
   * inferred mappings; a provider table with no check (chemistry styles); or
   * nothing.
   */
  readonly basis: "verified" | "consistency-checked" | "inferred" | "provider" | "none";
  readonly detail: string;
  readonly terms: readonly ScoreTerm[];
  /** Upper bound on extra points if unresolved data turned out favourable. */
  readonly potentialPoints: number;
}

export interface ScoreCoverage {
  readonly evaluated: readonly ComponentId[];
  readonly partial: readonly ComponentId[];
  readonly unavailable: readonly { readonly component: ComponentId; readonly reason: string }[];
  /** (evaluated + 0.5 × partial) / applicable components. */
  readonly ratio: number;
  /** A signature of which components were evaluated; equal signatures are comparable. */
  readonly signature: string;
}

export interface ScoreExplanation {
  readonly summary: string;
  /** Terms summing exactly to baselineScore. */
  readonly baselineTerms: readonly ScoreTerm[];
  /** Terms summing exactly to enrichedScore (before clamping, see `clampAdjustment`). */
  readonly enrichedTerms: readonly ScoreTerm[];
  readonly clampAdjustment: number;
  readonly limitations: readonly string[];
}

export interface PlayerScore {
  readonly kind: "heuristic";
  readonly itemId: number | null;
  readonly position: ScoringPosition;
  readonly profileId: string;
  readonly profileVersion: string;
  readonly roleId: string;
  readonly eligible: boolean;
  /**
   * Face-attribute score, 0-100. Comparable across every card regardless of
   * metadata. Null when the card's attribute kind does not fit the position
   * (an outfield card in goal or vice versa).
   */
  readonly baselineScore: number | null;
  /** Attributes (detailed if verified, else face) plus verified bonuses, 0-100. */
  readonly enrichedScore: number | null;
  /** Overall rating, for comparison only. */
  readonly ratingBaseline: number;
  readonly components: readonly ScoreComponent[];
  readonly coverage: ScoreCoverage;
  readonly explanation: ScoreExplanation;
  /** Present when a chemistry level was requested (chemistry-adjusted objective only). */
  readonly chemistryAdjustment?: ChemistryAdjustment;
  /** `styleCandidates` scored at the same level, in the requested order. */
  readonly styleAlternatives?: readonly ChemistryAdjustment[];
}
