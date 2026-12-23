/** Re-exports the shared HTTP contract (types only; nothing is bundled). */
export type * from "../../src/server/api.js";
export type {
  OptimizationResult,
  RecommendedLineup,
  SlotResult,
  ObjectiveMode,
  SearchStats,
} from "../../src/optimizer/types.js";
export type { Manager } from "../../src/chemistry/types.js";
export type { FrontierRun, TransferRun } from "../../src/transfers/plan.js";
