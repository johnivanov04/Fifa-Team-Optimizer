/**
 * Optimization worker thread. Loads HiGHS once, then runs one job at a time.
 * The search is synchronous, so cancellation is cooperative through a shared
 * memory flag that both solvers poll (see docs/lineup-optimization.md).
 */
import { parentPort, workerData } from "node:worker_threads";
import { getFormation } from "../chemistry/formations.js";
import { FC27_RULESET } from "../chemistry/rules.js";
import { toOptimizerCards } from "../optimizer/input.js";
import { loadHighs, type HighsInstance } from "../optimizer/highs.js";
import { optimizeLineups } from "../optimizer/optimize.js";
import { withDetailedReference } from "../scoring/faceModel.js";
import { getScoringProfile } from "../scoring/profiles.js";
import {
  runTransferPlan,
  transferFrontier,
  type TransferConfig,
  type TransferStage,
} from "../transfers/plan.js";
import type { FromWorker, ToWorker, TransferStageProgress, WorkerData } from "./workerProtocol.js";

const STAGE_LABEL: Record<TransferStage, string> = {
  "owned-only": "Best owned-only XI",
  maximize: "Best plan within the budget",
  cheapest: "Cheapest way to reach it",
};

const port = parentPort;
if (!port) throw new Error("worker.ts must run in a worker thread");
const data = workerData as WorkerData | undefined;
const send = (m: FromWorker): void => {
  port.postMessage(m);
};

let highs: HighsInstance | undefined;
const t0 = Date.now();
try {
  if (data?.allowTestHooks === true && data.disableHighs === true)
    throw new Error("HiGHS disabled by test hook");
  highs = await loadHighs();
  send({ type: "ready", highsAvailable: true, loadMs: Date.now() - t0, error: null });
} catch (err) {
  send({
    type: "ready",
    highsAvailable: false,
    loadMs: Date.now() - t0,
    error: err instanceof Error ? err.message : String(err),
  });
}

port.on("message", (msg: ToWorker) => {
  const flag = new Int32Array(msg.cancel);
  const shouldStop = (): boolean => Atomics.load(flag, 0) === 1;
  const { input } = msg;
  send({ type: "started", jobId: msg.jobId });
  try {
    if (data?.allowTestHooks === true && input.testHangMs !== undefined) {
      // Simulates a solver call that cannot be interrupted cooperatively.
      const until = Date.now() + input.testHangMs;
      while (Date.now() < until) {
        /* busy */
      }
    }
    const base = getScoringProfile(input.profileId);
    if (!base) throw new Error(`Unknown scoring profile ${input.profileId}`);
    const mode = input.scoringMode ?? "baseline";
    const profile =
      mode === "baseline" ? base : withDetailedReference(base, input.detailedReference);
    const formations = input.formations.map((f) => getFormation(f.id) ?? f);
    const cards = toOptimizerCards(
      input.players,
      new Map(
        input.classifications.map(([id, c]) => [
          id,
          { classification: c, basis: "declared" as const },
        ]),
      ),
      // Sent for enhanced modes and for the chemistry-adjusted objective (style views).
      input.scoringCards ? new Map(input.scoringCards) : undefined,
    );
    let lastProgress = 0;
    let stage: TransferStageProgress | undefined;
    const setStage = (next: TransferStageProgress) => {
      stage = next;
      lastProgress = Date.now();
      send({
        type: "progress",
        jobId: msg.jobId,
        formationId: formations[0]?.id ?? "",
        nodes: 0,
        incumbent: null,
        stage,
      });
    };
    const config: TransferConfig = {
      formations,
      scoringProfile: profile,
      scoreSource: mode,
      objective:
        input.objective === "balanced"
          ? { mode: "balanced", chemistryWeight: input.chemistryWeight }
          : { mode: input.objective },
      minChemistry: input.minChemistry,
      lockedItems: input.lockedItems,
      excludedItems: input.excludedItems,
      positionLocks: input.positionLocks,
      loanPolicy: input.loanPolicy,
      managers: input.managers,
      strictChemistry: input.strictChemistry,
      nowEpochSeconds: input.nowEpochSeconds,
      ruleset: FC27_RULESET,
      limits: { timeMs: input.timeLimitMs },
      ...(input.chemistryStyles
        ? { chemistryStyles: input.chemistryStyles, stylePolicy: input.stylePolicy ?? "equipped" }
        : {}),
      club: input.club,
      solver: "auto",
      ...(highs ? { highs } : {}),
      shouldStop,
      onProgress: (p) => {
        const now = Date.now();
        if (now - lastProgress < 250) return;
        lastProgress = now;
        send({
          type: "progress",
          jobId: msg.jobId,
          formationId: p.formationId,
          nodes: p.nodes,
          incumbent: p.incumbent,
          ...(p.spend ? { spend: p.spend } : {}),
          ...(stage ? { stage } : {}),
        });
      },
    };
    if (input.transfer) {
      const t = input.transfer;
      const tconfig: TransferConfig = { ...config, formations: formations.slice(0, 1) };
      const common = {
        config: tconfig,
        owned: cards,
        market: t.market,
        priceBuffer: t.priceBuffer,
      };
      const result =
        t.task === "plan"
          ? runTransferPlan({
              ...common,
              budget: t.budget,
              timeMs: input.timeLimitMs,
              onStage: (s) => {
                const order: TransferStage[] = ["owned-only", "maximize", "cheapest"];
                setStage({ step: order.indexOf(s) + 1, steps: 3, label: STAGE_LABEL[s] });
              },
            })
          : transferFrontier({
              ...common,
              budgets: t.frontierBudgets,
              maxPurchases: t.budget.maxPurchases,
              timeMs: input.timeLimitMs,
              onStage: (i, n, s) => {
                setStage({
                  step: s === "owned-only" ? 0 : i + 1,
                  steps: n,
                  label:
                    s === "owned-only"
                      ? STAGE_LABEL[s]
                      : `Budget ${(t.frontierBudgets[i] ?? 0).toLocaleString("en-US")}: ${STAGE_LABEL[s].toLowerCase()}`,
                });
              },
            });
      send({ type: "transfer-result", jobId: msg.jobId, result });
      return;
    }
    const result = optimizeLineups({ ...config, cards, count: input.count });
    send({ type: "result", jobId: msg.jobId, result });
  } catch (err) {
    send({
      type: "error",
      jobId: msg.jobId,
      message: err instanceof Error ? err.message : String(err),
    });
  }
});
