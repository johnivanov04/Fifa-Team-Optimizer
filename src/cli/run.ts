/**
 * CLI implementation with injected I/O so it can be tested in-process.
 */
import { parseArgs } from "node:util";
import { summarizeClub } from "../analysis/summary.js";
import { parseClubSources, type ClubSource } from "../parser/parseClub.js";
import { LocalFileProvider } from "../providers/localFile.js";
import { compareSnapshots } from "../snapshots/diff.js";
import { toSnapshotMeta } from "../snapshots/snapshot.js";
import { DEFAULT_SNAPSHOT_DIR, SnapshotNotFoundError, SnapshotStore } from "../snapshots/store.js";
import { computeSyncStatus, syncToStore } from "../sync/sync.js";
import { buildJsonReport, formatTextReport } from "./report.js";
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
  /** Clock for snapshot timestamps (defaults to the system clock). */
  readonly now?: () => Date;
  /** Cancels an in-progress import (e.g. on Ctrl-C). */
  readonly signal?: AbortSignal;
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

export const USAGE = `Usage: fc27-club report <club.json> [more pages...] [options]
       fc27-club import <club.json> [more pages...] [options]
       fc27-club snapshots [options]
       fc27-club compare <base> <target> [options]
       fc27-club status [options]

Commands:
  report      Parse club export file(s) and print an import report. Saves nothing.
  import      Import club export file(s) and save a snapshot to the local store.
  snapshots   List saved snapshots.
  compare     Compare two snapshots. Refer to them by ID, unique ID prefix,
              "latest", or "latest-complete".
  status      Show synchronization status and import completeness.

Multiple files are merged and de-duplicated by item ID.

Options:
  --expected-total <n>     (report, import) Number of player cards the club
                           should contain; enables completeness checking.
  --diagnostics <n|all>    (report) How many individual diagnostics to list
                           (default 25).
  --store <dir>            (import, snapshots, compare, status) Snapshot
                           directory (default ${DEFAULT_SNAPSHOT_DIR}).
  --limit <n|all>          (compare) Cards listed per category (default 20).
  --json                   Print machine-readable JSON.
  -h, --help               Show this help.

${LIVE_SYNC_NOTE}
`;

type Command = "report" | "import" | "snapshots" | "compare" | "status";

const ALLOWED_OPTIONS: Record<Command, readonly string[]> = {
  report: ["expected-total", "diagnostics", "json"],
  import: ["expected-total", "store", "json"],
  snapshots: ["store", "json"],
  compare: ["store", "limit", "json"],
  status: ["store", "json"],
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
