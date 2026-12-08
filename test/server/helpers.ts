/**
 * Helpers for server tests: temporary data directories, a running server on
 * an ephemeral loopback port, and job inputs built from synthetic clubs.
 */
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getFormation } from "../../src/chemistry/formations.js";
import type { Formation } from "../../src/chemistry/types.js";
import { parseClub } from "../../src/parser/parseClub.js";
import { CLIENT_HEADER, CLIENT_HEADER_VALUE } from "../../src/server/api.js";
import { App } from "../../src/server/app.js";
import { createAppServer } from "../../src/server/http.js";
import type { JobManagerOptions } from "../../src/server/jobs.js";
import type { JobInput } from "../../src/server/workerProtocol.js";
import { syntheticRawClub, type RawClubOptions } from "../fixtures/rawClub.js";

export const WORKER_URL = new URL("../../dist/server/worker.js", import.meta.url);

export async function tempDir(): Promise<{ dir: string; cleanup: () => Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), "fc27-test-"));
  return { dir, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

export function f433(): Formation {
  const f = getFormation("4-3-3");
  if (!f) throw new Error("4-3-3 missing");
  return f;
}

export function jobInput(over: Partial<JobInput> = {}, club: RawClubOptions = {}): JobInput {
  const players = parseClub(syntheticRawClub(club)).players;
  return {
    players,
    classifications: [],
    formations: [f433()],
    profileId: "balanced",
    objective: "balanced",
    chemistryWeight: 5,
    minChemistry: 0,
    loanPolicy: "exclude",
    lockedItems: [],
    excludedItems: [],
    positionLocks: [],
    managers: [null],
    count: 1,
    timeLimitMs: 3_000,
    strictChemistry: false,
    club: { observed: players.length, expectedTotal: players.length },
    nowEpochSeconds: 1_800_000_000,
    ...over,
  };
}

export async function until<T>(
  fn: () => T | undefined | Promise<T | undefined>,
  timeoutMs = 20_000,
  stepMs = 20,
): Promise<T> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error("Timed out waiting for condition.");
    await new Promise((r) => setTimeout(r, stepMs));
  }
}

export interface TestServer {
  readonly base: string;
  readonly app: App;
  readonly dataDir: string;
  readonly logs: string[];
  readonly close: () => Promise<void>;
}

export async function startServer(
  options: {
    staticDir?: string;
    jobs?: Partial<Omit<JobManagerOptions, "onFinished">>;
    now?: () => Date;
    /** Reuse an existing data directory (it is then not deleted on close). */
    dataDir?: string;
  } = {},
): Promise<TestServer> {
  const { dir, cleanup } = options.dataDir
    ? { dir: options.dataDir, cleanup: () => Promise.resolve() }
    : await tempDir();
  const app = new App({
    dataDir: dir,
    jobs: { workerUrl: WORKER_URL, ...options.jobs },
    ...(options.now ? { now: options.now } : {}),
  });
  const logs: string[] = [];
  const server = createAppServer({
    app,
    ...(options.staticDir ? { staticDir: options.staticDir } : {}),
    log: (l) => logs.push(l),
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${String(port)}`,
    app,
    dataDir: dir,
    logs,
    close: async () => {
      await app.shutdown();
      await new Promise<void>((r) =>
        server.close(() => {
          r();
        }),
      );
      await cleanup();
    },
  };
}

export const WRITE_HEADERS = {
  "Content-Type": "application/json",
  [CLIENT_HEADER]: CLIENT_HEADER_VALUE,
};

// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- casts parsed JSON to the DTO the caller expects
export async function api<T>(
  base: string,
  path: string,
  init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<{ status: number; body: T; headers: Headers }> {
  const method = init.method ?? (init.body === undefined ? "GET" : "POST");
  const res = await fetch(base + path, {
    method,
    headers: { ...(method === "GET" ? {} : WRITE_HEADERS), ...init.headers },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  const text = await res.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text) as unknown;
  } catch {
    // plain text
  }
  return { status: res.status, body: body as T, headers: res.headers };
}

export function importBody(
  club: RawClubOptions = {},
  expectedTotal: number | null = null,
  fileName = "club.json",
): { fileName: string; content: string; expectedTotal: number | null } {
  return { fileName, content: JSON.stringify(syntheticRawClub(club)), expectedTotal };
}
