/**
 * Persistent DataFluxor request ledger (CLI import process only).
 *
 * Every request is counted and written to disk BEFORE it is sent, so a crash,
 * timeout or failed request still counts. Two caps apply to every request:
 *  - the run's explicitly approved request budget, and
 *  - the account allowance the user stated (credits remaining).
 * A lock file prevents two imports from using the ledger at once.
 */
import { randomBytes } from "node:crypto";
import { mkdir, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";

export const DEFAULT_LEDGER_PATH = "data/datafluxor/request-ledger.json";

const EntrySchema = z.strictObject({
  n: z.number().int().positive(),
  runId: z.string(),
  at: z.iso.datetime(),
  method: z.literal("GET"),
  /** Path and query only: never the origin, a key or headers. */
  path: z.string(),
  status: z.number().int().nonnegative().nullable(),
  outcome: z.enum([
    "pending",
    "ok",
    "http-error",
    "network-error",
    "timeout",
    "redirect-refused",
    "invalid-response",
  ]),
  ms: z.number().nonnegative().nullable(),
  creditCost: z.number().nullable(),
  rateLimitRemaining: z.number().nullable(),
  error: z.string().nullable(),
});
export type LedgerEntry = z.infer<typeof EntrySchema>;

const LedgerSchema = z.strictObject({
  schemaVersion: z.literal(1),
  provider: z.literal("datafluxor"),
  allowance: z.strictObject({
    /** Credits remaining when the ledger was created. */
    credits: z.number().int().nonnegative(),
    statedBy: z.string().min(1),
    statedAt: z.iso.date(),
    basis: z.string().min(1),
  }),
  used: z.number().int().nonnegative(),
  lastRequestEndedAt: z.iso.datetime().nullable(),
  runs: z.array(
    z.strictObject({
      runId: z.string(),
      startedAt: z.iso.datetime(),
      approvedRequests: z.number().int().positive(),
      purpose: z.string(),
    }),
  ),
  entries: z.array(EntrySchema),
});
export type LedgerData = z.infer<typeof LedgerSchema>;

export class LedgerError extends Error {
  override readonly name = "LedgerError";
}
export class RequestCapError extends Error {
  override readonly name = "RequestCapError";
}

export type EntryOutcome = Omit<LedgerEntry, "n" | "runId" | "at" | "method" | "path">;

/** What the HTTP transport needs from a ledger. */
export interface RequestAccounting {
  /** Time the last request ended (persisted across runs), or null. */
  readonly lastRequestEndedAt: number | null;
  /** Counts and persists one request before it is sent; throws RequestCapError at a cap. */
  reserve(path: string): Promise<number>;
  /** Records the outcome of request n. */
  complete(n: number, outcome: EntryOutcome): Promise<void>;
}

export class RequestLedger implements RequestAccounting {
  #data: LedgerData;
  #runId: string | null = null;
  #runApproved = 0;
  #runUsed = 0;
  #lockHeld = false;

  private constructor(
    readonly path: string,
    data: LedgerData,
    private readonly now: () => Date,
  ) {
    this.#data = data;
  }

  /** Opens an existing ledger. A missing or invalid ledger is an error (fail closed). */
  static async open(path: string, now: () => Date = () => new Date()): Promise<RequestLedger> {
    let text: string;
    try {
      text = await readFile(path, "utf8");
    } catch {
      throw new LedgerError(
        `No request ledger at ${path}. Create one with the remaining credits first (--init-allowance).`,
      );
    }
    const parsed = LedgerSchema.safeParse(JSON.parse(text) as unknown);
    if (!parsed.success)
      throw new LedgerError(`Request ledger ${path} is invalid; refusing to continue.`);
    return new RequestLedger(path, parsed.data, now);
  }

  /** Creates a ledger; refuses to overwrite one. */
  static async create(
    path: string,
    allowance: LedgerData["allowance"],
    now: () => Date = () => new Date(),
  ): Promise<RequestLedger> {
    const data: LedgerData = {
      schemaVersion: 1,
      provider: "datafluxor",
      allowance,
      used: 0,
      lastRequestEndedAt: null,
      runs: [],
      entries: [],
    };
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    try {
      const fh = await open(path, "wx", 0o600);
      await fh.writeFile(JSON.stringify(data, null, 2) + "\n");
      await fh.close();
    } catch {
      throw new LedgerError(`A request ledger already exists at ${path}; it is never overwritten.`);
    }
    return new RequestLedger(path, data, now);
  }

  get data(): LedgerData {
    return this.#data;
  }

  get remainingAllowance(): number {
    return Math.max(0, this.#data.allowance.credits - this.#data.used);
  }

  get lastRequestEndedAt(): number | null {
    const t = this.#data.lastRequestEndedAt;
    return t === null ? null : Date.parse(t);
  }

  get runUsed(): number {
    return this.#runUsed;
  }

  /** Starts a run with an explicitly approved budget, under an exclusive lock. */
  async beginRun(approvedRequests: number, purpose: string): Promise<string> {
    if (!Number.isInteger(approvedRequests) || approvedRequests < 1) {
      throw new RequestCapError("An approved request budget of at least 1 is required.");
    }
    if (approvedRequests > this.remainingAllowance) {
      throw new RequestCapError(
        `Approved budget ${approvedRequests} exceeds the ${this.remainingAllowance} credits remaining in the ledger.`,
      );
    }
    try {
      const fh = await open(`${this.path}.lock`, "wx", 0o600);
      await fh.writeFile(`${process.pid}\n`);
      await fh.close();
    } catch {
      throw new LedgerError(
        `The request ledger is locked (${this.path}.lock). Another import may be running; if not, remove the lock file.`,
      );
    }
    this.#lockHeld = true;
    this.#runId = `${this.now().toISOString()}-${randomBytes(3).toString("hex")}`;
    this.#runApproved = approvedRequests;
    this.#runUsed = 0;
    this.#data = {
      ...this.#data,
      runs: [
        ...this.#data.runs,
        { runId: this.#runId, startedAt: this.now().toISOString(), approvedRequests, purpose },
      ],
    };
    await this.#save();
    return this.#runId;
  }

  async endRun(): Promise<void> {
    if (this.#lockHeld) await rm(`${this.path}.lock`, { force: true });
    this.#lockHeld = false;
    this.#runId = null;
  }

  async reserve(path: string): Promise<number> {
    if (this.#runId === null) throw new RequestCapError("No approved run is active.");
    if (this.#runUsed >= this.#runApproved) {
      throw new RequestCapError(`The approved budget of ${this.#runApproved} requests is used up.`);
    }
    if (this.remainingAllowance <= 0) throw new RequestCapError("No credits remain in the ledger.");
    const n = this.#data.used + 1;
    this.#data = {
      ...this.#data,
      used: n,
      entries: [
        ...this.#data.entries,
        {
          n,
          runId: this.#runId,
          at: this.now().toISOString(),
          method: "GET",
          path,
          status: null,
          outcome: "pending",
          ms: null,
          creditCost: null,
          rateLimitRemaining: null,
          error: null,
        },
      ],
    };
    this.#runUsed += 1;
    await this.#save();
    return n;
  }

  async complete(n: number, outcome: EntryOutcome): Promise<void> {
    this.#data = {
      ...this.#data,
      lastRequestEndedAt: this.now().toISOString(),
      entries: this.#data.entries.map((e) => (e.n === n ? { ...e, ...outcome } : e)),
    };
    await this.#save();
  }

  async #save(): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
    const tmp = `${this.path}.${randomBytes(4).toString("hex")}.tmp`;
    await writeFile(tmp, JSON.stringify(this.#data, null, 2) + "\n", { mode: 0o600 });
    await rename(tmp, this.path);
  }
}
