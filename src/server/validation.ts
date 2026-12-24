/**
 * Runtime validation of every request body. Unknown keys are rejected.
 */
import { z } from "zod";
import { SCORING_MODES } from "../scoring/types.js";
import { MARKET_PLATFORMS, QUOTE_QUALITIES, SPECIAL_POLICIES } from "../transfers/market.js";
import { ClassificationSchema, MAX_BUDGET_MS, MAX_FRONTIER_MS, MIN_BUDGET_MS } from "./state.js";

const itemId = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const slotId = z.string().regex(/^[A-Z]{1,6}$/);
const id = (re: RegExp) => z.string().regex(re);
export const SNAPSHOT_ID = /^\d{8}T\d{9}Z-[0-9a-f]{4,16}$/;
export const JOB_ID = /^[0-9a-f]{16}$/;
const managerId = z.number().int().nonnegative().max(1_000_000_000).nullable();

export const ManagerSchema = z
  .strictObject({ nationId: managerId, leagueId: managerId })
  .nullable();

export const ObjectiveSchema = z.enum([
  "balanced",
  "quality",
  "chemistry-first",
  "chemistry-adjusted",
]);
const profileId = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/);
const STYLES_ID = z.string().regex(/^cs-[0-9a-f]{12}$/);
const STYLE_POLICY = z.enum(["equipped", "optimize"]);
const formationId = z.string().regex(/^[0-9A-Za-z() -]{1,20}$/);

export const OptimizeRequestSchema = z.strictObject({
  snapshotId: id(SNAPSHOT_ID).nullable(),
  formationIds: z.array(formationId).min(1).max(30),
  allowUnverified: z.boolean(),
  profileId,
  objective: ObjectiveSchema,
  chemistryWeight: z.number().min(0).max(100),
  minChemistry: z.number().int().min(0).max(33),
  includeActiveLoans: z.boolean(),
  lockedItems: z.array(itemId).max(11),
  excludedItems: z.array(itemId).max(5_000),
  positionLocks: z.array(z.strictObject({ itemId, slotId })).max(11),
  manager: ManagerSchema,
  count: z.number().int().min(1).max(10),
  timeLimitMs: z.number().int().min(MIN_BUDGET_MS).max(MAX_BUDGET_MS),
  strictChemistry: z.boolean(),
  purpose: z.enum(["main", "comparison"]).default("main"),
  scoringMode: z.enum(SCORING_MODES).default("baseline"),
  stylePolicy: STYLE_POLICY.default("equipped"),
});

const slots = z.array(z.strictObject({ slotId, itemId })).length(11);

export const LineupRequestSchema = z.strictObject({
  snapshotId: id(SNAPSHOT_ID),
  formationId,
  slots,
  manager: ManagerSchema,
  profileId,
  objective: ObjectiveSchema,
  chemistryWeight: z.number().min(0).max(100),
  scoringMode: z.enum(SCORING_MODES).default("baseline"),
  /** Chemistry-adjusted objective: the frozen style table (default: the local table). */
  chemistryStylesId: STYLES_ID.nullable().optional(),
  /** Chemistry-adjusted objective: the style policy (default equipped). */
  stylePolicy: STYLE_POLICY.default("equipped"),
});

export const StylesRequestSchema = z.strictObject({
  /** Null: the latest snapshot. */
  snapshotId: id(SNAPSHOT_ID).nullable(),
  itemId,
  profileId,
  scoringMode: z.enum(SCORING_MODES).default("baseline"),
  chemistryStylesId: STYLES_ID.nullable().optional(),
});

export const InspectRequestSchema = LineupRequestSchema.extend({
  slotId,
  includeActiveLoans: z.boolean(),
  strictChemistry: z.boolean(),
  minChemistry: z.number().int().min(0).max(33).optional(),
  classifications: z
    .record(z.string().regex(/^\d{1,16}$/), ClassificationSchema)
    .refine((r) => Object.keys(r).length <= 5_000, "Too many classifications.")
    .optional(),
});

const rank = z.number().int().min(1).max(10);
export const RankRequestSchema = z.strictObject({ rank });
export const EditRequestSchema = z.strictObject({ rank, slotId, itemId });
export const ResultInspectRequestSchema = z.strictObject({ rank, slotId });

/** Import file names: a plain base name, no path separators. */
export const IMPORT_MAX_BYTES = 25 * 1024 * 1024;
export const ImportRequestSchema = z.strictObject({
  fileName: z
    .string()
    .min(1)
    .max(120)
    .regex(/^[\w .()-]+\.json$/i, "File name must be a plain .json file name."),
  content: z.string().min(2).max(IMPORT_MAX_BYTES),
  expectedTotal: z.number().int().min(1).max(20_000).nullable(),
});

export const SaveSquadRequestSchema = z.strictObject({
  name: z
    .string()
    .trim()
    .min(1)
    .max(60)
    // Letters, numbers, spaces and simple punctuation only.
    .regex(/^[\p{L}\p{N} _.,'()#+-]+$/u, "Use letters, numbers, spaces and simple punctuation."),
  resultId: id(JOB_ID),
  rank: z.number().int().min(1).max(10),
});

// --- transfers (Phase 7A) -----------------------------------------------------------

const platform = z.enum(MARKET_PLATFORMS);
export const MARKET_KINDS = ["demo", "real"] as const;
const coins = z.number().int().min(0).max(100_000_000);

export const TransferRequestSchema = z.strictObject({
  snapshotId: id(SNAPSHOT_ID).nullable(),
  formationId,
  allowUnverified: z.boolean(),
  profileId,
  objective: ObjectiveSchema,
  chemistryWeight: z.number().min(0).max(100),
  scoringMode: z.enum(SCORING_MODES).default("baseline"),
  stylePolicy: STYLE_POLICY.default("equipped"),
  minChemistry: z.number().int().min(0).max(33),
  includeActiveLoans: z.boolean(),
  manager: ManagerSchema,
  strictChemistry: z.boolean(),
  /** Owned cards that must start / must not start (purchases are never locked). */
  lockedItems: z.array(itemId).max(11),
  excludedItems: z.array(itemId).max(5_000),
  budget: coins,
  maxPurchases: z.number().int().min(0).max(11),
  platform,
  /** At least one minute (real markets default to 15 minutes, the provider's threshold). */
  maxPriceAgeHours: z
    .number()
    .min(1 / 60)
    .max(24 * 365),
  stalePolicy: z.enum(["flag", "exclude"]),
  /** One plan, or the budget frontier (the default budgets plus this one): separate jobs. */
  task: z.enum(["plan", "frontier"]).default("plan"),
  /** Which local market: the demonstration market or the imported real one. Never both. */
  market: z.enum(MARKET_KINDS).default("demo"),
  /** Real markets: per-card reads only (default) or also supported players-list prices. */
  quoteQuality: z.enum(QUOTE_QUALITIES).default("per-card"),
  /** Real markets: score unresolved special cards as standard (default) or leave them out. */
  specialPolicy: z.enum(SPECIAL_POLICIES).default("assume-standard"),
  /** Safety buffer on quoted prices, in percent (the budget counts the buffered price). */
  priceBufferPct: z.union([z.literal(0), z.literal(5), z.literal(10), z.literal(20)]).default(0),
  timeLimitMs: z.number().int().min(MIN_BUDGET_MS).max(MAX_FRONTIER_MS),
});

export const DemoMarketRequestSchema = z.strictObject({
  snapshotId: id(SNAPSHOT_ID).nullable(),
  platform,
  size: z.number().int().min(10).max(2_000),
});

export const SaveTransferPlanRequestSchema = z.strictObject({
  name: SaveSquadRequestSchema.shape.name,
  jobId: id(JOB_ID),
});

export function formatZodError(err: z.ZodError): string[] {
  return err.issues.slice(0, 10).map((i) => {
    const where = i.path.length > 0 ? i.path.map(String).join(".") : "(body)";
    return `${where}: ${i.message}`;
  });
}
