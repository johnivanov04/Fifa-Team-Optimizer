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
import type { ChemistryStyleTable } from "../scoring/chemistryStyles.js";
import type { StylePolicy } from "../scoring/styleRecommendations.js";
import type { HighsInstance } from "./highs.js";

export type SolverChoice = "branch-and-bound" | "highs" | "auto";
export type SolverUsed = "branch-and-bound" | "highs";

/** A card the optimizer may select. */
export interface OptimizerCard {
  /**
   * Owned item ID. For a market candidate (`purchase` set) a negative solver
   * key instead, so it can never collide with or pass as an owned item.
   */
  readonly itemId: number;
  readonly assetId: number;
  readonly rating: number;
  readonly chemistry: ChemistryCard;
  readonly scoring: ScoringCard;
  readonly loan: {
    readonly matchesRemaining: number | null;
    readonly expiresAtEpochSeconds: number | null;
  } | null;
  /**
   * Transfers (Phase 7A): a hypothetical market candidate, not an owned card.
   * `price` is a quoted price in whole coins, charged only if the card starts.
   */
  readonly purchase?: {
    /** The price counted against the budget: the quote, or the quote plus a safety buffer (rounded up). */
    readonly price: number;
    /** The observed (quoted) price when a buffer was added; absent when `price` is the quote. */
    readonly quoted?: number;
  };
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
  /**
   * Chemistry-adjusted objective only. "equipped" (default): each card's own
   * style (Phase 4C). "optimize" (EXPERIMENTAL): each card at the best
   * compatible style for its slot and chemistry, assuming every compatible
   * consumable is available (no prices or inventory); needs `chemistryStyles`.
   */
  readonly stylePolicy?: StylePolicy;
  /** The style table the cards' style views use (recommendations; required for "optimize"). */
  readonly chemistryStyles?: ChemistryStyleTable;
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
  /**
   * Transfers (Phase 7A): coins and number of purchases allowed for market
   * candidates (cards with `purchase`). Required when the pool has any.
   */
  readonly budget?: { readonly coins: number; readonly maxPurchases: number };
  /**
   * Transfers, second pass: return the cheapest lineup (coins, then purchases)
   * whose objective is at least this value. Requires `budget` and count 1.
   */
  readonly spendFloor?: number;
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
  /** Best lineup objective so far; null in a transfer cost stage (see `spend`). */
  readonly incumbent: number | null;
  /**
   * Transfer cost stage (`spendFloor` set): the spend of the cheapest lineup
   * found so far, in budgeted coins, instead of the solver's internal cost.
   */
  readonly spend?: { readonly coins: number; readonly purchases: number } | null;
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
  /** Problem compilation (scores, chemistry contributions) in ms; absent before Phase 7A-B. */
  readonly compileMs?: number;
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
  /**
   * Which style `positionalScore` uses: the equipped one, or a recommended
   * (hypothetical) one under the "optimize" policy. Absent before Phase 4D: equipped.
   */
  readonly styleSource?: "equipped" | "recommended";
  /** The equipped style's score at this slot and chemistry (Phase 4D). */
  readonly equipped?: {
    readonly styleId: number | null;
    readonly styleName: string | null;
    readonly score: number;
    readonly applied: boolean;
  };
  /**
   * The best compatible style here (Phase 4D; null without a style table).
   * A recommendation only: the owned card is never changed.
   */
  readonly recommended?: SlotStyleRecommendation | null;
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

export interface SlotStyleRecommendation {
  /** False: no compatible, consistency-checked detail (see reason); the equipped style is kept. */
  readonly available: boolean;
  readonly reason: string;
  readonly styleId: number | null;
  readonly styleName: string | null;
  readonly score: number;
  /** score − the equipped style's score (0 when no change). */
  readonly improvement: number;
  readonly change: boolean;
}

/** Squad-level style recommendations under one scoring model (chemistry-adjusted lineups). */
export interface StyleSummary {
  readonly policy: StylePolicy;
  /** Mean positional score with every equipped style, and with every recommended style. */
  readonly equippedMean: number;
  readonly recommendedMean: number;
  /** recommendedMean − equippedMean: the gain from changing styles alone (same XI, same chemistry). */
  readonly meanImprovement: number;
  readonly changes: readonly {
    readonly slotId: string;
    readonly itemId: number;
    readonly position: string;
    readonly chemistry: number;
    readonly from: { readonly styleId: number | null; readonly styleName: string | null };
    readonly to: { readonly styleId: number | null; readonly styleName: string | null };
    readonly equippedScore: number;
    readonly recommendedScore: number;
    readonly improvement: number;
  }[];
  /** Starters no recommendation could be made for, with the reason. */
  readonly unavailable: readonly {
    readonly slotId: string;
    readonly itemId: number;
    readonly reason: string;
  }[];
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
  /** Chemistry-adjusted lineups (Phase 4D): the style policy the scores use. */
  readonly stylePolicy?: StylePolicy;
  /** Chemistry-adjusted lineups with a style table (Phase 4D): recommended style changes. */
  readonly styleSummary?: StyleSummary | null;
  /** Transfers: coins spent on market candidates and the number bought. */
  readonly spend?: { readonly coins: number; readonly purchases: number };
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
