/**
 * `datafluxor-market-import` (Phase 7B-A): a bounded, approved retrieval of
 * real transfer candidates and quoted prices from DataFluxor.
 *
 * Modes:
 *  - `--dry-run`: print the planned requests (no request, no key needed).
 *  - `--from-saved <dir>`: rebuild the market from responses saved by an
 *    earlier run (no request).
 *  - live: pass the license gate (market scopes), require
 *    `--approve-requests <n>` covering the plan's hard maximum, then send the
 *    planned requests one at a time through the one HTTP transport, counted
 *    in the persistent request ledger before each is sent.
 *
 * Output (all under data/, git-ignored):
 *  - <datafluxor-dir>/market-responses/<import>/  scrubbed responses (no images)
 *  - <market-dir>/imports/<import>.json           this import's dataset (or .partial.json)
 *  - <market-dir>/imports/<import>.report.json    its validation report
 *  - <market-dir>/market.json, report.json        the current real market,
 *    replaced only by a complete import with at least one candidate.
 *
 * It never touches the owned-card snapshots, the club metadata cache, the
 * demonstration market or the frozen scoring references.
 */
import { randomBytes } from "node:crypto";
import { readdir } from "node:fs/promises";
import { basename, join } from "node:path";
import type { OwnedPlayer } from "../domain/player.js";
import { authorizeImport } from "../metadata/datafluxor/authorization.js";
import { readLicenseConfig } from "../metadata/datafluxor/license.js";
import { DfCardPageEnvelopeSchema } from "../metadata/datafluxor/responses.js";
import {
  buildRealMarket,
  PILOT_DEFAULTS,
  planMarketQueries,
  PRICE_BATCH_SIZE,
  pricePaths,
  type MarketQuery,
  type PageObservation,
  type PriceObservation,
  type RealMarketReport,
} from "../transfers/datafluxorMarket.js";
import type { MarketPlatform } from "../transfers/market.js";
import {
  apiKeyFromEnv,
  API_KEY_ENV,
  DataFluxorHttpTransport,
  type SavedResponse,
} from "./datafluxorHttp.js";
import { writeJsonAtomic, type DataFluxorIO } from "./datafluxorImport.js";
import { RequestLedger } from "./requestLedger.js";

export const DEFAULT_REAL_MARKET_DIR = "data/market/datafluxor";
export const REAL_MARKET_FILE = "market.json";
/** Console price batches (500 ids each) and PC batches the pilot may send. */
export const PILOT_CONSOLE_PRICE_BATCHES = 2;
export const PILOT_PC_PRICE_BATCHES = 1;

export interface MarketImportOptions {
  readonly owned: readonly OwnedPlayer[];
  readonly snapshotId: string;
  readonly licensePath: string;
  readonly datafluxorDir: string;
  readonly marketDir: string;
  readonly ledgerPath: string;
  readonly approveRequests: number | undefined;
  readonly dryRun: boolean;
  readonly fromSaved: string | undefined;
  /** League ids for chemistry pages; default: the club's most common among 87+ cards. */
  readonly leagues: readonly number[] | undefined;
  readonly now: () => Date;
  readonly readFile: (path: string) => Promise<string>;
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
  readonly network?: DataFluxorIO;
}

const EXIT = { ok: 0, failed: 1, usage: 2 } as const;

/** The club's most common leagues among its best cards (chemistry pages). */
export function defaultLeagues(owned: readonly OwnedPlayer[], count = 3): number[] {
  const tally = new Map<number, number>();
  for (const p of owned) {
    const l = p.affiliation.leagueId;
    if (l !== null && p.rating >= 87) tally.set(l, (tally.get(l) ?? 0) + 1);
  }
  return [...tally.entries()]
    .sort((a, b) => b[1] - a[1] || a[0] - b[0])
    .slice(0, count)
    .map(([l]) => l);
}

export interface PilotPlan {
  readonly cardQueries: readonly MarketQuery[];
  readonly consoleBatches: number;
  readonly pcBatches: number;
  /** Hard maximum: every card page plus every price batch. */
  readonly maxRequests: number;
}

export function planPilot(leagues: readonly number[]): PilotPlan {
  const cardQueries = planMarketQueries({ ...PILOT_DEFAULTS, leagues });
  return {
    cardQueries,
    consoleBatches: PILOT_CONSOLE_PRICE_BATCHES,
    pcBatches: PILOT_PC_PRICE_BATCHES,
    maxRequests: cardQueries.length + PILOT_CONSOLE_PRICE_BATCHES + PILOT_PC_PRICE_BATCHES,
  };
}

/** Image and artwork fields are never kept (artwork is not licensed for use). */
function scrubArtwork(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(scrubArtwork);
  if (typeof value !== "object" || value === null) return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (k === "assets" || k === "has_image" || k.startsWith("image_")) continue;
    out[k] = scrubArtwork(v);
  }
  return out;
}

type QueryTag =
  | { readonly kind: "cards"; readonly queryId: string; readonly confirmsPosition: string | null }
  | {
      readonly kind: "prices";
      readonly platform: MarketPlatform;
      readonly requestedIds: readonly number[];
    };

interface SavedMarketResponse extends SavedResponse {
  readonly query: QueryTag;
}

export async function runMarketImport(o: MarketImportOptions): Promise<number> {
  const leagues = o.leagues ?? defaultLeagues(o.owned);
  const plan = planPilot(leagues);

  if (o.fromSaved !== undefined) return rebuildFromSaved(o, o.fromSaved);

  o.stdout(
    [
      `DataFluxor market pilot plan (hard maximum ${String(plan.maxRequests)} requests):`,
      ...plan.cardQueries.map((q, i) => `  ${String(i + 1).padStart(2)}. ${q.purpose}`),
      `  then at most ${String(plan.consoleBatches)} console and ${String(plan.pcBatches)} PC price request(s) of up to ${String(PRICE_BATCH_SIZE)} EA ids each`,
      `  (leagues: ${leagues.join(", ") || "none"})`,
    ].join("\n") + "\n",
  );
  if (o.dryRun) {
    o.stdout("Dry run: no request was made.\n");
    return EXIT.ok;
  }
  if (o.approveRequests === undefined) {
    o.stderr(
      `A live market import needs explicit approval: pass --approve-requests ${String(plan.maxRequests)} (the plan's hard maximum). No request was made.\n`,
    );
    return EXIT.usage;
  }
  if (o.approveRequests < plan.maxRequests) {
    o.stderr(
      `The plan may need up to ${String(plan.maxRequests)} requests; --approve-requests ${String(o.approveRequests)} does not cover it. No request was made.\n`,
    );
    return EXIT.usage;
  }

  const { config, problem } = await readLicenseConfig(o.licensePath, o.readFile);
  if (problem) o.stderr(`${problem}\n`);
  let ledger: RequestLedger;
  try {
    ledger = await RequestLedger.open(o.ledgerPath, o.now);
  } catch (err) {
    o.stderr(`${(err as Error).message} No request was made.\n`);
    return EXIT.failed;
  }
  const auth = authorizeImport({
    licenseConfig: config,
    now: o.now(),
    transportKind: "network",
    scopes: ["market-candidates", "market-prices"],
    plannedRequests: plan.maxRequests,
    remainingCredits: ledger.remainingAllowance,
  });
  if (!auth.ok) {
    o.stderr(
      ["Market import blocked. No request was made.", ...auth.reasons.map((r) => `  - ${r}`)].join(
        "\n",
      ) + "\n",
    );
    return EXIT.failed;
  }
  const apiKey = apiKeyFromEnv(o.network?.env);
  if (apiKey === null) {
    o.stderr(`${API_KEY_ENV} is not set (or malformed). No request was made.\n`);
    return EXIT.usage;
  }

  const importId = `${o.now().toISOString().replace(/[:.]/g, "")}-${randomBytes(3).toString("hex")}`;
  try {
    await ledger.beginRun(
      o.approveRequests,
      `market pilot ${importId} (candidates and prices) for snapshot ${o.snapshotId}`,
    );
  } catch (err) {
    o.stderr(`${(err as Error).message} No request was made.\n`);
    return EXIT.failed;
  }
  const responsesDir = join(o.datafluxorDir, "market-responses", importId);
  let tag: QueryTag | null = null;
  // The transport's own request time, as saved with the response (rebuilds match).
  let lastAt: string | null = null;
  const takeAt = (): string => {
    const at = lastAt ?? o.now().toISOString();
    lastAt = null;
    return at;
  };
  const transport = new DataFluxorHttpTransport({
    apiKey,
    accounting: ledger,
    ...(o.network?.fetch ? { fetchImpl: o.network.fetch } : {}),
    ...(o.network?.sleep ? { sleep: o.network.sleep } : {}),
    now: () => o.now().getTime(),
    saveResponse: (r: SavedResponse) => {
      lastAt = r.at;
      return writeJsonAtomic(join(responsesDir, `${String(r.n).padStart(6, "0")}.json`), {
        ...r,
        body: scrubArtwork(r.body),
        query: tag,
      });
    },
  });

  const pages: PageObservation[] = [];
  const prices: PriceObservation[] = [];
  let stopped: string | null = null;
  const startUsed = ledger.data.used;
  try {
    for (const q of plan.cardQueries) {
      tag = { kind: "cards", queryId: q.id, confirmsPosition: q.confirmsPosition };
      const res = await transport.get(q.path);
      const at = takeAt();
      if (res.error !== undefined) {
        stopped = `${q.id}: ${res.error}`;
        break;
      }
      if (!DfCardPageEnvelopeSchema.safeParse(res.body).success) {
        stopped = `${q.id}: the response does not match the documented card page schema`;
        break;
      }
      pages.push({
        queryId: q.id,
        confirmsPosition: q.confirmsPosition,
        retrievedAt: at,
        body: res.body,
      });
    }
    if (stopped === null) {
      const ids = priorityIds(pages);
      const batches: { platform: MarketPlatform; path: string; ids: number[] }[] = [];
      const take = (platform: MarketPlatform, n: number) => {
        const chosen = ids.slice(0, n * PRICE_BATCH_SIZE);
        pricePaths(chosen, platform).forEach((path, i) =>
          batches.push({
            platform,
            path,
            ids: chosen.slice(i * PRICE_BATCH_SIZE, (i + 1) * PRICE_BATCH_SIZE),
          }),
        );
      };
      take("console", plan.consoleBatches);
      take("pc", plan.pcBatches);
      for (const b of batches) {
        tag = { kind: "prices", platform: b.platform, requestedIds: b.ids };
        const res = await transport.get(b.path);
        const at = takeAt();
        if (res.error !== undefined) {
          stopped = `${b.platform} prices: ${res.error}`;
          break;
        }
        prices.push({ platform: b.platform, retrievedAt: at, requestedIds: b.ids, body: res.body });
      }
    }
  } finally {
    await ledger.endRun();
  }
  const requestsMade = ledger.data.used - startUsed;
  const runEntries = ledger.data.entries.slice(startUsed);
  const ok = runEntries.filter((e) => e.outcome === "ok").length;
  return await finish(o, {
    importId,
    importedAt: o.now().toISOString(),
    pages,
    prices,
    requestsMade,
    stopped,
    attempts: { ok, failed: runEntries.length - ok },
    remaining: ledger.remainingAllowance,
  });
}

/** EA ids from the pages, best-rated first (the price batches' order). */
function priorityIds(pages: readonly PageObservation[]): number[] {
  const seen = new Map<number, number>();
  for (const p of pages) {
    const env = DfCardPageEnvelopeSchema.safeParse(p.body);
    if (!env.success) continue;
    for (const c of env.data.data.cards) {
      const r = c as { ea_id?: unknown; rating?: unknown };
      if (typeof r.ea_id === "number" && r.ea_id > 0 && !seen.has(r.ea_id))
        seen.set(r.ea_id, typeof r.rating === "number" ? r.rating : 0);
    }
  }
  return [...seen.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]).map(([id]) => id);
}

async function finish(
  o: MarketImportOptions,
  r: {
    importId: string;
    importedAt: string;
    pages: readonly PageObservation[];
    prices: readonly PriceObservation[];
    requestsMade: number;
    stopped: string | null;
    attempts: { ok: number; failed: number } | null;
    remaining: number | null;
  },
): Promise<number> {
  const built = buildRealMarket({
    pages: r.pages,
    prices: r.prices,
    importId: r.importId,
    importedAt: r.importedAt,
    requestsMade: r.requestsMade,
    platforms: ["console", "pc"],
  });
  const complete = r.stopped === null;
  const report = { ...built.report, complete, stopped: r.stopped, attempts: r.attempts };
  const archive = join(o.marketDir, "imports");
  await writeJsonAtomic(
    join(archive, `${r.importId}${complete ? "" : ".partial"}.json`),
    built.dataset,
  );
  await writeJsonAtomic(join(archive, `${r.importId}.report.json`), report);
  const replace = complete && built.dataset.candidates.length > 0;
  if (replace) {
    await writeJsonAtomic(join(o.marketDir, REAL_MARKET_FILE), built.dataset);
    await writeJsonAtomic(join(o.marketDir, "report.json"), report);
  }
  o.stdout(formatImport(report, replace, r.attempts, r.remaining));
  return complete ? EXIT.ok : EXIT.failed;
}

export function formatImport(
  report: RealMarketReport & { readonly complete: boolean; readonly stopped: string | null },
  replaced: boolean,
  attempts: { ok: number; failed: number } | null,
  remaining: number | null,
): string {
  const p = report.prices;
  return (
    [
      `Market import ${report.importId}: ${String(report.requestsMade)} request(s)${attempts ? ` (${String(attempts.ok)} succeeded, ${String(attempts.failed)} failed)` : ""}.`,
      ...(report.stopped ? [`Stopped: ${report.stopped}`] : []),
      `Records ${String(report.records)}; unique card versions ${String(report.uniqueCards)}; accepted ${String(report.acceptedCards)}; rejected ${String(report.rejected.length)}.`,
      `Candidates: console ${String(report.candidates.console)}, PC ${String(report.candidates.pc)}.`,
      `Console prices: endpoint ${String(p.console.bySource["prices-endpoint"])}, list quote ${String(p.console.bySource["list-quote"])}, list summary ${String(p.console.bySource["list-summary"])}, unknown ${String(p.console.unknown)}.`,
      `PC prices: endpoint ${String(p.pc.bySource["prices-endpoint"])}, list quote ${String(p.pc.bySource["list-quote"])}, list summary ${String(p.pc.bySource["list-summary"])}, unknown ${String(p.pc.unknown)}.`,
      replaced
        ? "The current real market was replaced with this import."
        : "The current real market was NOT replaced (incomplete import or no candidates).",
      ...(remaining === null ? [] : [`Ledger credits remaining: ${String(remaining)}.`]),
    ].join("\n") + "\n"
  );
}

/** Rebuilds the market from a saved import's responses (no request). */
async function rebuildFromSaved(o: MarketImportOptions, dir: string): Promise<number> {
  let files: string[];
  try {
    files = (await readdir(dir)).filter((f) => /^\d{6}\.json$/.test(f)).sort();
  } catch {
    o.stderr(`Cannot read saved market responses in ${dir}.\n`);
    return EXIT.usage;
  }
  const pages: PageObservation[] = [];
  const prices: PriceObservation[] = [];
  let failed: string | null = null;
  for (const f of files) {
    let doc: SavedMarketResponse;
    try {
      doc = JSON.parse(await o.readFile(join(dir, f))) as SavedMarketResponse;
    } catch {
      o.stderr(`Cannot read ${f}.\n`);
      return EXIT.usage;
    }
    if (doc.status !== 200) {
      failed = `${f}: HTTP ${String(doc.status)}`;
      continue;
    }
    const q = doc.query;
    if (q.kind === "cards")
      pages.push({
        queryId: q.queryId,
        confirmsPosition: q.confirmsPosition,
        retrievedAt: doc.at,
        body: doc.body,
      });
    else
      prices.push({
        platform: q.platform,
        retrievedAt: doc.at,
        requestedIds: q.requestedIds,
        body: doc.body,
      });
  }
  const last = [...pages.map((p) => p.retrievedAt), ...prices.map((p) => p.retrievedAt)]
    .sort()
    .pop();
  o.stdout(`Rebuilding from ${String(files.length)} saved response(s); requests made: 0.\n`);
  return finish(o, {
    importId: basename(dir),
    importedAt: last ?? o.now().toISOString(),
    pages,
    prices,
    requestsMade: files.length,
    stopped: failed,
    attempts: null,
    remaining: null,
  });
}
