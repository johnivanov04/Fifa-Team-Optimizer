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

  /**
   * The local web server may listen with node:http (inbound only). The
   * DataFluxor transport, used only by the CLI import, is the one module
   * allowed to call fetch(); see the tests below for its own limits.
   */
  const TRANSPORT = join("src", "cli", "datafluxorHttp.ts");
  const ALLOWED: Readonly<Record<string, readonly string[]>> = {
    [join("src", "server", "http.ts")]: ["node:http/https/net/tls/dgram"],
    [TRANSPORT]: ["fetch()"],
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

  it("only the DataFluxor transport knows the provider host and reads the API key", async () => {
    const hits: string[] = [];
    for (const file of await sourceFiles(join(ROOT, "src"))) {
      const rel = relative(ROOT, file);
      const text = await readFile(file, "utf8");
      if (rel !== TRANSPORT) {
        if (/datafluxor\.com|X-API-Key/i.test(text))
          hits.push(`${rel}: provider host or key header`);
        if (text.includes("process.env") && rel !== join("src", "server", "main.ts"))
          hits.push(`${rel}: environment access`);
      }
    }
    expect(hits).toEqual([]);
  });

  it("the transport is pinned to one HTTPS origin, refuses redirects and never retries", async () => {
    const text = await readFile(join(ROOT, TRANSPORT), "utf8");
    expect(text.match(/https?:\/\/[^\s"'`]+/g)).toEqual(["https://datafluxor.com"]);
    expect(text).toContain('redirect: "error"');
    expect(text).toContain("AbortSignal.timeout(");
    expect(text.match(/this\.#fetch\(/g)).toHaveLength(1);
    expect(text).not.toMatch(/\bretry\s*\(|retries\s*[:=]\s*[1-9]/i);
    expect(text).not.toMatch(/["']node:(https?|net|tls|dgram|http2|child_process)["']/);
    // The key travels only in a header and is scrubbed from all output.
    expect(text).toContain('"X-API-Key": this.#key');
    expect(text).not.toMatch(/searchParams\.(set|append)\(/);
  });

  it("the local web server and the frontend never reach the DataFluxor transport", async () => {
    // Follow relative imports transitively from every server and web entry.
    const seen = new Set<string>();
    const queue = [
      ...(await sourceFiles(join(ROOT, "src", "server"))),
      ...(await readdir(join(ROOT, "web", "src"), { recursive: true, withFileTypes: true }))
        .filter((e) => e.isFile() && /\.tsx?$/.test(e.name))
        .map((e) => join(e.parentPath, e.name)),
    ];
    while (queue.length > 0) {
      const file = queue.pop();
      if (file === undefined || seen.has(file)) continue;
      seen.add(file);
      let text: string;
      try {
        text = await readFile(file, "utf8");
      } catch {
        continue;
      }
      for (const m of text.matchAll(/(?:from|import)\s*\(?\s*["'](\.{1,2}\/[^"']+)["']/g)) {
        const spec = m[1] ?? "";
        const base = join(file, "..", spec);
        queue.push(base.replace(/\.js$/, ".ts"), base.replace(/\.js$/, ".tsx"));
      }
    }
    const reached = [...seen].map((f) => relative(ROOT, f));
    expect(reached).toContain(join("src", "server", "app.ts"));
    for (const forbidden of [
      "datafluxorHttp.ts",
      "datafluxorImport.ts",
      "datafluxorMarketImport.ts",
      "requestLedger.ts",
    ])
      expect(reached.filter((f) => f.endsWith(forbidden))).toEqual([]);
  });

  it("the DataFluxor adapter ships no transport, host or credential handling", async () => {
    const dir = join(ROOT, "src", "metadata", "datafluxor");
    const hits: string[] = [];
    for (const file of await sourceFiles(dir)) {
      const text = await readFile(file, "utf8");
      const rel = relative(ROOT, file);
      if (/https?:\/\//.test(text)) hits.push(`${rel}: absolute URL`);
      if (/datafluxor\.com/i.test(text)) hits.push(`${rel}: provider host`);
      if (/process\.env|API_KEY|X-API-Key|\bBearer\b/i.test(text)) hits.push(`${rel}: credentials`);
      if (/implements DataFluxorTransport|kind:\s*"network"/.test(text))
        hits.push(`${rel}: network transport`);
    }
    expect(hits).toEqual([]);
  });

  it("test fixtures contain no provider host or saved provider responses", async () => {
    const hits: string[] = [];
    for (const file of await sourceFiles(join(ROOT, "test"))) {
      if (file.endsWith("privacy.test.ts")) continue; // holds the patterns themselves
      const text = await readFile(file, "utf8");
      if (/datafluxor\.com|x-datafluxor|req_[0-9a-f]{16}/i.test(text))
        hits.push(relative(ROOT, file));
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
