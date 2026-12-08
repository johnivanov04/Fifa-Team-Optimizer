#!/usr/bin/env node
// One-command development: backend compiler (watch), API server (restarts on
// rebuild, loopback only) and the Vite dev server with /api proxied.
import { spawn } from "node:child_process";
import process from "node:process";
import { setTimeout } from "node:timers";

const node = process.execPath;
const procs = [
  [
    "tsc",
    [
      node,
      "node_modules/typescript/bin/tsc",
      "-p",
      "tsconfig.build.json",
      "--watch",
      "--preserveWatchOutput",
    ],
    {},
  ],
  ["api", [node, "--watch-path=dist", "dist/server/main.js"], { FC27_DEV: "1" }],
  ["web", [node, "node_modules/vite/bin/vite.js", "web"], {}],
].map(([name, [cmd, ...args], env]) => {
  const p = spawn(cmd, args, {
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, ...env },
  });
  const tag = `[${name}]`.padEnd(6);
  const out = (stream) => (d) => {
    for (const line of String(d).split("\n"))
      if (line.trim() !== "") stream.write(`${tag} ${line}\n`);
  };
  p.stdout.on("data", out(process.stdout));
  p.stderr.on("data", out(process.stderr));
  p.on("exit", (code) => {
    if (!stopping) {
      process.stderr.write(`${tag} exited (${String(code)}); stopping.\n`);
      stop(1);
    }
  });
  return p;
});

let stopping = false;
function stop(code = 0) {
  stopping = true;
  for (const p of procs) p.kill("SIGTERM");
  setTimeout(() => process.exit(code), 300);
}
process.on("SIGINT", () => stop(0));
process.on("SIGTERM", () => stop(0));
