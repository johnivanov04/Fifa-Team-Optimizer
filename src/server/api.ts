/**
 * HTTP API contract shared by the backend and the web frontend.
 * Types only (the frontend imports them with `import type`).
 *
 * All endpoints are under /api, JSON in and out. State-changing requests must
 * carry the header `X-FC27-Client: web` and `Content-Type: application/json`.
 */
import type {
  ChemistryClassification,
  FormationVerification,
  Manager,
} from "../chemistry/types.js";
import type {
  OptimizationResult,
  ObjectiveMode,
  SlotChemistryAdjustment,
  StyleSummary,
} from "../optimizer/types.js";
import type { PlayerScore, ScoringMode } from "../scoring/types.js";
import type { StylePolicy } from "../scoring/styleRecommendations.js";
import type { MarketPlatform, QuoteQuality, SpecialPolicy } from "../transfers/market.js";
import type { FrontierRun, TransferRun } from "../transfers/plan.js";

export type { StylePolicy } from "../scoring/styleRecommendations.js";
export type { StyleSummary } from "../optimizer/types.js";

export type { ScoringMode } from "../scoring/types.js";
import type { PlayerChemistryResult } from "../chemistry/types.js";

export const CLIENT_HEADER = "x-fc27-client";
export const CLIENT_HEADER_VALUE = "web";

/** Classifications a user may declare (after checking the card in-game). */
export type DeclaredClassification = "standard" | "icon" | "hero" | "hall-of-fut";

export interface SnapshotSummaryDto {
  readonly id: string;
  readonly createdAt: string;
  readonly outcome: "succeeded" | "failed" | "interrupted";
  readonly complete: boolean;
  readonly completeness: {
    readonly status: "complete" | "partial" | "exceeds-expected" | "unknown";
    readonly expectedTotal: number | null;
    readonly observed: number;
    readonly missing: number | null;
  };
  readonly playerCount: number;
  readonly sourceRefs: readonly string[];
}

export interface StatusDto {
  readonly liveSync: { readonly available: false; readonly message: string };
  /** True once at least one import succeeded (the club can be loaded). */
  readonly hasClub: boolean;
  readonly latest: SnapshotSummaryDto | null;
  readonly latestComplete: SnapshotSummaryDto | null;
  readonly snapshotCount: number;
  readonly solver: {
    readonly worker: WorkerStateDto;
    /** null until the worker has started and tried to load HiGHS. */
    readonly highsAvailable: boolean | null;
    readonly activeJobId: string | null;
  };
  /** The local chemistry-style table (chemistry-adjusted objective), or null when none is set up. */
  readonly chemistryStyles: ChemistryStylesSummaryDto | null;
}

/** A provider chemistry-style table (not verified in-game). */
export interface ChemistryStylesSummaryDto {
  readonly id: string;
  readonly provider: string;
  readonly providerVersion: number | null;
  readonly retrievedAt: string;
  readonly styles: number;
  readonly evidence: "provider";
}

/** How a chemistry-adjusted slot score was reached (re-exported optimizer type). */
export type SlotAdjustmentDto = SlotChemistryAdjustment;

export type WorkerStateDto = "not-started" | "initializing" | "ready" | "busy" | "restarting";

export interface CodeDto {
  readonly code: number;
  /** Verified label, or null when the code has no verified mapping. */
  readonly label: string | null;
}

/**
 * How a metadata value is known:
 *  - verified: from a reference record matched by id (or a verified code mapping);
 *  - inferred: describes the reference card, but is not confirmed for this item;
 *  - conflicting: sources, or the owned card and the reference, disagree;
 *  - unavailable: no metadata provides it.
 */
export type MetaStatusDto = "verified" | "inferred" | "conflicting" | "unavailable";

export interface MetaValueDto<T> {
  readonly status: MetaStatusDto;
  /** null when unavailable, or when a conflict leaves no usable value. */
  readonly value: T | null;
  /** Why the value is inferred, conflicting or unavailable. */
  readonly note: string | null;
}

export interface AffiliationDto {
  /** EA id from the owned card (authoritative). */
  readonly id: number | null;
  /** Name for that id from a code mapping; null when none is known. */
  readonly name: string | null;
  readonly status: MetaStatusDto;
}

export interface RoleDto {
  readonly id: number;
  /** Verified role name only; null until a verified role mapping exists. */
  readonly name: string | null;
}

export interface CardMetadataDto {
  readonly name: MetaValueDto<string>;
  readonly shortName: MetaValueDto<string>;
  readonly versionName: MetaValueDto<string>;
  readonly club: AffiliationDto;
  readonly league: AffiliationDto;
  readonly nation: AffiliationDto;
  readonly heightCm: MetaValueDto<number>;
  readonly preferredFoot: MetaValueDto<"left" | "right">;
  readonly skillMoves: MetaValueDto<number>;
  readonly weakFoot: MetaValueDto<number>;
  readonly accelerate: MetaValueDto<string>;
  readonly detailedAttributes: MetaValueDto<
    readonly { readonly key: string; readonly label: string; readonly value: number }[]
  >;
  /** Named PlayStyles. Display only: inferred names never add scoring bonuses. */
  readonly playStyles: MetaValueDto<{
    readonly base: readonly string[];
    readonly plus: readonly string[];
  }>;
  /** Role ids from the owned card; names only where a verified mapping exists. */
  readonly roles: { readonly plus: readonly RoleDto[]; readonly plusPlus: readonly RoleDto[] };
  /** Where the card's reference data came from, and when it was retrieved. */
  readonly source: {
    readonly sourceId: string;
    readonly sourceRef: string;
    readonly datasetVersion: string;
    readonly retrievedAt: string | null;
  } | null;
  /** The owned card differs from its reference (e.g. an Evolution); reference stats withheld. */
  readonly modifiedFromReference: boolean;
  /** Owned-vs-reference differences; the owned value is always the one used. */
  readonly conflicts: readonly {
    readonly field: string;
    readonly owned: string;
    readonly reference: string;
  }[];
}

/**
 * How one positional score is built, for display. Every enhanced number states
 * its evidence: "consistency-checked" provider values (consistent with the
 * owned card's face attributes, not individually verified), "verified"
 * mappings, or "inferred" mappings.
 */
export interface ScoreBreakdownDto {
  readonly mode: ScoringMode;
  readonly position: string;
  /** Face-attribute score (every mode starts from it). */
  readonly baseline: number;
  readonly detailed: {
    /** applied; not-applied (no usable data: adjustment 0 = reference average); not-in-mode. */
    readonly status: "applied" | "not-applied" | "not-in-mode";
    readonly points: number;
    readonly evidence: "consistency-checked" | null;
    /** The reference-average offset already included in `points` (null when none). */
    readonly referenceOffset: number | null;
    readonly note: string;
  };
  readonly playStyles: {
    readonly status: "applied" | "partial" | "not-applied" | "not-in-mode";
    readonly points: number;
    readonly items: readonly {
      readonly label: string;
      readonly plus: boolean;
      readonly points: number;
      readonly evidence: "verified" | "inferred";
    }[];
    /** Points before the cap, when the cap reduced them. */
    readonly uncapped: number | null;
    readonly note: string;
  };
  /** Components that add nothing in this mode, with the reason (roles, skill moves, …). */
  readonly notScored: readonly { readonly component: string; readonly reason: string }[];
  readonly clampAdjustment: number;
  /** The score this mode ranks by. */
  readonly final: number;
  /** Weakest evidence the final score rests on. */
  readonly evidence: "face-only" | "consistency-checked" | "includes-inferred";
  /**
   * Chemistry-adjusted objective only: the equipped style's boosts at this
   * player's chemistry. `final` stays the unadjusted score; `adjusted` is the
   * score the objective uses. Provider data, not verified in-game.
   */
  readonly chemistry?: {
    readonly level: number;
    readonly tableId: string | null;
    readonly style: { readonly id: number | null; readonly name: string | null };
    /** True when the style is a recommendation scored as if applied (not the equipped one). */
    readonly hypothetical?: boolean;
    readonly applied: boolean;
    readonly reason: string;
    readonly boosts: readonly {
      readonly attribute: string;
      readonly base: number;
      readonly boost: number;
      readonly boosted: number;
      readonly applied: number;
      readonly weight: number;
      readonly points: number;
    }[];
    /** Boosted attributes with no base value: not scored. */
    readonly unscored: readonly string[];
    readonly unadjusted: number;
    readonly delta: number;
    readonly adjusted: number;
    readonly evidence: "provider";
  };
}

export interface PositionScoreDto {
  readonly position: string;
  readonly score: number;
  /** Absent in cards stored with results saved before Phase 4B-B. */
  readonly breakdown?: ScoreBreakdownDto;
  /**
   * With a local chemistry-style table: this score with the equipped style's
   * boosts at chemistry 0, 1, 2 and 3 (index = chemistry). Provider data.
   */
  readonly chemistryLevels?: readonly number[];
}

/** The frozen reference behind the enhanced modes (see docs/meta-scoring.md). */
export interface ScoringReferenceSummaryDto {
  readonly id: string;
  readonly createdAt: string;
  readonly snapshotId: string;
  readonly consistencyCheckedCards: number;
  readonly inferenceCards: number;
  readonly inferredPlayStyleMappings: number;
}

export interface ClubCardDto {
  readonly itemId: number;
  /** Local card reference shown when no verified name exists. */
  readonly ref: string;
  /** Verified name only; null when unknown (never guessed). */
  readonly name: string | null;
  /** Verified short or common name (shown on the pitch); null when unknown. */
  readonly shortName: string | null;
  /**
   * Set when the name was resolved later for a card stored without one (an
   * older result or squad): the same owned item in the record's snapshot,
   * matched by exact card version through the current local metadata.
   */
  readonly nameSource?: "metadata";
  readonly rating: number;
  readonly preferred: string;
  readonly alternates: readonly string[];
  readonly eligible: readonly string[];
  readonly isGoalkeeper: boolean;
  readonly specialVersion: boolean;
  readonly face: readonly { readonly label: string; readonly value: number }[];
  readonly clubId: number | null;
  readonly leagueId: number | null;
  readonly nationId: number | null;
  readonly tradeability: "tradeable" | "untradeable" | "unknown";
  readonly loan: {
    readonly matchesRemaining: number | null;
    readonly expiresAt: string | null;
  } | null;
  readonly playStyles: readonly CodeDto[];
  readonly playStylesPlus: readonly CodeDto[];
  readonly rolesPlus: readonly CodeDto[];
  readonly rolesPlusPlus: readonly CodeDto[];
  readonly skillMovesCode: number | null;
  readonly weakFootCode: number | null;
  readonly classification: ChemistryClassification;
  /**
   * Equipped chemistry style resolved against the local style table (null
   * when no table is set up). Provider data, not verified in-game.
   */
  readonly chemistryStyle?: {
    readonly id: number | null;
    readonly name: string | null;
    /** Whether boosts can be scored for this card (needs checked detailed attributes). */
    readonly scorable: boolean;
    readonly reason: string;
  } | null;
  /** Baseline positional scores for every eligible position (selected profile). */
  readonly scores: readonly PositionScoreDto[];
  readonly bestScore: PositionScoreDto | null;
  /** Fraction of scoring components with data (0-1). */
  readonly coverage: number;
  readonly locked: boolean;
  readonly excluded: boolean;
  /** Face-attribute labels that contribute most to the best positional score. */
  readonly keyAttributes: readonly string[];
  /** Reference metadata with its evidence status, source and freshness. */
  readonly metadata: CardMetadataDto;
  /**
   * Reserved for licensed images, club badges and nation identifiers. Always
   * null until an authorized source exists; nothing is fetched or guessed.
   */
  readonly media: {
    readonly portraitUrl: null;
    readonly clubBadgeUrl: null;
    readonly nationFlagUrl: null;
  };
}

export interface OverviewDto {
  readonly imported: number;
  readonly expectedTotal: number | null;
  readonly completenessStatus: SnapshotSummaryDto["completeness"]["status"];
  readonly complete: boolean;
  readonly lastImportAt: string | null;
  readonly positions: readonly { readonly position: string; readonly count: number }[];
  readonly ratings: readonly { readonly rating: number; readonly count: number }[];
  readonly tradeable: number;
  readonly untradeable: number;
  readonly tradeabilityUnknown: number;
  readonly loans: number;
  readonly specialVersions: number;
  readonly metadata: {
    readonly meanCoverage: number;
    readonly verifiedNames: number;
    readonly resolvedCodes: number;
    readonly totalCodes: number;
  };
  readonly declaredClassifications: number;
}

export interface ClubDto {
  readonly snapshot: SnapshotSummaryDto;
  readonly profileId: string;
  readonly scoringMode: ScoringMode;
  /** The reference the enhanced modes use now (null: no metadata to build one). */
  readonly scoringReference: ScoringReferenceSummaryDto | null;
  readonly cards: readonly ClubCardDto[];
  readonly overview: OverviewDto;
}

export interface PositionLockDto {
  readonly itemId: number;
  readonly slotId: string;
}

export interface FormationLockDto {
  readonly formationId: string;
  readonly slotId: string;
  readonly itemId: number;
}

export interface PreferencesDto {
  readonly locked: readonly number[];
  readonly excluded: readonly number[];
  /** Cards locked into a specific slot of a formation, for future optimizations. */
  readonly positionLocks: readonly FormationLockDto[];
  readonly classifications: Readonly<Record<string, DeclaredClassification>>;
  readonly budgets: {
    readonly quick: number;
    readonly standard: number;
    readonly thorough: number;
  };
  /** The Overview's getting-started checklist was dismissed. */
  readonly checklistHidden: boolean;
  /** The Transfers page's own settings (serialised by the web app), or null for defaults. */
  readonly transferSettings: string | null;
}

export interface FormationDto {
  readonly id: string;
  readonly verification: FormationVerification;
  readonly notes: string | null;
  readonly slots: readonly { readonly id: string; readonly position: string }[];
}

export interface ProfileDto {
  readonly id: string;
  readonly version: string;
  readonly name: string;
  readonly description: string;
}

export interface ScoringModeDto {
  readonly id: ScoringMode;
  readonly name: string;
  readonly description: string;
}

export interface MetaDto {
  readonly formations: readonly FormationDto[];
  readonly profiles: readonly ProfileDto[];
  readonly scoringModes: readonly ScoringModeDto[];
  readonly ruleset: { readonly id: string; readonly version: string };
}

export interface OptimizeRequestDto {
  readonly snapshotId: string | null;
  readonly formationIds: readonly string[];
  readonly allowUnverified: boolean;
  readonly profileId: string;
  readonly objective: ObjectiveMode;
  readonly chemistryWeight: number;
  readonly minChemistry: number;
  readonly includeActiveLoans: boolean;
  readonly lockedItems: readonly number[];
  readonly excludedItems: readonly number[];
  readonly positionLocks: readonly PositionLockDto[];
  readonly manager: Manager | null;
  readonly count: number;
  readonly timeLimitMs: number;
  readonly strictChemistry: boolean;
  /** "comparison" runs are persisted but never become the "most recent result". */
  readonly purpose?: "main" | "comparison";
  /** Absent in results saved before Phase 4B-B: baseline. */
  readonly scoringMode?: ScoringMode;
  /** Chemistry-adjusted objective only. Absent before Phase 4D: equipped. */
  readonly stylePolicy?: StylePolicy;
}

// --- transfers (Phase 7A) -----------------------------------------------------------

export interface TransferRequestDto {
  readonly snapshotId: string | null;
  readonly formationId: string;
  readonly allowUnverified: boolean;
  readonly profileId: string;
  readonly objective: ObjectiveMode;
  readonly chemistryWeight: number;
  readonly scoringMode: ScoringMode;
  readonly stylePolicy: StylePolicy;
  readonly minChemistry: number;
  readonly includeActiveLoans: boolean;
  readonly manager: Manager | null;
  readonly strictChemistry: boolean;
  readonly lockedItems: readonly number[];
  readonly excludedItems: readonly number[];
  readonly budget: number;
  readonly maxPurchases: number;
  readonly platform: MarketPlatform;
  readonly maxPriceAgeHours: number;
  readonly stalePolicy: "flag" | "exclude";
  /** One plan, or the budget frontier (the default budgets plus this one): separate jobs. */
  readonly task: "plan" | "frontier";
  /** Safety buffer on quoted prices, in percent: the budget counts quote × (1 + buffer), rounded up. */
  readonly priceBufferPct: 0 | 5 | 10 | 20;
  /** The whole job's search limit, shared by its stages. */
  readonly timeLimitMs: number;
  /**
   * "demo": the demonstration market (fictional). "real": the imported real
   * market. Plans saved before Phase 7B-A have no value: they used "demo".
   */
  readonly market?: MarketKind;
  /**
   * Real markets: "per-card" (default) uses only the provider's per-card
   * reads; "any" also uses players-list prices that the card's per-card read
   * supports (exploratory). Plans saved before Phase 7B-A2 have no value.
   */
  readonly quoteQuality?: QuoteQuality;
  /** Real markets: unresolved special cards scored as standard (default) or left out. */
  readonly specialPolicy?: SpecialPolicy;
}

export type MarketKind = "demo" | "real";

/** The local market dataset, validated against the current club and policy. */
export interface MarketSummaryDto {
  /** Which market was asked for. Older saved plans have no value (demonstration). */
  readonly kind?: MarketKind;
  /** False when there is no usable market file (see `problem`). */
  readonly available: boolean;
  readonly problem: string | null;
  /** True for demonstration data: fictional players, generated prices. */
  readonly synthetic: boolean;
  readonly source: string | null;
  readonly generatedAt: string | null;
  readonly platform: MarketPlatform;
  readonly total: number;
  readonly accepted: number;
  readonly staleAccepted: number;
  readonly rejected: number;
  /** Up to five rejected candidates with their reasons. */
  readonly rejectedExamples: readonly {
    readonly ref: string;
    readonly reasons: readonly string[];
  }[];
  readonly otherPlatform: number;
  readonly excludedStale: number;
  /** Left out by the per-card quote policy (players-list price only). */
  readonly excludedInexact?: number;
  /** Left out because their special chemistry type is unresolved. */
  readonly excludedSpecial?: number;
  /** Rejected candidates counted by reason. */
  readonly rejectedReasons?: Readonly<Record<string, number>>;
  readonly alreadyOwned: number;
  readonly maxPriceAgeHours: number;
  readonly stalePolicy: "flag" | "exclude";
  readonly quoteQuality?: QuoteQuality;
  readonly specialPolicy?: SpecialPolicy;
  /** When quote ages were computed (the server's clock). */
  readonly evaluatedAt?: string;
  /**
   * Set when the market exists but no candidate is usable under the chosen
   * policy (for example no quote is fresh enough). Nothing is planned then:
   * stale or demonstration prices are never used instead.
   */
  readonly emptyReason?: string | null;
  /** Real imports: when and how the candidates were retrieved (null otherwise). */
  readonly realImport?: {
    readonly importId: string;
    readonly importedAt: string;
    readonly requestsMade: number;
    /** Observation times of the accepted quotes. */
    readonly oldestQuoteAt: string | null;
    readonly newestQuoteAt: string | null;
    /** Accepted candidates by price source (dedicated endpoint, list quote, list summary). */
    readonly priceSources: Readonly<Record<string, number>>;
    /** Accepted quotes that are the provider's players-list price (no listings or range). */
    readonly listPriceOnly: number;
    /** Accepted candidates whose eligible positions are their main position only. */
    readonly primaryOnlyPositions: number;
    /** Accepted candidates without detailed attributes. */
    readonly withoutDetail: number;
    /** Accepted candidates the provider labels as special (icon, hero, promo). */
    readonly providerSpecial: number;
  } | null;
}

export interface MarketCandidateDto {
  /** Solver key (negative); never an owned item ID. */
  readonly key: number;
  readonly candidateId: string;
  readonly resourceId: number;
  readonly assetId: number;
  readonly name: string;
  readonly shortName: string | null;
  readonly versionName: string | null;
  readonly rating: number;
  readonly preferred: string;
  readonly eligible: readonly string[];
  readonly clubId: number | null;
  readonly leagueId: number | null;
  readonly nationId: number | null;
  readonly classification: {
    readonly value: string;
    readonly basis: string;
    /** Whether it is used for chemistry (provider claims never are). */
    readonly applied: boolean;
  };
  readonly price: {
    readonly coins: number;
    readonly platform: MarketPlatform;
    readonly observedAt: string;
    /** Always "quoted": a past observation, not a guaranteed purchase price. */
    readonly kind: "quoted";
    readonly ageHours: number;
    readonly stale: boolean;
    /** Real markets: which provider read the quote came from. */
    readonly source?: string;
    /** Real markets: false when the quote is the provider's players-list price, not a per-card read. */
    readonly exact?: boolean;
  };
  /** How complete `eligible` is ("primary-only": the main position only). */
  readonly positionsEvidence?: string;
  readonly provenance: { readonly source: string; readonly note: string | null };
  /** The chemistry style assumed for this purchase, as listed (null: none). */
  readonly chemistryStyleId: number | null;
}

export interface TransferViewDto<R extends TransferRun | FrontierRun = TransferRun | FrontierRun> {
  readonly jobId: string;
  readonly snapshotId: string;
  readonly settings: TransferRequestDto & { readonly snapshotId: string };
  readonly profile: ProfileDto;
  readonly ruleset: { readonly id: string; readonly version: string };
  readonly scoring: {
    readonly mode: ScoringMode;
    readonly referenceId: string | null;
    readonly chemistryStylesId: string | null;
    readonly stylePolicy: StylePolicy | null;
    /** How purchases are given a chemistry style (no consumable is priced in). */
    readonly purchaseStyle: string;
  };
  readonly market: MarketSummaryDto;
  /** A plan job's run, or a frontier job's. */
  readonly run: R;
  /** Owned cards of the original and proposed XIs. */
  readonly cards: Readonly<Record<string, ClubCardDto>>;
  /** Candidates of the plans (by solver key). */
  readonly candidates: Readonly<Record<string, MarketCandidateDto>>;
  readonly notes: readonly string[];
}

export interface SavedTransferPlanSummaryDto {
  readonly id: string;
  readonly name: string;
  readonly savedAt: string;
  readonly snapshotId: string;
  readonly synthetic: boolean;
  readonly budget: number;
  readonly coins: number;
  readonly purchases: number;
  readonly objectiveChange: number | null;
  readonly status: string;
}

export interface SavedTransferPlanDto {
  readonly id: string;
  readonly name: string;
  readonly savedAt: string;
  /** Always true: a saved plan is never applied to the owned club. */
  readonly hypothetical: true;
  readonly view: TransferViewDto<TransferRun>;
}

export type JobState =
  | "queued"
  | "initializing"
  | "running"
  | "finished"
  | "cancelled"
  | "failed"
  /** The worker did not stop cooperatively and was terminated; no lineup. */
  | "terminated";

export interface JobProgressDto {
  readonly formationId: string;
  readonly nodes: number;
  /** Best lineup objective so far; null during a transfer cost stage. */
  readonly incumbent: number | null;
  /** Transfer cost stage: the cheapest spend found so far, in budgeted coins. */
  readonly spend?: { readonly coins: number; readonly purchases: number };
  /** Transfer jobs: the stage being searched (step 0: the shared owned-only XI). */
  readonly stage?: { readonly step: number; readonly steps: number; readonly label: string };
}

export interface JobDto {
  readonly id: string;
  readonly state: JobState;
  readonly createdAt: string;
  readonly elapsedMs: number;
  readonly budgetMs: number;
  readonly cancelRequested: boolean;
  /** "user": cancelled; "budget-overrun": the emergency watchdog stepped in. */
  readonly stopReason: "user" | "budget-overrun" | null;
  readonly progress: JobProgressDto | null;
  readonly result: OptimizationViewDto | null;
  /** Transfer jobs: the plan or frontier view (null for lineup jobs and until finished). */
  readonly transfer?: TransferViewDto | null;
  readonly error: string | null;
}

export interface OptimizationViewDto extends OptimizationResult {
  readonly jobId: string;
  readonly snapshotId: string;
  readonly settings: OptimizeRequestDto;
  readonly profile: ProfileDto;
  readonly ruleset: { readonly id: string; readonly version: string };
  /** Card references for every card appearing in the lineups (display only). */
  readonly cards: Readonly<Record<string, ClubCardDto>>;
}

export interface RecentOptimizationDto {
  readonly jobId: string;
  readonly at: string;
  readonly formationId: string | null;
  readonly profileId: string;
  readonly objective: ObjectiveMode;
  readonly status: OptimizationResult["status"];
  readonly solver: OptimizationResult["solver"];
  readonly chemistry: number | null;
  readonly meanPositionalScore: number | null;
  readonly objectiveValue: number | null;
}

export interface LineupSlotRef {
  readonly slotId: string;
  readonly itemId: number;
}

export interface LineupRequestDto {
  readonly snapshotId: string;
  readonly formationId: string;
  readonly slots: readonly LineupSlotRef[];
  readonly manager: Manager | null;
  readonly profileId: string;
  readonly objective: ObjectiveMode;
  readonly chemistryWeight: number;
  /** Default baseline. Evaluated with the current scoring reference. */
  readonly scoringMode?: ScoringMode;
  /** Chemistry-adjusted objective: the frozen style table (default: the local table). */
  readonly chemistryStylesId?: string | null;
  /** Chemistry-adjusted objective: the style policy (default equipped). */
  readonly stylePolicy?: StylePolicy;
}

export interface LineupMetricsDto {
  readonly meanPositionalScore: number;
  readonly chemistry: number;
  readonly objective: number;
  readonly perSlot: readonly {
    readonly slotId: string;
    readonly score: number | null;
    readonly chemistry: number;
    /** Chemistry-adjusted objective only (null otherwise). */
    readonly adjustment: SlotAdjustmentDto | null;
  }[];
  /** Chemistry-adjusted objective with a style table: recommended style changes. */
  readonly styleSummary?: StyleSummary | null;
  readonly provisional: boolean;
  readonly assumptions: readonly string[];
  readonly valid: boolean;
  readonly issues: readonly string[];
}

export interface InspectRequestDto extends LineupRequestDto {
  readonly slotId: string;
  /** Rules used to decide which replacements are allowed. */
  readonly includeActiveLoans: boolean;
  readonly strictChemistry: boolean;
  readonly minChemistry?: number;
  /** Classifications to evaluate with (e.g. a saved squad's); default: current declarations. */
  readonly classifications?: Readonly<Record<string, DeclaredClassification>>;
}

export interface AlternativeDto {
  readonly card: ClubCardDto;
  readonly score: number;
  readonly deltaMean: number;
  readonly deltaChemistry: number;
  readonly deltaObjective: number;
  /** Why this card cannot replace the current one, or null when it can. */
  readonly blocked: string | null;
}

export interface InspectDto {
  readonly card: ClubCardDto;
  readonly slotId: string;
  readonly position: string;
  readonly score: PlayerScore;
  /** The same score, laid out for display in the scoring mode used (null when unscored). */
  readonly breakdown: ScoreBreakdownDto | null;
  readonly scoringMode: ScoringMode;
  readonly chemistry: PlayerChemistryResult;
  readonly lineup: LineupMetricsDto;
  /** Eligible replacements, strongest first, with whole-squad effects recalculated. */
  readonly alternatives: readonly AlternativeDto[];
  /** Number of eligible cards for the position not in the XI (the list may be capped). */
  readonly eligibleCount: number;
  /** Chemistry-adjusted lineups: compatible styles for this slot at its chemistry (top five). */
  readonly styles?: StyleRecommendationDto | null;
}

/** One compatible chemistry style for a card, slot and chemistry (EXPERIMENTAL, provider boosts). */
export interface StyleOptionDto {
  readonly styleId: number;
  readonly styleName: string;
  readonly equipped: boolean;
  /** Adjusted positional score with this style. */
  readonly score: number;
  /** score − unadjusted score. */
  readonly delta: number;
  /** score − the equipped style's score. */
  readonly improvement: number;
  readonly boosts: readonly {
    readonly attribute: string;
    readonly base: number;
    readonly boost: number;
    readonly boosted: number;
    /** boosted − base (what the 99 cap leaves). */
    readonly applied: number;
    /** Points per attribute point in this scoring mode. */
    readonly weight: number;
    readonly points: number;
  }[];
  readonly unscored: readonly string[];
}

export interface StyleRecommendationDto {
  readonly level: number;
  readonly position: string;
  readonly scoringMode: ScoringMode;
  readonly tableId: string;
  readonly evidence: "provider";
  readonly unadjusted: number;
  /** False: no compatible, consistency-checked detail; nothing is recommended (see reason). */
  readonly available: boolean;
  readonly reason: string;
  readonly equipped: {
    readonly styleId: number | null;
    readonly styleName: string | null;
    readonly score: number;
    readonly applied: boolean;
    readonly reason: string;
  };
  readonly best: {
    readonly styleId: number | null;
    readonly styleName: string | null;
    readonly score: number;
    readonly improvement: number;
    readonly change: boolean;
  };
  /** The best compatible styles (at most five), best first. */
  readonly top: readonly StyleOptionDto[];
  /** Number of compatible styles ranked. */
  readonly compatible: number;
}

export interface StyleRecommendationsRequestDto {
  /** Null: the latest snapshot. */
  readonly snapshotId: string | null;
  readonly itemId: number;
  readonly profileId: string;
  readonly scoringMode?: ScoringMode;
  /** Default: the local table. */
  readonly chemistryStylesId?: string | null;
}

/** A card's style recommendations at every eligible position and chemistry 0-3. */
export interface PlayerStylesDto {
  readonly itemId: number;
  readonly tableId: string;
  readonly scoringMode: ScoringMode;
  readonly positions: readonly {
    readonly position: string;
    readonly levels: readonly StyleRecommendationDto[];
  }[];
}

/** "edited": changed by hand; never carries an optimality claim. */
export type LineupOptimality = "optimal" | "feasible" | "edited";

export interface DisplaySlotDto {
  readonly slotId: string;
  readonly position: string;
  readonly itemId: number;
  readonly rating: number;
  readonly positionalScore: number;
  /** Rank among eligible cards for the position (solver lineups only). */
  readonly positionalRank: number | null;
  readonly chemistry: number;
  readonly classification: ChemistryClassification;
  readonly loan: boolean;
  readonly why: string | null;
  /** True when this slot differs from the solver's lineup. */
  readonly edited: boolean;
  /** Chemistry-adjusted lineups: how positionalScore was reached (absent otherwise). */
  readonly chemistryAdjustment?: SlotAdjustmentDto | null;
}

/** A lineup as displayed: either the solver's output or a manual edit of it. */
export interface DisplayLineupDto {
  readonly rank: number;
  readonly origin: "solver" | "edited";
  readonly optimality: LineupOptimality;
  readonly formation: {
    readonly id: string;
    readonly verification: FormationVerification;
    readonly notes: string | null;
  };
  readonly manager: Manager | null;
  readonly slots: readonly DisplaySlotDto[];
  readonly meanPositionalScore: number;
  readonly chemistry: number;
  readonly objective: number;
  readonly objectiveDescription: string;
  readonly profileId: string;
  readonly profileVersion: string;
  /** Scoring mode of the positional scores (baseline for results before Phase 4B-B). */
  readonly scoringMode: ScoringMode;
  /** Scoring reference used by an enhanced mode; null for baseline. */
  readonly scoringReferenceId: string | null;
  /** Frozen chemistry-style table of a chemistry-adjusted lineup (absent or null otherwise). */
  readonly chemistryStylesId?: string | null;
  /** Chemistry-adjusted lineups (Phase 4D): the style policy behind the scores. */
  readonly stylePolicy?: StylePolicy;
  /** Chemistry-adjusted lineups (Phase 4D): recommended style changes, never applied to the cards. */
  readonly styleSummary?: StyleSummary | null;
  readonly chemistryProvisional: boolean;
  readonly chemistryAssumptions: readonly string[];
  readonly valid: boolean;
  readonly issues: readonly string[];
  readonly notes: readonly string[];
}

export interface EditStepDto {
  readonly slotId: string;
  readonly fromItemId: number;
  readonly toItemId: number;
  readonly at: string;
}

export interface ResultLineupDto {
  readonly rank: number;
  /** The solver's lineup with its original optimality claim. */
  readonly original: DisplayLineupDto;
  /** The current manual edit, or null when unedited (or edited back to the original). */
  readonly edited: DisplayLineupDto | null;
  readonly steps: readonly EditStepDto[];
}

/** A completed optimization, persisted locally with any manual changes. */
export interface ResultRecordDto {
  readonly id: string;
  /** Chemistry scope key: snapshot, formation, hard constraints and declarations (see summaries). */
  readonly chemistryScope: string;
  /** Classifications declared when this result was generated; its chemistry uses these. */
  readonly classifications: Readonly<Record<string, DeclaredClassification>> | null;
  readonly savedAt: string;
  readonly snapshotId: string;
  readonly settings: OptimizeRequestDto;
  readonly profile: ProfileDto;
  readonly ruleset: { readonly id: string; readonly version: string };
  /** Scoring mode and the reference it was generated with (kept for every edit and re-evaluation). */
  readonly scoring: {
    readonly mode: ScoringMode;
    readonly reference: ScoringReferenceSummaryDto | null;
    /** Chemistry-adjusted results: the frozen style table (null otherwise). */
    readonly chemistryStyles: ChemistryStylesSummaryDto | null;
    /** Chemistry-adjusted results: the style policy (equipped for Phase 4C results); null otherwise. */
    readonly stylePolicy: StylePolicy | null;
  };
  /** The original solver result, unchanged. */
  readonly result: OptimizationViewDto;
  readonly lineups: readonly ResultLineupDto[];
  /** Display data for every card in the original or edited lineups. */
  readonly cards: Readonly<Record<string, ClubCardDto>>;
  readonly snapshot: {
    readonly createdAt: string | null;
    readonly complete: boolean;
    /** Set when a newer successful import exists. */
    readonly newerSnapshotAt: string | null;
  };
}

export interface ResultSummaryDto {
  readonly id: string;
  readonly savedAt: string;
  readonly snapshotId: string;
  readonly profileName: string;
  readonly scoringMode: ScoringMode;
  readonly objective: ObjectiveMode;
  readonly minChemistry: number;
  readonly purpose: "main" | "comparison";
  readonly status: OptimizationResult["status"];
  readonly formationId: string | null;
  readonly chemistry: number | null;
  readonly objectiveValue: number | null;
  readonly edited: boolean;
  /**
   * Results with the same scope share the snapshot, formation(s), locks,
   * exclusions, loan and strict settings, manager and declared classifications,
   * so their chemistry is directly comparable (profile and objective do not
   * affect chemistry). Empty-scope ("unknown") results never match.
   */
  readonly chemistryScope: string;
  /** Human-readable description of the scope. */
  readonly scopeText: string;
}

export interface EditRequestDto {
  readonly rank: number;
  readonly slotId: string;
  readonly itemId: number;
}

export interface RankRequestDto {
  readonly rank: number;
}

export interface ResultInspectRequestDto {
  readonly rank: number;
  readonly slotId: string;
}

export interface SavedSquadSummaryDto {
  readonly id: string;
  readonly name: string;
  readonly savedAt: string;
  readonly snapshotId: string;
  readonly formationId: string;
  readonly profile: ProfileDto;
  /** Scoring mode of the saved scores (baseline for squads saved before Phase 4B-B). */
  readonly scoringMode: ScoringMode;
  readonly ruleset: { readonly id: string; readonly version: string };
  readonly chemistry: number;
  readonly meanPositionalScore: number;
  readonly objective: number;
  readonly optimality: LineupOptimality;
  readonly origin: "solver" | "edited";
}

export interface SavedSquadDto extends SavedSquadSummaryDto {
  readonly settings: OptimizeRequestDto;
  readonly lineup: DisplayLineupDto;
  /** For edited squads: the solver lineup they started from, and the changes made. */
  readonly originalLineup: DisplayLineupDto | null;
  readonly edits: readonly EditStepDto[];
  readonly resultId: string | null;
  /** Classifications declared when the lineup was generated (null for older squads). */
  readonly classifications: Readonly<Record<string, DeclaredClassification>> | null;
  readonly cards: Readonly<Record<string, ClubCardDto>>;
  /** Presence of the squad's cards in current snapshots. */
  readonly presence: {
    readonly latestCompleteId: string | null;
    readonly removed: readonly number[];
    readonly notSeenInLatestPartial: readonly number[];
    readonly message: string;
  };
}

export interface ImportRequestDto {
  readonly fileName: string;
  readonly content: string;
  readonly expectedTotal: number | null;
}

export interface ImportResultDto {
  readonly snapshot: SnapshotSummaryDto;
  readonly outcome: "succeeded" | "failed" | "interrupted";
  readonly imported: number;
  readonly rejected: number;
  readonly errors: readonly string[];
}

export interface ApiError {
  readonly error: string;
  readonly details?: readonly string[];
}

export interface SaveSquadRequestDto {
  readonly name: string;
  /** Persisted result (the job ID). The current lineup, edited or not, is saved. */
  readonly resultId: string;
  /** 1-based rank of the lineup within the result. */
  readonly rank: number;
}

export interface SnapshotsDto {
  readonly snapshots: readonly SnapshotSummaryDto[];
  /** Store files that could not be read (names only). */
  readonly problems: readonly string[];
}
