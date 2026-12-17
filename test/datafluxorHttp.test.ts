/**
 * The DataFluxor HTTP transport and persistent request ledger, with a mocked
 * fetch: no request ever leaves the process.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  apiKeyFromEnv,
  CREDIT_COST_HEADER,
  DATAFLUXOR_ORIGIN,
  DataFluxorHttpTransport,
  isDocumentedPath,
  MIN_REQUEST_SPACING_MS,
  TransportConfigError,
  type SavedResponse,
} from "../src/cli/datafluxorHttp.js";
import { LedgerError, RequestCapError, RequestLedger } from "../src/cli/requestLedger.js";
import { withTempDir } from "./fixtures/sync.js";

const KEY = "synthetic-test-key-0123456789";
const PATH = "/api/v1/fut/cards?league_id=6001&min_rating=84&max_rating=84&limit=100&details=1";

interface Call {
  url: string;
  init: RequestInit;
}

/** A fake clock: sleep advances it, so spacing is checked without waiting. */
function clock(start = Date.parse("2026-12-15T12:00:00Z")) {
  let t = start;
  const waits: number[] = [];
  return {
    now: () => t,
    date: () => new Date(t),
    advance: (ms: number) => (t += ms),
    sleep: (ms: number) => {
      waits.push(ms);
      t += ms;
      return Promise.resolve();
    },
    waits,
  };
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", [CREDIT_COST_HEADER]: "1", ...headers },
  });
}

function mockFetch(respond: (call: Call, n: number) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const call = { url: input instanceof Request ? input.url : input.toString(), init: init ?? {} };
    calls.push(call);
    return respond(call, calls.length);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

async function withLedger(
  fn: (ctx: {
    dir: string;
    path: string;
    c: ReturnType<typeof clock>;
    ledger: RequestLedger;
  }) => Promise<void>,
  credits = 990,
) {
  await withTempDir(async (dir) => {
    const path = join(dir, "request-ledger.json");
    const c = clock();
    const allowance = { credits, statedBy: "user", statedAt: "2026-12-15", basis: "test" };
    const ledger = await RequestLedger.create(path, allowance, c.date);
    await fn({ dir, path, c, ledger });
  });
}

function transport(
  ledger: RequestLedger,
  c: ReturnType<typeof clock>,
  fetchImpl: typeof fetch,
  extra: { saveResponse?: (r: SavedResponse) => Promise<void>; timeoutMs?: number } = {},
) {
  return new DataFluxorHttpTransport({
    apiKey: KEY,
    accounting: ledger,
    fetchImpl,
    now: c.now,
    sleep: c.sleep,
    ...extra,
  });
}

describe("documented endpoints only", () => {
  it("accepts the three documented endpoints with documented parameters", () => {
    expect(isDocumentedPath(PATH)).toBe(true);
    expect(isDocumentedPath("/api/v1/fut/cards/5000001")).toBe(true);
    expect(isDocumentedPath("/api/v1/fut/prices?ea_ids=1,2&platform=ps")).toBe(true);
  });

  it.each([
    ["undocumented endpoint", "/api/v1/fut/market"],
    ["undocumented parameter", "/api/v1/fut/cards?league_id=1&api_key=x"],
    ["duplicated parameter", "/api/v1/fut/cards?limit=1&limit=2"],
    ["query on the card endpoint", "/api/v1/fut/cards/1?details=1"],
    ["another origin", "https://example.org/api/v1/fut/cards"],
    ["protocol-relative", "//example.org/api/v1/fut/cards"],
    ["path traversal", "/api/v1/fut/cards/../../admin"],
    ["prices without parameters", "/api/v1/fut/prices"],
  ])("rejects %s", (_, path) => {
    expect(isDocumentedPath(path)).toBe(false);
  });

  it("refuses an undocumented path without counting or sending anything", async () => {
    await withLedger(async ({ ledger, c, path }) => {
      const { fetchImpl, calls } = mockFetch(() => json({}));
      await ledger.beginRun(5, "test");
      const t = transport(ledger, c, fetchImpl);
      await expect(t.get("/api/v1/fut/cards?api_key=" + KEY)).rejects.toThrow(TransportConfigError);
      await ledger.endRun();
      expect(calls).toHaveLength(0);
      expect(ledger.data.used).toBe(0);
      expect(await readFile(path, "utf8")).not.toContain(KEY);
    });
  });
});

describe("requests", () => {
  it("sends a GET to the fixed HTTPS origin, key in a header only, redirects refused, with a timeout", async () => {
    await withLedger(async ({ ledger, c }) => {
      const { fetchImpl, calls } = mockFetch(() => json({ success: true, data: { cards: [] } }));
      await ledger.beginRun(1, "test");
      const r = await transport(ledger, c, fetchImpl).get(PATH);
      await ledger.endRun();
      expect(r.status).toBe(200);
      expect(calls).toHaveLength(1);
      const [call] = calls;
      expect(call?.url).toBe(`${DATAFLUXOR_ORIGIN}${PATH}`);
      expect(call?.url.startsWith("https://")).toBe(true);
      expect(call?.url).not.toContain(KEY);
      expect(call?.init.method).toBe("GET");
      expect(call?.init.redirect).toBe("error");
      expect(call?.init.signal).toBeInstanceOf(AbortSignal);
      expect((call?.init.headers as Record<string, string>)["X-API-Key"]).toBe(KEY);
    });
  });

  it("spaces requests at least 3.5 s apart, also across runs", async () => {
    await withLedger(async ({ ledger, c, path }) => {
      const { fetchImpl } = mockFetch(() => json({ success: true, data: { cards: [] } }));
      await ledger.beginRun(3, "test");
      const t = transport(ledger, c, fetchImpl);
      await t.get(PATH);
      await t.get(PATH);
      c.advance(1000);
      await t.get(PATH);
      await ledger.endRun();
      expect(c.waits).toEqual([MIN_REQUEST_SPACING_MS, MIN_REQUEST_SPACING_MS - 1000]);

      // A new process (new ledger instance) still waits after the last request.
      c.advance(500);
      const reopened = await RequestLedger.open(path, c.date);
      await reopened.beginRun(1, "test");
      await transport(reopened, c, fetchImpl).get(PATH);
      await reopened.endRun();
      expect(c.waits.at(-1)).toBe(MIN_REQUEST_SPACING_MS - 500);
    });
  });

  it("is strictly sequential", async () => {
    await withLedger(async ({ ledger, c }) => {
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      const { fetchImpl } = mockFetch(async () => {
        await gate;
        return json({ success: true, data: { cards: [] } });
      });
      await ledger.beginRun(2, "test");
      const t = transport(ledger, c, fetchImpl);
      const first = t.get(PATH);
      await new Promise((r) => setImmediate(r));
      await expect(t.get(PATH)).rejects.toThrow(/sequential/);
      release();
      await first;
      await ledger.endRun();
    });
  });
});

describe("persistent request accounting", () => {
  it("counts every request before sending, persists it, and keeps counting across executions", async () => {
    await withLedger(async ({ ledger, c, path }) => {
      let seenOnDisk = -1;
      const { fetchImpl } = mockFetch(async () => {
        // The request is already on disk when it is sent.
        seenOnDisk = (JSON.parse(await readFile(path, "utf8")) as { used: number }).used;
        return json({ success: true, data: { cards: [] } }, 200, { "x-ratelimit-remaining": "29" });
      });
      await ledger.beginRun(2, "first run");
      await transport(ledger, c, fetchImpl).get(PATH);
      await ledger.endRun();
      expect(seenOnDisk).toBe(1);

      const reopened = await RequestLedger.open(path, c.date);
      expect(reopened.data.used).toBe(1);
      expect(reopened.remainingAllowance).toBe(989);
      await reopened.beginRun(1, "second run");
      await transport(reopened, c, fetchImpl).get(PATH);
      await reopened.endRun();
      const disk = JSON.parse(await readFile(path, "utf8")) as {
        used: number;
        runs: unknown[];
        entries: { n: number; outcome: string; status: number; creditCost: number; path: string }[];
      };
      expect(disk.used).toBe(2);
      expect(disk.runs).toHaveLength(2);
      expect(disk.entries.map((e) => [e.n, e.outcome, e.status, e.creditCost])).toEqual([
        [1, "ok", 200, 1],
        [2, "ok", 200, 1],
      ]);
      expect(disk.entries[0]?.path).toBe(PATH);
    });
  });

  it("counts failed requests against the cap", async () => {
    await withLedger(async ({ ledger, c }) => {
      const { fetchImpl, calls } = mockFetch(() => json({ error: "server" }, 500));
      await ledger.beginRun(3, "test");
      const t = transport(ledger, c, fetchImpl);
      const r = await t.get(PATH);
      expect(r.status).toBe(500);
      // Any failure halts the run: no retry, nothing more is sent.
      const again = await t.get(PATH);
      await ledger.endRun();
      expect(again.status).toBe(0);
      expect(calls).toHaveLength(1);
      expect(ledger.data.used).toBe(1);
      expect(ledger.data.entries[0]?.outcome).toBe("http-error");
    });
  });

  it("stops at the approved run budget", async () => {
    await withLedger(async ({ ledger, c }) => {
      const { fetchImpl, calls } = mockFetch(() => json({ success: true, data: { cards: [] } }));
      await ledger.beginRun(2, "test");
      const t = transport(ledger, c, fetchImpl);
      await t.get(PATH);
      await t.get(PATH);
      const third = await t.get(PATH);
      await ledger.endRun();
      expect(third.status).toBe(0);
      expect(third.error).toMatch(/approved budget of 2/);
      expect(calls).toHaveLength(2);
      expect(ledger.data.used).toBe(2);
    });
  });

  it("stops at the remaining account allowance", async () => {
    await withLedger(async ({ ledger }) => {
      await expect(ledger.beginRun(3, "test")).rejects.toThrow(RequestCapError);
      await ledger.beginRun(2, "test");
      await ledger.endRun();
    }, 2);
  });

  it("requires an explicit approval of at least one request", async () => {
    await withLedger(async ({ ledger, c }) => {
      await expect(ledger.beginRun(0, "test")).rejects.toThrow(RequestCapError);
      const { fetchImpl, calls } = mockFetch(() => json({}));
      const r = await transport(ledger, c, fetchImpl).get(PATH);
      expect(r.status).toBe(0);
      expect(calls).toHaveLength(0);
    });
  });

  it("never overwrites a ledger, refuses an invalid one, and locks against concurrent runs", async () => {
    await withLedger(async ({ ledger, path, c }) => {
      const allowance = { credits: 5, statedBy: "user", statedAt: "2026-12-15", basis: "test" };
      await expect(RequestLedger.create(path, allowance, c.date)).rejects.toThrow(LedgerError);
      await expect(RequestLedger.open(join(path, "..", "missing.json"))).rejects.toThrow(
        LedgerError,
      );
      await ledger.beginRun(1, "test");
      const second = await RequestLedger.open(path, c.date);
      await expect(second.beginRun(1, "test")).rejects.toThrow(/locked/);
      await ledger.endRun();
      await second.beginRun(1, "test");
      await second.endRun();
    });
  });
});

describe("unexpected billing", () => {
  it.each([
    ["header", { [CREDIT_COST_HEADER]: "3" }, {}],
    ["body", { [CREDIT_COST_HEADER]: "" }, { credit_cost: 2 }],
  ])("halts when the %s reports a cost above 1 credit", async (_, headers, extra) => {
    await withLedger(async ({ ledger, c }) => {
      const { fetchImpl, calls } = mockFetch(
        () =>
          new Response(JSON.stringify({ success: true, data: { cards: [] }, ...extra }), {
            status: 200,
            headers,
          }),
      );
      await ledger.beginRun(5, "test");
      const t = transport(ledger, c, fetchImpl);
      expect((await t.get(PATH)).status).toBe(200);
      expect(t.halted).toMatch(/credit cost of [23]/);
      expect((await t.get(PATH)).status).toBe(0);
      await ledger.endRun();
      expect(calls).toHaveLength(1);
    });
  });
});

describe("stops on authentication, credit and rate-limit errors", () => {
  it.each([401, 402, 403, 429])("HTTP %i halts the transport", async (status) => {
    await withLedger(async ({ ledger, c }) => {
      const { fetchImpl, calls } = mockFetch(() => json({ success: false }, status));
      await ledger.beginRun(5, "test");
      const t = transport(ledger, c, fetchImpl);
      expect((await t.get(PATH)).status).toBe(status);
      expect(t.halted).toMatch(new RegExp(`HTTP ${status}`));
      expect((await t.get(PATH)).status).toBe(0);
      await ledger.endRun();
      expect(calls).toHaveLength(1);
      expect(ledger.data.used).toBe(1);
    });
  });
});

describe("timeouts and redirects", () => {
  it("aborts a request that exceeds the timeout, counts it and halts", async () => {
    await withLedger(async ({ ledger, c }) => {
      const { fetchImpl } = mockFetch(
        ({ init }) =>
          new Promise<Response>((_, reject) => {
            init.signal?.addEventListener("abort", () => {
              reject(init.signal?.reason as Error);
            });
          }),
      );
      await ledger.beginRun(2, "test");
      const t = transport(ledger, c, fetchImpl, { timeoutMs: 20 });
      const r = await t.get(PATH);
      await ledger.endRun();
      expect(r.status).toBe(0);
      expect(r.error).toMatch(/timed out/);
      expect(ledger.data.entries[0]?.outcome).toBe("timeout");
      expect(ledger.data.used).toBe(1);
      expect(t.halted).not.toBeNull();
    });
  });

  it("treats a redirect error from fetch as refused", async () => {
    await withLedger(async ({ ledger, c }) => {
      const { fetchImpl } = mockFetch(() => {
        throw new TypeError("fetch failed", { cause: new Error("unexpected redirect") });
      });
      await ledger.beginRun(1, "test");
      const r = await transport(ledger, c, fetchImpl).get(PATH);
      await ledger.endRun();
      expect(r.status).toBe(0);
      expect(ledger.data.entries[0]?.outcome).toBe("redirect-refused");
    });
  });

  it("refuses a 3xx response that reaches it", async () => {
    await withLedger(async ({ ledger, c }) => {
      const { fetchImpl } = mockFetch(
        () => new Response(null, { status: 302, headers: { location: "https://example.org/" } }),
      );
      await ledger.beginRun(2, "test");
      const t = transport(ledger, c, fetchImpl);
      const r = await t.get(PATH);
      await ledger.endRun();
      expect(r.status).toBe(0);
      expect(ledger.data.entries[0]?.outcome).toBe("redirect-refused");
      expect(t.halted).not.toBeNull();
    });
  });
});

describe("secret protection", () => {
  it("scrubs the key from saved responses, ledger entries and errors", async () => {
    await withLedger(async ({ ledger, c, path }) => {
      const saved: SavedResponse[] = [];
      const { fetchImpl } = mockFetch((_, n) =>
        n === 1
          ? json({ success: true, echo: `key=${KEY}`, data: { cards: [] } }, 200, {
              "x-request-id": KEY,
              "set-cookie": "session=secret",
            })
          : Promise.reject(new Error(`connect failed for ${KEY}`)),
      );
      await ledger.beginRun(2, "test");
      const t = transport(ledger, c, fetchImpl, {
        saveResponse: (r) => {
          saved.push(r);
          return Promise.resolve();
        },
      });
      await t.get(PATH);
      const failed = await t.get(PATH);
      await ledger.endRun();
      const everything = JSON.stringify([saved, failed]) + (await readFile(path, "utf8"));
      expect(everything).not.toContain(KEY);
      expect(everything).toContain("[REDACTED]");
      expect(JSON.stringify(saved)).not.toMatch(/set-cookie|session=secret/);
      expect(saved[0]?.path).toBe(PATH);
    });
  });

  it("reads the key only from DATAFLUXOR_API_KEY and refuses malformed keys", () => {
    expect(apiKeyFromEnv({ DATAFLUXOR_API_KEY: KEY })).toBe(KEY);
    expect(apiKeyFromEnv({})).toBeNull();
    expect(apiKeyFromEnv({ DATAFLUXOR_API_KEY: "short" })).toBeNull();
    expect(apiKeyFromEnv({ DATAFLUXOR_API_KEY: "has spaces in it\n" })).toBeNull();
    expect(apiKeyFromEnv({ OTHER_KEY: KEY })).toBeNull();
    expect(
      () =>
        new DataFluxorHttpTransport({
          apiKey: "",
          accounting: {
            lastRequestEndedAt: null,
            reserve: () => Promise.resolve(1),
            complete: () => Promise.resolve(),
          },
        }),
    ).toThrow(TransportConfigError);
  });

  it("never puts the key in an error message when construction fails", () => {
    try {
      new DataFluxorHttpTransport({
        apiKey: "bad key with spaces",
        accounting: {
          lastRequestEndedAt: null,
          reserve: () => Promise.resolve(1),
          complete: () => Promise.resolve(),
        },
      });
    } catch (err) {
      expect(String(err)).not.toContain("bad key");
    }
  });
});
