/**
 * Job manager and worker thread: initialization, real HiGHS execution,
 * cooperative cancellation during a HiGHS solve, hard termination and
 * recovery, watchdog timeouts, crashes, stale messages and B&B fallback.
 */
import { afterEach, describe, expect, it } from "vitest";
import { BusyError, JobManager, type JobRecord } from "../../src/server/jobs.js";
import { jobInput, until, WORKER_URL } from "./helpers.js";

const DONE = new Set(["finished", "cancelled", "failed", "terminated"]);
const settled = (j: JobRecord) => until(() => (DONE.has(j.state) ? j : undefined), 60_000, 5);
const fixture = (name: string) => new URL(`./fixtures/${name}`, import.meta.url);

let managers: JobManager[] = [];
function manager(opts: Partial<ConstructorParameters<typeof JobManager>[0]> = {}): JobManager {
  const m = new JobManager({ workerUrl: WORKER_URL, ...opts });
  managers.push(m);
  return m;
}
afterEach(async () => {
  await Promise.all(managers.map((m) => m.shutdown()));
  managers = [];
});

describe("job manager with the real worker", () => {
  it("initializes the worker lazily, loads HiGHS once and solves with it", async () => {
    const m = manager();
    expect(m.state()).toBe("not-started");
    const j = m.submit(jobInput());
    expect(j.state).toBe("initializing");
    await settled(j);
    expect(j.state).toBe("finished");
    expect(m.highsInfo.available).toBe(true);
    expect(j.result?.solver).toBe("highs");
    expect(j.result?.lineups.length).toBe(1);
    expect(m.state()).toBe("ready");
    // The worker is reused: the second job starts without re-initialization.
    const j2 = m.submit(jobInput({ objective: "quality" }));
    expect(m.state()).toBe("ready");
    await settled(j2);
    expect(j2.state).toBe("finished");
  }, 60_000);

  it("rejects a second job while one is active", async () => {
    const m = manager();
    const j = m.submit(jobInput());
    expect(() => m.submit(jobInput())).toThrow(BusyError);
    await settled(j);
    expect(() => m.submit(jobInput())).not.toThrow();
  }, 60_000);

  it("really cancels a running HiGHS solve and returns only a verified incumbent", async () => {
    const m = manager();
    const j = m.submit(jobInput({ count: 5, timeLimitMs: 30_000 }, { size: 1200, seed: 3 }));
    // Progress is only emitted from inside HiGHS's MIP callback, so this proves
    // the worker thread is blocked in the synchronous solver call.
    await until(() => j.progress ?? undefined, 30_000, 2);
    const t = Date.now();
    m.cancel(j.id);
    await settled(j);
    const latency = Date.now() - t;
    expect(j.state).toBe("cancelled");
    expect(latency).toBeLessThan(1_500);
    const r = j.result;
    expect(r?.cancelled).toBe(true);
    expect(r?.searches.some((s) => s.solver === "highs" && s.termination === "cancelled")).toBe(
      true,
    );
    // Never labelled optimal after cancellation unless every search completed.
    if (r?.status === "optimal") expect(r.searches.every((s) => s.termination === "completed"));
    for (const l of r?.lineups ?? []) expect(l.validation.valid).toBe(true);
    // The worker survives a cooperative cancel and is reused.
    expect(m.state()).toBe("ready");
    const next = m.submit(jobInput());
    await settled(next);
    expect(next.state).toBe("finished");
  }, 90_000);

  it("terminates a worker that ignores cancellation, keeps no lineup, and recovers", async () => {
    const m = manager({ allowTestHooks: true, terminateAfterMs: 300 });
    const j = m.submit(jobInput({ testHangMs: 20_000 }));
    await until(() => (m.state() === "busy" ? true : undefined));
    const t = Date.now();
    m.cancel(j.id);
    await settled(j);
    expect(j.state).toBe("terminated");
    expect(j.result).toBeNull();
    expect(j.error).toMatch(/did not respond to cancellation/);
    expect(j.stopReason).toBe("user");
    expect(Date.now() - t).toBeLessThan(2_000);
    expect(m.state()).toBe("restarting");
    const next = m.submit(jobInput());
    await settled(next);
    expect(next.state).toBe("finished");
    expect(m.state()).toBe("ready");
  }, 60_000);

  it("enforces the end-to-end budget with the watchdog", async () => {
    const m = manager({ allowTestHooks: true, overrunGraceMs: 200, terminateAfterMs: 300 });
    const t = Date.now();
    const j = m.submit(jobInput({ testHangMs: 20_000, timeLimitMs: 1_000 }));
    await settled(j);
    expect(j.state).toBe("terminated");
    expect(j.cancelRequested).toBe(true);
    expect(j.stopReason).toBe("budget-overrun");
    expect(j.error).toMatch(/ran past its search budget/);
    // budget + grace + cancel grace (+ worker start-up)
    expect(Date.now() - t).toBeLessThan(5_000);
  }, 30_000);

  it("ends a long search at its own budget, without the emergency watchdog", async () => {
    // Tight emergency settings: if the optimizer overran its budget, these would fire.
    const m = manager({ overrunGraceMs: 1_000, terminateAfterMs: 500 });
    const t = Date.now();
    const j = m.submit(jobInput({ count: 5, timeLimitMs: 1_500 }, { size: 1200, seed: 3 }));
    await settled(j);
    expect(j.state).toBe("finished");
    expect(j.stopReason).toBeNull();
    expect(j.cancelRequested).toBe(false);
    expect(j.terminateAt).toBeNull();
    expect(j.result?.lineups.length).toBeGreaterThan(0);
    expect(j.result?.searches.some((s) => s.termination === "time-limit")).toBe(true);
    // Worker start-up plus the budget; well inside the 1 s overrun grace.
    expect(Date.now() - t).toBeLessThan(1_500 + 1_000 + 2_500);
  }, 60_000);

  it("ignores test hooks unless explicitly enabled", async () => {
    const m = manager();
    const t = Date.now();
    const j = m.submit(jobInput({ testHangMs: 20_000 }));
    await settled(j);
    expect(j.state).toBe("finished");
    expect(Date.now() - t).toBeLessThan(15_000);
  }, 30_000);

  it("falls back to branch-and-bound in the worker when HiGHS is unavailable", async () => {
    const m = manager({ allowTestHooks: true, disableHighs: true });
    const j = m.submit(jobInput());
    await settled(j);
    expect(m.highsInfo.available).toBe(false);
    expect(j.state).toBe("finished");
    expect(j.result?.solver).toBe("branch-and-bound");
  }, 60_000);

  it("reports infeasible requests as completed searches, not failures", async () => {
    const m = manager();
    const input = jobInput();
    const gks = input.players.filter((p) => p.isGoalkeeper).map((p) => p.itemId);
    const j = m.submit({ ...input, excludedItems: gks });
    await settled(j);
    expect(j.state).toBe("finished");
    expect(j.result?.status).toBe("infeasible");
    expect(j.result?.lineups).toEqual([]);
  }, 60_000);
});

describe("job manager failure handling (fake workers)", () => {
  it("ignores stale messages addressed to other jobs", async () => {
    const m = manager({ workerUrl: fixture("staleWorker.mjs") });
    const j = m.submit(jobInput());
    await settled(j);
    expect(j.state).toBe("failed");
    expect(j.error).toBe("real job error");
    expect(j.result).toBeNull();
    expect(j.progress).toBeNull();
  });

  it("fails the job when the worker crashes and starts a new worker next time", async () => {
    const m = manager({ workerUrl: fixture("crashWorker.mjs") });
    const j = m.submit(jobInput());
    await settled(j);
    expect(j.state).toBe("failed");
    expect(j.error).toMatch(/crashed|exited/);
    expect(m.state()).toBe("restarting");
    const j2 = m.submit(jobInput());
    await settled(j2);
    expect(j2.state).toBe("failed");
  });

  it("fails the job when the worker cannot start", async () => {
    const m = manager({ workerUrl: fixture("startFailWorker.mjs") });
    const j = m.submit(jobInput());
    await settled(j);
    expect(j.state).toBe("failed");
    expect(j.error).toMatch(/failed to start|crashed|exited/);
  });

  it("cancels a job that is still waiting for the worker to start", async () => {
    const m = manager();
    const j = m.submit(jobInput());
    m.cancel(j.id);
    await settled(j);
    expect(j.state).toBe("cancelled");
    expect(j.result).toBeNull();
  }, 30_000);

  it("keeps a bounded in-memory job history", async () => {
    const m = manager({ workerUrl: fixture("staleWorker.mjs"), historySize: 2 });
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const j = m.submit(jobInput());
      ids.push(j.id);
      await settled(j);
    }
    expect(m.get(ids[0] ?? "")).toBeUndefined();
    expect(m.get(ids[2] ?? "")).toBeDefined();
  });
});
