#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { runCli } from "./run.js";

// Ctrl-C cancels an in-progress import cleanly; it is recorded as interrupted.
const controller = new AbortController();
process.once("SIGINT", () => {
  controller.abort();
});

const exitCode = await runCli(process.argv.slice(2), {
  readFile: (path) => readFile(path, "utf8"),
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
  signal: controller.signal,
});
process.exitCode = exitCode;
