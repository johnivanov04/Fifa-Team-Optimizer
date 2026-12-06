/**
 * Guards for the project's data-privacy and integration constraints.
 */
import { execFileSync } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { LocalFileProvider } from "../src/providers/localFile.js";
import { createSnapshot } from "../src/snapshots/snapshot.js";
import { DEFAULT_SNAPSHOT_DIR } from "../src/snapshots/store.js";
import { enrichPlayers } from "../src/enrichment/enrich.js";
import { buildEnrichmentReport } from "../src/enrichment/report.js";
import { MetadataCatalog } from "../src/metadata/catalog.js";
import { LocalMetadataProvider } from "../src/metadata/providers.js";
import { cardMeta, datasetDoc, ownedCard, playerMeta } from "./fixtures/metadata.js";
import { clubDoc, rawOutfielder } from "./fixtures/builders.js";

const ROOT = join(import.meta.dirname, "..");

async function sourceFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true });
  return entries
    .filter((e) => e.isFile() && e.name.endsWith(".ts"))
    .map((e) => join(e.parentPath, e.name));
}

function git(args: string[]): string | null {
  try {
    return execFileSync("git", args, {
      cwd: ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return null;
  }
}

describe("local storage stays out of Git", () => {
  it("defaults the snapshot store to a folder under data/", () => {
    expect(DEFAULT_SNAPSHOT_DIR.split("/")[0]).toBe("data");
  });

  it("ignores data/ in .gitignore", async () => {
    const lines = (await readFile(join(ROOT, ".gitignore"), "utf8"))
      .split(/\r?\n/)
      .map((l) => l.trim());
    expect(lines).toContain("data/");
  });

  it.runIf(git(["--version"]) !== null)("git treats the snapshot store as ignored", () => {
    expect(
      git(["check-ignore", "-q", "--no-index", `${DEFAULT_SNAPSHOT_DIR}/x.json`]),
    ).not.toBeNull();
  });

  it.runIf(git(["--version"]) !== null)("no file under data/ is tracked", () => {
    expect(git(["ls-files", "data"])?.trim()).toBe("");
  });
});

describe("no network access or credential handling in application code", () => {
  const FORBIDDEN: [string, RegExp][] = [
    ["fetch()", /\bfetch\s*\(/],
    ["node:http/https/net/tls/dgram", /["']node:(https?|net|tls|dgram|http2)["']/],
    ["bare http/https/net modules", /from\s+["'](https?|net|tls)["']/],
    ["XMLHttpRequest", /\bXMLHttpRequest\b/],
    ["WebSocket", /\bWebSocket\b/],
    ["child processes", /["']node:child_process["']/],
    ["cookie access", /document\.cookie|set-cookie/i],
  ];

  it("src/ uses none of the forbidden APIs", async () => {
    const hits: string[] = [];
    for (const file of await sourceFiles(join(ROOT, "src"))) {
      const text = await readFile(file, "utf8");
      for (const [name, pattern] of FORBIDDEN) {
        if (pattern.test(text)) hits.push(`${relative(ROOT, file)}: ${name}`);
      }
    }
    expect(hits).toEqual([]);
  });
});

describe("snapshots do not leak local paths", () => {
  it("stores only file basenames as source references", async () => {
    const path = ["", "Users", "someone", "Documents", "exports", "club.json"].join(sep);
    const provider = new LocalFileProvider({
      paths: [path],
      readFile: () => Promise.resolve(JSON.stringify(clubDoc(rawOutfielder()))),
    });
    const outcome = await provider.importClub();
    const snapshot = createSnapshot(provider.info, outcome, {
      now: new Date("2026-11-01T00:00:00Z"),
    });
    const serialized = JSON.stringify(snapshot);
    expect(snapshot.source.refs).toEqual(["club.json"]);
    expect(serialized).not.toContain("someone");
    expect(serialized).not.toContain("Documents");
  });
});

describe("metadata provenance does not leak local paths", () => {
  it("records only dataset basenames in enrichment output", async () => {
    const path = ["", "Users", "someone", "Documents", "metadata", "my-dataset.json"].join(sep);
    const doc = datasetDoc({ players: [playerMeta(1)], cards: [cardMeta(1)] });
    const result = await new LocalMetadataProvider({
      paths: [path],
      readFile: () => Promise.resolve(JSON.stringify(doc)),
    }).loadMetadata();
    if (!result.ok) throw new Error(result.message);
    const catalog = new MetadataCatalog(result.datasets);
    const players = enrichPlayers([ownedCard(1)], catalog);
    const serialized = JSON.stringify({ players, report: buildEnrichmentReport(players, catalog) });
    expect(serialized).toContain("my-dataset.json");
    expect(serialized).not.toContain("someone");
    expect(serialized).not.toContain("Documents");
  });
});
