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

  /** The local web server is the one place allowed to use node:http (inbound only). */
  const ALLOWED: Readonly<Record<string, readonly string[]>> = {
    [join("src", "server", "http.ts")]: ["node:http/https/net/tls/dgram"],
  };

  it("src/ uses none of the forbidden APIs (the local server may listen with node:http)", async () => {
    const hits: string[] = [];
    for (const file of await sourceFiles(join(ROOT, "src"))) {
      const text = await readFile(file, "utf8");
      const allowed = ALLOWED[relative(ROOT, file)] ?? [];
      for (const [name, pattern] of FORBIDDEN) {
        if (pattern.test(text) && !allowed.includes(name))
          hits.push(`${relative(ROOT, file)}: ${name}`);
      }
    }
    expect(hits).toEqual([]);
  });

  it("the HTTP server never makes outbound requests", async () => {
    const text = await readFile(join(ROOT, "src", "server", "http.ts"), "utf8");
    const imports = /import \{([^}]*)\} from "node:http"/.exec(text)?.[1] ?? "";
    const names = imports
      .split(",")
      .map((n) => n.replace(/\btype\b/, "").trim())
      .filter(Boolean);
    expect(names.sort()).toEqual(
      ["IncomingMessage", "Server", "ServerResponse", "createServer"].sort(),
    );
    expect(text).not.toMatch(/https?:\/\/(?!localhost|\$\{)/);
  });
});

describe("local web app", () => {
  it("binds to loopback by default and refuses other hosts", async () => {
    const main = await readFile(join(ROOT, "src", "server", "main.ts"), "utf8");
    expect(main).toMatch(/FC27_HOST"\] \?\? "127\.0\.0\.1"/);
    expect(main.indexOf("assertLoopback(host)")).toBeGreaterThan(-1);
    expect(main.indexOf("assertLoopback(host)")).toBeLessThan(main.indexOf("server.listen("));
  });

  it("frontend code talks only to its own origin, with no analytics or storage of club data", async () => {
    const files = [
      ...(await sourceFiles(join(ROOT, "web", "src"))),
      ...(await readdir(join(ROOT, "web", "src"), { recursive: true, withFileTypes: true }))
        .filter((e) => e.isFile() && e.name.endsWith(".tsx"))
        .map((e) => join(e.parentPath, e.name)),
    ];
    const hits: string[] = [];
    for (const file of files) {
      const text = await readFile(file, "utf8");
      const rel = relative(ROOT, file);
      if (/https?:\/\//.test(text)) hits.push(`${rel}: absolute URL`);
      if (/\bfetch\s*\(/.test(text) && !rel.endsWith(join("web", "src", "api.ts")))
        hits.push(`${rel}: fetch outside the API client`);
      if (/XMLHttpRequest|WebSocket|sendBeacon|EventSource/.test(text))
        hits.push(`${rel}: other network API`);
      if (/localStorage|sessionStorage|indexedDB|document\.cookie/.test(text))
        hits.push(`${rel}: browser storage`);
      if (
        /gtag\(|googletagmanager|sentry|mixpanel|posthog|plausible|analytics\.(track|page)/i.test(
          text,
        )
      )
        hits.push(`${rel}: analytics`);
    }
    expect(hits).toEqual([]);
    const html = await readFile(join(ROOT, "web", "index.html"), "utf8");
    expect(html).not.toMatch(/(src|href)=["']https?:/);
  });

  it("ships no data files as static assets", async () => {
    const entries = await readdir(join(ROOT, "web", "public"), { recursive: true });
    expect(entries.filter((e) => !/\.(svg|ico|png)$/.test(e))).toEqual([]);
  });

  it("ignores build output and browser test artefacts in Git", async () => {
    const lines = (await readFile(join(ROOT, ".gitignore"), "utf8")).split(/\r?\n/);
    for (const d of ["dist-web/", "test-results/", "playwright-report/"])
      expect(lines).toContain(d);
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
