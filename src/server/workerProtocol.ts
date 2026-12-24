/**
 * Typed messages between the backend and the optimization worker thread.
 */
import type { Formation, Manager } from "../chemistry/types.js";
import type { OwnedPlayer } from "../domain/player.js";
import type { ObjectiveMode, OptimizationResult, OptimizerCard } from "../optimizer/types.js";
import type { FrontierRun, TransferRun } from "../transfers/plan.js";
import type { DetailedReference, ScoringCard, ScoringMode } from "../scoring/types.js";
import type { DeclaredClassification } from "./api.js";

import type { ChemistryStyleTable } from "../scoring/chemistryStyles.js";
import type { StylePolicy } from "../scoring/styleRecommendations.js";

/** Which transfer stage a job is in (step counts from 1). */
export interface TransferStageProgress {
  readonly step: number;
  readonly steps: number;
  readonly label: string;
}

/** Everything the worker needs, as structured-clone-safe data. */
export interface JobInput {
  readonly players: readonly OwnedPlayer[];
  readonly classifications: readonly (readonly [number, DeclaredClassification])[];
  readonly formations: readonly Formation[];
  readonly profileId: string;
  readonly objective: ObjectiveMode;
  readonly chemistryWeight: number;
  readonly minChemistry: number;
  readonly loanPolicy: "exclude" | "active";
  readonly lockedItems: readonly number[];
  readonly excludedItems: readonly number[];
  readonly positionLocks: readonly { readonly itemId: number; readonly slotId: string }[];
  readonly managers: readonly (Manager | null)[];
  readonly count: number;
  readonly timeLimitMs: number;
  readonly strictChemistry: boolean;
  readonly club: { readonly observed: number; readonly expectedTotal: number | null };
  readonly nowEpochSeconds: number;
  /** Absent or baseline: face attributes only (the established default). */
  readonly scoringMode?: ScoringMode;
  /** Enhanced modes: mode-specific scoring cards by item ID, built by the server. */
  readonly scoringCards?: readonly (readonly [number, ScoringCard])[];
  /** Enhanced modes: the frozen detailed-adjustment reference. */
  readonly detailedReference?: DetailedReference;
  /** Chemistry-adjusted objective: the style table and policy (default equipped). */
  readonly chemistryStyles?: ChemistryStyleTable;
  readonly stylePolicy?: StylePolicy;
  /**
   * Transfer job (Phase 7A) instead of lineups: priced market candidates
   * (negative keys, never owned item IDs; prices already include any safety
   * buffer, with the quote kept), the budget, and either one plan or a budget
   * frontier. Exactly one formation; `count` is ignored. `timeLimitMs` is the
   * whole job's limit, shared by its stages.
   */
  readonly transfer?: {
    readonly task: "plan" | "frontier";
    readonly market: readonly OptimizerCard[];
    readonly budget: { readonly coins: number; readonly maxPurchases: number };
    readonly priceBuffer: number;
    /** Frontier jobs: the budgets to solve. */
    readonly frontierBudgets: readonly number[];
  };
  /** Test-only: block without polling the cancel flag (honoured only when enabled). */
  readonly testHangMs?: number;
}

export interface ToWorker {
  readonly type: "run";
  readonly jobId: string;
  readonly input: JobInput;
  /** Int32Array(1) over this buffer; 1 = stop requested. */
  readonly cancel: SharedArrayBuffer;
}

export type FromWorker =
  | {
      readonly type: "ready";
      readonly highsAvailable: boolean;
      readonly loadMs: number;
      readonly error: string | null;
    }
  | {
      readonly type: "progress";
      readonly jobId: string;
      readonly formationId: string;
      readonly nodes: number;
      readonly incumbent: number | null;
      /** Transfer cost stage: the cheapest spend found so far (budgeted coins). */
      readonly spend?: { readonly coins: number; readonly purchases: number } | null;
      /** Transfer jobs: the stage being searched. */
      readonly stage?: TransferStageProgress;
    }
  | { readonly type: "started"; readonly jobId: string }
  | { readonly type: "result"; readonly jobId: string; readonly result: OptimizationResult }
  | {
      readonly type: "transfer-result";
      readonly jobId: string;
      readonly result: TransferRun | FrontierRun;
    }
  | { readonly type: "error"; readonly jobId: string; readonly message: string };

export interface WorkerData {
  readonly allowTestHooks: boolean;
  /** Test-only: behave as if HiGHS failed to load (honoured only with allowTestHooks). */
  readonly disableHighs?: boolean;
}
