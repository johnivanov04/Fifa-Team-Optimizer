/**
 * Local application state: preferences, saved squads and recent optimization
 * history. Stored as JSON under the git-ignored data directory with owner-only
 * permissions; writes are atomic (temp file + rename). File names are derived
 * from server-generated IDs only, never from request input.
 */
import { randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { ScoringReferenceSchema, type ScoringReference } from "../enrichment/scoringReference.js";
import type { ScoringMode } from "../scoring/types.js";
import type { StylePolicy } from "../scoring/styleRecommendations.js";
import { ChemistryStyleTableSchema, type ChemistryStyleTable } from "../scoring/chemistryStyles.js";
import type {
  DeclaredClassification,
  EditStepDto,
  OptimizationViewDto,
  OptimizeRequestDto,
  PreferencesDto,
  ProfileDto,
  RecentOptimizationDto,
  SavedSquadDto,
} from "./api.js";

export const DEFAULT_BUDGETS = { quick: 3_000, standard: 10_000, thorough: 30_000 } as const;
export const MAX_BUDGET_MS = 120_000;
export const MIN_BUDGET_MS = 1_000;

export const DEFAULT_PREFERENCES: PreferencesDto = {
  locked: [],
  excluded: [],
  positionLocks: [],
  classifications: {},
  budgets: DEFAULT_BUDGETS,
};

const itemId = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const budget = z.number().int().min(MIN_BUDGET_MS).max(MAX_BUDGET_MS);

export const ClassificationSchema = z.enum(["standard", "icon", "hero", "hall-of-fut"]);

export const PreferencesSchema = z.strictObject({
  locked: z.array(itemId).max(11),
  excluded: z.array(itemId).max(5_000),
  // Optional so preference files written before position locks existed still load.
  positionLocks: z
    .array(
      z.strictObject({
        formationId: z.string().regex(/^[0-9A-Za-z() -]{1,20}$/),
        slotId: z.string().regex(/^[A-Z]{1,6}$/),
        itemId,
      }),
    )
    .max(200)
    .default([]),
  classifications: z
    .record(z.string().regex(/^\d{1,16}$/), ClassificationSchema)
    .refine((r) => Object.keys(r).length <= 5_000, "Too many classifications."),
  budgets: z.strictObject({ quick: budget, standard: budget, thorough: budget }),
});

const SQUAD_ID = /^[0-9a-f]{16}$/;
export function isValidSquadId(id: string): boolean {
  return SQUAD_ID.test(id);
}

const RecentSchema = z.array(
  z.object({
    jobId: z.string(),
    at: z.string(),
    formationId: z.string().nullable(),
    profileId: z.string(),
    objective: z.enum(["balanced", "quality", "chemistry-first", "chemistry-adjusted"]),
    status: z.enum([
      "optimal",
      "feasible",
      "infeasible",
      "no-solution-before-limit",
      "invalid-request",
    ]),
    solver: z.enum(["branch-and-bound", "highs", "mixed"]).nullable(),
    chemistry: z.number().nullable(),
    meanPositionalScore: z.number().nullable(),
    objectiveValue: z.number().nullable(),
  }),
);

/** Stored squad: the DTO without the presence check (computed on read). */
export type StoredSquad = Omit<SavedSquadDto, "presence">;

/** A completed optimization as stored: the original result plus manual edit steps per rank. */
export interface StoredResult {
  readonly id: string;
  readonly savedAt: string;
  readonly snapshotId: string;
  readonly settings: OptimizeRequestDto;
  readonly profile: ProfileDto;
  readonly ruleset: { readonly id: string; readonly version: string };
  readonly result: OptimizationViewDto;
  readonly steps: Readonly<Record<string, readonly EditStepDto[]>>;
  /** Declarations in force when the run was submitted (absent in records before 6B audit). */
  readonly classifications?: Readonly<Record<string, DeclaredClassification>>;
  /**
   * Scoring mode and reference (absent in records before Phase 4B-B: baseline),
   * plus the frozen chemistry-style table of a chemistry-adjusted run.
   */
  readonly scoring?: ResultScoring;
}

export interface ResultScoring {
  readonly mode: ScoringMode;
  readonly referenceId: string | null;
  /** Chemistry-adjusted objective only (absent otherwise). */
  readonly chemistryStylesId?: string | null;
  /** Chemistry-adjusted objective only; absent in Phase 4C results, which used equipped styles. */
  readonly stylePolicy?: StylePolicy;
}

const STYLES_ID = /^cs-[0-9a-f]{12}$/;
export function isValidChemistryStylesId(id: string): boolean {
  return STYLES_ID.test(id);
}

const REFERENCE_ID = /^ref-[0-9A-Za-z-]{1,70}$/;
export function isValidReferenceId(id: string): boolean {
  return REFERENCE_ID.test(id);
}

const RESULT_ID = /^[0-9a-f]{16}$/;
export function isValidResultId(id: string): boolean {
  return RESULT_ID.test(id);
}

/** Completed results kept on disk (oldest are pruned). */
export const RESULTS_KEPT = 30;

export class AppState {
  readonly #dir: string;
  readonly #squadsDir: string;
  readonly #resultsDir: string;
  readonly #referencesDir: string;
  readonly #stylesDir: string;

  constructor(dataDir: string) {
    this.#dir = join(dataDir, "app");
    this.#squadsDir = join(this.#dir, "squads");
    this.#resultsDir = join(this.#dir, "results");
    this.#referencesDir = join(this.#dir, "scoring-references");
    this.#stylesDir = join(this.#dir, "chemistry-styles");
  }

  /**
   * Frozen chemistry-style tables, by content id. Like scoring references they
   * are never rewritten, so a chemistry-adjusted result is always re-evaluated
   * with the table it was generated with.
   */
  async getChemistryStyles(id: string): Promise<ChemistryStyleTable | null> {
    if (!isValidChemistryStylesId(id)) return null;
    const data = await this.#readJson(join(this.#stylesDir, `${id}.json`));
    const r = ChemistryStyleTableSchema.safeParse(data);
    return r.success && r.data.id === id ? r.data : null;
  }

  async saveChemistryStyles(table: ChemistryStyleTable): Promise<void> {
    if (!isValidChemistryStylesId(table.id)) throw new Error("Invalid chemistry-style table id.");
    if (await this.getChemistryStyles(table.id)) return; // frozen: never overwritten
    await this.#writeJson(join(this.#stylesDir, `${table.id}.json`), table);
  }

  /**
   * Frozen scoring references. A reference is never rewritten once saved, so
   * every result that names it is re-evaluated exactly as it was generated.
   */
  async getReference(id: string): Promise<ScoringReference | null> {
    if (!isValidReferenceId(id)) return null;
    const data = await this.#readJson(join(this.#referencesDir, `${id}.json`));
    const r = ScoringReferenceSchema.safeParse(data);
    return r.success && r.data.id === id ? r.data : null;
  }

  async saveReference(ref: ScoringReference): Promise<void> {
    if (!isValidReferenceId(ref.id)) throw new Error("Invalid reference id.");
    if (await this.getReference(ref.id)) return; // frozen: never overwritten
    await this.#writeJson(join(this.#referencesDir, `${ref.id}.json`), ref);
  }

  /** The reference new enhanced scoring uses: the active one named in active.json. */
  async activeReference(): Promise<ScoringReference | null> {
    const data = await this.#readJson(join(this.#referencesDir, "active.json"));
    const id =
      typeof data === "object" && data !== null && "id" in data && typeof data.id === "string"
        ? data.id
        : null;
    return id === null ? null : this.getReference(id);
  }

  async setActiveReference(id: string): Promise<void> {
    if (!(await this.getReference(id))) throw new Error("Unknown reference.");
    await this.#writeJson(join(this.#referencesDir, "active.json"), { id });
  }

  // --- persisted optimization results -----------------------------------------------

  async saveResult(r: StoredResult): Promise<void> {
    if (!isValidResultId(r.id)) throw new Error("Invalid result id.");
    await this.#writeJson(join(this.#resultsDir, `${r.id}.json`), r);
    const all = await this.listResults();
    for (const old of all.slice(RESULTS_KEPT))
      await rm(join(this.#resultsDir, `${old.id}.json`), { force: true });
  }

  async getResult(id: string): Promise<StoredResult | null> {
    if (!isValidResultId(id)) return null;
    const data = await this.#readJson(join(this.#resultsDir, `${id}.json`));
    if (typeof data !== "object" || data === null) return null;
    const r = data as StoredResult;
    return r.id === id && typeof r.result === "object" ? r : null;
  }

  /** Newest first. */
  async listResults(): Promise<StoredResult[]> {
    let names: string[];
    try {
      names = await readdir(this.#resultsDir);
    } catch {
      return [];
    }
    const out: StoredResult[] = [];
    for (const name of names) {
      const id = name.replace(/\.json$/, "");
      if (!name.endsWith(".json") || !isValidResultId(id)) continue;
      const r = await this.getResult(id);
      if (r) out.push(r);
    }
    return out.sort((a, b) => b.savedAt.localeCompare(a.savedAt) || b.id.localeCompare(a.id));
  }

  async preferences(): Promise<PreferencesDto> {
    const data = await this.#readJson(join(this.#dir, "preferences.json"));
    if (data === undefined) return DEFAULT_PREFERENCES;
    const parsed = PreferencesSchema.safeParse(data);
    return parsed.success ? parsed.data : DEFAULT_PREFERENCES;
  }

  async savePreferences(p: PreferencesDto): Promise<PreferencesDto> {
    const valid = PreferencesSchema.parse(p);
    await this.#writeJson(join(this.#dir, "preferences.json"), valid);
    return valid;
  }

  async recent(): Promise<RecentOptimizationDto[]> {
    const data = await this.#readJson(join(this.#dir, "history.json"));
    const parsed = RecentSchema.safeParse(data ?? []);
    return parsed.success ? parsed.data : [];
  }

  async addRecent(entry: RecentOptimizationDto, keep = 20): Promise<void> {
    const list = [entry, ...(await this.recent())].slice(0, keep);
    await this.#writeJson(join(this.#dir, "history.json"), list);
  }

  newSquadId(): string {
    return randomBytes(8).toString("hex");
  }

  async listSquads(): Promise<StoredSquad[]> {
    let names: string[];
    try {
      names = await readdir(this.#squadsDir);
    } catch {
      return [];
    }
    const out: StoredSquad[] = [];
    for (const name of names) {
      const id = name.replace(/\.json$/, "");
      if (!name.endsWith(".json") || !isValidSquadId(id)) continue;
      const s = await this.getSquad(id);
      if (s) out.push(s);
    }
    return out.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
  }

  async getSquad(id: string): Promise<StoredSquad | null> {
    if (!isValidSquadId(id)) return null;
    const data = await this.#readJson(join(this.#squadsDir, `${id}.json`));
    if (data === undefined || typeof data !== "object" || data === null) return null;
    const s = data as StoredSquad;
    return s.id === id ? s : null;
  }

  async saveSquad(s: StoredSquad): Promise<void> {
    if (!isValidSquadId(s.id)) throw new Error("Invalid squad id.");
    await this.#writeJson(join(this.#squadsDir, `${s.id}.json`), s);
  }

  async deleteSquad(id: string): Promise<boolean> {
    if (!isValidSquadId(id)) return false;
    const path = join(this.#squadsDir, `${id}.json`);
    if ((await this.#readJson(path)) === undefined) return false;
    await rm(path, { force: true });
    return true;
  }

  async #readJson(path: string): Promise<unknown> {
    let text: string;
    try {
      text = await readFile(path, "utf8");
    } catch {
      return undefined;
    }
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return undefined;
    }
  }

  async #writeJson(path: string, value: unknown): Promise<void> {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    const tmp = `${path}.${randomBytes(4).toString("hex")}.tmp`;
    await writeFile(tmp, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
    try {
      await rename(tmp, path);
    } catch (err) {
      await rm(tmp, { force: true });
      throw err;
    }
  }
}
