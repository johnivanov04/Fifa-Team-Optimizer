/**
 * Lineup optimization (Phase 5): request and result types.
 * See docs/lineup-optimization.md for the formulation.
 */
import type {
  ChemistryCard,
  ChemistryClassification,
  ChemistryRuleset,
  ClubAffiliations,
  Formation,
  FormationVerification,
  Manager,
} from "../chemistry/types.js";
import type { LineupValidation } from "../chemistry/validate.js";
import type { ScoringCard, ScoringProfile } from "../scoring/types.js";
import type { HighsInstance } from "./highs.js";

export type SolverChoice = "branch-and-bound" | "highs" | "auto";
export type SolverUsed = "branch-and-bound" | "highs";

/** A card the optimizer may select. */
export interface OptimizerCard {
  readonly itemId: number;
  readonly assetId: number;
  readonly rating: number;
  readonly chemistry: ChemistryCard;
  readonly scoring: ScoringCard;
  readonly loan: {
    readonly matchesRemaining: number | null;
    readonly expiresAtEpochSeconds: number | null;
  } | null;
}

export type ObjectiveMode =
  /** mean positional score + w × chemistry / 33 (w default 5). */
  | "balanced"
  /** Positional quality only (w = 0). */
  | "quality"
  /** Maximize chemistry first, then positional quality (lexicographic). */
  | "chemistry-first"
  /**
   * EXPERIMENTAL. Mean chemistry-adjusted positional score: each starter is
   * scored with its equipped chemistry style's boosts at its own chemistry
   * (provider table, not verified in-game). No separate chemistry term
   * (weight 0); a minimum chemistry remains a hard constraint.
   */
  | "chemistry-adjusted";

/** "exclude": no loan cards (default). "active": loans with matches or time left. */
export type OptimizerLoanPolicy = "exclude" | "active";

/**
 * Positional score source: the Phase 4 face-attribute baseline (default), overall
 * rating, or the enriched score of cards built for an enhanced scoring mode
 * (the cards' `scoring` view decides which evidence it uses).
 */
export type ScoreSource = "baseline" | "rating" | "enhanced-conservative" | "enhanced-experimental";

export interface OptimizeRequest {
  readonly cards: readonly OptimizerCard[];
  readonly formations: readonly Formation[];
  readonly scoringProfile: ScoringProfile;
  readonly scoreSource?: ScoreSource;
  readonly objective: { readonly mode: ObjectiveMode; readonly chemistryWeight?: number };
  /** 0-33. */
  readonly minChemistry?: number;
  readonly lockedItems?: readonly number[];
  readonly excludedItems?: readonly number[];
  readonly positionLocks?: readonly { readonly itemId: number; readonly slotId: string }[];
  readonly loanPolicy?: OptimizerLoanPolicy;
  readonly nowEpochSeconds: number;
  /** Candidate managers; null = no manager. Default [null]. */
  readonly managers?: readonly (Manager | null)[];
  /** Exclude cards with undeclared chemistry classification. */
  readonly strictChemistry?: boolean;
  readonly ruleset: ChemistryRuleset;
  readonly affiliations?: ClubAffiliations;
  /** Number of lineups to return (default 5). */
  readonly count?: number;
  /** Each alternative must differ from every earlier one by at least this many starters (default 1). */
  readonly minDifferentPlayers?: number;
  readonly limits?: { readonly timeMs?: number; readonly maxNodes?: number };
  /** Club completeness, reported with results. */
  readonly club?: { readonly observed: number; readonly expectedTotal: number | null };
  /** Called periodically during long searches. */
  readonly onProgress?: (p: SearchProgress) => void;
  /**
   * "auto" (default: HiGHS when an instance is supplied and chemistry matters,
   * otherwise branch-and-bound), "highs" (MIP; requires `highs`), or
   * "branch-and-bound".
   */
  readonly solver?: SolverChoice;
  /** A loaded HiGHS runtime (see loadHighs()); required for "highs". */
  readonly highs?: HighsInstance;
  /** Cancels the search; the best lineup found so far is returned. */
  readonly signal?: AbortSignal;
  /**
   * Polled during the (synchronous) search; return true to stop. Lets a worker
   * thread cancel via a SharedArrayBuffer flag, which AbortSignal cannot do
   * while the thread is blocked in the solver.
   */
  readonly shouldStop?: () => boolean;
}

export interface SearchProgress {
  readonly formationId: string;
  readonly nodes: number;
  readonly elapsedMs: number;
  readonly incumbent: number | null;
}

export type OptimalityStatus =
  /** Search completed: no better lineup exists under the stated model and constraints. */
  | "optimal"
  /** A lineup was found but the search stopped at a limit before proving optimality. */
  | "feasible"
  /** Search completed and no lineup satisfies the constraints. */
  | "infeasible"
  /** The search stopped at a limit without finding any lineup (feasibility unknown). */
  | "no-solution-before-limit"
  | "invalid-request";

export type TerminationReason =
  "completed" | "time-limit" | "node-limit" | "precheck" | "cancelled";

export interface SearchStats {
  readonly formationId: string;
  readonly solver: SolverUsed;
  /** Model construction time (HiGHS) in ms; 0 for branch-and-bound. */
  readonly buildMs: number;
  /** Time to the first feasible lineup (incumbent), in ms from the start of this search. */
  readonly firstFeasibleMs: number | null;
  /** Set when HiGHS failed and branch-and-bound was used instead. */
  readonly fallbackReason: string | null;
  readonly manager: Manager | null;
  readonly candidates: number;
  readonly nodes: number;
  readonly runtimeMs: number;
  readonly termination: TerminationReason;
  readonly status: OptimalityStatus;
  /** Best objective found, if any. */
  readonly bestObjective: number | null;
  /** Valid upper bound on the objective of any lineup not yet returned (null if unknown). */
  readonly upperBound: number | null;
}

export interface AlternativeComparison {
  readonly itemId: number;
  readonly positionalScore: number;
  /** Effects of swapping it in, recalculated for the whole squad. */
  readonly deltaMeanScore: number;
  readonly deltaChemistry: number;
  readonly deltaObjective: number;
  readonly violates: readonly string[];
  readonly summary: string;
}

export interface SlotResult {
  readonly slotId: string;
  readonly position: string;
  readonly itemId: number;
  readonly rating: number;
  readonly positionalScore: number;
  /** Rank of this card's positional score among all eligible candidates for the position. */
  readonly positionalRank: number;
  readonly chemistry: number;
  readonly classification: ChemistryClassification;
  readonly loan: boolean;
  readonly coverageRatio: number;
  readonly why: string;
  readonly alternative: AlternativeComparison | null;
  /** Chemistry-adjusted objective only: how `positionalScore` was reached. */
  readonly chemistryAdjustment: SlotChemistryAdjustment | null;
}

export interface SlotChemistryAdjustment {
  /** The positional score without chemistry-style boosts. */
  readonly unadjusted: number;
  /** positionalScore − unadjusted. */
  readonly delta: number;
  readonly styleId: number | null;
  readonly styleName: string | null;
  /** Whether the boosts could be evaluated for this card (false: no boost, see reason). */
  readonly applied: boolean;
  readonly reason: string;
}

export interface RecommendedLineup {
  readonly rank: number;
  readonly formation: {
    readonly id: string;
    readonly verification: FormationVerification;
    readonly notes: string | null;
  };
  readonly manager: Manager | null;
  readonly slots: readonly SlotResult[];
  readonly meanPositionalScore: number;
  /** Recalculated with the Phase 3 chemistry engine. */
  readonly chemistry: number;
  readonly objective: number;
  readonly objectiveDescription: string;
  readonly profileId: string;
  readonly profileVersion: string;
  readonly scoreSource: ScoreSource;
  /** The chemistry-style table behind a chemistry-adjusted lineup (null otherwise). */
  readonly chemistryStyleTableId: string | null;
  /** "optimal": best under the model given the constraints and earlier alternatives. */
  readonly optimality: "optimal" | "feasible";
  readonly chemistryProvisional: boolean;
  readonly chemistryAssumptions: readonly string[];
  readonly validation: LineupValidation;
  readonly differentPlayersFromBest: number;
  readonly notes: readonly string[];
}

export interface OptimizationResult {
  readonly status: OptimalityStatus;
  readonly solver: SolverUsed | "mixed" | null;
  readonly cancelled: boolean;
  /** Best upper bound over all searches and absolute gap to the best lineup, when known. */
  readonly upperBound: number | null;
  readonly gap: number | null;
  readonly lineups: readonly RecommendedLineup[];
  readonly searches: readonly SearchStats[];
  readonly runtimeMs: number;
  readonly problems: readonly string[];
  readonly warnings: readonly string[];
  readonly pool: {
    readonly total: number;
    readonly usable: number;
    readonly excludedLoans: number;
    readonly excludedUser: number;
    readonly excludedStrict: number;
  };
  readonly club: {
    readonly observed: number;
    readonly expectedTotal: number | null;
    readonly complete: boolean;
  };
}
