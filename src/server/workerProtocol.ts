/**
 * Typed messages between the backend and the optimization worker thread.
 */
import type { Formation, Manager } from "../chemistry/types.js";
import type { OwnedPlayer } from "../domain/player.js";
import type { ObjectiveMode, OptimizationResult } from "../optimizer/types.js";
import type { DetailedReference, ScoringCard, ScoringMode } from "../scoring/types.js";
import type { DeclaredClassification } from "./api.js";

import type { ChemistryStyleTable } from "../scoring/chemistryStyles.js";
import type { StylePolicy } from "../scoring/styleRecommendations.js";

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
    }
  | { readonly type: "started"; readonly jobId: string }
  | { readonly type: "result"; readonly jobId: string; readonly result: OptimizationResult }
  | { readonly type: "error"; readonly jobId: string; readonly message: string };

export interface WorkerData {
  readonly allowTestHooks: boolean;
  /** Test-only: behave as if HiGHS failed to load (honoured only with allowTestHooks). */
  readonly disableHighs?: boolean;
}
