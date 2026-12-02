/**
 * CLI implementation with injected I/O so it can be tested in-process.
 */
import { parseArgs } from "node:util";
import { summarizeClub } from "../analysis/summary.js";
import { parseClubSources, type ClubSource } from "../parser/parseClub.js";
import { buildJsonReport, formatTextReport } from "./report.js";

export interface CliIO {
  readonly readFile: (path: string) => Promise<string>;
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
}

/** Exit codes. */
export const EXIT_OK = 0;
/** Import finished but produced error-level diagnostics (rejected records/invalid sources). */
export const EXIT_IMPORT_ERRORS = 1;
/** Bad usage or unreadable input. */
export const EXIT_USAGE = 2;

export const USAGE = `Usage: fc27-club report <club.json> [more pages...] [options]

Parses one or more EA FC 27 club JSON responses and prints an import report.
Multiple files are merged and de-duplicated by item ID.

Options:
  --expected-total <n>     Number of player cards the club should contain;
                           enables completeness checking.
  --json                   Print a machine-readable JSON report.
  --diagnostics <n|all>    How many individual diagnostics to list (default 25).
  -h, --help               Show this help.
`;

export async function runCli(argv: readonly string[], io: CliIO): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      allowPositionals: true,
      options: {
        "expected-total": { type: "string" },
        json: { type: "boolean", default: false },
        diagnostics: { type: "string", default: "25" },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (err) {
    io.stderr(`${errorMessage(err)}\n\n${USAGE}`);
    return EXIT_USAGE;
  }

  const { values, positionals } = parsed;
  if (values.help) {
    io.stdout(USAGE);
    return EXIT_OK;
  }

  const [command, ...files] = positionals;
  if (command !== "report") {
    io.stderr(
      `${command === undefined ? "Missing command." : `Unknown command "${command}".`}\n\n${USAGE}`,
    );
    return EXIT_USAGE;
  }
  if (files.length === 0) {
    io.stderr(`No input files given.\n\n${USAGE}`);
    return EXIT_USAGE;
  }

  let expectedTotal: number | undefined;
  if (values["expected-total"] !== undefined) {
    expectedTotal = parseNonNegativeInt(values["expected-total"]);
    if (expectedTotal === undefined) {
      io.stderr(`--expected-total must be a non-negative integer.\n`);
      return EXIT_USAGE;
    }
  }

  let maxDiagnostics: number;
  if (values.diagnostics === "all") {
    maxDiagnostics = Infinity;
  } else {
    const n = parseNonNegativeInt(values.diagnostics);
    if (n === undefined) {
      io.stderr(`--diagnostics must be a non-negative integer or "all".\n`);
      return EXIT_USAGE;
    }
    maxDiagnostics = n;
  }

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

  const result = parseClubSources(sources, expectedTotal === undefined ? {} : { expectedTotal });
  const summary = summarizeClub(result.players);

  io.stdout(
    values.json
      ? JSON.stringify(buildJsonReport(result, summary), null, 2) + "\n"
      : formatTextReport(result, summary, { maxDiagnostics }),
  );

  return result.diagnostics.some((d) => d.severity === "error") ? EXIT_IMPORT_ERRORS : EXIT_OK;
}

function parseNonNegativeInt(text: string): number | undefined {
  if (!/^\d+$/.test(text)) return undefined;
  const n = Number(text);
  return Number.isSafeInteger(n) ? n : undefined;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
