/**
 * `datafluxor-import`: the only command that may contact DataFluxor.
 *
 * Modes:
 *  - `--init-allowance <n>`: create the persistent request ledger (no request).
 *  - `--from-saved <file>...`: cache card records from responses already
 *    saved locally and rebuild the dataset (no request).
 *  - live: plan, pass the license gate, require `--approve-requests <n>` that
 *    covers the plan's worst case, then import through the HTTP transport.
 *
 * Output (all under data/, git-ignored):
 *  - <datafluxor-dir>/records.json   club-scoped record cache
 *  - <datafluxor-dir>/sidecar.json   provider identifiers
 *  - <datafluxor-dir>/responses/     scrubbed copies of live responses
 *  - <metadata-dir>/datafluxor.json  EA-keyed dataset the app loads
 */
import { randomBytes } from "node:crypto";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { OwnedPlayer } from "../domain/player.js";
import { authorizeImport, type ImportAuthorization } from "../metadata/datafluxor/authorization.js";
import { buildDataFluxorDataset } from "../metadata/datafluxor/dataset.js";
import { InMemoryBudget, runImport } from "../metadata/datafluxor/importer.js";
import { readLicenseConfig } from "../metadata/datafluxor/license.js";
import { planImport, type ImportPlan } from "../metadata/datafluxor/planner.js";
import {
  cacheTimes,
  cardRecordsFromSavedResponse,
  emptyRecordCache,
  mergeIntoCache,
  RecordCacheSchema,
  scopeSavedResponse,
  type RecordCache,
} from "../metadata/datafluxor/recordCache.js";
import {
  apiKeyFromEnv,
  API_KEY_ENV,
  DataFluxorHttpTransport,
  type SavedResponse,
} from "./datafluxorHttp.js";
import { LedgerError, RequestCapError, RequestLedger } from "./requestLedger.js";

export const DEFAULT_DATAFLUXOR_DIR = "data/datafluxor";
export const DEFAULT_METADATA_DIR = "data/metadata";
export const DATASET_FILE = "datafluxor.json";

/** Test seams for the network layer. Production passes none. */
export interface DataFluxorIO {
  readonly fetch?: typeof fetch;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly sleep?: (ms: number) => Promise<void>;
}

export interface ImportCommandOptions {
  readonly owned: readonly OwnedPlayer[];
  readonly snapshotId: string;
  readonly licensePath: string;
  readonly datafluxorDir: string;
  readonly metadataDir: string;
  readonly ledgerPath: string;
  readonly fromSaved: readonly string[];
  readonly approveRequests: number | undefined;
  readonly initAllowance: number | undefined;
  readonly strategy: "league-partitions" | "per-card" | undefined;
  readonly maxPages: number | undefined;
  readonly maxAgeDays: number | undefined;
  readonly now: () => Date;
  readonly readFile: (path: string) => Promise<string>;
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
  readonly network?: DataFluxorIO;
}

export const EXIT = { ok: 0, failed: 1, usage: 2 } as const;

export async function runDataFluxorImport(o: ImportCommandOptions): Promise<number> {
  if (o.initAllowance !== undefined) return initLedger(o);

  const cache = await loadCache(o.datafluxorDir, o.readFile);
  if (!cache.ok) {
    o.stderr(`${cache.message}\n`);
    return EXIT.failed;
  }
  const { config, problem } = await readLicenseConfig(o.licensePath, o.readFile);
  if (problem) o.stderr(`${problem}\n`);
  const allowed = new Set(o.owned.map((p) => p.resourceId));

  if (o.fromSaved.length > 0) {
    if (o.approveRequests !== undefined) {
      o.stderr("--from-saved makes no requests; do not combine it with --approve-requests.\n");
      return EXIT.usage;
    }
    const auth = authorizeImport({
      licenseConfig: config,
      now: o.now(),
      transportKind: "saved-responses",
      plannedRequests: 0,
      remainingCredits: 0,
    });
    if (!auth.ok) return blocked(o, auth.reasons);
    let merged = cache.cache;
    let added = 0;
    let replaced = 0;
    let notOwned = 0;
    for (const file of o.fromSaved) {
      let doc: unknown;
      try {
        doc = JSON.parse(await o.readFile(file)) as unknown;
      } catch {
        o.stderr(`Cannot read saved response ${file}.\n`);
        return EXIT.usage;
      }
      const { records, retrievedAt } = cardRecordsFromSavedResponse(doc);
      if (records.length === 0) continue;
      if (retrievedAt === null) {
        o.stderr(`${file} has no retrieval time; skipped (freshness would be unknown).\n`);
        continue;
      }
      const r = mergeIntoCache(merged, {
        records,
        retrievedAt,
        origin: `saved:${baseName(file)}`,
        allowed,
      });
      merged = r.cache;
      added += r.added;
      replaced += r.replaced;
      notOwned += r.skipped.notOwned;
    }
    await writeCacheAndDataset(o, merged, auth.authorization);
    o.stdout(
      `Cached ${added} new and ${replaced} updated owned card record(s) from ${o.fromSaved.length} saved response file(s); ` +
        `${notOwned} record(s) for cards you do not own were not cached. Requests made: 0.\n`,
    );
    return EXIT.ok;
  }

  // --- live import ---------------------------------------------------------------
  const now = o.now();
  const plan = planImport({
    owned: o.owned,
    cached: cacheTimes(cache.cache),
    now,
    ...(o.maxAgeDays === undefined ? {} : { maxAgeDays: o.maxAgeDays }),
    ...(o.maxPages === undefined ? {} : { maxPagesPerPartition: o.maxPages }),
  });
  const strategyId = o.strategy ?? plan.recommended;
  if (plan.counts.toFetch === 0 || strategyId === null) {
    o.stdout(
      "Nothing to fetch: every owned card version has fresh cached metadata. Requests made: 0.\n",
    );
    return EXIT.ok;
  }
  const strategy = plan.strategies.find((s) => s.id === strategyId);
  if (!strategy?.available || (strategyId !== "league-partitions" && strategyId !== "per-card")) {
    o.stderr(`Strategy ${strategyId} is not available for a club-scoped import.\n`);
    return EXIT.usage;
  }
  const upper = strategy.requests.upper;
  if (o.approveRequests === undefined) {
    o.stderr(
      `A live import needs explicit approval: pass --approve-requests ${upper} (the plan's hard maximum). No request was made.\n`,
    );
    return EXIT.usage;
  }
  if (o.approveRequests < upper) {
    o.stderr(
      `The ${strategyId} plan may need up to ${upper} requests; --approve-requests ${o.approveRequests} does not cover it. No request was made.\n`,
    );
    return EXIT.usage;
  }

  let ledger: RequestLedger;
  try {
    ledger = await RequestLedger.open(o.ledgerPath, o.now);
  } catch (err) {
    o.stderr(`${(err as Error).message} No request was made.\n`);
    return EXIT.failed;
  }
  const auth = authorizeImport({
    licenseConfig: config,
    now,
    transportKind: "network",
    plannedRequests: upper,
    remainingCredits: ledger.remainingAllowance,
  });
  if (!auth.ok) return blocked(o, auth.reasons);

  const apiKey = apiKeyFromEnv(o.network?.env);
  if (apiKey === null) {
    o.stderr(`${API_KEY_ENV} is not set (or malformed). No request was made.\n`);
    return EXIT.usage;
  }

  let runId: string;
  try {
    runId = await ledger.beginRun(
      o.approveRequests,
      `club metadata import (${strategyId}) for snapshot ${o.snapshotId}`,
    );
  } catch (err) {
    o.stderr(`${(err as Error).message} No request was made.\n`);
    if (err instanceof RequestCapError || err instanceof LedgerError) return EXIT.failed;
    throw err;
  }
  const responsesDir = join(o.datafluxorDir, "responses");
  const transport = new DataFluxorHttpTransport({
    apiKey,
    accounting: ledger,
    ...(o.network?.fetch ? { fetchImpl: o.network.fetch } : {}),
    ...(o.network?.sleep ? { sleep: o.network.sleep } : {}),
    now: () => o.now().getTime(),
    // Saved copies keep only the user's own cards (club-scoped license).
    saveResponse: (r: SavedResponse) => {
      const scoped = scopeSavedResponse(r.body, allowed);
      return writeJsonAtomic(join(responsesDir, `${String(r.n).padStart(6, "0")}.json`), {
        ...r,
        body: scoped.body,
        clubScoped: { keptRecords: scoped.keptRecords, droppedRecords: scoped.droppedRecords },
      });
    },
  });
  let run;
  try {
    run = await runImport({
      authorization: auth.authorization,
      plan,
      strategy: strategyId,
      transport,
      budget: new InMemoryBudget(o.approveRequests),
      ...(o.network?.sleep ? { sleep: o.network.sleep } : {}),
    });
  } finally {
    await ledger.endRun();
  }

  const merged = mergeIntoCache(cache.cache, {
    records: run.records,
    retrievedAt: o.now().toISOString(),
    origin: `import:${runId}`,
    allowed,
  }).cache;
  await writeCacheAndDataset(o, merged, auth.authorization);
  o.stdout(formatRun(plan, strategyId, run, ledger.remainingAllowance));
  return run.stoppedReason === null ? EXIT.ok : EXIT.failed;
}

function formatRun(
  plan: ImportPlan,
  strategy: string,
  run: Awaited<ReturnType<typeof runImport>>,
  remaining: number,
): string {
  return (
    [
      `DataFluxor import (${strategy}): ${run.requestsUsed} request(s) used.`,
      `Found ${run.found.length}/${plan.targets.length} planned card version(s); missing ${run.missing.length}.`,
      ...(run.truncatedPartitions.length > 0
        ? [`Truncated league partitions (re-plan needed): ${run.truncatedPartitions.join(", ")}`]
        : []),
      ...(run.stoppedReason ? [`Stopped: ${run.stoppedReason}`] : []),
      `Ledger credits remaining: ${remaining}.`,
    ].join("\n") + "\n"
  );
}

function blocked(o: ImportCommandOptions, reasons: readonly string[]): number {
  o.stderr(
    ["DataFluxor import blocked. No request was made.", ...reasons.map((r) => `  - ${r}`)].join(
      "\n",
    ) + "\n",
  );
  return EXIT.failed;
}

async function initLedger(o: ImportCommandOptions): Promise<number> {
  try {
    await RequestLedger.create(
      o.ledgerPath,
      {
        credits: o.initAllowance ?? 0,
        statedBy: "user",
        statedAt: o.now().toISOString().slice(0, 10),
        basis: "Credits remaining as stated by the user when the ledger was created.",
      },
      o.now,
    );
  } catch (err) {
    o.stderr(`${(err as Error).message}\n`);
    return EXIT.failed;
  }
  o.stdout(
    `Created request ledger with ${o.initAllowance ?? 0} credits remaining. Requests made: 0.\n`,
  );
  return EXIT.ok;
}

async function loadCache(
  dir: string,
  read: (path: string) => Promise<string>,
): Promise<{ ok: true; cache: RecordCache } | { ok: false; message: string }> {
  let text: string;
  try {
    text = await read(join(dir, "records.json"));
  } catch {
    return { ok: true, cache: emptyRecordCache() };
  }
  let data: unknown;
  try {
    data = JSON.parse(text) as unknown;
  } catch {
    data = null;
  }
  const parsed = RecordCacheSchema.safeParse(data);
  return parsed.success
    ? { ok: true, cache: parsed.data }
    : { ok: false, message: "The DataFluxor record cache is invalid; refusing to continue." };
}

/** Reads the cache's per-card retrieval times (for import-plan). */
export async function readCacheTimes(
  dir: string,
  read: (path: string) => Promise<string>,
): Promise<Map<number, string>> {
  const c = await loadCache(dir, read);
  return c.ok ? cacheTimes(c.cache) : new Map();
}

async function writeCacheAndDataset(
  o: ImportCommandOptions,
  cache: RecordCache,
  authorization: ImportAuthorization,
): Promise<void> {
  await writeJsonAtomic(join(o.datafluxorDir, "records.json"), cache);
  if (cache.records.length === 0) return;
  const built = buildDataFluxorDataset(
    cache.records.map((r) => r.record),
    { authorization, retrievedAt: o.now(), retrievedAtByResource: cacheTimes(cache) },
  );
  await writeJsonAtomic(join(o.metadataDir, DATASET_FILE), built.dataset);
  await writeJsonAtomic(join(o.datafluxorDir, "sidecar.json"), built.sidecar);
  const warnings = built.issues.filter((i) => i.severity === "warning").length;
  const errors = built.issues.filter((i) => i.severity === "error").length;
  o.stdout(
    `Dataset rebuilt: ${built.counts.cards} card(s), ${built.counts.players} player(s); ${errors} error(s), ${warnings} warning(s).\n`,
  );
}

export async function writeJsonAtomic(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${randomBytes(4).toString("hex")}.tmp`;
  await writeFile(tmp, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
  await rename(tmp, path);
}

function baseName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}
