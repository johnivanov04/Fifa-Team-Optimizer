/**
 * Application service behind the HTTP API. Owns the snapshot store, local
 * state and the optimization job manager. Request bodies arrive here already
 * parsed as JSON but unvalidated; every method validates its own input.
 */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { getFormation, FORMATIONS } from "../chemistry/formations.js";
import { FC27_RULESET } from "../chemistry/rules.js";
import type { ChemistryProfile, Formation } from "../chemistry/types.js";
import { enrichPlayer, type EnrichedPlayer } from "../enrichment/enrich.js";
import type { MetadataCatalog } from "../metadata/catalog.js";
import { LocalFileProvider } from "../providers/localFile.js";
import { getScoringProfile, SCORING_PROFILES } from "../scoring/profiles.js";
import {
  SCORING_POSITIONS,
  type ScoringCard,
  type ScoringMode,
  type ScoringPosition,
  type ScoringProfile,
} from "../scoring/types.js";
import { recommendStyles } from "../scoring/styleRecommendations.js";
import {
  buildScoringReference,
  inferredPlayStyleMap,
  type ScoringReference,
} from "../enrichment/scoringReference.js";
import { withDetailedReference } from "../scoring/faceModel.js";
import {
  CHEMISTRY_LEVELS,
  ChemistryStyleTableSchema,
  styleProblems,
  type ChemistryStyleTable,
} from "../scoring/chemistryStyles.js";
import { scoreBreakdown } from "./scoreBreakdown.js";
import { isCompleteSnapshot, type ClubSnapshot } from "../snapshots/snapshot.js";
import { SnapshotNotFoundError, SnapshotStore } from "../snapshots/store.js";
import { syncToStore } from "../sync/sync.js";
import type { RecommendedLineup } from "../optimizer/types.js";
import type {
  ClubCardDto,
  ClubDto,
  DeclaredClassification,
  DisplayLineupDto,
  ImportResultDto,
  InspectDto,
  JobDto,
  LineupMetricsDto,
  LineupSlotRef,
  MetaDto,
  OptimizationViewDto,
  OptimizeRequestDto,
  PreferencesDto,
  ProfileDto,
  RecentOptimizationDto,
  ResultLineupDto,
  ResultRecordDto,
  ResultSummaryDto,
  SavedSquadDto,
  SavedSquadSummaryDto,
  SnapshotsDto,
  StatusDto,
  ScoringReferenceSummaryDto,
  ChemistryStylesSummaryDto,
  PlayerStylesDto,
  MarketCandidateDto,
  MarketKind,
  MarketSummaryDto,
  SavedTransferPlanDto,
  SavedTransferPlanSummaryDto,
  TransferRequestDto,
  TransferViewDto,
} from "./api.js";
import { buildCards, buildOverview, loadLocalCatalog, snapshotSummary } from "./club.js";
import { BusyError, JobManager, type JobManagerOptions, type JobRecord } from "./jobs.js";
import {
  applyReplacement,
  displayEdited,
  displayFromSolver,
  evaluate,
  inspect,
  LineupRequestError,
  replaySteps,
  slotsOf,
  type LineupContext,
  type ReplacementRules,
  type SlotInspection,
} from "./lineupService.js";
import {
  AppState,
  isValidResultId,
  MAX_BUDGET_MS,
  PreferencesSchema,
  type StoredTransferPlan,
  type ResultScoring,
  type StoredResult,
  type StoredSquad,
} from "./state.js";
import {
  EditRequestSchema,
  formatZodError,
  ImportRequestSchema,
  InspectRequestSchema,
  JOB_ID,
  LineupRequestSchema,
  OptimizeRequestSchema,
  RankRequestSchema,
  ResultInspectRequestSchema,
  SaveSquadRequestSchema,
  SNAPSHOT_ID,
  StylesRequestSchema,
  DemoMarketRequestSchema,
  SaveTransferPlanRequestSchema,
  TransferRequestSchema,
} from "./validation.js";
import { styleRecommendationDto } from "./styles.js";
import type { JobInput } from "./workerProtocol.js";
import { generateDemoMarket } from "../transfers/demoMarket.js";
import {
  candidateOptimizerCards,
  candidateProfile,
  DEFAULT_MAX_PRICE_AGE_HOURS,
  MARKET_PLATFORMS,
  QUOTE_QUALITIES,
  REAL_MARKET_DEFAULTS,
  selectMarket,
  SPECIAL_POLICIES,
  type AcceptedCandidate,
  type QuoteQuality,
  type SpecialPolicy,
  type MarketPlatform,
  type MarketSelection,
} from "../transfers/market.js";
import { FRONTIER_BUDGETS } from "../transfers/plan.js";
import type { z } from "zod";

export class HttpError extends Error {
  override readonly name = "HttpError";
  constructor(
    readonly status: number,
    message: string,
    readonly details: readonly string[] = [],
  ) {
    super(message);
  }
}

export const LIVE_SYNC_MESSAGE =
  "Only local imports are supported. Automatic sync is pending an authorized integration; " +
  "this app never contacts EA or FUT.GG and never asks for credentials.";

function parse<S extends z.ZodType>(schema: S, body: unknown): z.infer<S> {
  const r = schema.safeParse(body);
  if (!r.success) throw new HttpError(400, "Invalid request.", formatZodError(r.error));
  return r.data;
}

function profileDto(p: ScoringProfile): ProfileDto {
  return { id: p.id, version: p.version, name: p.name, description: p.description };
}

const RULESET = { id: FC27_RULESET.id, version: FC27_RULESET.version } as const;

interface ClubView {
  readonly snapshot: ClubSnapshot;
  readonly cards: readonly ClubCardDto[];
  readonly byId: ReadonlyMap<number, ClubCardDto>;
  readonly enriched: readonly EnrichedPlayer[];
  readonly mode: ScoringMode;
  /** The tactical profile with the scoring reference attached (enhanced modes). */
  readonly profile: ScoringProfile;
  readonly reference: ScoringReference | null;
  /** The scoring cards the club scores were computed from (shared with lineups and the solver). */
  readonly scoringCards: ReadonlyMap<number, ScoringCard>;
  /** The chemistry-style table the scoring cards carry (null: none). */
  readonly styles: ChemistryStyleTable | null;
}

/** Where the local chemistry-style table is read from (written by `fc27-club chemistry-styles --out`). */
export const CHEMISTRY_STYLES_FILE = "chemistry-styles.json";

export const NO_CHEMISTRY_STYLES =
  "The chemistry-adjusted objective needs the local chemistry-style table (data/chemistry-styles.json, " +
  "created offline with `fc27-club chemistry-styles <saved response> --out data/chemistry-styles.json`). " +
  "Every other objective is unaffected.";

/** Coverage and freshness of an imported real market's accepted candidates. */
function realImportSummary(
  raw: unknown,
  m: MarketSelection,
): NonNullable<MarketSummaryDto["realImport"]> {
  const meta = typeof raw === "object" && raw !== null && "import" in raw ? raw.import : null;
  const imp =
    typeof meta === "object" && meta !== null
      ? (meta as { importId?: unknown; importedAt?: unknown; requestsMade?: unknown })
      : {};
  const times = m.accepted.map((a) => a.candidate.price.observedAt).sort();
  const priceSources: Record<string, number> = {};
  for (const a of m.accepted) {
    const k = a.candidate.price.source ?? "unrecorded";
    priceSources[k] = (priceSources[k] ?? 0) + 1;
  }
  return {
    importId: typeof imp.importId === "string" ? imp.importId : "unknown",
    importedAt: typeof imp.importedAt === "string" ? imp.importedAt : "unknown",
    requestsMade: typeof imp.requestsMade === "number" ? imp.requestsMade : 0,
    oldestQuoteAt: times[0] ?? null,
    newestQuoteAt: times[times.length - 1] ?? null,
    priceSources,
    listPriceOnly: m.accepted.filter((a) => a.candidate.price.exact === false).length,
    primaryOnlyPositions: m.accepted.filter((a) => a.candidate.positionsEvidence === "primary-only")
      .length,
    withoutDetail: m.accepted.filter((a) => a.candidate.detailed === null).length,
    // Icon, hero, and promo cards (whose type the provider's group does not settle).
    providerSpecial: m.accepted.filter(
      (a) =>
        a.candidate.classification.basis === "provider" &&
        a.candidate.classification.value !== "standard",
    ).length,
  };
}

function stylesSummary(t: ChemistryStyleTable): ChemistryStylesSummaryDto {
  return {
    id: t.id,
    provider: t.source.provider,
    providerVersion: t.source.providerVersion,
    retrievedAt: t.source.retrievedAt,
    styles: t.styles.length,
    evidence: t.evidence,
  };
}

export const SCORING_MODE_INFO: MetaDto["scoringModes"] = [
  {
    id: "baseline",
    name: "Baseline",
    description: "Face attributes only. The established default.",
  },
  {
    id: "enhanced-conservative",
    name: "Enhanced conservative",
    description:
      "Adds the detailed-attribute mix for cards whose provider attributes are consistent with the owned card. No PlayStyle or role points.",
  },
  {
    id: "enhanced-experimental",
    name: "Enhanced experimental",
    description:
      "Also adds PlayStyle points through INFERRED code mappings (not verified in-game).",
  },
];

function referenceSummary(r: ScoringReference): ScoringReferenceSummaryDto {
  return {
    id: r.id,
    createdAt: r.createdAt,
    snapshotId: r.source.snapshotId,
    consistencyCheckedCards: r.source.consistencyCheckedCards,
    inferenceCards: r.source.inferenceCards,
    inferredPlayStyleMappings: r.playStyles.mappings.length,
  };
}

const SCORING_POSITION_SET: ReadonlySet<string> = new Set(SCORING_POSITIONS);

function scoringOf(r: StoredResult): ResultScoring {
  return r.scoring ?? { mode: "baseline", referenceId: null };
}

type Declarations = Readonly<Record<string, DeclaredClassification>>;

/** Same snapshot, formation(s), hard constraints, manager and declarations ⇒ comparable chemistry. */
function chemistryScope(r: StoredResult): string {
  if (!r.classifications) return `unknown:${r.id}`; // older record: never matches another
  const st = r.settings;
  const num = (xs: readonly number[]) => [...xs].sort((a, b) => a - b);
  const key = JSON.stringify([
    r.snapshotId,
    [...st.formationIds].sort(),
    num(st.lockedItems),
    num(st.excludedItems),
    st.positionLocks.map((l) => `${l.slotId}=${String(l.itemId)}`).sort(),
    st.includeActiveLoans,
    st.strictChemistry,
    st.manager,
    Object.entries(r.classifications).sort(([a], [b]) => a.localeCompare(b)),
  ]);
  return createHash("sha256").update(key).digest("hex").slice(0, 16);
}

function scopeText(st: OptimizeRequestDto): string {
  const parts = [
    st.formationIds.join(", "),
    st.includeActiveLoans ? "active loans allowed" : "loans excluded",
  ];
  const n = st.lockedItems.length + st.excludedItems.length + st.positionLocks.length;
  parts.push(
    n === 0
      ? "no locks or exclusions"
      : `${String(st.lockedItems.length)} locked, ${String(st.positionLocks.length)} slot-locked, ${String(st.excludedItems.length)} excluded`,
  );
  if (st.strictChemistry) parts.push("declared classifications only");
  if (st.manager) parts.push("with a manager");
  return parts.join(" · ");
}

interface JobContext {
  readonly settings: OptimizeRequestDto;
  readonly snapshotId: string;
  readonly profile: ScoringProfile;
  readonly mode: ScoringMode;
  readonly reference: ScoringReference | null;
  /** Chemistry-adjusted runs: the frozen style table (null otherwise). */
  readonly styles: ChemistryStyleTable | null;
  readonly classifications: Declarations;
  view: Promise<OptimizationViewDto> | null;
}

interface TransferContext {
  readonly settings: TransferRequestDto & { readonly snapshotId: string };
  readonly snapshotId: string;
  readonly profile: ScoringProfile;
  readonly mode: ScoringMode;
  readonly reference: ScoringReference | null;
  readonly styles: ChemistryStyleTable | null;
  readonly market: MarketSummaryDto;
  /** Accepted candidates in solver-key order (key = -(index + 1)). */
  readonly accepted: readonly AcceptedCandidate[];
  view: Promise<TransferViewDto> | null;
}

export interface AppOptions {
  readonly dataDir: string;
  readonly jobs: Omit<JobManagerOptions, "onFinished">;
  readonly now?: () => Date;
}

interface SnapshotName {
  readonly name: string | null;
  readonly shortName: string | null;
  readonly rating: number;
}

export class App {
  readonly store: SnapshotStore;
  readonly state: AppState;
  readonly jobs: JobManager;
  readonly #dataDir: string;
  readonly #now: () => Date;
  #catalog: Promise<MetadataCatalog> | null = null;
  /** Verified names per snapshot (exact card version), for cards stored without one. */
  readonly #snapshotNames = new Map<string, Promise<ReadonlyMap<number, SnapshotName>>>();
  #activeReference: Promise<ScoringReference> | null = null;
  #importing = false;
  readonly #clubCache = new Map<string, ClubView>();
  readonly #jobCtx = new Map<string, JobContext>();
  readonly #transferCtx = new Map<string, TransferContext>();
  /** Pending result writes, so a read right after a job finishes sees the record. */
  readonly #persisting = new Map<string, Promise<void>>();
  /** Serializes read-modify-write of result records (edits, undo, restore). */
  #resultQueue: Promise<unknown> = Promise.resolve();

  constructor(options: AppOptions) {
    this.#dataDir = options.dataDir;
    this.#now = options.now ?? (() => new Date());
    this.store = new SnapshotStore(join(options.dataDir, "snapshots"));
    this.state = new AppState(options.dataDir);
    this.jobs = new JobManager({
      ...options.jobs,
      onFinished: (job) => {
        void this.#onJobFinished(job);
      },
    });
  }

  // --- status and metadata ---------------------------------------------------------

  async status(): Promise<StatusDto> {
    const { snapshots } = await this.store.list();
    const latest = snapshots.at(-1);
    const latestComplete = snapshots.filter(isCompleteSnapshot).at(-1);
    return {
      liveSync: { available: false, message: LIVE_SYNC_MESSAGE },
      hasClub: snapshots.some((x) => x.outcome === "succeeded"),
      latest: latest ? snapshotSummary(latest) : null,
      latestComplete: latestComplete ? snapshotSummary(latestComplete) : null,
      snapshotCount: snapshots.length,
      solver: {
        worker: this.jobs.state(),
        highsAvailable: this.jobs.highsInfo.available,
        activeJobId: this.jobs.activeJobId(),
      },
      chemistryStyles: await this.#localStyles().then(
        (r) => ("table" in r ? stylesSummary(r.table) : null),
        () => null,
      ),
    };
  }

  /** The local chemistry-style table, validated (fail-closed), or why it is unusable. */
  async #localStyles(): Promise<{ table: ChemistryStyleTable } | { problem: string }> {
    let text: string;
    try {
      text = await readFile(join(this.#dataDir, CHEMISTRY_STYLES_FILE), "utf8");
    } catch {
      return { problem: NO_CHEMISTRY_STYLES };
    }
    let data: unknown;
    try {
      data = JSON.parse(text) as unknown;
    } catch {
      return { problem: "The local chemistry-style table is not valid JSON." };
    }
    const parsed = ChemistryStyleTableSchema.safeParse(data);
    if (!parsed.success) return { problem: "The local chemistry-style table is invalid." };
    const problems = parsed.data.styles.flatMap((st) => styleProblems(st));
    if (problems.length > 0)
      return { problem: `The local chemistry-style table was rejected: ${problems.join("; ")}.` };
    return { table: parsed.data };
  }

  /**
   * The style table for a chemistry-adjusted context: the frozen one a result
   * names, or else the local table, which is frozen (by content id) on first
   * use so results never move when the local file changes.
   */
  async #chemistryStyles(
    id?: string | null,
    context: "result" | "inspection" = "result",
  ): Promise<ChemistryStyleTable> {
    if (id) {
      const t = await this.state.getChemistryStyles(id);
      if (t) return t;
      if (context === "result")
        // A result keeps its own frozen table; another table is never substituted.
        throw new HttpError(
          409,
          `The chemistry-style table ${id} this lineup was generated with is missing, so it cannot be re-evaluated.`,
        );
      // Standalone inspection: the named table may simply not be frozen yet. The
      // id is a content hash, so the validated local table with that id IS it.
      const local = await this.#localStyles();
      if ("table" in local && local.table.id === id) {
        await this.state.saveChemistryStyles(local.table);
        return local.table;
      }
      throw new HttpError(
        409,
        "table" in local
          ? `The chemistry-style table ${id} is no longer the local table (now ${local.table.id}). Reopen the player to use the current table.`
          : `The chemistry-style table ${id} is not available. ${local.problem}`,
      );
    }
    const local = await this.#localStyles();
    if ("problem" in local) throw new HttpError(409, local.problem);
    await this.state.saveChemistryStyles(local.table);
    return local.table;
  }

  meta(): MetaDto {
    return {
      formations: FORMATIONS.map((f) => ({
        id: f.id,
        verification: f.verification,
        notes: f.notes ?? null,
        slots: f.slots.map((s) => ({ id: s.id, position: s.position })),
      })),
      profiles: SCORING_PROFILES.map(profileDto),
      scoringModes: SCORING_MODE_INFO,
      ruleset: RULESET,
    };
  }

  async snapshots(): Promise<SnapshotsDto> {
    const { snapshots, problems } = await this.store.list();
    return {
      snapshots: snapshots.map(snapshotSummary).reverse(),
      problems: problems.map((p) => p.file),
    };
  }

  // --- club ------------------------------------------------------------------------

  async #resolveSnapshot(id: string | null): Promise<ClubSnapshot> {
    if (id !== null) {
      if (!SNAPSHOT_ID.test(id)) throw new HttpError(400, "Invalid snapshot ID.");
      try {
        return await this.store.load(id);
      } catch (err) {
        if (err instanceof SnapshotNotFoundError) throw new HttpError(404, "Snapshot not found.");
        throw err;
      }
    }
    const { snapshots } = await this.store.list();
    const pick =
      snapshots.filter(isCompleteSnapshot).at(-1) ??
      snapshots.filter((s) => s.outcome === "succeeded").at(-1);
    if (!pick) throw new HttpError(404, "No club has been imported yet.");
    return this.store.load(pick.id);
  }

  #mode(value: string | null): ScoringMode {
    if (value === null) return "baseline";
    const m = SCORING_MODE_INFO.find((x) => x.id === value);
    if (!m) throw new HttpError(400, `Unknown scoring mode "${value}".`);
    return m.id;
  }

  #profile(id: string): ScoringProfile {
    const p = getScoringProfile(id);
    if (!p) throw new HttpError(400, `Unknown tactical profile "${id}".`);
    return p;
  }

  /**
   * The scoring reference for an enhanced mode: the one a stored result names,
   * or else the active reference. The first enhanced request with no active
   * reference builds one from the latest complete snapshot and FREEZES it; it
   * is never rebuilt implicitly, so imports do not move enhanced scores.
   */
  async #reference(
    mode: ScoringMode,
    referenceId?: string | null,
  ): Promise<ScoringReference | null> {
    if (mode === "baseline") return null;
    if (referenceId) {
      const r = await this.state.getReference(referenceId);
      if (!r)
        throw new HttpError(
          409,
          `The scoring reference ${referenceId} this result was generated with is missing, so it cannot be re-evaluated.`,
        );
      return r;
    }
    this.#activeReference ??= this.#loadOrFreezeReference();
    try {
      return await this.#activeReference;
    } catch (err) {
      this.#activeReference = null;
      throw err;
    }
  }

  async #loadOrFreezeReference(): Promise<ScoringReference> {
    const active = await this.state.activeReference();
    if (active) return active;
    const snapshot = await this.#resolveSnapshot(null);
    this.#catalog ??= loadLocalCatalog(this.#dataDir);
    const catalog = await this.#catalog;
    const enriched = snapshot.players.map((p) => enrichPlayer(p, catalog));
    const ref = buildScoringReference(snapshot.id, snapshot.players, enriched, this.#now());
    if (ref.source.consistencyCheckedCards === 0)
      throw new HttpError(
        409,
        "Enhanced scoring needs local card metadata with detailed attributes; none of this club's cards have any. Baseline scoring is unaffected.",
      );
    await this.state.saveReference(ref);
    await this.state.setActiveReference(ref.id);
    return ref;
  }

  async #clubView(
    snapshotId: string | null,
    base: ScoringProfile,
    mode: ScoringMode = "baseline",
    reference: ScoringReference | null = null,
    styles: ChemistryStyleTable | null = null,
  ): Promise<ClubView> {
    const snapshot = await this.#resolveSnapshot(snapshotId);
    const prefs = await this.state.preferences();
    const key = JSON.stringify([
      snapshot.id,
      base.id,
      mode,
      reference?.id ?? null,
      styles?.id ?? null,
      prefs,
    ]);
    const hit = this.#clubCache.get(key);
    if (hit) return hit;
    if (mode !== "baseline" && !reference)
      throw new Error("Internal error: an enhanced mode needs a scoring reference.");
    this.#catalog ??= loadLocalCatalog(this.#dataDir);
    const catalog = await this.#catalog;
    const profile = mode === "baseline" ? base : withDetailedReference(base, reference?.detailed);
    const inferredPlayStyles =
      mode === "enhanced-experimental" && reference ? inferredPlayStyleMap(reference) : undefined;
    const { cards, enriched, scoringCards } = buildCards(snapshot, catalog, {
      profile,
      prefs,
      mode,
      ...(inferredPlayStyles ? { inferredPlayStyles } : {}),
      ...(styles ? { chemistryStyles: styles } : {}),
    });
    const view: ClubView = {
      snapshot,
      cards,
      enriched,
      byId: new Map(cards.map((c) => [c.itemId, c])),
      mode,
      profile,
      reference,
      scoringCards,
      styles,
    };
    if (this.#clubCache.size >= 8) this.#clubCache.clear();
    this.#clubCache.set(key, view);
    return view;
  }

  async club(
    snapshotId: string | null,
    profileId: string,
    modeParam: string | null = null,
  ): Promise<ClubDto> {
    const profile = this.#profile(profileId);
    const mode = this.#mode(modeParam);
    const reference = await this.#reference(mode);
    const local = await this.#localStyles();
    const v = await this.#clubView(
      snapshotId,
      profile,
      mode,
      reference,
      "table" in local ? local.table : null,
    );
    return {
      snapshot: snapshotSummary(v.snapshot),
      profileId: profile.id,
      scoringMode: mode,
      scoringReference: reference ? referenceSummary(reference) : null,
      cards: v.cards,
      overview: buildOverview(v.snapshot, v.cards, v.enriched),
    };
  }

  async importClub(body: unknown): Promise<ImportResultDto> {
    const req = parse(ImportRequestSchema, body);
    if (this.#importing) throw new HttpError(409, "Another import is in progress.");
    this.#importing = true;
    try {
      const provider = new LocalFileProvider({
        paths: [req.fileName],
        // The uploaded text stands in for the file; no filesystem path is read.
        readFile: () => Promise.resolve(req.content),
      });
      const run = await syncToStore(
        provider,
        this.store,
        req.expectedTotal === null ? {} : { expectedTotal: req.expectedTotal },
        { now: this.#now },
      );
      const s = run.snapshot;
      const errors = [
        ...(s.error ? [s.error.message] : []),
        ...s.diagnostics
          .filter((d) => d.severity === "error")
          .slice(0, 10)
          .map((d) => `${d.code}: ${d.message}`),
      ];
      return {
        snapshot: snapshotSummary(s),
        outcome: s.outcome,
        imported: s.players.length,
        rejected: s.rejectedItemIds.length,
        errors,
      };
    } finally {
      this.#importing = false;
    }
  }

  // --- preferences -----------------------------------------------------------------

  preferences(): Promise<PreferencesDto> {
    return this.state.preferences();
  }

  async savePreferences(body: unknown): Promise<PreferencesDto> {
    const p = parse(PreferencesSchema, body);
    const both = p.locked.filter((id) => p.excluded.includes(id));
    if (both.length > 0) throw new HttpError(400, "A card cannot be both locked and excluded.");
    const seen = new Set<string>();
    for (const l of p.positionLocks) {
      if (p.excluded.includes(l.itemId))
        throw new HttpError(400, "A card cannot be both locked to a slot and excluded.");
      for (const key of [
        `${l.formationId}|slot|${l.slotId}`,
        `${l.formationId}|item|${String(l.itemId)}`,
      ]) {
        if (seen.has(key))
          throw new HttpError(400, `Conflicting position locks in ${l.formationId}.`);
        seen.add(key);
      }
    }
    return this.state.savePreferences(p);
  }

  #declared(prefs: Pick<PreferencesDto, "classifications">): Map<number, ChemistryProfile> {
    return new Map(
      Object.entries(prefs.classifications).map(([id, c]) => [
        Number(id),
        { classification: c, basis: "declared" as const },
      ]),
    );
  }

  // --- optimization ----------------------------------------------------------------

  async optimize(body: unknown): Promise<JobDto> {
    const req = parse(OptimizeRequestSchema, body);
    if (req.objective === "chemistry-adjusted" && req.chemistryWeight !== 0)
      throw new HttpError(
        400,
        "The chemistry-adjusted objective has no chemistry weight (chemistry acts through the style boosts); send chemistryWeight 0 and use minChemistry for a requirement.",
      );
    if (req.objective !== "chemistry-adjusted" && req.stylePolicy !== "equipped")
      throw new HttpError(
        400,
        "Optimizing chemistry styles applies only to the chemistry-adjusted objective.",
      );
    const profile = this.#profile(req.profileId);
    const formations: Formation[] = req.formationIds.map((id) => {
      const f = getFormation(id);
      if (!f) throw new HttpError(400, `Unknown formation "${id}".`);
      if (f.verification !== "verified" && !req.allowUnverified)
        throw new HttpError(
          400,
          `Formation ${id} has an unverified (${f.verification}) layout. Enable unverified formations to use it.`,
        );
      return f;
    });
    const snapshot = await this.#resolveSnapshot(req.snapshotId);
    const prefs = await this.state.preferences();
    const mode = req.scoringMode;
    const reference = await this.#reference(mode);
    const styles = req.objective === "chemistry-adjusted" ? await this.#chemistryStyles() : null;
    const scoring =
      mode === "baseline" && !styles
        ? {}
        : await (async () => {
            const view = await this.#clubView(snapshot.id, profile, mode, reference, styles);
            return {
              scoringMode: mode,
              scoringCards: [...view.scoringCards],
              ...(view.profile.detailedReference
                ? { detailedReference: view.profile.detailedReference }
                : {}),
            };
          })();
    const input: JobInput = {
      ...scoring,
      ...(styles ? { chemistryStyles: styles, stylePolicy: req.stylePolicy } : {}),
      players: snapshot.players,
      classifications: Object.entries(prefs.classifications).map(
        ([id, c]) => [Number(id), c] as const,
      ),
      formations,
      profileId: profile.id,
      objective: req.objective,
      chemistryWeight: req.chemistryWeight,
      minChemistry: req.minChemistry,
      loanPolicy: req.includeActiveLoans ? "active" : "exclude",
      lockedItems: req.lockedItems,
      excludedItems: req.excludedItems,
      positionLocks: req.positionLocks,
      managers: [req.manager],
      count: req.count,
      timeLimitMs: req.timeLimitMs,
      strictChemistry: req.strictChemistry,
      club: {
        observed: snapshot.completeness.observed,
        expectedTotal: snapshot.completeness.expectedTotal,
      },
      nowEpochSeconds: Math.floor(this.#now().getTime() / 1000),
    };
    let job: JobRecord;
    try {
      job = this.jobs.submit(input);
    } catch (err) {
      if (err instanceof BusyError) throw new HttpError(409, err.message);
      throw err;
    }
    this.#jobCtx.set(job.id, {
      settings: { ...req, snapshotId: snapshot.id },
      snapshotId: snapshot.id,
      profile,
      mode,
      reference,
      styles,
      classifications: { ...prefs.classifications },
      view: null,
    });
    for (const id of this.#jobCtx.keys()) {
      if (!this.jobs.get(id)) this.#jobCtx.delete(id);
    }
    return this.#jobDto(job);
  }

  async job(id: string): Promise<JobDto> {
    if (!JOB_ID.test(id)) throw new HttpError(400, "Invalid job ID.");
    const job = this.jobs.get(id);
    if (!job) throw new HttpError(404, "Job not found (jobs are kept in memory only).");
    return this.#jobDto(job);
  }

  async cancel(id: string): Promise<JobDto> {
    if (!JOB_ID.test(id)) throw new HttpError(400, "Invalid job ID.");
    const job = this.jobs.cancel(id);
    if (!job) throw new HttpError(404, "Job not found.");
    return this.#jobDto(job);
  }

  // --- transfers (Phase 7A) --------------------------------------------------------

  /** The local market dataset checked against the club and a policy (fail-closed). */
  async #market(
    snapshot: ClubSnapshot,
    o: {
      readonly kind: MarketKind;
      readonly platform: MarketPlatform;
      readonly maxPriceAgeHours: number;
      readonly stale: "flag" | "exclude";
      readonly quoteQuality: QuoteQuality;
      readonly special: SpecialPolicy;
    },
  ): Promise<{ summary: MarketSummaryDto; selection: MarketSelection | null }> {
    const { kind, platform, maxPriceAgeHours, stale } = o;
    const evaluatedAt = this.#now();
    const policyFields = {
      quoteQuality: o.quoteQuality,
      specialPolicy: o.special,
      evaluatedAt: evaluatedAt.toISOString(),
    };
    const empty = (problem: string): { summary: MarketSummaryDto; selection: null } => ({
      summary: {
        ...policyFields,
        emptyReason: null,
        kind,
        realImport: null,
        available: false,
        problem,
        synthetic: false,
        source: null,
        generatedAt: null,
        platform,
        total: 0,
        accepted: 0,
        staleAccepted: 0,
        rejected: 0,
        rejectedExamples: [],
        otherPlatform: 0,
        excludedStale: 0,
        alreadyOwned: 0,
        maxPriceAgeHours,
        stalePolicy: stale,
      },
      selection: null,
    });
    const stored = await this.state.market(kind);
    if (stored.state === "missing")
      return empty(
        kind === "real"
          ? "No imported real market. Import one with the command-line tool (fc27-club datafluxor-market-import); the website never contacts the provider."
          : "No market data. Generate the demonstration market (fictional players and prices) to try transfers.",
      );
    if (stored.state === "invalid") return empty("The local market file is not valid JSON.");
    const raw = stored.data;
    const r = selectMarket(
      raw,
      {
        platform,
        maxPriceAgeHours,
        stale,
        nowEpochMs: evaluatedAt.getTime(),
        quoteQuality: o.quoteQuality,
        special: o.special,
      },
      {
        resourceIds: new Set(snapshot.players.map((p) => p.resourceId)),
        assetIds: new Set(snapshot.players.map((p) => p.assetId)),
      },
    );
    if (!r.ok)
      return empty(`The local market file is invalid: ${r.problems.slice(0, 3).join("; ")}`);
    const m = r.market;
    // Demonstration and real markets never stand in for each other.
    if (kind === "demo" && !m.synthetic)
      return empty("The demonstration market file does not hold demonstration data.");
    if (kind === "real" && m.synthetic)
      return empty("The real market file holds demonstration data; it is not used as real data.");
    const realImport = kind === "real" ? realImportSummary(raw, m) : null;
    const generatedAt =
      typeof raw === "object" &&
      raw !== null &&
      "generatedAt" in raw &&
      typeof raw.generatedAt === "string"
        ? raw.generatedAt
        : null;
    const rejectedReasons: Record<string, number> = {};
    for (const r of m.rejected)
      for (const why of r.reasons) rejectedReasons[why] = (rejectedReasons[why] ?? 0) + 1;
    const hoursText =
      maxPriceAgeHours < 1
        ? `${String(Math.round(maxPriceAgeHours * 60))} minutes`
        : `${String(maxPriceAgeHours)} hours`;
    const emptyReason =
      kind === "real" && m.accepted.length === 0
        ? `No usable real-market candidate on ${platform} under the current settings: ` +
          `${String(m.excludedStale)} with quotes older than ${hoursText}, ` +
          `${String(m.excludedInexact)} priced only by a players-list price, ` +
          `${String(m.excludedSpecial)} with an unresolved special card type, ` +
          `${String(m.rejected.length)} rejected, ${String(m.alreadyOwned.length)} already owned. ` +
          "Nothing is planned: stale or demonstration prices are never used instead. Import fresh quotes with the command-line tool, or for offline research allow older quotes (they are labelled stale)."
        : null;
    return {
      summary: {
        ...policyFields,
        emptyReason,
        excludedInexact: m.excludedInexact,
        excludedSpecial: m.excludedSpecial,
        rejectedReasons,
        kind,
        realImport,
        available: true,
        problem: null,
        synthetic: m.synthetic,
        source: m.source,
        generatedAt,
        platform,
        total:
          m.accepted.length +
          m.rejected.length +
          m.otherPlatform +
          m.excludedStale +
          m.excludedInexact +
          m.excludedSpecial +
          m.alreadyOwned.length,
        accepted: m.accepted.length,
        staleAccepted: m.accepted.filter((a) => a.stale).length,
        rejected: m.rejected.length,
        rejectedExamples: m.rejected.slice(0, 5),
        otherPlatform: m.otherPlatform,
        excludedStale: m.excludedStale,
        alreadyOwned: m.alreadyOwned.length,
        maxPriceAgeHours,
        stalePolicy: stale,
      },
      selection: m,
    };
  }

  async marketSummary(query: URLSearchParams): Promise<MarketSummaryDto> {
    const platform = query.get("platform") ?? "console";
    if (!(MARKET_PLATFORMS as readonly string[]).includes(platform))
      throw new HttpError(400, "Unknown market platform.");
    const kind = query.get("market") ?? "demo";
    if (kind !== "demo" && kind !== "real")
      throw new HttpError(400, 'market must be "demo" or "real".');
    // Each market has its own defaults: the provider's 15-minute freshness,
    // stale quotes excluded and per-card reads only for a real market.
    const real = kind === "real";
    const hours = Number(
      query.get("maxPriceAgeHours") ??
        (real ? REAL_MARKET_DEFAULTS.maxPriceAgeHours : DEFAULT_MAX_PRICE_AGE_HOURS),
    );
    if (!Number.isFinite(hours) || hours < 1 / 60 || hours > 24 * 365)
      throw new HttpError(400, "maxPriceAgeHours must be between 1 minute and 8760 hours.");
    const stale = query.get("stalePolicy") ?? (real ? REAL_MARKET_DEFAULTS.stale : "flag");
    if (stale !== "flag" && stale !== "exclude")
      throw new HttpError(400, 'stalePolicy must be "flag" or "exclude".');
    const quoteQuality = query.get("quoteQuality") ?? REAL_MARKET_DEFAULTS.quoteQuality;
    if (!(QUOTE_QUALITIES as readonly string[]).includes(quoteQuality))
      throw new HttpError(400, 'quoteQuality must be "per-card" or "any".');
    const special = query.get("specialPolicy") ?? "assume-standard";
    if (!(SPECIAL_POLICIES as readonly string[]).includes(special))
      throw new HttpError(400, 'specialPolicy must be "assume-standard" or "exclude".');
    const snapshot = await this.#resolveSnapshot(query.get("snapshotId"));
    return (
      await this.#market(snapshot, {
        kind,
        platform: platform as MarketPlatform,
        maxPriceAgeHours: hours,
        stale,
        quoteQuality: quoteQuality as QuoteQuality,
        special: special as SpecialPolicy,
      })
    ).summary;
  }

  /**
   * Writes the synthetic demonstration market (fictional players, generated
   * prices) to the local, git-ignored market file. It never replaces a market
   * file that is not itself synthetic.
   */
  async demoMarket(body: unknown): Promise<MarketSummaryDto> {
    const req = parse(DemoMarketRequestSchema, body);
    const existing = await this.state.market("demo");
    const data = existing.state === "ok" ? existing.data : null;
    if (
      existing.state !== "missing" &&
      !(typeof data === "object" && data !== null && "synthetic" in data && data.synthetic === true)
    )
      throw new HttpError(
        409,
        "A market file that is not demonstration data (or is unreadable) exists; it is never overwritten with demonstration data.",
      );
    const snapshot = await this.#resolveSnapshot(req.snapshotId);
    const seen = new Set<string>();
    const affiliations = snapshot.players
      .map((p) => p.affiliation)
      .filter((a) => {
        const k = `${String(a.clubId)}|${String(a.leagueId)}|${String(a.nationId)}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
    const now = this.#now().getTime();
    await this.state.saveMarket(
      generateDemoMarket({
        seed: 27,
        size: req.size,
        nowEpochMs: now,
        platform: req.platform,
        affiliations,
      }),
    );
    return (
      await this.#market(snapshot, {
        kind: "demo",
        platform: req.platform,
        maxPriceAgeHours: DEFAULT_MAX_PRICE_AGE_HOURS,
        stale: "flag",
        quoteQuality: "any",
        special: "assume-standard",
      })
    ).summary;
  }

  async transfers(body: unknown): Promise<JobDto> {
    const req = parse(TransferRequestSchema, body);
    if (req.objective === "chemistry-adjusted" && req.chemistryWeight !== 0)
      throw new HttpError(
        400,
        "The chemistry-adjusted objective has no chemistry weight; send chemistryWeight 0.",
      );
    if (req.objective !== "chemistry-adjusted" && req.stylePolicy !== "equipped")
      throw new HttpError(
        400,
        "Optimizing chemistry styles applies only to the chemistry-adjusted objective.",
      );
    if (req.lockedItems.some((id) => req.excludedItems.includes(id)))
      throw new HttpError(400, "A card cannot be both locked and excluded.");
    if (req.task === "plan" && req.timeLimitMs > MAX_BUDGET_MS)
      throw new HttpError(
        400,
        `A single transfer plan may search for at most ${String(MAX_BUDGET_MS / 1000)} s; only a budget frontier may run longer.`,
      );
    const profile = this.#profile(req.profileId);
    const formation = getFormation(req.formationId);
    if (!formation) throw new HttpError(400, `Unknown formation "${req.formationId}".`);
    if (formation.verification !== "verified" && !req.allowUnverified)
      throw new HttpError(
        400,
        `Formation ${req.formationId} has an unverified layout. Enable unverified formations to use it.`,
      );
    const snapshot = await this.#resolveSnapshot(req.snapshotId);
    const prefs = await this.state.preferences();
    const mode = req.scoringMode;
    // The frozen reference and style table are reused as they are: candidates
    // never rebuild them.
    const reference = await this.#reference(mode);
    const styles = req.objective === "chemistry-adjusted" ? await this.#chemistryStyles() : null;
    const market = await this.#market(snapshot, {
      kind: req.market,
      platform: req.platform,
      maxPriceAgeHours: req.maxPriceAgeHours,
      stale: req.stalePolicy,
      quoteQuality: req.quoteQuality,
      special: req.specialPolicy,
    });
    if (!market.selection) throw new HttpError(409, market.summary.problem ?? "No market data.");
    if (market.summary.emptyReason) throw new HttpError(409, market.summary.emptyReason);
    const inferred =
      mode === "enhanced-experimental" && reference ? inferredPlayStyleMap(reference) : undefined;
    const marketCards = candidateOptimizerCards(market.selection.accepted, {
      mode,
      ...(inferred ? { inferredPlayStyles: inferred } : {}),
      ...(styles ? { chemistryStyles: styles } : {}),
      priceBuffer: req.priceBufferPct / 100,
    });
    const scoring =
      mode === "baseline" && !styles
        ? {}
        : await (async () => {
            const view = await this.#clubView(snapshot.id, profile, mode, reference, styles);
            return {
              scoringMode: mode,
              scoringCards: [...view.scoringCards],
              ...(view.profile.detailedReference
                ? { detailedReference: view.profile.detailedReference }
                : {}),
            };
          })();
    const input: JobInput = {
      ...scoring,
      ...(styles ? { chemistryStyles: styles, stylePolicy: req.stylePolicy } : {}),
      players: snapshot.players,
      classifications: Object.entries(prefs.classifications).map(
        ([id, c]) => [Number(id), c] as const,
      ),
      formations: [formation],
      profileId: profile.id,
      objective: req.objective,
      chemistryWeight: req.chemistryWeight,
      minChemistry: req.minChemistry,
      loanPolicy: req.includeActiveLoans ? "active" : "exclude",
      lockedItems: req.lockedItems,
      excludedItems: req.excludedItems,
      positionLocks: [],
      managers: [req.manager],
      count: 1,
      timeLimitMs: req.timeLimitMs,
      strictChemistry: req.strictChemistry,
      club: {
        observed: snapshot.completeness.observed,
        expectedTotal: snapshot.completeness.expectedTotal,
      },
      nowEpochSeconds: Math.floor(this.#now().getTime() / 1000),
      transfer: {
        task: req.task,
        market: marketCards,
        budget: { coins: req.budget, maxPurchases: req.maxPurchases },
        priceBuffer: req.priceBufferPct / 100,
        frontierBudgets: req.task === "frontier" ? [...FRONTIER_BUDGETS, req.budget] : [],
      },
    };
    let job: JobRecord;
    try {
      job = this.jobs.submit(input);
    } catch (err) {
      if (err instanceof BusyError) throw new HttpError(409, err.message);
      throw err;
    }
    this.#transferCtx.set(job.id, {
      settings: { ...req, snapshotId: snapshot.id },
      snapshotId: snapshot.id,
      profile,
      mode,
      reference,
      styles,
      market: market.summary,
      accepted: market.selection.accepted,
      view: null,
    });
    for (const id of this.#transferCtx.keys()) {
      if (!this.jobs.get(id)) this.#transferCtx.delete(id);
    }
    return this.#jobDto(job);
  }

  async #transferView(job: JobRecord, ctx: TransferContext): Promise<TransferViewDto> {
    const run = job.transfer;
    if (!run) throw new Error("Internal error: no transfer run to view.");
    const club = await this.#clubView(
      ctx.snapshotId,
      ctx.profile,
      ctx.mode,
      ctx.reference,
      ctx.styles,
    );
    const plans = run.kind === "plan" ? [run.plan] : run.rows.map((f) => f.plan);
    const keys = new Set<number>();
    for (const pl of plans)
      for (const l of [pl.original, pl.proposed])
        for (const s of l?.slots ?? []) keys.add(s.itemId);
    const cards: Record<string, ClubCardDto> = {};
    const candidates: Record<string, MarketCandidateDto> = {};
    for (const key of keys) {
      if (key > 0) {
        const c = club.byId.get(key);
        if (c) cards[String(key)] = c;
        continue;
      }
      const a = ctx.accepted[-key - 1];
      if (!a) continue;
      const c = a.candidate;
      const profile = candidateProfile(c);
      candidates[String(key)] = {
        key,
        candidateId: c.candidateId,
        resourceId: c.resourceId,
        assetId: c.assetId,
        name: c.name,
        shortName: c.shortName,
        versionName: c.versionName,
        rating: c.rating,
        preferred: c.positions.preferred,
        eligible: c.positions.eligible,
        clubId: c.affiliation.clubId,
        leagueId: c.affiliation.leagueId,
        nationId: c.affiliation.nationId,
        classification: {
          value: c.classification.value,
          basis: c.classification.basis,
          applied: profile.classification !== "unknown",
        },
        price: {
          coins: c.price.coins,
          platform: c.price.platform,
          observedAt: c.price.observedAt,
          kind: c.price.kind,
          ageHours: a.ageHours,
          stale: a.stale,
          ...(c.price.source ? { source: c.price.source } : {}),
          ...(c.price.exact !== undefined ? { exact: c.price.exact } : {}),
        },
        ...(c.positionsEvidence ? { positionsEvidence: c.positionsEvidence } : {}),
        provenance: { source: c.provenance.source, note: c.provenance.note },
        chemistryStyleId: c.chemistryStyleId,
      };
    }
    const m = ctx.market;
    const purchaseStyle =
      ctx.settings.objective !== "chemistry-adjusted"
        ? "Chemistry styles do not affect this objective."
        : ctx.settings.stylePolicy === "optimize"
          ? "HYPOTHETICAL STYLES: each purchase is scored with its best compatible chemistry style. This assumes the consumable is available; its cost is NOT in the budget or in any price."
          : "Each purchase keeps the chemistry style recorded on its listing; when the listing records none, it is scored with no style (no boosts). No consumable is included in any price.";
    const real = m.realImport ?? null;
    const notes = [
      ...(m.synthetic
        ? [
            "DEMONSTRATION DATA: fictional players with generated prices. Not real players, cards or market prices.",
          ]
        : []),
      ...(real
        ? [
            `PRELIMINARY: real candidates from a bounded sample of ${String(m.accepted)} card versions imported ${real.importedAt}, not the whole transfer market.`,
            "Your club data covers only part of your cards: a recommended purchase may be a player you already own outside the imported cards.",
            ...(real.primaryOnlyPositions > 0
              ? [
                  `${String(real.primaryOnlyPositions)} candidate(s) are offered only at their main position: their alternative positions are not known.`,
                ]
              : []),
            `Quote ages are measured at ${m.evaluatedAt ?? "planning time"}; the market was imported at ${real.importedAt}, and each quote keeps its own observation time.`,
            ...(ctx.settings.maxPriceAgeHours > 0.25 || ctx.settings.stalePolicy === "flag"
              ? [
                  `RESEARCH SETTINGS: quotes up to ${ctx.settings.maxPriceAgeHours < 1 ? `${String(Math.round(ctx.settings.maxPriceAgeHours * 60))} minutes` : `${String(ctx.settings.maxPriceAgeHours)} hours`} old are allowed${ctx.settings.stalePolicy === "flag" ? " and older ones are used, flagged" : ""}. The provider treats a quote as stale after 15 minutes: these are past prices, not current ones.`,
                ]
              : []),
            (ctx.settings.quoteQuality ?? "per-card") === "per-card"
              ? `Quotes: the provider's per-card reads only${(m.excludedInexact ?? 0) > 0 ? ` (${String(m.excludedInexact)} candidate(s) priced only by a players-list price were left out)` : ""}.`
              : "EXPLORATORY QUOTES: players-list prices are included when the card's own per-card read supports them; they carry no listings of their own and may not be available at that price.",
            (ctx.settings.specialPolicy ?? "assume-standard") === "exclude"
              ? `${String(m.excludedSpecial ?? 0)} candidate(s) whose special card type (Icon, Hero, promo) is unresolved were left out.`
              : "Icon, Hero and promo cards whose chemistry type the provider's label does not settle are scored for chemistry as standard cards. This may overestimate or underestimate chemistry; confirm the type in the game before relying on it.",
          ]
        : []),
      "Prices are quoted observations from the market file, not guaranteed purchase prices.",
      ...(ctx.settings.priceBufferPct > 0
        ? [
            `Safety buffer ${String(ctx.settings.priceBufferPct)}%: the budget counts each quote plus ${String(ctx.settings.priceBufferPct)}%, rounded up to whole coins. The quotes themselves are unchanged.`,
          ]
        : []),
      `"Optimal" means best within the ${String(m.accepted)} supplied candidates on ${m.platform}, not the whole transfer market.`,
      "Displaced players stay in your club: nothing is sold, and your owned-card snapshot is not changed.",
      ...(m.staleAccepted > 0
        ? [
            `${String(m.staleAccepted)} candidate price(s) are older than ${String(m.maxPriceAgeHours)} h (flagged, still used).`,
          ]
        : []),
      ...(ctx.mode === "baseline"
        ? []
        : [
            `Scores use the frozen scoring reference ${ctx.reference?.id ?? "(none)"}; it was not rebuilt for the candidates.`,
          ]),
      purchaseStyle,
    ];
    return {
      jobId: job.id,
      snapshotId: ctx.snapshotId,
      settings: ctx.settings,
      profile: profileDto(ctx.profile),
      ruleset: RULESET,
      scoring: {
        mode: ctx.mode,
        referenceId: ctx.reference?.id ?? null,
        chemistryStylesId: ctx.styles?.id ?? null,
        stylePolicy: ctx.styles ? ctx.settings.stylePolicy : null,
        purchaseStyle,
      },
      market: m,
      run,
      cards,
      candidates,
      notes,
    };
  }

  async saveTransferPlan(body: unknown): Promise<SavedTransferPlanDto> {
    const req = parse(SaveTransferPlanRequestSchema, body);
    const job = this.jobs.get(req.jobId);
    const ctx = this.#transferCtx.get(req.jobId);
    if (!job?.transfer || !ctx)
      throw new HttpError(404, "No finished transfer plan with that job ID (kept in memory only).");
    ctx.view ??= this.#transferView(job, ctx);
    const view = await ctx.view;
    if (view.run.kind !== "plan")
      throw new HttpError(400, "Only a single transfer plan can be saved, not a budget frontier.");
    const plan: StoredTransferPlan = {
      id: this.state.newSquadId(),
      name: req.name,
      savedAt: this.#now().toISOString(),
      hypothetical: true,
      view: { ...view, run: view.run },
    };
    await this.state.saveTransferPlan(plan);
    return plan;
  }

  async transferPlans(): Promise<SavedTransferPlanSummaryDto[]> {
    return (await this.state.listTransferPlans()).map((p) => ({
      id: p.id,
      name: p.name,
      savedAt: p.savedAt,
      snapshotId: p.view.snapshotId,
      synthetic: p.view.market.synthetic,
      budget: p.view.settings.budget,
      coins: p.view.run.plan.spend.coins,
      purchases: p.view.run.plan.spend.purchases,
      objectiveChange: p.view.run.plan.change.objective,
      status: p.view.run.plan.status,
    }));
  }

  async transferPlan(id: string): Promise<SavedTransferPlanDto> {
    const p = await this.state.getTransferPlan(id);
    if (!p) throw new HttpError(404, "Saved transfer plan not found.");
    return p;
  }

  async deleteTransferPlan(id: string): Promise<void> {
    if (!(await this.state.deleteTransferPlan(id)))
      throw new HttpError(404, "Saved transfer plan not found.");
  }

  async #jobDto(job: JobRecord): Promise<JobDto> {
    const tctx = this.#transferCtx.get(job.id);
    let transfer: TransferViewDto | null = null;
    if (job.transfer && tctx) {
      tctx.view ??= this.#transferView(job, tctx);
      transfer = await tctx.view;
    }
    const ctx = this.#jobCtx.get(job.id);
    let result: OptimizationViewDto | null = null;
    if (job.result && ctx) {
      ctx.view ??= this.#buildView(job, ctx);
      result = await ctx.view;
    }
    const end = job.finishedAt ?? Date.now();
    return {
      id: job.id,
      state: job.state,
      createdAt: new Date(job.createdAt).toISOString(),
      elapsedMs: end - job.createdAt,
      budgetMs: job.budgetMs,
      cancelRequested: job.cancelRequested,
      stopReason: job.stopReason,
      progress: job.progress,
      result,
      ...(tctx ? { transfer } : {}),
      error: job.error,
    };
  }

  async #buildView(job: JobRecord, ctx: JobContext): Promise<OptimizationViewDto> {
    const result = job.result;
    if (!result) throw new Error("Internal error: no result to view.");
    const club = await this.#clubView(
      ctx.snapshotId,
      ctx.profile,
      ctx.mode,
      ctx.reference,
      ctx.styles,
    );
    const ids = new Set<number>();
    for (const l of result.lineups) {
      for (const s of l.slots) {
        ids.add(s.itemId);
        if (s.alternative) ids.add(s.alternative.itemId);
      }
    }
    const cards: Record<string, ClubCardDto> = {};
    for (const id of ids) {
      const c = club.byId.get(id);
      if (c) cards[String(id)] = c;
    }
    return {
      ...result,
      jobId: job.id,
      snapshotId: ctx.snapshotId,
      settings: ctx.settings,
      profile: profileDto(ctx.profile),
      ruleset: RULESET,
      cards,
    };
  }

  async #onJobFinished(job: JobRecord): Promise<void> {
    const ctx = this.#jobCtx.get(job.id);
    if (!ctx) return;
    if (job.result) {
      const write = this.#persistResult(job, ctx).catch(() => {
        // Persistence is best effort; the in-memory job still holds the result.
      });
      this.#persisting.set(job.id, write);
      await write;
      this.#persisting.delete(job.id);
    }
    const r = job.result;
    const best = r?.lineups[0];
    const entry: RecentOptimizationDto = {
      jobId: job.id,
      at: new Date(job.finishedAt ?? Date.now()).toISOString(),
      formationId: best?.formation.id ?? null,
      profileId: ctx.profile.id,
      objective: ctx.settings.objective,
      status: r?.status ?? "no-solution-before-limit",
      solver: r?.solver ?? null,
      chemistry: best?.chemistry ?? null,
      meanPositionalScore: best?.meanPositionalScore ?? null,
      objectiveValue: best?.objective ?? null,
    };
    try {
      await this.state.addRecent(entry);
    } catch {
      // History is a convenience; a write failure must not affect the job.
    }
  }

  recent(): Promise<RecentOptimizationDto[]> {
    return this.state.recent();
  }

  // --- lineup inspection -----------------------------------------------------------

  async #lineupContext(
    req: z.infer<typeof LineupRequestSchema>,
    classifications?: Declarations,
  ): Promise<{
    ctx: LineupContext;
    club: ClubView;
  }> {
    const base = this.#profile(req.profileId);
    const formation = getFormation(req.formationId);
    if (!formation) throw new HttpError(400, `Unknown formation "${req.formationId}".`);
    const reference = await this.#reference(req.scoringMode);
    const styles =
      req.objective === "chemistry-adjusted"
        ? await this.#chemistryStyles(req.chemistryStylesId ?? null)
        : null;
    const club = await this.#clubView(req.snapshotId, base, req.scoringMode, reference, styles);
    const prefs = await this.state.preferences();
    return {
      club,
      ctx: {
        players: club.snapshot.players,
        declared: this.#declared(classifications ? { classifications } : prefs),
        formation,
        manager: req.manager,
        profile: club.profile,
        scoringMode: club.mode,
        scoringCards: club.scoringCards,
        scoringReferenceId: reference?.id ?? null,
        chemistryStylesId: styles?.id ?? null,
        chemistryStyles: styles,
        stylePolicy: styles ? req.stylePolicy : "equipped",
        objective: req.objective,
        chemistryWeight: req.chemistryWeight,
        nowEpochSeconds: Math.floor(this.#now().getTime() / 1000),
      },
    };
  }

  async evaluate(body: unknown): Promise<LineupMetricsDto> {
    const req = parse(LineupRequestSchema, body);
    const { ctx } = await this.#lineupContext(req);
    try {
      return evaluate(ctx, req.slots);
    } catch (err) {
      if (err instanceof LineupRequestError) throw new HttpError(400, err.message);
      throw err;
    }
  }

  /**
   * A card's compatible chemistry styles at every eligible position and
   * chemistry 0-3 (EXPERIMENTAL; hypothetical, the card is never changed).
   */
  async styles(body: unknown): Promise<PlayerStylesDto> {
    const req = parse(StylesRequestSchema, body);
    const base = this.#profile(req.profileId);
    const reference = await this.#reference(req.scoringMode);
    // Standalone inspection: the current validated table (a result's frozen
    // table is used only by result endpoints).
    const table = await this.#chemistryStyles(req.chemistryStylesId ?? null, "inspection");
    const club = await this.#clubView(req.snapshotId, base, req.scoringMode, reference, table);
    const card = club.scoringCards.get(req.itemId);
    const player = club.snapshot.players.find((p) => p.itemId === req.itemId);
    if (!card || !player) throw new HttpError(404, "Card not found in this snapshot.");
    const positions = player.positions.eligible.flatMap((position) => {
      const levels = CHEMISTRY_LEVELS.flatMap((level) => {
        if (!SCORING_POSITION_SET.has(position)) return [];
        const rec = recommendStyles(
          card,
          position as ScoringPosition,
          club.profile,
          club.mode,
          level,
          table,
        );
        return rec ? [styleRecommendationDto(rec, club.mode)] : [];
      });
      return levels.length > 0 ? [{ position, levels }] : [];
    });
    return { itemId: req.itemId, tableId: table.id, scoringMode: club.mode, positions };
  }

  async inspect(body: unknown): Promise<InspectDto> {
    const req = parse(InspectRequestSchema, body);
    const { ctx, club } = await this.#lineupContext(req, req.classifications);
    const prefs = await this.state.preferences();
    const rules = this.#rules(prefs, req, req.formationId);
    return this.#inspectDto(ctx, club, req.slots, req.slotId, rules);
  }

  #inspectDto(
    ctx: LineupContext,
    club: ClubView,
    slots: readonly LineupSlotRef[],
    slotId: string,
    rules: ReplacementRules,
  ): InspectDto {
    let r: SlotInspection;
    try {
      r = inspect(ctx, slots, slotId, rules);
    } catch (err) {
      if (err instanceof LineupRequestError) throw new HttpError(400, err.message);
      throw err;
    }
    const card = club.byId.get(r.itemId);
    if (!card) throw new HttpError(404, "Card not found.");
    return {
      card,
      slotId,
      position: r.position,
      score: r.score,
      breakdown: scoreBreakdown(r.score, ctx.scoringMode ?? "baseline"),
      scoringMode: ctx.scoringMode ?? "baseline",
      chemistry: r.chemistry,
      lineup: r.lineup,
      eligibleCount: r.eligibleCount,
      styles: r.styles ? styleRecommendationDto(r.styles, ctx.scoringMode ?? "baseline") : null,
      alternatives: r.alternatives.flatMap((a) => {
        const c = club.byId.get(a.itemId);
        return c
          ? [
              {
                card: c,
                score: a.score,
                deltaMean: a.deltaMean,
                deltaChemistry: a.deltaChemistry,
                deltaObjective: a.deltaObjective,
                blocked: a.blocked,
              },
            ]
          : [];
      }),
    };
  }

  /**
   * Replacement rules: the hard constraints the lineup was generated under
   * (when known) combined with the current preferences, so an edit can never
   * break either.
   */
  #rules(
    prefs: PreferencesDto,
    settings: {
      readonly includeActiveLoans: boolean;
      readonly strictChemistry: boolean;
      readonly minChemistry?: number | undefined;
      readonly lockedItems?: readonly number[];
      readonly excludedItems?: readonly number[];
      readonly positionLocks?: readonly { readonly slotId: string; readonly itemId: number }[];
    },
    formationId: string,
  ): ReplacementRules {
    const slotLocks = new Map<string, number>(
      (settings.positionLocks ?? []).map((l) => [l.slotId, l.itemId]),
    );
    for (const l of prefs.positionLocks)
      if (l.formationId === formationId) slotLocks.set(l.slotId, l.itemId);
    return {
      loanPolicy: settings.includeActiveLoans ? "active" : "exclude",
      strictChemistry: settings.strictChemistry,
      minChemistry: settings.minChemistry ?? 0,
      excluded: new Set([...prefs.excluded, ...(settings.excludedItems ?? [])]),
      lockedInXi: new Set([...prefs.locked, ...(settings.lockedItems ?? [])]),
      slotLocks,
    };
  }

  // --- persisted results and manual edits ------------------------------------------

  async #persistResult(job: JobRecord, ctx: JobContext): Promise<void> {
    ctx.view ??= this.#buildView(job, ctx);
    const view = await ctx.view;
    const stored: StoredResult = {
      id: job.id,
      savedAt: new Date(job.finishedAt ?? Date.now()).toISOString(),
      snapshotId: ctx.snapshotId,
      settings: ctx.settings,
      profile: profileDto(ctx.profile),
      ruleset: RULESET,
      result: view,
      steps: {},
      classifications: ctx.classifications,
      scoring: {
        mode: ctx.mode,
        referenceId: ctx.reference?.id ?? null,
        ...(ctx.styles
          ? {
              chemistryStylesId: ctx.styles.id,
              stylePolicy: ctx.settings.stylePolicy ?? "equipped",
            }
          : {}),
      },
    };
    await this.state.saveResult(stored);
  }

  async #stored(id: string): Promise<StoredResult> {
    if (!isValidResultId(id)) throw new HttpError(400, "Invalid result ID.");
    await this.#persisting.get(id);
    const r = await this.state.getResult(id);
    if (!r) throw new HttpError(404, "Result not found.");
    return r;
  }

  async #recordContext(
    r: StoredResult,
    original: DisplayLineupDto,
  ): Promise<{ ctx: LineupContext; club: ClubView; rules: ReplacementRules }> {
    const base = this.#profile(r.profile.id);
    const formation = getFormation(original.formation.id);
    if (!formation) throw new HttpError(400, `Unknown formation "${original.formation.id}".`);
    // The result's own mode and frozen reference, never the current ones.
    const scoring = scoringOf(r);
    const reference = await this.#reference(scoring.mode, scoring.referenceId);
    // Chemistry-adjusted results keep their frozen style table; nothing is reinterpreted.
    const styles =
      r.settings.objective === "chemistry-adjusted"
        ? await this.#chemistryStyles(scoring.chemistryStylesId ?? "missing")
        : null;
    const club = await this.#clubView(r.snapshotId, base, scoring.mode, reference, styles);
    const prefs = await this.state.preferences();
    return {
      club,
      rules: this.#rules(prefs, r.settings, formation.id),
      ctx: {
        players: club.snapshot.players,
        // The run's own declarations, so edits share the solver's chemistry basis.
        declared: this.#declared({ classifications: r.classifications ?? prefs.classifications }),
        formation,
        manager: original.manager,
        profile: club.profile,
        scoringMode: club.mode,
        scoringCards: club.scoringCards,
        scoringReferenceId: reference?.id ?? null,
        chemistryStylesId: styles?.id ?? null,
        chemistryStyles: styles,
        // Phase 4C results carry no policy: they used equipped styles, and still do.
        stylePolicy: styles ? (scoring.stylePolicy ?? "equipped") : "equipped",
        objective: r.settings.objective,
        chemistryWeight: r.settings.chemistryWeight,
        nowEpochSeconds: Math.floor(this.#now().getTime() / 1000),
        loanPolicy: r.settings.includeActiveLoans ? "active" : "exclude",
      },
    };
  }

  #lineupAt(r: StoredResult, rank: number): RecommendedLineup {
    const l = r.result.lineups[rank - 1];
    if (!l) throw new HttpError(404, "No lineup with that rank.");
    return l;
  }

  async #recordDto(r: StoredResult): Promise<ResultRecordDto> {
    const cards: Record<string, ClubCardDto> = { ...r.result.cards };
    const lineups: ResultLineupDto[] = [];
    for (const l of r.result.lineups) {
      const original = displayFromSolver(l, scoringOf(r));
      const steps = r.steps[String(l.rank)] ?? [];
      let edited: DisplayLineupDto | null = null;
      if (steps.length > 0) {
        const { ctx, club } = await this.#recordContext(r, original);
        edited = displayEdited(ctx, original, replaySteps(slotsOf(original), steps));
        for (const s of edited?.slots ?? []) {
          const c = club.byId.get(s.itemId);
          if (c) cards[String(s.itemId)] = c;
        }
      }
      lineups.push({ rank: l.rank, original, edited, steps });
    }
    const named = await this.#withNames(r.snapshotId, cards);
    const { snapshots } = await this.store.list();
    const own = snapshots.find((x) => x.id === r.snapshotId);
    const newer = snapshots.filter((x) => x.outcome === "succeeded" && x.id > r.snapshotId).at(-1);
    return {
      id: r.id,
      chemistryScope: chemistryScope(r),
      classifications: r.classifications ?? null,
      savedAt: r.savedAt,
      snapshotId: r.snapshotId,
      settings: r.settings,
      profile: r.profile,
      ruleset: r.ruleset,
      scoring: await this.#scoringSummary(r),
      result: r.result,
      lineups,
      cards: named,
      snapshot: {
        createdAt: own?.createdAt ?? null,
        complete: own ? isCompleteSnapshot(own) : false,
        newerSnapshotAt: newer?.createdAt ?? null,
      },
    };
  }

  async #scoringSummary(r: StoredResult): Promise<ResultRecordDto["scoring"]> {
    const { mode, referenceId, chemistryStylesId, stylePolicy } = scoringOf(r);
    const ref = referenceId ? await this.state.getReference(referenceId) : null;
    const styles = chemistryStylesId
      ? await this.state.getChemistryStyles(chemistryStylesId)
      : null;
    return {
      mode,
      reference: ref ? referenceSummary(ref) : null,
      chemistryStyles: styles ? stylesSummary(styles) : null,
      stylePolicy:
        r.settings.objective === "chemistry-adjusted" ? (stylePolicy ?? "equipped") : null,
    };
  }

  async results(): Promise<ResultSummaryDto[]> {
    // A job reports "finished" before its result file is written; wait for
    // in-flight writes so a list read right after completion includes it.
    await Promise.all(this.#persisting.values());
    return (await this.state.listResults()).map((r) => {
      const best = r.result.lineups[0];
      return {
        id: r.id,
        savedAt: r.savedAt,
        snapshotId: r.snapshotId,
        profileName: r.profile.name,
        scoringMode: scoringOf(r).mode,
        objective: r.settings.objective,
        minChemistry: r.settings.minChemistry,
        purpose: r.settings.purpose ?? "main",
        status: r.result.status,
        formationId: best?.formation.id ?? null,
        chemistry: best?.chemistry ?? null,
        objectiveValue: best?.objective ?? null,
        edited: Object.values(r.steps).some((st) => st.length > 0),
        chemistryScope: chemistryScope(r),
        scopeText: scopeText(r.settings),
      };
    });
  }

  /** The most recent completed result, or null when there is none (not an error). */
  async latestResult(): Promise<ResultRecordDto | null> {
    await Promise.all(this.#persisting.values());
    const latest = (await this.state.listResults()).find(
      (r) => (r.settings.purpose ?? "main") === "main",
    );
    return latest ? this.#recordDto(latest) : null;
  }

  async result(id: string): Promise<ResultRecordDto> {
    return this.#recordDto(await this.#stored(id));
  }

  #serialized<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.#resultQueue.then(fn, fn);
    this.#resultQueue = next.catch(() => undefined);
    return next;
  }

  async editResult(id: string, body: unknown): Promise<ResultRecordDto> {
    const req = parse(EditRequestSchema, body);
    return this.#serialized(async () => {
      const r = await this.#stored(id);
      const original = displayFromSolver(this.#lineupAt(r, req.rank), scoringOf(r));
      const steps = r.steps[String(req.rank)] ?? [];
      const current = replaySteps(slotsOf(original), steps);
      const { ctx, rules } = await this.#recordContext(r, original);
      try {
        applyReplacement(ctx, current, req.slotId, req.itemId, rules);
      } catch (err) {
        if (err instanceof LineupRequestError) throw new HttpError(400, err.message);
        throw err;
      }
      const from = current.find((s) => s.slotId === req.slotId)?.itemId ?? 0;
      const step = {
        slotId: req.slotId,
        fromItemId: from,
        toItemId: req.itemId,
        at: this.#now().toISOString(),
      };
      const updated: StoredResult = {
        ...r,
        steps: { ...r.steps, [String(req.rank)]: [...steps, step] },
      };
      await this.state.saveResult(updated);
      return this.#recordDto(updated);
    });
  }

  async undoResult(id: string, body: unknown): Promise<ResultRecordDto> {
    const req = parse(RankRequestSchema, body);
    return this.#serialized(async () => {
      const r = await this.#stored(id);
      this.#lineupAt(r, req.rank);
      const steps = r.steps[String(req.rank)] ?? [];
      if (steps.length === 0) throw new HttpError(409, "There is nothing to undo.");
      const updated: StoredResult = {
        ...r,
        steps: { ...r.steps, [String(req.rank)]: steps.slice(0, -1) },
      };
      await this.state.saveResult(updated);
      return this.#recordDto(updated);
    });
  }

  async restoreResult(id: string, body: unknown): Promise<ResultRecordDto> {
    const req = parse(RankRequestSchema, body);
    return this.#serialized(async () => {
      const r = await this.#stored(id);
      this.#lineupAt(r, req.rank);
      const updated: StoredResult = { ...r, steps: { ...r.steps, [String(req.rank)]: [] } };
      await this.state.saveResult(updated);
      return this.#recordDto(updated);
    });
  }

  async inspectResult(id: string, body: unknown): Promise<InspectDto> {
    const req = parse(ResultInspectRequestSchema, body);
    const r = await this.#stored(id);
    const original = displayFromSolver(this.#lineupAt(r, req.rank), scoringOf(r));
    const current = replaySteps(slotsOf(original), r.steps[String(req.rank)] ?? []);
    const { ctx, club, rules } = await this.#recordContext(r, original);
    return this.#inspectDto(ctx, club, current, req.slotId, rules);
  }

  // --- saved squads ----------------------------------------------------------------

  async saveSquad(body: unknown): Promise<SavedSquadDto> {
    const req = parse(SaveSquadRequestSchema, body);
    const record = await this.result(req.resultId);
    const entry = record.lineups[req.rank - 1];
    if (!entry) throw new HttpError(404, "No lineup with that rank.");
    const lineup = entry.edited ?? entry.original;
    const cards: Record<string, ClubCardDto> = {};
    for (const s of [...lineup.slots, ...(entry.edited ? entry.original.slots : [])]) {
      const c = record.cards[String(s.itemId)];
      if (c) cards[String(s.itemId)] = c;
    }
    const squad: StoredSquad = {
      id: this.state.newSquadId(),
      name: req.name,
      savedAt: this.#now().toISOString(),
      snapshotId: record.snapshotId,
      formationId: lineup.formation.id,
      profile: record.profile,
      scoringMode: record.scoring.mode,
      ruleset: record.ruleset,
      chemistry: lineup.chemistry,
      meanPositionalScore: lineup.meanPositionalScore,
      objective: lineup.objective,
      optimality: lineup.optimality,
      origin: lineup.origin,
      settings: record.settings,
      lineup,
      originalLineup: entry.edited ? entry.original : null,
      edits: entry.edited ? entry.steps : [],
      resultId: record.id,
      classifications: record.classifications,
      cards,
    };
    await this.state.saveSquad(squad);
    return this.#withPresence(squad);
  }

  /** Squads saved before Phase 6B stored the solver's lineup directly. */
  #normalizeSquad(stored: StoredSquad): StoredSquad {
    // Squads saved before Phase 4B-B carry no scoring mode: they were baseline.
    const s: StoredSquad =
      (stored as Partial<StoredSquad>).scoringMode === undefined
        ? { ...stored, scoringMode: "baseline" }
        : stored;
    if ("origin" in s && (s as Partial<StoredSquad>).origin !== undefined) {
      const fill = (l: DisplayLineupDto): DisplayLineupDto =>
        (l as Partial<DisplayLineupDto>).scoringMode === undefined
          ? { ...l, scoringMode: "baseline", scoringReferenceId: null }
          : l;
      return {
        ...s,
        lineup: fill(s.lineup),
        originalLineup: s.originalLineup ? fill(s.originalLineup) : null,
      };
    }
    const lineup = displayFromSolver(s.lineup as unknown as RecommendedLineup, {
      mode: "baseline",
      referenceId: null,
    });
    return {
      ...s,
      origin: "solver",
      lineup,
      originalLineup: null,
      edits: [],
      resultId: null,
      classifications: null,
    };
  }

  async squads(): Promise<SavedSquadSummaryDto[]> {
    return (await this.state.listSquads())
      .map((x) => this.#normalizeSquad(x))
      .map((s) => ({
        id: s.id,
        name: s.name,
        savedAt: s.savedAt,
        snapshotId: s.snapshotId,
        formationId: s.formationId,
        profile: s.profile,
        scoringMode: s.scoringMode,
        ruleset: s.ruleset,
        chemistry: s.chemistry,
        meanPositionalScore: s.meanPositionalScore,
        objective: s.objective,
        optimality: s.optimality,
        origin: s.origin,
      }));
  }

  async squad(id: string): Promise<SavedSquadDto> {
    const s = await this.state.getSquad(id);
    if (!s) throw new HttpError(404, "Saved squad not found.");
    const squad = this.#normalizeSquad(s);
    return this.#withPresence({
      ...squad,
      cards: await this.#withNames(squad.snapshotId, squad.cards),
    });
  }

  /**
   * Cards stored without a name (results and squads saved before metadata
   * existed) get the verified name of the SAME owned item in the record's own
   * snapshot, matched by exact card version through the local metadata. The
   * stored record is not changed; when no verified name exists the card keeps
   * its reference, and a rating mismatch (a different item) is never named.
   */
  async #withNames(
    snapshotId: string,
    cards: Readonly<Record<string, ClubCardDto>>,
  ): Promise<Record<string, ClubCardDto>> {
    const out: Record<string, ClubCardDto> = { ...cards };
    // Older records may lack these fields entirely (shortName came later).
    const hasName = (c: ClubCardDto) => (c.name ?? null) !== null || (c.shortName ?? null) !== null;
    if (Object.values(cards).every(hasName)) return out;
    let names: ReadonlyMap<number, SnapshotName>;
    try {
      names = await this.#namesFor(snapshotId);
    } catch {
      return out; // snapshot or metadata unavailable: keep the references
    }
    for (const [key, c] of Object.entries(cards)) {
      if (hasName(c)) continue;
      const n = names.get(c.itemId);
      if (n?.rating === c.rating)
        out[key] = { ...c, name: n.name, shortName: n.shortName, nameSource: "metadata" };
    }
    return out;
  }

  #namesFor(snapshotId: string): Promise<ReadonlyMap<number, SnapshotName>> {
    let pending = this.#snapshotNames.get(snapshotId);
    if (!pending) {
      pending = (async () => {
        const snapshot = await this.store.load(snapshotId);
        this.#catalog ??= loadLocalCatalog(this.#dataDir);
        const catalog = await this.#catalog;
        const names = new Map<number, SnapshotName>();
        for (const p of snapshot.players) {
          const e = enrichPlayer(p, catalog);
          const name = e.fields.name.status === "verified" ? e.fields.name.value : null;
          const shortName =
            e.fields.commonName.status === "verified" ? e.fields.commonName.value : null;
          if (name !== null || shortName !== null)
            names.set(p.itemId, { name, shortName, rating: p.rating });
        }
        return names;
      })();
      this.#snapshotNames.set(snapshotId, pending);
      pending.catch(() => this.#snapshotNames.delete(snapshotId));
    }
    return pending;
  }

  async deleteSquad(id: string): Promise<void> {
    if (!(await this.state.deleteSquad(id))) throw new HttpError(404, "Saved squad not found.");
  }

  async #withPresence(s: StoredSquad): Promise<SavedSquadDto> {
    const { snapshots } = await this.store.list();
    const latestComplete = snapshots.filter(isCompleteSnapshot).at(-1) ?? null;
    const latest = snapshots.filter((x) => x.outcome === "succeeded").at(-1) ?? null;
    const ids = s.lineup.slots.map((x) => x.itemId);
    let removed: number[] = [];
    let notSeen: number[] = [];
    const messages: string[] = [];
    if (latestComplete && latestComplete.id >= s.snapshotId) {
      const snap = await this.store.load(latestComplete.id);
      const have = new Set(snap.players.map((p) => p.itemId));
      removed = ids.filter((id) => !have.has(id));
      messages.push(
        removed.length === 0
          ? "All 11 cards are in the latest complete snapshot."
          : `${String(removed.length)} card(s) are missing from the latest complete snapshot and were probably removed from the club.`,
      );
    } else {
      messages.push(
        "No complete snapshot newer than this squad exists, so removed cards cannot be confirmed.",
      );
    }
    if (
      latest &&
      !isCompleteSnapshot(latest) &&
      (!latestComplete || latest.id > latestComplete.id)
    ) {
      const snap = await this.store.load(latest.id);
      const have = new Set(snap.players.map((p) => p.itemId));
      notSeen = ids.filter((id) => !have.has(id));
      if (notSeen.length > 0)
        messages.push(
          `${String(notSeen.length)} card(s) were not in the latest import, which is partial; that does not mean they were removed.`,
        );
    }
    return {
      ...s,
      presence: {
        latestCompleteId: latestComplete?.id ?? null,
        removed,
        notSeenInLatestPartial: notSeen,
        message: messages.join(" "),
      },
    };
  }

  async exportSquad(id: string): Promise<string> {
    const s = await this.squad(id);
    const l = s.lineup;
    const lines = [
      `Squad: ${s.name}`,
      `Saved ${s.savedAt} from snapshot ${s.snapshotId}`,
      `Formation ${l.formation.id} (layout ${l.formation.verification}) · Profile ${s.profile.name} v${s.profile.version} · Ruleset ${s.ruleset.id} v${s.ruleset.version}`,
      `Chemistry ${String(l.chemistry)}/33${l.chemistryProvisional ? " (provisional)" : ""} · Mean positional score ${l.meanPositionalScore.toFixed(2)} · Objective ${l.objective.toFixed(3)} (${l.optimality === "optimal" ? "optimal under the model" : l.optimality === "edited" ? "edited by hand, not re-optimized" : "feasible, not proven optimal"})`,
      `Objective: ${l.objectiveDescription}`,
      `Manager: ${l.manager ? `nation ${String(l.manager.nationId)}, league ${String(l.manager.leagueId)}` : "none"}`,
      "",
      "Slot  Pos  Card      Name                       OVR  Score  Chem  Loan",
    ];
    for (const slot of l.slots) {
      const c = s.cards[String(slot.itemId)];
      lines.push(
        `${slot.slotId.padEnd(5)} ${slot.position.padEnd(4)} ${(c?.ref ?? String(slot.itemId)).padEnd(9)} ${(c?.name ?? "(name not verified)").padEnd(26)} ${String(slot.rating).padStart(3)}  ${slot.positionalScore.toFixed(1).padStart(5)}  ${String(slot.chemistry).padStart(4)}  ${slot.loan ? "loan" : ""}`,
      );
    }
    lines.push(
      "",
      s.presence.message,
      "",
      "Scores are this application's heuristic positional scores; chemistry follows FC 27 rules as implemented. Not proven best in-game.",
    );
    return lines.join("\n") + "\n";
  }

  async shutdown(): Promise<void> {
    await this.jobs.shutdown();
  }
}
