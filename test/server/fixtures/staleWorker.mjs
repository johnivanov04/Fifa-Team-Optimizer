// Test worker: answers with a stale result for another job before the real one.
import { parentPort } from "node:worker_threads";
parentPort.postMessage({ type: "ready", highsAvailable: false, loadMs: 0, error: null });
parentPort.on("message", (msg) => {
  parentPort.postMessage({ type: "started", jobId: msg.jobId });
  parentPort.postMessage({ type: "result", jobId: "ffffffffffffffff", result: { stale: true } });
  parentPort.postMessage({
    type: "progress",
    jobId: "ffffffffffffffff",
    formationId: "x",
    nodes: 9,
    incumbent: 1,
  });
  parentPort.postMessage({ type: "error", jobId: msg.jobId, message: "real job error" });
});
