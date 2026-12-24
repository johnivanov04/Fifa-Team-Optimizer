/**
 * Runs optimization jobs on a single worker thread, one at a time.
 *
 * - The worker is started lazily and reused (HiGHS is loaded once per worker).
 * - Cancellation is cooperative first (shared flag polled by both solvers).
 * Two kinds of time limit, deliberately separate:
 *  - The search budget (`timeLimitMs`) is enforced by the optimizer itself: it
 *    stops searching in time and returns its best verified lineup. This is the
 *    normal path and the only one the user chooses.
 *  - Emergency deadlines guard against a worker that does not honour the
 *    budget or a cancellation: `overrunGraceMs` after the budget ends, the
 *    manager raises the stop flag (stop reason "budget-overrun"); if no result
 *    arrives within `terminateAfterMs` of any stop request (user or overrun),
 *    the worker is terminated. The job then ends "terminated" without a
 *    lineup, and a new worker is created for the next job.
 * - Worker crashes fail the running job and the worker is recreated.
 */
import { randomBytes } from "node:crypto";
import { Worker } from "node:worker_threads";
import type { OptimizationResult } from "../optimizer/types.js";
import type { FrontierRun, TransferRun } from "../transfers/plan.js";
import type { JobProgressDto, JobState, WorkerStateDto } from "./api.js";
import type { FromWorker, JobInput, ToWorker, WorkerData } from "./workerProtocol.js";

export interface JobRecord {
  readonly id: string;
  state: JobState;
  readonly createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  readonly budgetMs: number;
  cancelRequested: boolean;
  /** Why a stop was requested: by the user, or by the emergency overrun watchdog. */
  stopReason: "user" | "budget-overrun" | null;
  /** Emergency deadline (epoch ms) after which the worker is terminated, once armed. */
  terminateAt: number | null;
  progress: JobProgressDto | null;
  result: OptimizationResult | null;
  /** Transfer jobs (Phase 7A): the plan or frontier run, instead of `result`. */
  transfer: TransferRun | FrontierRun | null;
  error: string | null;
}

export interface JobManagerOptions {
  readonly workerUrl: URL;
  /** Emergency: time beyond the search budget before a stop is forced (ms, default 2000). */
  readonly overrunGraceMs?: number;
  /** Emergency: time allowed for a cooperative stop before termination (ms, default 3000). */
  readonly terminateAfterMs?: number;
  readonly historySize?: number;
  readonly allowTestHooks?: boolean;
  /** Test-only: start workers without HiGHS (requires allowTestHooks). */
  readonly disableHighs?: boolean;
  readonly onFinished?: (job: JobRecord) => void;
}

export class BusyError extends Error {
  override readonly name = "BusyError";
}

export class JobManager {
  private worker: Worker | null = null;
  private ready: Promise<void> | null = null;
  private workerState: WorkerStateDto = "not-started";
  private current: { job: JobRecord; flag: Int32Array; timers: NodeJS.Timeout[] } | null = null;
  private readonly jobs = new Map<string, JobRecord>();
  readonly highsInfo = {
    available: null as boolean | null,
    loadMs: null as number | null,
    error: null as string | null,
  };

  constructor(private readonly options: JobManagerOptions) {}

  state(): WorkerStateDto {
    return this.workerState;
  }

  activeJobId(): string | null {
    return this.current?.job.id ?? null;
  }

  get(id: string): JobRecord | undefined {
    return this.jobs.get(id);
  }

  /** Starts a job, or throws BusyError while another job is active. */
  submit(input: JobInput): JobRecord {
    if (this.current)
      throw new BusyError(
        "An optimization is already running. Cancel it or wait for it to finish.",
      );
    const job: JobRecord = {
      id: randomBytes(8).toString("hex"),
      state: "queued",
      createdAt: Date.now(),
      startedAt: null,
      finishedAt: null,
      budgetMs: input.timeLimitMs,
      cancelRequested: false,
      stopReason: null,
      terminateAt: null,
      progress: null,
      result: null,
      transfer: null,
      error: null,
    };
    this.remember(job);
    const cancel = new SharedArrayBuffer(4);
    const flag = new Int32Array(cancel);
    this.current = { job, flag, timers: [] };
    job.state = "initializing";
    void this.ensureWorker().then(
      () => {
        if (this.current?.job !== job) return;
        if (job.cancelRequested) {
          this.finish(job, "cancelled", null, "Cancelled before the search started.");
          return;
        }
        job.state = "running";
        job.startedAt = Date.now();
        const msg: ToWorker = { type: "run", jobId: job.id, input, cancel };
        this.worker?.postMessage(msg);
        this.armWatchdog(job);
      },
      (err: unknown) => {
        this.finish(
          job,
          "failed",
          null,
          `Optimization worker failed to start: ${err instanceof Error ? err.message : String(err)}`,
        );
      },
    );
    return job;
  }

  /** Requests cooperative cancellation; the worker is terminated if it does not stop in time. */
  cancel(id: string): JobRecord | undefined {
    const job = this.jobs.get(id);
    if (!job || this.current?.job !== job) return job;
    this.requestStop(job, "user");
    return job;
  }

  async shutdown(): Promise<void> {
    if (this.current) this.clearTimers();
    const w = this.worker;
    this.worker = null;
    this.ready = null;
    this.workerState = "not-started";
    if (w) await w.terminate();
  }

  // --- internals ---------------------------------------------------------------

  private remember(job: JobRecord): void {
    this.jobs.set(job.id, job);
    const max = this.options.historySize ?? 20;
    while (this.jobs.size > max) {
      const oldest = this.jobs.keys().next().value;
      if (oldest === undefined) break;
      this.jobs.delete(oldest);
    }
  }

  private ensureWorker(): Promise<void> {
    if (this.worker && this.ready) return this.ready;
    this.workerState = this.workerState === "not-started" ? "initializing" : "restarting";
    const data: WorkerData = {
      allowTestHooks: this.options.allowTestHooks === true,
      disableHighs: this.options.disableHighs === true,
    };
    const worker = new Worker(this.options.workerUrl, { workerData: data });
    this.worker = worker;
    this.ready = new Promise<void>((resolve, reject) => {
      const onReady = (m: FromWorker) => {
        if (m.type !== "ready") return;
        worker.off("message", onReady);
        this.highsInfo.available = m.highsAvailable;
        this.highsInfo.loadMs = m.loadMs;
        this.highsInfo.error = m.error;
        this.workerState = "ready";
        resolve();
      };
      worker.on("message", onReady);
      worker.once("error", reject);
    });
    worker.on("message", (m: FromWorker) => {
      this.onMessage(m);
    });
    worker.on("error", (err: Error) => {
      this.onWorkerLost(worker, `Optimization worker crashed: ${err.message}`);
    });
    worker.on("exit", (code) => {
      this.onWorkerLost(worker, `Optimization worker exited unexpectedly (code ${String(code)}).`);
    });
    return this.ready;
  }

  private onMessage(m: FromWorker): void {
    const job = this.current?.job;
    if (m.type === "ready" || !job) return;
    if (m.jobId !== job.id) return; // stale message from an earlier job
    switch (m.type) {
      case "started":
        this.workerState = "busy";
        break;
      case "progress":
        job.progress = {
          formationId: m.formationId,
          nodes: m.nodes,
          incumbent: m.incumbent,
          ...(m.spend ? { spend: m.spend } : {}),
          ...(m.stage ? { stage: m.stage } : {}),
        };
        break;
      case "result":
        this.finish(
          job,
          job.cancelRequested || m.result.cancelled ? "cancelled" : "finished",
          m.result,
          null,
        );
        break;
      case "transfer-result":
        job.transfer = m.result;
        this.finish(
          job,
          job.cancelRequested || m.result.cancelled ? "cancelled" : "finished",
          null,
          null,
        );
        break;
      case "error":
        this.finish(job, "failed", null, m.message);
        break;
    }
  }

  private armWatchdog(job: JobRecord): void {
    const grace = this.options.overrunGraceMs ?? 2_000;
    const t = setTimeout(() => {
      if (this.current?.job === job) this.requestStop(job, "budget-overrun");
    }, job.budgetMs + grace);
    this.current?.timers.push(t);
  }

  private requestStop(job: JobRecord, reason: "user" | "budget-overrun"): void {
    const cur = this.current;
    if (cur?.job !== job || job.cancelRequested) return;
    job.cancelRequested = true;
    job.stopReason = reason;
    Atomics.store(cur.flag, 0, 1);
    if (job.state === "initializing") return; // stops as soon as the worker is ready
    const after = this.options.terminateAfterMs ?? 3_000;
    job.terminateAt = Date.now() + after;
    const t = setTimeout(() => {
      if (this.current?.job !== job) return;
      // Cooperative stop failed: terminate and recreate the worker later.
      const w = this.worker;
      this.worker = null;
      this.ready = null;
      this.workerState = "restarting";
      this.finish(
        job,
        "terminated",
        null,
        reason === "user"
          ? "Emergency stop: the solver did not respond to cancellation in time, so its worker was terminated. No verified lineup was returned."
          : "Emergency stop: the solver ran past its search budget and did not respond, so its worker was terminated. No verified lineup was returned.",
      );
      void w?.terminate();
    }, after);
    cur.timers.push(t);
  }

  private onWorkerLost(worker: Worker, message: string): void {
    if (this.worker !== worker) return; // already replaced (e.g. after termination)
    this.worker = null;
    this.ready = null;
    this.workerState = "restarting";
    if (this.current) this.finish(this.current.job, "failed", null, message);
  }

  private clearTimers(): void {
    for (const t of this.current?.timers ?? []) clearTimeout(t);
  }

  private finish(
    job: JobRecord,
    state: JobState,
    result: OptimizationResult | null,
    error: string | null,
  ): void {
    if (this.current?.job !== job) return;
    this.clearTimers();
    this.current = null;
    if (this.worker && this.workerState === "busy") this.workerState = "ready";
    job.state = state;
    job.result = result;
    job.error = error;
    job.finishedAt = Date.now();
    this.options.onFinished?.(job);
  }
}
