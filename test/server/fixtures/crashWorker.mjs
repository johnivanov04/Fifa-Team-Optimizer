// Test worker: crashes as soon as a job arrives.
import { parentPort } from "node:worker_threads";
parentPort.postMessage({ type: "ready", highsAvailable: false, loadMs: 0, error: null });
parentPort.on("message", () => {
  throw new Error("boom");
});
