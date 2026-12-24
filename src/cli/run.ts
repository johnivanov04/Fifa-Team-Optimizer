/**
 * CLI implementation with injected I/O so it can be tested in-process.
 */
import { join } from "node:path";
import { parseArgs } from "node:util";
import { summarizeClub } from "../analysis/summary.js";
import { calculateChemistry } from "../chemistry/engine.js";
import { FORMATIONS } from "../chemistry/formations.js";
import { LineupFileError, parseLineupFile, resolveLineup } from "../chemistry/lineupFile.js";
import { FC27_RULESET } from "../chemistry/rules.js";
import { validateLineup, type LoanPolicy } from "../chemistry/validate.js";
import { enrichPlayers, type EnrichedPlayer } from "../enrichment/enrich.js";
import {
  inferPlayStyleMappings,
  type PlayStyleInference,
} from "../enrichment/playStyleInference.js";
import {
  buildScoringReference,
  inferredPlayStyleMap,
  ScoringReferenceSchema,
  scoringCardsFor,
  type ScoringReference,
} from "../enrichment/scoringReference.js";
import { buildEnrichmentReport } from "../enrichment/report.js";
import { MetadataCatalog, type LoadedDataset } from "../metadata/catalog.js";
import { LocalMetadataProvider } from "../metadata/providers.js";
import { parseClubSources, type ClubSource } from "../parser/parseClub.js";
import { LocalFileProvider } from "../providers/localFile.js";
import { compareSnapshots } from "../snapshots/diff.js";
import { toSnapshotMeta } from "../snapshots/snapshot.js";
import {
  comparePlayers,
  rankingSensitivity,
  rankPlayers,
  scorePlayer,
  type RankBy,
} from "../scoring/engine.js";
import { toScoringCard } from "../scoring/input.js";
import {
  ChemistryStyleTableSchema,
  styleProblems,
  type ChemistryStyleTable,
} from "../scoring/chemistryStyles.js";
import { convertChemistryStyles } from "../metadata/datafluxor/chemistryStyles.js";

/** Where `chemistry-styles --out` usually writes the local table (git-ignored; read by the web app). */
export const DEFAULT_CHEMISTRY_STYLES_PATH = "data/chemistry-styles.json";
import { withDetailedReference } from "../scoring/faceModel.js";
import { evaluateLineup } from "../scoring/lineup.js";
import {
  adjustProfile,
  getScoringProfile,
  parseMultipliers,
  SCORING_PROFILES,
} from "../scoring/profiles.js";
import {
  SCORING_POSITIONS,
  type ScoringCard,
  type ScoringMode,
  type ScoringPosition,
  type ScoringProfile,
} from "../scoring/types.js";
import type { ClubSnapshot } from "../snapshots/snapshot.js";
import type { OwnedPlayer } from "../domain/player.js";
import { FORMATIONS as ALL_FORMATIONS, getFormation } from "../chemistry/formations.js";
import type { ChemistryProfile, Formation, Manager } from "../chemistry/types.js";
import { toOptimizerCards } from "../optimizer/input.js";
import { optimizeLineups } from "../optimizer/optimize.js";
import { loadHighs, type HighsInstance } from "../optimizer/highs.js";
import type { ObjectiveMode, OptimizeRequest, OptimizerCard } from "../optimizer/types.js";
import { z } from "zod";
import { DEFAULT_SNAPSHOT_DIR, SnapshotNotFoundError, SnapshotStore } from "../snapshots/store.js";
import { computeSyncStatus, syncToStore } from "../sync/sync.js";
import { CHEMISTRY_NOTE, formatChemistry, formatFormations } from "./chemistryReport.js";
import { formatOptimization, OPTIMIZE_NOTE } from "./optimizeReport.js";
import { DATAFLUXOR_SOURCE_ID } from "../metadata/datafluxor/dataset.js";
import {
  DEFAULT_DATAFLUXOR_DIR,
  DEFAULT_METADATA_DIR,
  readCacheTimes,
  runDataFluxorImport,
  type DataFluxorIO,
} from "./datafluxorImport.js";
import { DEFAULT_REAL_MARKET_DIR, runMarketImport } from "./datafluxorMarketImport.js";
import {
  DEFAULT_LICENSE_PATH,
  evaluateLicense,
  readLicenseConfig,
} from "../metadata/datafluxor/license.js";
import {
  CatalogueStatsSchema,
  planImport,
  type CatalogueStats,
} from "../metadata/datafluxor/planner.js";
import { formatImportPlan } from "./importPlanReport.js";
import { formatFrontier, formatTransfers } from "./transferReport.js";
import { generateDemoMarket } from "../transfers/demoMarket.js";
import {
  candidateOptimizerCards,
  DEFAULT_MAX_PRICE_AGE_HOURS,
  MARKET_PLATFORMS,
  REAL_MARKET_DEFAULTS,
  selectMarket,
  type MarketPlatform,
  type QuoteQuality,
} from "../transfers/market.js";
import {
  FRONTIER_BUDGETS,
  runTransferPlan,
  transferFrontier,
  type FrontierRun,
  type TransferRun,
} from "../transfers/plan.js";
import {
  formatConflicts,
  formatCoverage,
  formatDatasetSummary,
  formatEnrichment,
  formatUnresolved,
  METADATA_NOTE,
} from "./metadataReport.js";
import { buildJsonReport, formatTextReport } from "./report.js";
import {
  formatComparison,
  formatLineupScores,
  formatProfiles,
  formatRankAll,
  formatRanking,
  formatScoreCoverage,
  formatScores,
  SCORING_NOTE,
  type CoverageSummary,
} from "./scoringReport.js";
import {
  diffToJson,
  formatDiff,
  formatImportResult,
  formatSnapshotList,
  formatSyncStatus,
  importResultToJson,
  LIVE_SYNC_NOTE,
} from "./syncReport.js";

export interface CliIO {
  readonly readFile: (path: string) => Promise<string>;
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
  /** Writes a text file (creating folders); used by scoring-reference --out. */
  readonly writeFile?: (path: string, text: string) => Promise<void>;
  /** Clock for snapshot timestamps (defaults to the system clock). */
  readonly now?: () => Date;
  /** Cancels an in-progress import (e.g. on Ctrl-C). */
  readonly signal?: AbortSignal;
  /** Test seam for datafluxor-import's network layer; production passes none. */
  readonly datafluxor?: DataFluxorIO;
}

/** Exit codes. */
export const EXIT_OK = 0;
/**
 * Import finished but produced error-level diagnostics (rejected records,
 * invalid sources), or a snapshot import failed or was interrupted.
 */
export const EXIT_IMPORT_ERRORS = 1;
/** Bad usage, unreadable input (report), or unknown snapshot. */
export const EXIT_USAGE = 2;
/**
 * transfers: a real market has no usable candidate under the chosen policy
 * (for example every quote is older than the freshness threshold). Nothing
 * is planned; stale or demonstration prices are never substituted.
 */
export const EXIT_NO_CANDIDATES = 3;

export const USAGE = `Usage: fc27-club report <club.json> [more pages...] [options]
       fc27-club import <club.json> [more pages...] [options]
       fc27-club snapshots [options]
       fc27-club compare <base> <target> [options]
       fc27-club status [options]
       fc27-club metadata <dataset.json> [more...] [options]
       fc27-club enrich|coverage|unresolved|conflicts <snapshot> [options]
       fc27-club formations [--json]
       fc27-club chemistry <lineup.json> [options]
       fc27-club profiles [--json]
       fc27-club score <itemId> [--position <pos>] [options]
       fc27-club rank <position> [options]
       fc27-club rank-all [options]
       fc27-club compare-players <position> <itemId> <itemId> [more...] [options]
       fc27-club score-coverage [options]
       fc27-club playstyle-evidence --metadata <file> [options]
       fc27-club scoring-reference --metadata <file> [--out <file>] [options]
       fc27-club chemistry-styles <response-or-table.json> [--out <file>] [--json]
       fc27-club optimize [options]
       fc27-club import-plan [options]
       fc27-club datafluxor-import [options]
       fc27-club datafluxor-market-import [--dry-run | --approve-requests <n> | --from-saved <dir>]
       fc27-club transfers --market <file> --budget <coins> [options]
       fc27-club market-demo --out <file> [--size <n>] [--platform console|pc]

Commands:
  report      Parse club export file(s) and print an import report. Saves nothing.
  import      Import club export file(s) and save a snapshot to the local store.
  snapshots   List saved snapshots.
  compare     Compare two snapshots. Refer to them by ID, unique ID prefix,
              "latest", or "latest-complete".
  status      Show synchronization status and import completeness.
  metadata    Load and validate local metadata dataset file(s); print a summary.
  enrich      Enrich a snapshot's cards with metadata from --metadata files.
  coverage    Report metadata coverage for a snapshot.
  unresolved  List numeric codes in a snapshot with no verified mapping.
  conflicts   List owned-vs-reference differences, source conflicts and
              missing fields.
  formations  List supported formations, slot IDs and verification status.
  chemistry   Calculate chemistry for a lineup file against a snapshot.
  profiles    List positional scoring profiles and their weights.
  score       Score one owned card (all its eligible positions, or --position).
  rank        Rank owned cards for a position.
  rank-all    Top cards for every supported position.
  compare-players  Compare owned cards for a position, with explanations.
  score-coverage   Report which scoring components have data.
  scoring-reference  Build a frozen scoring reference for the enhanced modes
                   (needs --metadata; --out <file> writes it).
  playstyle-evidence  Show inferred PlayStyle code mappings and their evidence
                   (needs --metadata). Offline; nothing is verified by it.
  chemistry-styles Validate a chemistry-style table, or convert a saved
                   DataFluxor chemistry-styles response into one (--out
                   writes it, e.g. ${DEFAULT_CHEMISTRY_STYLES_PATH}).
                   Provider data, not verified in-game. Offline.
  optimize    Find the best starting XI(s) for the snapshot's cards.
  transfers   Best starting XI from owned cards plus affordable purchases from a
              local market file (hypothetical: nothing is bought, sold or
              changed in the club). Optimal means within the file's candidates.
  market-demo Write a synthetic DEMONSTRATION market (fictional players,
              generated prices) for trying "transfers". Offline.
  import-plan Estimate the DataFluxor requests a metadata import of the
              snapshot's cards would need, and show the license gate.
              Offline: makes no requests and imports nothing.
  datafluxor-import
              Enrich the snapshot's cards from DataFluxor. Live requests
              need a granted license, a request ledger, DATAFLUXOR_API_KEY
              and --approve-requests covering the plan's hard maximum.
              --from-saved rebuilds from locally saved responses (no request).
  datafluxor-market-import
              Retrieve a bounded sample of REAL transfer candidates and quoted
              console/PC prices from DataFluxor into ${DEFAULT_REAL_MARKET_DIR}/
              (separate from the demonstration market). --dry-run prints the
              plan; live requests need a license covering the market scopes,
              the request ledger, DATAFLUXOR_API_KEY and --approve-requests
              covering the plan's hard maximum. --from-saved <dir> rebuilds
              from a saved import's responses (no request).

Multiple files are merged and de-duplicated by item ID.

Options:
  --expected-total <n>     (report, import) Number of player cards the club
                           should contain; enables completeness checking.
  --diagnostics <n|all>    (report) How many individual diagnostics to list
                           (default 25).
  --store <dir>            (all snapshot commands) Snapshot directory
                           (default ${DEFAULT_SNAPSHOT_DIR}).
  --metadata <file>        (enrich, coverage, unresolved, conflicts) Metadata
                           dataset to use; repeat for several. Without it,
                           only the owned-card data is reported.
  --limit <n|all>          (compare, enrich, unresolved, conflicts) Entries
                           listed per section (default 20).
  --snapshot <ref>         (chemistry) Snapshot holding the lineup's cards
                           (default "latest").
  --manager-nation <id>    (chemistry) Manager nation ID; overrides the file.
  --manager-league <id>    (chemistry) Manager league ID; overrides the file.
  --no-manager             (chemistry) Ignore any manager in the file.
  --loan-policy <p>        (chemistry) allow | disallow | allow-active
                           (default from file, else allow-active).
  --score-profile <id>     (chemistry) Also show intrinsic positional scores.
  --profile <id>           (scoring) balanced | counter | possession |
                           defensive (default balanced).
  --role <id>              (score, rank, compare-players) Tactical role.
  --adjust <attr=x>        (scoring) Multiply a face-attribute weight; repeat.
  --position <pos>         (score) Score only this position.
  --rank-by <k>            (rank) baseline | enriched | rating (default baseline).
  --score-mode <m>         (scoring, with --metadata) Evidence for the enriched
                           score: enhanced-conservative (default) or
                           enhanced-experimental (adds strongly supported
                           inferred PlayStyle mappings, marked "inferred").
  --include-ineligible     (rank) Also rank cards not eligible for the position.
  --sensitivity            (rank) Show ranking sensitivity to weight changes.
  --metadata <file>        Also for score, rank, rank-all, compare-players and
                           score-coverage.
Optimize options:
  --formation <id>         Formation to use; repeat for several. Default: the
                           formations verified in-game (currently 4-3-3).
  --all-formations         Every verified formation (with --allow-unverified:
                           every registered formation).
  --allow-unverified       Permit formations whose layout is not verified.
  --objective <mode>       balanced | quality | chemistry-first |
                           chemistry-adjusted (default balanced).
                           chemistry-adjusted (EXPERIMENTAL) scores each
                           starter with its equipped chemistry style's
                           boosts at its own chemistry; no chemistry weight.
                           Needs --metadata and --chemistry-styles.
  --chemistry-styles <f>   (optimize) Chemistry-style table for
                           chemistry-adjusted (see chemistry-styles).
  --style-policy <p>       (chemistry-adjusted) equipped (default): each
                           card's own style. optimize (EXPERIMENTAL): each
                           card at its best compatible style, assuming every
                           consumable is available; owned cards unchanged.
  --chemistry-weight <w>   Weight w in mean + w × chemistry / 33 (default 5).
  --min-chemistry <n>      Required squad chemistry, 0-33 (default 0).
  --count <n>              Lineups to return (default 5).
  --min-different <n>      Players each alternative must change (default 1).
  --lock <itemId>          Require a card; repeat.
  --lock-position <slot=itemId>  Require a card in a slot (e.g. ST=123); repeat.
  --exclude <itemId>       Exclude a card; repeat.
  --loans <policy>         exclude | active (default exclude).
  --manager <nation:league>  Candidate manager by raw IDs; repeat. "none" = no
                           manager (default when omitted).
  --classifications <file> JSON {"<itemId>": "standard"|"icon"|"hero"|"hall-of-fut"}.
  --strict-chemistry       Exclude cards without a declared classification.
  --score-source <s>       baseline | rating | enhanced-conservative |
                           enhanced-experimental (default baseline). The
                           enhanced sources need --metadata.
  --metadata <file>        (optimize) Metadata dataset(s) for enhanced sources.
  --reference <file>       (optimize, scoring) Frozen scoring reference; without
                           it one is built from the snapshot (not frozen).
  --time-limit <seconds>   Total time budget (default 10).
  --solver <s>             auto | highs | branch-and-bound (default auto:
                           HiGHS for chemistry objectives, branch-and-bound
                           for quality-only or if HiGHS is unavailable).
  --explain                Explain every selection.
Import-plan options:
  --snapshot <ref>         Snapshot to plan for (default "latest").
  --metadata <file>        Existing DataFluxor dataset(s) used as a cache.
  --max-age-days <n>       Refetch cached metadata older than n days (default 30).
  --catalogue <file>       JSON {"total": n, "byGroup": {...}} catalogue counts,
                           for the bulk strategies' estimates.
  --remaining-credits <n>  Credits left; the plan is checked against it.
  --max-pages <n>          Pages per league partition before truncation (default 2).
  --license <file>         License configuration (default
                           ${DEFAULT_LICENSE_PATH}).
  --cache-dir <dir>        DataFluxor record cache and ledger directory (default
                           ${DEFAULT_DATAFLUXOR_DIR}).
  --json                   Print machine-readable JSON.

Transfers options (also every optimize option except --count, --min-different,
--lock-position and --all-formations; exactly one --formation):
  --market <file>          Market candidates (schema version 1). Required.
  --budget <coins>         Coins available for purchases. Required.
  --max-purchases <n>      At most n purchases (0-11, default 3).
  --platform <p>           console (default) or pc; other platforms' prices are
                           never mixed in.
  --max-price-age <hours>  Quotes older than this are stale (default 24 for the
                           demonstration market, 0.25 = 15 minutes for a real one).
  --stale <policy>         flag (use, but mark) or exclude. Default: flag for the
                           demonstration market, exclude for a real one.
  --quotes <quality>       Real markets: per-card (default: only the provider's
                           per-card reads) or any (also its players-list prices
                           that the card's per-card read supports; exploratory).
  --special <policy>       Real markets: assume-standard (default: Icon, Hero and
                           unsettled promo cards are scored for chemistry as
                           standard cards) or exclude (leave them out).
  --as-of <time>           Evaluate quote ages as of this ISO time instead of
                           now (historical research; reported as historical).
  --frontier               Plan at several budgets instead of one (default
                           0,25000,50000,100000,150000,250000,500000,1000000
                           plus --budget). A separate, longer run.
  --budgets <list>         Comma-separated budgets for --frontier.
  --price-buffer <pct>     Safety buffer: 0 (default), 5, 10 or 20. The budget
                           counts each quote plus pct percent, rounded up; the
                           quotes themselves are reported unchanged.
  --price-increase <pct>   Re-plan with every quoted price raised by pct percent
                           (rounded up), e.g. 10, 20, 30.
  --time-limit <s>         The WHOLE run's limit, shared by its stages
                           (owned-only XI, best plan, cheapest plan; per budget
                           with --frontier).

Market-demo options:
  --out <file>             Where to write it (e.g. data/market/market.json).
  --size <n>               Number of fictional candidates (default 500).
  --platform <p>           Main platform of the quotes (default console).
  --snapshot <ref>         Club whose clubs, leagues and nations are reused.

DataFluxor import options (also --snapshot, --license, --cache-dir,
--max-age-days, --max-pages):
  --approve-requests <n>   Requests approved for this run; must cover the plan's
                           hard maximum. Required for any live request.
  --strategy <id>          league-partitions (default) or per-card.
  --from-saved <file>      Saved response file to cache (repeat for several);
                           makes no request.
  --init-allowance <n>     Create the request ledger with n credits remaining.
  --metadata-dir <dir>     Where the dataset is written (default ${DEFAULT_METADATA_DIR}).
  -h, --help               Show this help.

${LIVE_SYNC_NOTE}
${METADATA_NOTE}
${CHEMISTRY_NOTE}
${SCORING_NOTE}
${OPTIMIZE_NOTE}
`;

type Command =
  | "report"
  | "import"
  | "snapshots"
  | "compare"
  | "status"
  | "metadata"
  | "enrich"
  | "coverage"
  | "unresolved"
  | "conflicts"
  | "formations"
  | "chemistry"
  | "profiles"
  | "score"
  | "rank"
  | "rank-all"
  | "compare-players"
  | "score-coverage"
  | "playstyle-evidence"
  | "scoring-reference"
  | "chemistry-styles"
  | "optimize"
  | "transfers"
  | "market-demo"
  | "import-plan"
  | "datafluxor-import"
  | "datafluxor-market-import";

const ALLOWED_OPTIONS: Record<Command, readonly string[]> = {
  report: ["expected-total", "diagnostics", "json"],
  import: ["expected-total", "store", "json"],
  snapshots: ["store", "json"],
  compare: ["store", "limit", "json"],
  status: ["store", "json"],
  metadata: ["json"],
  enrich: ["store", "metadata", "limit", "json"],
  coverage: ["store", "metadata", "json"],
  unresolved: ["store", "metadata", "limit", "json"],
  conflicts: ["store", "metadata", "limit", "json"],
  formations: ["json"],
  chemistry: [
    "store",
    "snapshot",
    "manager-nation",
    "manager-league",
    "no-manager",
    "loan-policy",
    "score-profile",
    "json",
  ],
  profiles: ["json"],
  score: [
    "store",
    "snapshot",
    "metadata",
    "profile",
    "adjust",
    "json",
    "position",
    "role",
    "score-mode",
    "reference",
  ],
  rank: [
    "store",
    "snapshot",
    "metadata",
    "profile",
    "adjust",
    "json",
    "role",
    "limit",
    "rank-by",
    "include-ineligible",
    "sensitivity",
    "score-mode",
    "reference",
  ],
  "rank-all": [
    "store",
    "snapshot",
    "metadata",
    "profile",
    "adjust",
    "json",
    "limit",
    "score-mode",
    "reference",
  ],
  "compare-players": [
    "store",
    "snapshot",
    "metadata",
    "profile",
    "adjust",
    "json",
    "role",
    "score-mode",
    "reference",
  ],
  "score-coverage": [
    "store",
    "snapshot",
    "metadata",
    "profile",
    "adjust",
    "json",
    "score-mode",
    "reference",
  ],
  "playstyle-evidence": ["store", "snapshot", "metadata", "json"],
  "scoring-reference": ["store", "snapshot", "metadata", "out", "json"],
  "chemistry-styles": ["out", "json"],
  optimize: [
    "store",
    "snapshot",
    "profile",
    "adjust",
    "json",
    "formation",
    "all-formations",
    "allow-unverified",
    "objective",
    "chemistry-weight",
    "min-chemistry",
    "count",
    "min-different",
    "lock",
    "lock-position",
    "exclude",
    "loans",
    "manager",
    "classifications",
    "strict-chemistry",
    "score-source",
    "metadata",
    "reference",
    "time-limit",
    "explain",
    "solver",
    "style-policy",
    "chemistry-styles",
  ],
  transfers: [
    "store",
    "snapshot",
    "profile",
    "adjust",
    "json",
    "formation",
    "allow-unverified",
    "objective",
    "chemistry-weight",
    "min-chemistry",
    "lock",
    "exclude",
    "loans",
    "manager",
    "classifications",
    "strict-chemistry",
    "score-source",
    "metadata",
    "reference",
    "time-limit",
    "solver",
    "style-policy",
    "chemistry-styles",
    "market",
    "budget",
    "max-purchases",
    "platform",
    "max-price-age",
    "stale",
    "quotes",
    "special",
    "as-of",
    "frontier",
    "budgets",
    "price-increase",
    "price-buffer",
  ],
  "market-demo": ["store", "snapshot", "out", "size", "platform", "json"],
  "import-plan": [
    "store",
    "snapshot",
    "metadata",
    "max-age-days",
    "catalogue",
    "remaining-credits",
    "max-pages",
    "license",
    "cache-dir",
    "json",
  ],
  "datafluxor-import": [
    "store",
    "snapshot",
    "license",
    "cache-dir",
    "metadata-dir",
    "max-age-days",
    "max-pages",
    "approve-requests",
    "strategy",
    "from-saved",
    "init-allowance",
  ],
  "datafluxor-market-import": [
    "store",
    "snapshot",
    "license",
    "cache-dir",
    "market-dir",
    "approve-requests",
    "dry-run",
    "from-saved",
    "leagues",
  ],
};

function isCommand(value: string | undefined): value is Command {
  return value !== undefined && Object.hasOwn(ALLOWED_OPTIONS, value);
}

class UsageError extends Error {}

export async function runCli(argv: readonly string[], io: CliIO): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      allowPositionals: true,
      options: {
        "expected-total": { type: "string" },
        json: { type: "boolean" },
        diagnostics: { type: "string" },
        store: { type: "string" },
        limit: { type: "string" },
        metadata: { type: "string", multiple: true },
        snapshot: { type: "string" },
        "manager-nation": { type: "string" },
        "manager-league": { type: "string" },
        "no-manager": { type: "boolean" },
        "loan-policy": { type: "string" },
        "score-profile": { type: "string" },
        profile: { type: "string" },
        role: { type: "string" },
        adjust: { type: "string", multiple: true },
        position: { type: "string" },
        "rank-by": { type: "string" },
        "include-ineligible": { type: "boolean" },
        sensitivity: { type: "boolean" },
        formation: { type: "string", multiple: true },
        "all-formations": { type: "boolean" },
        "allow-unverified": { type: "boolean" },
        objective: { type: "string" },
        "chemistry-weight": { type: "string" },
        "min-chemistry": { type: "string" },
        count: { type: "string" },
        "min-different": { type: "string" },
        lock: { type: "string", multiple: true },
        "lock-position": { type: "string", multiple: true },
        exclude: { type: "string", multiple: true },
        loans: { type: "string" },
        manager: { type: "string", multiple: true },
        classifications: { type: "string" },
        "strict-chemistry": { type: "boolean" },
        "score-source": { type: "string" },
        "score-mode": { type: "string" },
        reference: { type: "string" },
        "chemistry-styles": { type: "string" },
        "style-policy": { type: "string" },
        out: { type: "string" },
        "time-limit": { type: "string" },
        explain: { type: "boolean" },
        solver: { type: "string" },
        "max-age-days": { type: "string" },
        catalogue: { type: "string" },
        "remaining-credits": { type: "string" },
        "max-pages": { type: "string" },
        license: { type: "string" },
        "cache-dir": { type: "string" },
        "metadata-dir": { type: "string" },
        "approve-requests": { type: "string" },
        strategy: { type: "string" },
        "from-saved": { type: "string", multiple: true },
        "init-allowance": { type: "string" },
        "market-dir": { type: "string" },
        "dry-run": { type: "boolean" },
        leagues: { type: "string" },
        market: { type: "string" },
        budget: { type: "string" },
        "max-purchases": { type: "string" },
        platform: { type: "string" },
        "max-price-age": { type: "string" },
        stale: { type: "string" },
        quotes: { type: "string" },
        special: { type: "string" },
        "as-of": { type: "string" },
        frontier: { type: "boolean" },
        budgets: { type: "string" },
        "price-increase": { type: "string" },
        "price-buffer": { type: "string" },
        size: { type: "string" },
        help: { type: "boolean", short: "h" },
      },
    });
  } catch (err) {
    io.stderr(`${errorMessage(err)}\n\n${USAGE}`);
    return EXIT_USAGE;
  }

  const { values, positionals } = parsed;
  if (values.help === true) {
    io.stdout(USAGE);
    return EXIT_OK;
  }

  const [command, ...args] = positionals;
  if (!isCommand(command)) {
    io.stderr(
      `${command === undefined ? "Missing command." : `Unknown command "${command}".`}\n\n${USAGE}`,
    );
    return EXIT_USAGE;
  }
  const disallowed = Object.keys(values).filter(
    (k) => k !== "help" && !ALLOWED_OPTIONS[command].includes(k),
  );
  if (disallowed.length > 0) {
    io.stderr(`Option --${disallowed.join(", --")} is not valid for "${command}".\n\n${USAGE}`);
    return EXIT_USAGE;
  }

  const json = values.json === true;
  const store = new SnapshotStore(values.store ?? DEFAULT_SNAPSHOT_DIR);

  try {
    switch (command) {
      case "report": {
        const expectedTotal = optionalCount(values["expected-total"], "--expected-total");
        const maxDiagnostics = countOrAll(values.diagnostics ?? "25", "--diagnostics");
        return await runReport(args, { expectedTotal, maxDiagnostics, json }, io);
      }
      case "import": {
        const expectedTotal = optionalCount(values["expected-total"], "--expected-total");
        return await runImport(args, { expectedTotal, json, store }, io);
      }
      case "snapshots":
        requireArgs(args, 0, "snapshots takes no arguments");
        return await runSnapshots(store, json, io);
      case "compare": {
        requireArgs(args, 2, "compare needs exactly two snapshot references");
        const limit = countOrAll(values.limit ?? "20", "--limit");
        return await runCompare(args[0] ?? "", args[1] ?? "", { store, limit, json }, io);
      }
      case "status":
        requireArgs(args, 0, "status takes no arguments");
        return await runStatus(store, json, io);
      case "metadata":
        return await runMetadata(args, json, io);
      case "formations":
        requireArgs(args, 0, "formations takes no arguments");
        io.stdout(
          json
            ? JSON.stringify({ formations: FORMATIONS }, null, 2) + "\n"
            : formatFormations(FORMATIONS),
        );
        return EXIT_OK;
      case "chemistry": {
        requireArgs(args, 1, "chemistry needs exactly one lineup file");
        const loanPolicy = values["loan-policy"];
        if (
          loanPolicy !== undefined &&
          !["allow", "disallow", "allow-active"].includes(loanPolicy)
        ) {
          throw new UsageError('--loan-policy must be "allow", "disallow" or "allow-active".');
        }
        if (
          values["no-manager"] === true &&
          (values["manager-nation"] !== undefined || values["manager-league"] !== undefined)
        ) {
          throw new UsageError(
            "--no-manager cannot be combined with --manager-nation/--manager-league.",
          );
        }
        return await runChemistry(
          args[0] ?? "",
          {
            store,
            json,
            snapshotRef: values.snapshot ?? "latest",
            managerNation: optionalCount(values["manager-nation"], "--manager-nation"),
            managerLeague: optionalCount(values["manager-league"], "--manager-league"),
            noManager: values["no-manager"] === true,
            loanPolicy: loanPolicy as LoanPolicy | undefined,
            scoreProfile:
              values["score-profile"] === undefined
                ? undefined
                : resolveProfile(values["score-profile"], []),
          },
          io,
        );
      }
      case "profiles":
        requireArgs(args, 0, "profiles takes no arguments");
        io.stdout(
          json
            ? JSON.stringify({ profiles: SCORING_PROFILES }, null, 2) + "\n"
            : formatProfiles(SCORING_PROFILES),
        );
        return EXIT_OK;
      case "score":
      case "rank":
      case "rank-all":
      case "compare-players":
      case "score-coverage":
        return await runScoring(
          command,
          args,
          {
            store,
            json,
            snapshotRef: values.snapshot ?? "latest",
            metadata: values.metadata ?? [],
            profile: resolveProfile(values.profile ?? "balanced", values.adjust ?? []),
            role: values.role,
            position: values.position,
            limit: countOrAll(values.limit ?? (command === "rank-all" ? "5" : "20"), "--limit"),
            rankBy: parseRankBy(values["rank-by"]),
            includeIneligible: values["include-ineligible"] === true,
            sensitivity: values.sensitivity === true,
            mode: parseEnhancedMode(values["score-mode"], "--score-mode"),
            reference: values.reference,
          },
          io,
        );
      case "scoring-reference":
        requireArgs(args, 0, "scoring-reference takes options only");
        return await runScoringReference(
          values.snapshot ?? "latest",
          values.metadata ?? [],
          values.out,
          store,
          json,
          io,
        );
      case "chemistry-styles":
        requireArgs(args, 1, "chemistry-styles takes one file");
        return await runChemistryStyles(args[0] ?? "", values.out, json, io);
      case "playstyle-evidence":
        requireArgs(args, 0, "playstyle-evidence takes options only");
        return await runPlayStyleEvidence(
          values.snapshot ?? "latest",
          values.metadata ?? [],
          store,
          json,
          io,
        );
      case "optimize":
        requireArgs(args, 0, "optimize takes options only");
        return await runOptimize(values, store, json, io);
      case "transfers":
        requireArgs(args, 0, "transfers takes options only");
        return await runTransfersCommand(values, store, json, io);
      case "market-demo":
        requireArgs(args, 0, "market-demo takes options only");
        return await runMarketDemo(values, store, json, io);
      case "import-plan": {
        requireArgs(args, 0, "import-plan takes options only");
        const maxPages = optionalCount(values["max-pages"], "--max-pages");
        if (maxPages === 0) throw new UsageError("--max-pages must be at least 1.");
        return await runImportPlan(
          {
            store,
            json,
            snapshotRef: values.snapshot ?? "latest",
            metadata: values.metadata ?? [],
            maxAgeDays: optionalCount(values["max-age-days"], "--max-age-days"),
            catalogue: values.catalogue,
            remainingCredits: optionalCount(values["remaining-credits"], "--remaining-credits"),
            maxPages,
            licensePath: values.license ?? DEFAULT_LICENSE_PATH,
            cacheDir: values["cache-dir"] ?? DEFAULT_DATAFLUXOR_DIR,
          },
          io,
        );
      }
      case "datafluxor-import": {
        requireArgs(args, 0, "datafluxor-import takes options only");
        const strategy = values.strategy;
        if (strategy !== undefined && strategy !== "league-partitions" && strategy !== "per-card") {
          throw new UsageError("--strategy must be league-partitions or per-card.");
        }
        const maxPages = optionalCount(values["max-pages"], "--max-pages");
        if (maxPages === 0) throw new UsageError("--max-pages must be at least 1.");
        const cacheDir = values["cache-dir"] ?? DEFAULT_DATAFLUXOR_DIR;
        const initAllowance = optionalCount(values["init-allowance"], "--init-allowance");
        const snapshot =
          initAllowance === undefined ? await store.resolve(values.snapshot ?? "latest") : null;
        return await runDataFluxorImport({
          owned: snapshot?.players ?? [],
          snapshotId: snapshot?.id ?? "",
          licensePath: values.license ?? DEFAULT_LICENSE_PATH,
          datafluxorDir: cacheDir,
          metadataDir: values["metadata-dir"] ?? DEFAULT_METADATA_DIR,
          ledgerPath: join(cacheDir, "request-ledger.json"),
          fromSaved: values["from-saved"] ?? [],
          approveRequests: optionalCount(values["approve-requests"], "--approve-requests"),
          initAllowance,
          strategy,
          maxPages,
          maxAgeDays: optionalCount(values["max-age-days"], "--max-age-days"),
          now: io.now ?? (() => new Date()),
          readFile: io.readFile,
          stdout: io.stdout,
          stderr: io.stderr,
          ...(io.datafluxor ? { network: io.datafluxor } : {}),
        });
      }
      case "datafluxor-market-import": {
        requireArgs(args, 0, "datafluxor-market-import takes options only");
        const cacheDir = values["cache-dir"] ?? DEFAULT_DATAFLUXOR_DIR;
        const saved = values["from-saved"] ?? [];
        if (saved.length > 1) throw new UsageError("--from-saved takes one import directory.");
        const dryRun = values["dry-run"] === true;
        const approve = optionalCount(values["approve-requests"], "--approve-requests");
        if ((dryRun ? 1 : 0) + (approve !== undefined ? 1 : 0) + (saved.length > 0 ? 1 : 0) > 1)
          throw new UsageError("Use only one of --dry-run, --approve-requests and --from-saved.");
        const leagues = values.leagues
          ?.split(",")
          .map((x) => x.trim())
          .filter((x) => x !== "")
          .map((x) => {
            if (!/^\d{1,9}$/.test(x) || Number(x) < 1)
              throw new UsageError("--leagues must be a comma list of league ids.");
            return Number(x);
          });
        const snapshot = await store.resolve(values.snapshot ?? "latest");
        return await runMarketImport({
          owned: snapshot.players,
          snapshotId: snapshot.id,
          licensePath: values.license ?? DEFAULT_LICENSE_PATH,
          datafluxorDir: cacheDir,
          marketDir: values["market-dir"] ?? DEFAULT_REAL_MARKET_DIR,
          ledgerPath: join(cacheDir, "request-ledger.json"),
          approveRequests: approve,
          dryRun,
          fromSaved: saved[0],
          leagues,
          now: io.now ?? (() => new Date()),
          readFile: io.readFile,
          stdout: io.stdout,
          stderr: io.stderr,
          ...(io.datafluxor ? { network: io.datafluxor } : {}),
        });
      }
      case "enrich":
      case "coverage":
      case "unresolved":
      case "conflicts": {
        requireArgs(args, 1, `${command} needs exactly one snapshot reference`);
        const limit = countOrAll(values.limit ?? "20", "--limit");
        return await runEnrichment(
          command,
          args[0] ?? "",
          { store, limit, json, metadata: values.metadata ?? [] },
          io,
        );
      }
    }
  } catch (err) {
    if (err instanceof UsageError) {
      io.stderr(`${err.message}\n\n${USAGE}`);
      return EXIT_USAGE;
    }
    if (err instanceof SnapshotNotFoundError) {
      io.stderr(`${err.message}\n`);
      return EXIT_USAGE;
    }
    throw err;
  }
}

// --- report (Phase 0 behaviour, unchanged) ---------------------------------

async function runReport(
  files: readonly string[],
  opts: { expectedTotal: number | undefined; maxDiagnostics: number; json: boolean },
  io: CliIO,
): Promise<number> {
  if (files.length === 0) throw new UsageError("No input files given.");

  const sources: ClubSource[] = [];
  for (const file of files) {
    let text: string;
    try {
      text = await io.readFile(file);
    } catch (err) {
      io.stderr(`Cannot read ${file}: ${errorMessage(err)}\n`);
      return EXIT_USAGE;
    }
    try {
      sources.push({ label: file, data: JSON.parse(text) as unknown });
    } catch (err) {
      io.stderr(`Invalid JSON in ${file}: ${errorMessage(err)}\n`);
      return EXIT_USAGE;
    }
  }

  const result = parseClubSources(
    sources,
    opts.expectedTotal === undefined ? {} : { expectedTotal: opts.expectedTotal },
  );
  const summary = summarizeClub(result.players);
  io.stdout(
    opts.json
      ? JSON.stringify(buildJsonReport(result, summary), null, 2) + "\n"
      : formatTextReport(result, summary, { maxDiagnostics: opts.maxDiagnostics }),
  );
  return result.diagnostics.some((d) => d.severity === "error") ? EXIT_IMPORT_ERRORS : EXIT_OK;
}

// --- import ------------------------------------------------------------------

async function runImport(
  files: readonly string[],
  opts: { expectedTotal: number | undefined; json: boolean; store: SnapshotStore },
  io: CliIO,
): Promise<number> {
  if (files.length === 0) throw new UsageError("No input files given.");
  const provider = new LocalFileProvider({ paths: files, readFile: io.readFile });
  const run = await syncToStore(
    provider,
    opts.store,
    {
      ...(opts.expectedTotal === undefined ? {} : { expectedTotal: opts.expectedTotal }),
      ...(io.signal ? { signal: io.signal } : {}),
    },
    io.now ? { now: io.now } : {},
  );
  io.stdout(
    opts.json ? JSON.stringify(importResultToJson(run), null, 2) + "\n" : formatImportResult(run),
  );
  const hasErrors = run.snapshot.diagnostics.some((d) => d.severity === "error");
  return run.snapshot.outcome === "succeeded" && !hasErrors ? EXIT_OK : EXIT_IMPORT_ERRORS;
}

// --- snapshots / compare / status --------------------------------------------

async function runSnapshots(store: SnapshotStore, json: boolean, io: CliIO): Promise<number> {
  const listing = await store.list();
  io.stdout(
    json ? JSON.stringify(listing, null, 2) + "\n" : formatSnapshotList(listing, store.dir),
  );
  return EXIT_OK;
}

async function runCompare(
  baseRef: string,
  targetRef: string,
  opts: { store: SnapshotStore; limit: number; json: boolean },
  io: CliIO,
): Promise<number> {
  const base = await opts.store.resolve(baseRef);
  const target = await opts.store.resolve(targetRef);
  const diff = compareSnapshots(base, target);
  io.stdout(
    opts.json
      ? JSON.stringify(diffToJson(diff), null, 2) + "\n"
      : formatDiff(diff, toSnapshotMeta(base), toSnapshotMeta(target), opts.limit),
  );
  return EXIT_OK;
}

async function runStatus(store: SnapshotStore, json: boolean, io: CliIO): Promise<number> {
  const status = computeSyncStatus(await store.list());
  io.stdout(
    json
      ? JSON.stringify({ ...status, liveSyncAvailable: false }, null, 2) + "\n"
      : formatSyncStatus(status, store.dir),
  );
  return EXIT_OK;
}

// --- metadata / enrichment ----------------------------------------------------

type CatalogLoad =
  | { ok: true; loaded: readonly LoadedDataset[]; catalog: MetadataCatalog }
  | { ok: false; exitCode: number };

async function loadCatalog(paths: readonly string[], io: CliIO): Promise<CatalogLoad> {
  if (paths.length === 0) return { ok: true, loaded: [], catalog: MetadataCatalog.empty() };
  const result = await new LocalMetadataProvider({ paths, readFile: io.readFile }).loadMetadata();
  if (!result.ok) {
    const issues = result.issues.map((i) => `  ${i.path}: ${i.message}`);
    io.stderr([result.message, ...issues].join("\n") + "\n");
    return {
      ok: false,
      exitCode: result.code === "SOURCE_UNAVAILABLE" ? EXIT_USAGE : EXIT_IMPORT_ERRORS,
    };
  }
  return { ok: true, loaded: result.datasets, catalog: new MetadataCatalog(result.datasets) };
}

async function runMetadata(files: readonly string[], json: boolean, io: CliIO): Promise<number> {
  if (files.length === 0) throw new UsageError("No metadata files given.");
  const load = await loadCatalog(files, io);
  if (!load.ok) return load.exitCode;
  const { loaded, catalog } = load;
  io.stdout(
    json
      ? JSON.stringify(
          {
            datasets: loaded.map((l) => ({
              ...l.ref,
              provenance: l.dataset.provenance,
              counts: {
                players: l.dataset.players.length,
                cards: l.dataset.cards.length,
                formations: l.dataset.formations.length,
              },
            })),
            combined: catalog.counts(),
            verifiedCodeMappings: catalog.codes.sizes(),
            conflicts: { records: catalog.recordConflicts(), codes: catalog.codeConflicts() },
          },
          null,
          2,
        ) + "\n"
      : formatDatasetSummary(loaded, catalog),
  );
  return EXIT_OK;
}

async function runEnrichment(
  command: "enrich" | "coverage" | "unresolved" | "conflicts",
  ref: string,
  opts: { store: SnapshotStore; limit: number; json: boolean; metadata: readonly string[] },
  io: CliIO,
): Promise<number> {
  const snapshot = await opts.store.resolve(ref);
  const load = await loadCatalog(opts.metadata, io);
  if (!load.ok) return load.exitCode;
  const players = enrichPlayers(snapshot.players, load.catalog);
  const report = buildEnrichmentReport(players, load.catalog);

  if (opts.json) {
    const body =
      command === "enrich"
        ? { snapshotId: snapshot.id, report, players }
        : command === "coverage"
          ? {
              snapshotId: snapshot.id,
              ...report,
              conflicts: undefined,
              catalogConflicts: undefined,
            }
          : command === "unresolved"
            ? {
                snapshotId: snapshot.id,
                datasets: report.datasets,
                unresolved: Object.fromEntries(
                  Object.entries(report.codes).map(([d, c]) => [d, c.unresolved]),
                ),
              }
            : {
                snapshotId: snapshot.id,
                datasets: report.datasets,
                conflicts: report.conflicts,
                catalogConflicts: report.catalogConflicts,
                missingFields: Object.fromEntries(
                  Object.entries(report.fields).map(([f, c]) => [
                    f,
                    { missing: c.missing, reasons: c.missingReasons },
                  ]),
                ),
              };
    io.stdout(JSON.stringify(body, null, 2) + "\n");
    return EXIT_OK;
  }

  switch (command) {
    case "enrich":
      io.stdout(formatEnrichment(players, report, snapshot.id, opts.limit));
      break;
    case "coverage":
      io.stdout(formatCoverage(report, snapshot.id));
      break;
    case "unresolved":
      io.stdout(formatUnresolved(report, snapshot.id, opts.limit));
      break;
    case "conflicts":
      io.stdout(formatConflicts(report, snapshot.id, opts.limit));
      break;
  }
  return EXIT_OK;
}

// --- import-plan ----------------------------------------------------------------

async function runImportPlan(
  opts: {
    store: SnapshotStore;
    json: boolean;
    snapshotRef: string;
    metadata: readonly string[];
    maxAgeDays: number | undefined;
    catalogue: string | undefined;
    remainingCredits: number | undefined;
    maxPages: number | undefined;
    licensePath: string;
    cacheDir: string;
  },
  io: CliIO,
): Promise<number> {
  const snapshot = await opts.store.resolve(opts.snapshotRef);
  const load = await loadCatalog(opts.metadata, io);
  if (!load.ok) return load.exitCode;

  // Only real DataFluxor datasets count as cache; synthetic ones never do.
  const cached = new Map<number, string>();
  for (const { dataset } of load.loaded) {
    if (dataset.provenance.sourceId !== DATAFLUXOR_SOURCE_ID) continue;
    for (const c of dataset.cards) {
      const prev = cached.get(c.resourceId);
      if (prev === undefined || prev < dataset.provenance.retrievedAt) {
        cached.set(c.resourceId, dataset.provenance.retrievedAt);
      }
    }
  }

  // The record cache (written by datafluxor-import) carries per-card times.
  for (const [id, at] of await readCacheTimes(opts.cacheDir, io.readFile)) {
    const prev = cached.get(id);
    if (prev === undefined || prev < at) cached.set(id, at);
  }
  const ledger = await readLedgerSummary(join(opts.cacheDir, "request-ledger.json"), io.readFile);
  const remainingCredits = opts.remainingCredits ?? ledger?.remaining;

  let catalogue: CatalogueStats | undefined;
  if (opts.catalogue !== undefined) {
    let data: unknown;
    try {
      data = JSON.parse(await io.readFile(opts.catalogue)) as unknown;
    } catch (err) {
      io.stderr(`Cannot read catalogue file ${opts.catalogue}: ${errorMessage(err)}\n`);
      return EXIT_USAGE;
    }
    const parsed = CatalogueStatsSchema.safeParse(data);
    if (!parsed.success) {
      io.stderr(
        `Catalogue file ${opts.catalogue} is invalid: ${parsed.error.issues[0]?.message ?? ""}\n`,
      );
      return EXIT_USAGE;
    }
    catalogue = parsed.data;
  }

  const now = (io.now ?? (() => new Date()))();
  const plan = planImport({
    owned: snapshot.players,
    cached,
    now,
    ...(opts.maxAgeDays === undefined ? {} : { maxAgeDays: opts.maxAgeDays }),
    ...(catalogue === undefined ? {} : { catalogue }),
    ...(remainingCredits === undefined ? {} : { remainingCredits }),
    ...(opts.maxPages === undefined ? {} : { maxPagesPerPartition: opts.maxPages }),
  });
  const { config, problem } = await readLicenseConfig(opts.licensePath, io.readFile);
  const decision = evaluateLicense(config, { now, transportKind: "network" });
  const license =
    problem === null || decision.allowed
      ? decision
      : { allowed: false as const, reasons: [problem, ...decision.reasons] };

  io.stdout(
    opts.json
      ? JSON.stringify(
          {
            snapshotId: snapshot.id,
            plan,
            license,
            requestsMade: 0,
            ledger,
            networkImportAvailable: license.allowed && ledger !== null,
          },
          null,
          2,
        ) + "\n"
      : formatImportPlan(plan, license, snapshot.id) +
          (ledger === null
            ? "Request ledger: none (create one with datafluxor-import --init-allowance <n>).\n"
            : `Request ledger: ${ledger.used} used, ${ledger.remaining} credits remaining.\n`),
  );
  return EXIT_OK;
}

/** Used and remaining credits from the request ledger, or null when there is none. */
async function readLedgerSummary(
  path: string,
  read: (path: string) => Promise<string>,
): Promise<{ used: number; remaining: number; credits: number } | null> {
  try {
    const d = JSON.parse(await read(path)) as {
      used?: unknown;
      allowance?: { credits?: unknown };
    };
    const used = typeof d.used === "number" ? d.used : null;
    const credits = typeof d.allowance?.credits === "number" ? d.allowance.credits : null;
    if (used === null || credits === null) return null;
    return { used, credits, remaining: Math.max(0, credits - used) };
  } catch {
    return null;
  }
}

// --- chemistry ------------------------------------------------------------------

async function runChemistry(
  file: string,
  opts: {
    store: SnapshotStore;
    json: boolean;
    snapshotRef: string;
    managerNation: number | undefined;
    managerLeague: number | undefined;
    noManager: boolean;
    loanPolicy: LoanPolicy | undefined;
    scoreProfile: ScoringProfile | undefined;
  },
  io: CliIO,
): Promise<number> {
  let data: unknown;
  try {
    data = JSON.parse(await io.readFile(file)) as unknown;
  } catch (err) {
    io.stderr(`Cannot read lineup file ${file}: ${errorMessage(err)}\n`);
    return EXIT_USAGE;
  }
  const snapshot = await opts.store.resolve(opts.snapshotRef);
  let resolved;
  try {
    resolved = resolveLineup(parseLineupFile(data), snapshot.players);
  } catch (err) {
    if (err instanceof LineupFileError) {
      io.stderr(`${err.message}\n`);
      return EXIT_USAGE;
    }
    throw err;
  }

  const fileManager = resolved.manager;
  const manager = opts.noManager
    ? null
    : opts.managerNation !== undefined || opts.managerLeague !== undefined
      ? {
          nationId: opts.managerNation ?? fileManager?.nationId ?? null,
          leagueId: opts.managerLeague ?? fileManager?.leagueId ?? null,
        }
      : fileManager;
  const now = (io.now ?? (() => new Date()))();
  const validation = validateLineup(resolved.lineup, {
    loanPolicy: opts.loanPolicy ?? resolved.loanPolicy,
    nowEpochSeconds: Math.floor(now.getTime() / 1000),
    missingItemIds: resolved.missingItemIds,
  });
  const result = calculateChemistry(resolved.lineup, {
    ruleset: FC27_RULESET,
    manager,
    affiliations: resolved.affiliations,
  });

  const lineupScores = opts.scoreProfile
    ? evaluateLineup(
        resolved.lineup,
        new Map(snapshot.players.map((p) => [p.itemId, toScoringCard(p)])),
        result,
        opts.scoreProfile,
      )
    : null;

  if (opts.json) {
    io.stdout(
      JSON.stringify(
        {
          snapshotId: snapshot.id,
          formation: resolved.lineup.formation,
          ruleset: { id: FC27_RULESET.id, version: FC27_RULESET.version },
          validation,
          chemistry: result,
          observedRecords: resolved.observedRecords,
          intrinsicScores: lineupScores,
          inGameParityVerified: false,
        },
        null,
        2,
      ) + "\n",
    );
  } else {
    const owned = new Map(snapshot.players.map((p) => [p.itemId, p]));
    io.stdout(
      formatChemistry(
        result,
        validation,
        resolved.lineup.formation,
        FC27_RULESET,
        owned,
        snapshot.id,
        resolved.observedRecords,
      ) + (lineupScores ? formatLineupScores(lineupScores) : ""),
    );
  }
  return validation.valid ? EXIT_OK : EXIT_IMPORT_ERRORS;
}

// --- optimize -------------------------------------------------------------------

const ClassificationsSchema = z.record(
  z.string().regex(/^\d+$/),
  z.enum(["standard", "icon", "hero", "hall-of-fut"]),
);

interface OptimizeValues {
  readonly snapshot?: string | undefined;
  readonly profile?: string | undefined;
  readonly adjust?: string[] | undefined;
  readonly formation?: string[] | undefined;
  readonly "all-formations"?: boolean | undefined;
  readonly "allow-unverified"?: boolean | undefined;
  readonly objective?: string | undefined;
  readonly "chemistry-weight"?: string | undefined;
  readonly "min-chemistry"?: string | undefined;
  readonly count?: string | undefined;
  readonly "min-different"?: string | undefined;
  readonly lock?: string[] | undefined;
  readonly "lock-position"?: string[] | undefined;
  readonly exclude?: string[] | undefined;
  readonly loans?: string | undefined;
  readonly manager?: string[] | undefined;
  readonly classifications?: string | undefined;
  readonly "strict-chemistry"?: boolean | undefined;
  readonly "score-source"?: string | undefined;
  readonly metadata?: string[] | undefined;
  readonly reference?: string | undefined;
  readonly "time-limit"?: string | undefined;
  readonly explain?: boolean | undefined;
  readonly solver?: string | undefined;
  readonly "chemistry-styles"?: string | undefined;
  readonly "style-policy"?: string | undefined;
}

function itemIdArg(text: string, flag: string): number {
  const n = parseNonNegativeInt(text);
  if (n === undefined || n === 0)
    throw new UsageError(`${flag} expects an item ID, got "${text}".`);
  return n;
}

/** Default end-to-end optimization budget for the CLI, in seconds. */
export const DEFAULT_TIME_LIMIT_S = 10;

/** Default optimizer backend for the CLI (see docs/lineup-optimization.md, "Solver selection"). */
export const DEFAULT_SOLVER = "auto";

function selectFormations(v: OptimizeValues): Formation[] {
  const allowUnverified = v["allow-unverified"] === true;
  if (v.formation && v.formation.length > 0) {
    return v.formation.map((id) => {
      const f = getFormation(id);
      if (!f) throw new UsageError(`Unknown formation "${id}". Run "formations" to list them.`);
      if (f.verification !== "verified" && !allowUnverified) {
        throw new UsageError(
          `Formation ${id} has an unverified (${f.verification}) slot layout; pass --allow-unverified to use it.`,
        );
      }
      return f;
    });
  }
  const pool = ALL_FORMATIONS.filter((f) => allowUnverified || f.verification === "verified");
  if (v["all-formations"] === true) return pool;
  return ALL_FORMATIONS.filter((f) => f.verification === "verified");
}

function parseManagers(args: readonly string[] | undefined): (Manager | null)[] {
  if (!args || args.length === 0) return [null];
  return args.map((a) => {
    if (a === "none") return null;
    const m = /^(\d+):(\d+)$/.exec(a);
    if (!m) throw new UsageError(`--manager expects <nationId>:<leagueId> or "none", got "${a}".`);
    return { nationId: Number(m[1]), leagueId: Number(m[2]) };
  });
}

/** Everything an optimization needs except the request's result-shaping options. */
interface PreparedOptimization {
  readonly snapshot: ClubSnapshot;
  readonly cards: OptimizerCard[];
  readonly config: Omit<OptimizeRequest, "cards" | "count" | "minDifferentPlayers">;
  readonly scoreSource: ScoringMode | "rating";
  readonly reference: ScoringReference | null;
  readonly styles: ChemistryStyleTable | undefined;
}

/**
 * Parses the optimizer options and loads the snapshot, scoring cards, frozen
 * reference and style table: shared by "optimize" and "transfers", so both run
 * under exactly the same configuration.
 */
async function prepareOptimization(
  v: OptimizeValues,
  store: SnapshotStore,
  io: CliIO,
): Promise<PreparedOptimization | { exitCode: number }> {
  const objective = v.objective ?? "balanced";
  if (!["balanced", "quality", "chemistry-first", "chemistry-adjusted"].includes(objective)) {
    throw new UsageError(
      '--objective must be "balanced", "quality", "chemistry-first" or "chemistry-adjusted".',
    );
  }
  const adjusted = objective === "chemistry-adjusted";
  const stylesFile = v["chemistry-styles"];
  if (adjusted && stylesFile === undefined)
    throw new UsageError("--objective chemistry-adjusted needs --chemistry-styles <file>.");
  if (!adjusted && stylesFile !== undefined)
    throw new UsageError("--chemistry-styles applies only to --objective chemistry-adjusted.");
  const stylePolicy = v["style-policy"] ?? "equipped";
  if (stylePolicy !== "equipped" && stylePolicy !== "optimize")
    throw new UsageError('--style-policy must be "equipped" or "optimize".');
  if (!adjusted && v["style-policy"] !== undefined)
    throw new UsageError("--style-policy applies only to --objective chemistry-adjusted.");
  const loans = v.loans ?? "exclude";
  if (loans !== "exclude" && loans !== "active")
    throw new UsageError('--loans must be "exclude" or "active".');
  const scoreSource = v["score-source"] ?? "baseline";
  if (
    scoreSource !== "baseline" &&
    scoreSource !== "rating" &&
    scoreSource !== "enhanced-conservative" &&
    scoreSource !== "enhanced-experimental"
  ) {
    throw new UsageError(
      '--score-source must be "baseline", "rating", "enhanced-conservative" or "enhanced-experimental".',
    );
  }
  const enhanced =
    scoreSource === "enhanced-conservative" || scoreSource === "enhanced-experimental";
  const metadataFiles = v.metadata ?? [];
  if (enhanced && metadataFiles.length === 0)
    throw new UsageError(`--score-source ${scoreSource} needs --metadata <file>.`);
  if (adjusted && metadataFiles.length === 0)
    throw new UsageError(
      "--objective chemistry-adjusted needs --metadata <file> (boosts apply to detailed attributes).",
    );
  if (!enhanced && !adjusted && metadataFiles.length > 0)
    throw new UsageError(
      "--metadata applies only to the enhanced score sources and the chemistry-adjusted objective.",
    );
  const weightText = v["chemistry-weight"];
  let chemistryWeight: number | undefined;
  if (weightText !== undefined) {
    chemistryWeight = Number(weightText);
    if (!/^\d+(\.\d+)?$/.test(weightText))
      throw new UsageError("--chemistry-weight must be a non-negative number.");
    if (objective !== "balanced")
      throw new UsageError(
        adjusted
          ? "--chemistry-weight does not apply to chemistry-adjusted: chemistry acts through the style boosts, so a weight would count it twice."
          : "--chemistry-weight applies only to --objective balanced.",
      );
  }
  const timeLimit = optionalCount(v["time-limit"], "--time-limit") ?? DEFAULT_TIME_LIMIT_S;
  const solver = v.solver ?? DEFAULT_SOLVER;
  if (solver !== "branch-and-bound" && solver !== "highs" && solver !== "auto") {
    throw new UsageError('--solver must be "branch-and-bound", "highs" or "auto".');
  }
  const positionLocks = (v["lock-position"] ?? []).map((a) => {
    const m = /^([A-Z]+)=(\d+)$/.exec(a);
    if (!m) throw new UsageError(`--lock-position expects <slotId>=<itemId>, got "${a}".`);
    return { slotId: m[1] ?? "", itemId: Number(m[2]) };
  });
  const formations = selectFormations(v);
  const managers = parseManagers(v.manager);
  let profile = resolveProfile(v.profile ?? "balanced", v.adjust ?? []);

  const declared = new Map<number, ChemistryProfile>();
  if (v.classifications !== undefined) {
    let data: unknown;
    try {
      data = JSON.parse(await io.readFile(v.classifications)) as unknown;
    } catch (err) {
      io.stderr(`Cannot read classifications file: ${errorMessage(err)}\n`);
      return { exitCode: EXIT_USAGE };
    }
    const parsed = ClassificationsSchema.safeParse(data);
    if (!parsed.success) {
      io.stderr(
        'Classifications file must map item IDs to "standard", "icon", "hero" or "hall-of-fut".\n',
      );
      return { exitCode: EXIT_USAGE };
    }
    for (const [id, classification] of Object.entries(parsed.data)) {
      declared.set(Number(id), { classification, basis: "declared" });
    }
  }

  const snapshot = await store.resolve(v.snapshot ?? "latest");
  let reference: ScoringReference | null = null;
  let styles: ChemistryStyleTable | undefined;
  if (stylesFile !== undefined) {
    const loaded = await readChemistryStyleTable(stylesFile, io);
    if ("exitCode" in loaded) return { exitCode: loaded.exitCode };
    styles = loaded.table;
  }
  let modeCards: ReadonlyMap<number, ScoringCard> | undefined;
  if (enhanced) {
    const built = await scoringCards(snapshot, metadataFiles, io, scoreSource, v.reference, styles);
    if ("exitCode" in built) return { exitCode: built.exitCode };
    modeCards = new Map(built.cards.map((c) => [c.itemId ?? -1, c]));
    profile = withDetailedReference(profile, built.reference?.detailed);
    reference = built.reference;
  } else if (styles) {
    // Baseline (or rating) scores with the style view: the enrichment supplies
    // only the attributes the boosts apply to.
    const loaded = await enrichedWithInference(snapshot, metadataFiles, io);
    if ("exitCode" in loaded) return { exitCode: loaded.exitCode };
    const table = styles;
    modeCards = new Map(
      snapshot.players.map((p, i) => [
        p.itemId,
        toScoringCard(p, loaded.enriched[i] ?? null, { mode: "baseline", chemistryStyles: table }),
      ]),
    );
  }
  const cards = toOptimizerCards(snapshot.players, declared, modeCards);
  let highs: HighsInstance | undefined;
  if (solver !== "branch-and-bound") {
    try {
      highs = await loadHighs();
    } catch (err) {
      if (solver === "highs") {
        io.stderr(`Cannot load the HiGHS solver: ${errorMessage(err)}\n`);
        return { exitCode: EXIT_USAGE };
      }
      io.stderr(`HiGHS unavailable (${errorMessage(err)}); using branch-and-bound.\n`);
    }
  }
  const config: PreparedOptimization["config"] = {
    formations,
    scoringProfile: profile,
    scoreSource: scoreSource,
    objective: {
      mode: objective as ObjectiveMode,
      ...(chemistryWeight === undefined ? {} : { chemistryWeight }),
    },
    minChemistry: optionalCount(v["min-chemistry"], "--min-chemistry") ?? 0,
    lockedItems: (v.lock ?? []).map((x) => itemIdArg(x, "--lock")),
    excludedItems: (v.exclude ?? []).map((x) => itemIdArg(x, "--exclude")),
    positionLocks,
    loanPolicy: loans,
    managers,
    strictChemistry: v["strict-chemistry"] === true,
    nowEpochSeconds: Math.floor((io.now ?? (() => new Date()))().getTime() / 1000),
    ruleset: FC27_RULESET,
    limits: { timeMs: timeLimit * 1000 },
    solver,
    ...(styles ? { chemistryStyles: styles, stylePolicy } : {}),
    ...(highs ? { highs } : {}),
    ...(io.signal ? { signal: io.signal } : {}),
    club: {
      observed: snapshot.completeness.observed,
      expectedTotal: snapshot.completeness.expectedTotal,
    },
  };
  return { snapshot, cards, config, scoreSource, reference, styles };
}

async function runOptimize(
  v: OptimizeValues,
  store: SnapshotStore,
  json: boolean,
  io: CliIO,
): Promise<number> {
  const prepared = await prepareOptimization(v, store, io);
  if ("exitCode" in prepared) return prepared.exitCode;
  const { snapshot, cards, config } = prepared;
  let lastProgress = Date.now();
  const result = optimizeLineups({
    ...config,
    cards,
    count: optionalCount(v.count, "--count") ?? 5,
    minDifferentPlayers: optionalCount(v["min-different"], "--min-different") ?? 1,
    onProgress: (p) => {
      if (json || Date.now() - lastProgress < 2000) return;
      lastProgress = Date.now();
      io.stderr(
        `  … ${p.formationId}: ${String(p.nodes)} nodes, ${(p.elapsedMs / 1000).toFixed(1)} s, best ${p.incumbent === null ? "none" : p.incumbent.toFixed(3)}\n`,
      );
    },
  });
  if (json) {
    io.stdout(JSON.stringify({ snapshotId: snapshot.id, ...result }, null, 2) + "\n");
  } else {
    const owned = new Map<number, OwnedPlayer>(snapshot.players.map((p) => [p.itemId, p]));
    io.stdout(formatOptimization(result, owned, v.explain === true));
  }
  switch (result.status) {
    case "optimal":
    case "feasible":
      return EXIT_OK;
    case "invalid-request":
      return EXIT_USAGE;
    default:
      return EXIT_IMPORT_ERRORS;
  }
}

// --- transfers (Phase 7A) --------------------------------------------------------

interface TransferValues extends OptimizeValues {
  readonly market?: string | undefined;
  readonly budget?: string | undefined;
  readonly "max-purchases"?: string | undefined;
  readonly platform?: string | undefined;
  readonly "max-price-age"?: string | undefined;
  readonly stale?: string | undefined;
  readonly quotes?: string | undefined;
  readonly special?: string | undefined;
  readonly "as-of"?: string | undefined;
  readonly frontier?: boolean | undefined;
  readonly budgets?: string | undefined;
  readonly "price-increase"?: string | undefined;
  readonly "price-buffer"?: string | undefined;
  readonly out?: string | undefined;
  readonly size?: string | undefined;
}

function parsePlatform(value: string | undefined): MarketPlatform {
  const p = value ?? "console";
  if (!(MARKET_PLATFORMS as readonly string[]).includes(p))
    throw new UsageError(`--platform must be ${MARKET_PLATFORMS.join(" or ")}.`);
  return p as MarketPlatform;
}

async function runTransfersCommand(
  v: TransferValues,
  store: SnapshotStore,
  json: boolean,
  io: CliIO,
): Promise<number> {
  if (v.market === undefined) throw new UsageError("transfers needs --market <file>.");
  const budget = optionalCount(v.budget, "--budget");
  if (budget === undefined) throw new UsageError("transfers needs --budget <coins>.");
  const maxPurchases = optionalCount(v["max-purchases"], "--max-purchases") ?? 3;
  if (maxPurchases > 11) throw new UsageError("--max-purchases must be 0-11.");
  if ((v.formation ?? []).length > 1)
    throw new UsageError("transfers plans one formation: give at most one --formation.");
  const platform = parsePlatform(v.platform);
  const ageText = v["max-price-age"];
  const ageGiven = ageText === undefined ? undefined : Number(ageText);
  if (ageGiven !== undefined && (!Number.isFinite(ageGiven) || ageGiven <= 0))
    throw new UsageError("--max-price-age must be a positive number of hours.");
  if (v.stale !== undefined && v.stale !== "flag" && v.stale !== "exclude")
    throw new UsageError('--stale must be "flag" or "exclude".');
  if (v.quotes !== undefined && v.quotes !== "any" && v.quotes !== "per-card")
    throw new UsageError('--quotes must be "any" or "per-card".');
  const special = v.special ?? "assume-standard";
  if (special !== "assume-standard" && special !== "exclude")
    throw new UsageError('--special must be "assume-standard" or "exclude".');
  const asOfText = v["as-of"];
  const asOfMs = asOfText === undefined ? undefined : Date.parse(asOfText);
  if (
    asOfMs !== undefined &&
    (!Number.isFinite(asOfMs) || !/[zZ]|[+-]\d\d:\d\d$/.test(asOfText ?? ""))
  )
    throw new UsageError(
      "--as-of must be an ISO time with a time zone, e.g. 2026-12-24T17:33:26Z.",
    );
  const increaseText = v["price-increase"];
  const increase = increaseText === undefined ? 0 : Number(increaseText);
  if (!/^\d+(\.\d+)?$/.test(increaseText ?? "0") || increase > 500)
    throw new UsageError("--price-increase must be a percentage from 0 to 500.");
  const bufferText = v["price-buffer"] ?? "0";
  if (!["0", "5", "10", "20"].includes(bufferText))
    throw new UsageError("--price-buffer must be 0, 5, 10 or 20 (percent).");
  const priceBuffer = Number(bufferText) / 100;
  if (v.budgets !== undefined && v.frontier !== true)
    throw new UsageError("--budgets applies only with --frontier.");
  const frontierBudgets =
    v.frontier === true
      ? v.budgets === undefined
        ? [...FRONTIER_BUDGETS, budget]
        : v.budgets.split(",").map((b) => {
            const n = parseNonNegativeInt(b.trim().replace(/_/g, ""));
            if (n === undefined) throw new UsageError(`--budgets: "${b}" is not a whole number.`);
            return n;
          })
      : null;

  const prepared = await prepareOptimization(
    { ...v, formation: v.formation && v.formation.length > 0 ? v.formation : ["4-3-3"] },
    store,
    io,
  );
  if ("exitCode" in prepared) return prepared.exitCode;
  let raw: unknown;
  try {
    raw = JSON.parse(await io.readFile(v.market)) as unknown;
  } catch (err) {
    io.stderr(`Cannot read market file: ${errorMessage(err)}\n`);
    return EXIT_USAGE;
  }
  const clock = (io.now ?? (() => new Date()))().getTime();
  const now = asOfMs ?? clock;
  // Defaults depend on the market: a real market gets the provider's 15-minute
  // freshness, excludes stale quotes and uses per-card reads; explicit options win.
  const realMarket =
    typeof raw === "object" && raw !== null && (raw as { synthetic?: unknown }).synthetic === false;
  const maxPriceAgeHours =
    ageGiven ?? (realMarket ? REAL_MARKET_DEFAULTS.maxPriceAgeHours : DEFAULT_MAX_PRICE_AGE_HOURS);
  const stale: "flag" | "exclude" =
    v.stale === "flag" || v.stale === "exclude"
      ? v.stale
      : realMarket
        ? REAL_MARKET_DEFAULTS.stale
        : "flag";
  const quoteQuality: QuoteQuality =
    v.quotes === "any" || v.quotes === "per-card"
      ? v.quotes
      : realMarket
        ? REAL_MARKET_DEFAULTS.quoteQuality
        : "any";
  const selected = selectMarket(
    raw,
    { platform, maxPriceAgeHours, stale, nowEpochMs: now, quoteQuality, special },
    {
      resourceIds: new Set(prepared.snapshot.players.map((p) => p.resourceId)),
      assetIds: new Set(prepared.snapshot.players.map((p) => p.assetId)),
    },
  );
  if (!selected.ok) {
    io.stderr(`Invalid market file:\n  ${selected.problems.slice(0, 10).join("\n  ")}\n`);
    return EXIT_USAGE;
  }
  const market = selected.market;
  const report = {
    maxPriceAgeHours,
    stale,
    quoteQuality,
    special,
    asOf: asOfMs === undefined ? null : new Date(asOfMs).toISOString(),
  } as const;
  if (!market.synthetic && market.accepted.length === 0) {
    const why = [
      `${String(market.excludedStale)} with quotes older than ${String(maxPriceAgeHours)} h` +
        ` as of ${new Date(now).toISOString()}`,
      `${String(market.excludedInexact)} priced only by a players-list price (per-card policy)`,
      `${String(market.excludedSpecial)} with an unresolved special chemistry type`,
      `${String(market.rejected.length)} rejected`,
      `${String(market.otherPlatform)} priced for another platform`,
      `${String(market.alreadyOwned.length)} already owned`,
    ];
    io.stderr(
      `No usable real-market candidates on ${platform}: ${why.join("; ")}.\n` +
        "Nothing was planned: stale or demonstration prices are never used instead.\n" +
        "Import fresh quotes, or for offline research give --as-of <time>, a longer\n" +
        "--max-price-age, or --stale flag (reported as such).\n",
    );
    return EXIT_NO_CANDIDATES;
  }
  const mode: ScoringMode = prepared.scoreSource === "rating" ? "baseline" : prepared.scoreSource;
  const inferred =
    mode === "enhanced-experimental" && prepared.reference
      ? inferredPlayStyleMap(prepared.reference)
      : undefined;
  const marketCards = candidateOptimizerCards(market.accepted, {
    mode,
    ...(inferred ? { inferredPlayStyles: inferred } : {}),
    ...(prepared.styles ? { chemistryStyles: prepared.styles } : {}),
    priceFactor: 1 + increase / 100,
    priceBuffer,
  });
  if (increase > 0)
    io.stderr(`Every quoted price is raised by ${String(increase)}% (rounded up) for this run.\n`);
  const timeMs = prepared.config.limits?.timeMs ?? 60_000;
  const common = {
    config: prepared.config,
    owned: prepared.cards,
    market: marketCards,
    priceBuffer,
  };
  const run: TransferRun | FrontierRun = frontierBudgets
    ? transferFrontier({ ...common, budgets: frontierBudgets, maxPurchases, timeMs })
    : runTransferPlan({ ...common, budget: { coins: budget, maxPurchases }, timeMs });
  const plans = run.kind === "plan" ? [run.plan] : run.rows.map((f) => f.plan);
  if (json) {
    io.stdout(
      JSON.stringify(
        {
          snapshotId: prepared.snapshot.id,
          market: {
            synthetic: market.synthetic,
            source: market.source,
            platform: market.platform,
            accepted: market.accepted.length,
            stale: market.accepted.filter((a) => a.stale).length,
            rejected: market.rejected,
            otherPlatform: market.otherPlatform,
            excludedStale: market.excludedStale,
            excludedInexact: market.excludedInexact,
            excludedSpecial: market.excludedSpecial,
            quoteQuality,
            special,
            maxPriceAgeHours,
            stalePolicy: stale,
            asOf: asOfMs === undefined ? null : new Date(asOfMs).toISOString(),
            alreadyOwned: market.alreadyOwned,
          },
          candidates: Object.fromEntries(
            plans
              .flatMap((pl) => pl.proposed?.slots ?? [])
              .filter((sl) => sl.itemId < 0)
              .map((sl) => [String(sl.itemId), market.accepted[-sl.itemId - 1]]),
          ),
          ...run,
        },
        null,
        2,
      ) + "\n",
    );
  } else {
    const owned = new Map<number, OwnedPlayer>(prepared.snapshot.players.map((p) => [p.itemId, p]));
    io.stdout(
      run.kind === "plan"
        ? formatTransfers(run, market, owned, report)
        : formatFrontier(run, market, report),
    );
  }
  const status =
    run.kind === "plan"
      ? run.plan.status
      : plans.every((pl) => pl.status === "optimal")
        ? "optimal"
        : plans.some((pl) => pl.proposed !== null)
          ? "feasible"
          : (plans[0]?.status ?? "no-solution-before-limit");
  switch (status) {
    case "optimal":
    case "feasible":
      return EXIT_OK;
    case "invalid-request":
      return EXIT_USAGE;
    default:
      return EXIT_IMPORT_ERRORS;
  }
}

async function runMarketDemo(
  v: TransferValues,
  store: SnapshotStore,
  json: boolean,
  io: CliIO,
): Promise<number> {
  if (v.out === undefined) throw new UsageError("market-demo needs --out <file>.");
  if (!io.writeFile) throw new UsageError("Writing files is not supported here.");
  const size = optionalCount(v.size, "--size") ?? 500;
  if (size < 1 || size > 20_000) throw new UsageError("--size must be 1-20000.");
  const snapshot = await store.resolve(v.snapshot ?? "latest");
  const seen = new Set<string>();
  const affiliations = snapshot.players
    .map((p) => p.affiliation)
    .filter((a) => {
      const k = `${String(a.clubId)}|${String(a.leagueId)}|${String(a.nationId)}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  const demo = generateDemoMarket({
    seed: 27,
    size,
    nowEpochMs: (io.now ?? (() => new Date()))().getTime(),
    platform: parsePlatform(v.platform),
    affiliations,
  });
  await io.writeFile(v.out, JSON.stringify(demo, null, 2) + "\n");
  const msg = {
    out: v.out,
    synthetic: true,
    candidates: demo.candidates.length,
    note: "DEMONSTRATION DATA: fictional players and generated prices.",
  };
  io.stdout(
    json
      ? JSON.stringify(msg, null, 2) + "\n"
      : `Wrote ${String(msg.candidates)} synthetic demonstration candidates to ${v.out}.\n${msg.note}\n`,
  );
  return EXIT_OK;
}

// --- scoring --------------------------------------------------------------------

function resolveProfile(id: string, adjustments: readonly string[]): ScoringProfile {
  const base = getScoringProfile(id);
  if (!base) {
    throw new UsageError(
      `Unknown scoring profile "${id}" (${SCORING_PROFILES.map((p) => p.id).join(", ")}).`,
    );
  }
  if (adjustments.length === 0) return base;
  let multipliers;
  try {
    multipliers = parseMultipliers(adjustments);
  } catch (err) {
    throw new UsageError(errorMessage(err));
  }
  return adjustProfile(base, multipliers, {
    id: `${base.id}+custom`,
    name: `${base.name} (adjusted)`,
    description: `${base.description} Adjusted: ${adjustments.join(", ")}.`,
    version: `${base.version}+custom`,
  });
}

function parseRankBy(value: string | undefined): RankBy {
  if (value === undefined) return "baseline";
  if (value === "baseline" || value === "enriched" || value === "rating") return value;
  throw new UsageError('--rank-by must be "baseline", "enriched" or "rating".');
}

function parsePosition(value: string | undefined): ScoringPosition {
  const pos = value?.toUpperCase();
  if (pos !== undefined && (SCORING_POSITIONS as readonly string[]).includes(pos)) {
    return pos as ScoringPosition;
  }
  throw new UsageError(`Position must be one of ${SCORING_POSITIONS.join(", ")}.`);
}

type EnhancedMode = "enhanced-conservative" | "enhanced-experimental";

function parseEnhancedMode(value: string | undefined, flag: string): EnhancedMode {
  if (value === undefined || value === "enhanced-conservative") return "enhanced-conservative";
  if (value === "enhanced-experimental") return value;
  throw new UsageError(`${flag} must be "enhanced-conservative" or "enhanced-experimental".`);
}

async function enrichedWithInference(
  snapshot: ClubSnapshot,
  metadata: readonly string[],
  io: CliIO,
): Promise<
  { enriched: EnrichedPlayer[]; inference: PlayStyleInference | null } | { exitCode: number }
> {
  const load = await loadCatalog(metadata, io);
  if (!load.ok) return { exitCode: load.exitCode };
  if (metadata.length === 0) return { enriched: [], inference: null };
  const enriched = enrichPlayers(snapshot.players, load.catalog);
  return { enriched, inference: inferPlayStyleMappings(enriched) };
}

/**
 * Mode-specific scoring cards plus the scoring reference used: the frozen
 * reference file when given, otherwise one built from this snapshot (noted on
 * stderr, because its scores move when the club changes).
 */
async function scoringCards(
  snapshot: ClubSnapshot,
  metadata: readonly string[],
  io: CliIO,
  mode: EnhancedMode = "enhanced-conservative",
  referenceFile?: string,
  styles?: ChemistryStyleTable,
): Promise<{ cards: ScoringCard[]; reference: ScoringReference | null } | { exitCode: number }> {
  const loaded = await enrichedWithInference(snapshot, metadata, io);
  if ("exitCode" in loaded) return loaded;
  if (metadata.length === 0) {
    return {
      cards: snapshot.players.map((p) => toScoringCard(p, null, { mode })),
      reference: null,
    };
  }
  let reference: ScoringReference;
  if (referenceFile !== undefined) {
    let data: unknown;
    try {
      data = JSON.parse(await io.readFile(referenceFile)) as unknown;
    } catch (err) {
      io.stderr(`Cannot read scoring reference: ${errorMessage(err)}\n`);
      return { exitCode: EXIT_USAGE };
    }
    const parsed = ScoringReferenceSchema.safeParse(data);
    if (!parsed.success) {
      io.stderr("Invalid scoring reference file.\n");
      return { exitCode: EXIT_USAGE };
    }
    reference = parsed.data;
  } else {
    reference = buildScoringReference(
      snapshot.id,
      snapshot.players,
      loaded.enriched,
      (io.now ?? (() => new Date()))(),
    );
    io.stderr(
      `Note: scoring reference built from snapshot ${snapshot.id} (not frozen; pass --reference <file> for stable scores).\n`,
    );
  }
  return {
    cards: scoringCardsFor(snapshot.players, loaded.enriched, mode, reference, styles),
    reference,
  };
}

/** Reads a chemistry-style table file (as written by `chemistry-styles --out`). */
async function readChemistryStyleTable(
  file: string,
  io: CliIO,
): Promise<{ table: ChemistryStyleTable } | { exitCode: number }> {
  let data: unknown;
  try {
    data = JSON.parse(await io.readFile(file)) as unknown;
  } catch (err) {
    io.stderr(`Cannot read chemistry-style table: ${errorMessage(err)}\n`);
    return { exitCode: EXIT_USAGE };
  }
  const parsed = ChemistryStyleTableSchema.safeParse(data);
  if (!parsed.success) {
    io.stderr(
      "Invalid chemistry-style table (convert a saved response with `chemistry-styles <file> --out <table>`).\n",
    );
    return { exitCode: EXIT_USAGE };
  }
  const problems = parsed.data.styles.flatMap((st) =>
    styleProblems(st).map((x) => `${st.name}: ${x}`),
  );
  if (problems.length > 0) {
    io.stderr(`Chemistry-style table rejected: ${problems.join("; ")}.\n`);
    return { exitCode: EXIT_USAGE };
  }
  return { table: parsed.data };
}

async function runChemistryStyles(
  file: string,
  out: string | undefined,
  json: boolean,
  io: CliIO,
): Promise<number> {
  let data: unknown;
  try {
    data = JSON.parse(await io.readFile(file)) as unknown;
  } catch (err) {
    io.stderr(`Cannot read ${file}: ${errorMessage(err)}\n`);
    return EXIT_USAGE;
  }
  let table: ChemistryStyleTable;
  let notes: readonly string[] = [];
  const asTable = ChemistryStyleTableSchema.safeParse(data);
  if (asTable.success) {
    table = asTable.data;
  } else {
    // A saved response: { at, json: <provider body> } (as the importer saves it) or the body itself.
    const envelope =
      typeof data === "object" && data !== null && "json" in data
        ? (data as { json: unknown; at?: unknown })
        : null;
    const retrievedAt =
      envelope && typeof envelope.at === "string" ? envelope.at : "unknown (not in the file)";
    const converted = convertChemistryStyles(envelope ? envelope.json : data, retrievedAt);
    if (!converted.ok) {
      io.stderr(`Chemistry-style table rejected:\n  ${converted.problems.join("\n  ")}\n`);
      return EXIT_IMPORT_ERRORS;
    }
    table = converted.table;
    notes = converted.notes;
  }
  const problems = table.styles.flatMap((st) => styleProblems(st).map((x) => `${st.name}: ${x}`));
  if (problems.length > 0) {
    io.stderr(`Chemistry-style table rejected:\n  ${problems.join("\n  ")}\n`);
    return EXIT_IMPORT_ERRORS;
  }
  const text = JSON.stringify(table, null, 2) + "\n";
  if (out !== undefined) {
    if (!io.writeFile) throw new UsageError("Writing files is not supported here.");
    await io.writeFile(out, text);
  }
  if (json) {
    io.stdout(text);
    return EXIT_OK;
  }
  const kinds = (k: "outfield" | "goalkeeper") => table.styles.filter((st) => st.kind === k).length;
  io.stdout(
    [
      `Chemistry-style table ${table.id}${out === undefined ? "" : ` written to ${out}`}`,
      `  Source: ${table.source.provider} ${table.source.endpoint} (version ${String(table.source.providerVersion ?? "?")}, updated ${table.source.providerUpdatedAt ?? "?"}, retrieved ${table.source.retrievedAt})`,
      `  Evidence: provider data, NOT verified in-game.`,
      `  Styles: ${String(table.styles.length)} (${String(kinds("outfield"))} outfield, ${String(kinds("goalkeeper"))} goalkeeper); attribute cap ${String(table.maxAttribute)}.`,
      ...notes.map((n) => `  ${n}`),
      "",
    ].join("\n"),
  );
  return EXIT_OK;
}

async function runScoringReference(
  snapshotRef: string,
  metadata: readonly string[],
  out: string | undefined,
  store: SnapshotStore,
  json: boolean,
  io: CliIO,
): Promise<number> {
  if (metadata.length === 0) throw new UsageError("scoring-reference needs --metadata <file>.");
  const snapshot = await store.resolve(snapshotRef);
  const loaded = await enrichedWithInference(snapshot, metadata, io);
  if ("exitCode" in loaded) return loaded.exitCode;
  const reference = buildScoringReference(
    snapshot.id,
    snapshot.players,
    loaded.enriched,
    (io.now ?? (() => new Date()))(),
  );
  const text = JSON.stringify(reference, null, 2) + "\n";
  if (out !== undefined) {
    if (!io.writeFile) throw new UsageError("Writing files is not supported here.");
    await io.writeFile(out, text);
  }
  io.stdout(
    json || out === undefined
      ? text
      : `Scoring reference ${reference.id} written to ${out}: ${String(reference.source.consistencyCheckedCards)} consistency-checked card(s), ${String(reference.playStyles.mappings.length)} inferred PlayStyle mapping(s).\n`,
  );
  return EXIT_OK;
}

async function runPlayStyleEvidence(
  snapshotRef: string,
  metadata: readonly string[],
  store: SnapshotStore,
  json: boolean,
  io: CliIO,
): Promise<number> {
  if (metadata.length === 0) throw new UsageError("playstyle-evidence needs --metadata <file>.");
  const snapshot = await store.resolve(snapshotRef);
  const loaded = await enrichedWithInference(snapshot, metadata, io);
  if ("exitCode" in loaded) return loaded.exitCode;
  const inference = loaded.inference;
  if (!inference) return EXIT_OK;
  io.stdout(
    json
      ? JSON.stringify({ snapshotId: snapshot.id, inference }, null, 2) + "\n"
      : formatPlayStyleEvidence(inference),
  );
  return EXIT_OK;
}

function formatPlayStyleEvidence(inf: PlayStyleInference): string {
  const lines = [
    `PlayStyle code evidence (ALL INFERRED; none verified): ${String(inf.usableCards)} usable card(s), ${String(inf.excludedCards)} excluded (modified, unmatched or count mismatch).`,
    `Strong = one candidate, ≥${String(inf.policy.minPlayers)} players, closest rival ruled out by ≥${String(inf.policy.minSeparation)} players. Only strong mappings are scored, and only in enhanced-experimental mode.`,
    "",
    "  code  name                  strength      players  PS+  rival (players ruling it out)",
  ];
  for (const c of inf.codes) {
    lines.push(
      `  ${String(c.code).padStart(4)}  ${(c.name ?? (c.candidates.join(" / ") || "-")).padEnd(20)}  ${c.strength.padEnd(12)}  ${String(c.players).padStart(7)}  ${String(c.plusCards).padStart(3)}  ${c.closestRival ? `${c.closestRival.name} (${String(c.closestRival.separatingPlayers)})` : "-"}`,
    );
  }
  const counts = new Map<string, number>();
  for (const c of inf.codes) counts.set(c.strength, (counts.get(c.strength) ?? 0) + 1);
  lines.push(
    "",
    `Totals: ${[...counts].map(([k, n]) => `${k} ${String(n)}`).join(", ")}.`,
    "Names come from the reference source; a mapping is only as good as its per-card names.",
  );
  return lines.join("\n") + "\n";
}

function roleError<T>(fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    if (err instanceof RangeError) throw new UsageError(err.message);
    throw err;
  }
}

async function runScoring(
  command: "score" | "rank" | "rank-all" | "compare-players" | "score-coverage",
  args: readonly string[],
  opts: {
    store: SnapshotStore;
    json: boolean;
    snapshotRef: string;
    metadata: readonly string[];
    profile: ScoringProfile;
    role: string | undefined;
    position: string | undefined;
    limit: number;
    rankBy: RankBy;
    includeIneligible: boolean;
    sensitivity: boolean;
    mode: EnhancedMode;
    reference: string | undefined;
  },
  io: CliIO,
): Promise<number> {
  const snapshot = await opts.store.resolve(opts.snapshotRef);
  const loaded = await scoringCards(snapshot, opts.metadata, io, opts.mode, opts.reference);
  if ("exitCode" in loaded) return loaded.exitCode;
  const { cards } = loaded;
  const owned = new Map<number, OwnedPlayer>(snapshot.players.map((p) => [p.itemId, p]));
  const profile = withDetailedReference(opts.profile, loaded.reference?.detailed);
  const role = opts.role === undefined ? {} : { roleId: opts.role };
  const out = (value: unknown, text: () => string): void => {
    io.stdout(opts.json ? JSON.stringify(value, null, 2) + "\n" : text());
  };
  const findCard = (raw: string): ScoringCard => {
    const id = parseNonNegativeInt(raw);
    const card = id === undefined ? undefined : cards.find((c) => c.itemId === id);
    if (!card) throw new UsageError(`Item ${raw} is not in snapshot ${snapshot.id}.`);
    return card;
  };

  switch (command) {
    case "score": {
      requireArgs(args, 1, "score needs exactly one item ID");
      const card = findCard(args[0] ?? "");
      const positions =
        opts.position === undefined
          ? SCORING_POSITIONS.filter((p) => card.eligiblePositions.includes(p))
          : [parsePosition(opts.position)];
      const scores = roleError(() => positions.map((p) => scorePlayer(card, p, profile, role)));
      out({ snapshotId: snapshot.id, scores }, () =>
        formatScores(scores, card.itemId === null ? undefined : owned.get(card.itemId)),
      );
      return EXIT_OK;
    }
    case "rank": {
      requireArgs(args, 1, "rank needs exactly one position");
      const position = parsePosition(args[0]);
      const ranking = roleError(() =>
        rankPlayers(cards, position, profile, {
          ...role,
          rankBy: opts.rankBy,
          includeIneligible: opts.includeIneligible,
        }),
      );
      const sensitivity = opts.sensitivity
        ? rankingSensitivity(cards, position, profile, {
            topN: Math.min(5, ranking.entries.length),
            alternatives: SCORING_PROFILES,
          })
        : null;
      out({ snapshotId: snapshot.id, ranking, sensitivity }, () =>
        formatRanking(ranking, owned, opts.limit, sensitivity),
      );
      return EXIT_OK;
    }
    case "rank-all": {
      requireArgs(args, 0, "rank-all takes no arguments");
      const rankings = SCORING_POSITIONS.map((p) => rankPlayers(cards, p, profile));
      out(
        {
          snapshotId: snapshot.id,
          rankings: rankings.map((r) => ({ ...r, entries: r.entries.slice(0, opts.limit) })),
        },
        () => formatRankAll(rankings, owned, opts.limit),
      );
      return EXIT_OK;
    }
    case "compare-players": {
      if (args.length < 3)
        throw new UsageError("compare-players needs a position and at least two item IDs.");
      const position = parsePosition(args[0]);
      const selected = args.slice(1).map(findCard);
      const comparison = roleError(() => comparePlayers(selected, position, profile, role));
      out({ snapshotId: snapshot.id, comparison }, () => formatComparison(comparison, owned));
      return EXIT_OK;
    }
    case "score-coverage": {
      requireArgs(args, 0, "score-coverage takes no arguments");
      const components: Record<string, Record<string, number>> = {};
      let ratio = 0;
      for (const card of cards) {
        const preferred = owned.get(card.itemId ?? -1)?.positions.preferred ?? "";
        const pos = (SCORING_POSITIONS as readonly string[]).includes(preferred)
          ? (preferred as ScoringPosition)
          : (SCORING_POSITIONS.find((p) => card.eligiblePositions.includes(p)) ?? "CM");
        const s = scorePlayer(card, pos, profile);
        ratio += s.coverage.ratio;
        for (const c of s.components) {
          const entry = (components[c.id] ??= {});
          entry[c.status] = (entry[c.status] ?? 0) + 1;
        }
      }
      const summary: CoverageSummary = {
        cards: cards.length,
        components,
        meanRatio: cards.length === 0 ? 0 : ratio / cards.length,
      };
      out({ snapshotId: snapshot.id, ...summary }, () => formatScoreCoverage(summary));
      return EXIT_OK;
    }
  }
}

// --- argument helpers ----------------------------------------------------------

function requireArgs(args: readonly string[], n: number, message: string): void {
  if (args.length !== n) throw new UsageError(`${message}.`);
}

function optionalCount(text: string | undefined, flag: string): number | undefined {
  if (text === undefined) return undefined;
  const n = parseNonNegativeInt(text);
  if (n === undefined) throw new UsageError(`${flag} must be a non-negative integer.`);
  return n;
}

function countOrAll(text: string, flag: string): number {
  if (text === "all") return Infinity;
  const n = parseNonNegativeInt(text);
  if (n === undefined) throw new UsageError(`${flag} must be a non-negative integer or "all".`);
  return n;
}

function parseNonNegativeInt(text: string): number | undefined {
  if (!/^\d+$/.test(text)) return undefined;
  const n = Number(text);
  return Number.isSafeInteger(n) ? n : undefined;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
