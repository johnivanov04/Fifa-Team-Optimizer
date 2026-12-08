#!/usr/bin/env node
/**
 * Starts the local web app server.
 *
 * Environment (all optional):
 *   FC27_PORT      Port (default 4127).
 *   FC27_HOST      Loopback host to bind (127.0.0.1, ::1 or localhost; default 127.0.0.1).
 *   FC27_DATA_DIR  Data directory (default ./data, git-ignored).
 *   FC27_DEV=1     Also trust the Vite dev server origin and skip static serving.
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { App } from "./app.js";
import { assertLoopback, createAppServer, DEFAULT_DEV_PORT, DEFAULT_PORT } from "./http.js";

const env = process.env;
const host = env["FC27_HOST"] ?? "127.0.0.1";
assertLoopback(host);
const port = Number(env["FC27_PORT"] ?? DEFAULT_PORT);
if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error("Invalid FC27_PORT.");
const dev = env["FC27_DEV"] === "1";
const devPort = Number(env["FC27_DEV_PORT"] ?? DEFAULT_DEV_PORT);
const staticDir = fileURLToPath(new URL("../../dist-web/", import.meta.url));

const app = new App({
  dataDir: env["FC27_DATA_DIR"] ?? "data",
  jobs: { workerUrl: new URL("./worker.js", import.meta.url) },
});

const server = createAppServer({
  app,
  ...(dev || !existsSync(staticDir) ? {} : { staticDir }),
  trustedOrigins: dev
    ? [`http://localhost:${String(devPort)}`, `http://127.0.0.1:${String(devPort)}`]
    : [],
  log: (line) => {
    console.log(line);
  },
});

server.listen(port, host, () => {
  const shown = host.includes(":") ? `[${host}]` : host;
  console.log(
    dev
      ? `API listening on http://${shown}:${String(port)} (dev; open the Vite URL)`
      : `FC 27 Lineup Optimizer running at http://${shown}:${String(port)}`,
  );
});

const stop = () => {
  server.close();
  void app.shutdown().finally(() => process.exit(0));
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
