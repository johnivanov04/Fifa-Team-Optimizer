/**
 * Vitest global setup: compiles the backend so worker-thread tests run the
 * real compiled worker (dist/server/worker.js).
 */
import { execFileSync } from "node:child_process";

export default function setup(): void {
  execFileSync(process.execPath, ["node_modules/typescript/bin/tsc", "-p", "tsconfig.build.json"], {
    stdio: "inherit",
  });
}
