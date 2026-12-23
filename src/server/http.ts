/**
 * Local HTTP server: JSON API under /api plus the built web app.
 *
 * Security model (a single-user local tool):
 *  - Binds to loopback only (see assertLoopback).
 *  - Host header must name a loopback host (blocks DNS rebinding).
 *  - Requests carrying an Origin must come from a trusted local origin.
 *  - State-changing requests additionally need `X-FC27-Client: web` and
 *    `Content-Type: application/json`. Browsers cannot send either cross-origin
 *    without a CORS preflight, which this server never approves.
 *  - Bodies are size-limited; static files are served only from the build
 *    directory, with traversal rejected.
 *  - Logs contain method, route pattern, status and duration only.
 */
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { extname, resolve, sep } from "node:path";
import { CLIENT_HEADER, CLIENT_HEADER_VALUE, type ApiError } from "./api.js";
import { HttpError, type App } from "./app.js";
import { IMPORT_MAX_BYTES } from "./validation.js";

export const DEFAULT_PORT = 4127;
export const DEFAULT_DEV_PORT = 5173;
const JSON_LIMIT = 256 * 1024;
const IMPORT_LIMIT = IMPORT_MAX_BYTES + 64 * 1024;

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["127.0.0.1", "::1", "localhost"]);

export function assertLoopback(host: string): void {
  if (!LOOPBACK_HOSTS.has(host))
    throw new Error(`Refusing to bind to ${host}: only loopback addresses are allowed.`);
}

export interface ServerOptions {
  readonly app: App;
  /** Built frontend directory; omit to serve the API only (development). */
  readonly staticDir?: string;
  /** Extra trusted origins, e.g. the Vite dev server. */
  readonly trustedOrigins?: readonly string[];
  readonly log?: (line: string) => void;
}

const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; " +
    "font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()",
};

const MIME: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
};

type Handler = (ctx: {
  req: IncomingMessage;
  params: readonly string[];
  query: URLSearchParams;
  body: () => Promise<unknown>;
}) => Promise<Reply>;

type Reply =
  | { kind: "json"; status?: number; value: unknown }
  | { kind: "text"; value: string; fileName: string }
  | { kind: "empty" };

interface Route {
  readonly method: "GET" | "POST" | "PUT" | "DELETE";
  readonly pattern: RegExp;
  readonly label: string;
  readonly handler: Handler;
  readonly bodyLimit?: number;
}

const json = (value: unknown, status?: number): Reply =>
  status === undefined ? { kind: "json", value } : { kind: "json", value, status };

function routes(app: App): Route[] {
  const r = (
    method: Route["method"],
    path: string,
    handler: Handler,
    bodyLimit?: number,
  ): Route => ({
    method,
    // ":param" segments match safe IDs only.
    pattern: new RegExp("^" + path.replace(/:[a-z]+/g, "([A-Za-z0-9-]{1,64})") + "$"),
    label: `${method} ${path}`,
    handler,
    ...(bodyLimit === undefined ? {} : { bodyLimit }),
  });
  const p = (params: readonly string[], i = 0): string => params[i] ?? "";
  return [
    r("GET", "/api/status", async () => json(await app.status())),
    r("GET", "/api/meta", () => Promise.resolve(json(app.meta()))),
    r("GET", "/api/snapshots", async () => json(await app.snapshots())),
    r("GET", "/api/club", async ({ query }) =>
      json(
        await app.club(
          query.get("snapshot"),
          query.get("profile") ?? "balanced",
          query.get("mode"),
        ),
      ),
    ),
    r(
      "POST",
      "/api/import",
      async ({ body }) => json(await app.importClub(await body()), 201),
      IMPORT_LIMIT,
    ),
    r("GET", "/api/preferences", async () => json(await app.preferences())),
    r("PUT", "/api/preferences", async ({ body }) => json(await app.savePreferences(await body()))),
    r("POST", "/api/optimize", async ({ body }) => json(await app.optimize(await body()), 202)),
    r("GET", "/api/jobs/:id", async ({ params }) => json(await app.job(p(params)))),
    r("POST", "/api/jobs/:id/cancel", async ({ params, body }) => {
      await body();
      return json(await app.cancel(p(params)));
    }),
    r("POST", "/api/lineup/evaluate", async ({ body }) => json(await app.evaluate(await body()))),
    r("POST", "/api/styles/recommend", async ({ body }) => json(await app.styles(await body()))),
    r("POST", "/api/lineup/inspect", async ({ body }) => json(await app.inspect(await body()))),
    r("GET", "/api/optimizations/recent", async () => json(await app.recent())),
    // "latest" is matched before ":id" (route order matters).
    r("GET", "/api/results/latest", async () => json(await app.latestResult())),
    r("GET", "/api/results", async () => json(await app.results())),
    r("GET", "/api/results/:id", async ({ params }) => json(await app.result(p(params)))),
    r("POST", "/api/results/:id/edit", async ({ params, body }) =>
      json(await app.editResult(p(params), await body())),
    ),
    r("POST", "/api/results/:id/undo", async ({ params, body }) =>
      json(await app.undoResult(p(params), await body())),
    ),
    r("POST", "/api/results/:id/restore", async ({ params, body }) =>
      json(await app.restoreResult(p(params), await body())),
    ),
    r("POST", "/api/results/:id/inspect", async ({ params, body }) =>
      json(await app.inspectResult(p(params), await body())),
    ),
    // Transfers (Phase 7A): offline, against the local market file only.
    r("GET", "/api/transfers/market", async ({ query }) => json(await app.marketSummary(query))),
    r("POST", "/api/transfers/demo-market", async ({ body }) =>
      json(await app.demoMarket(await body()), 201),
    ),
    r("POST", "/api/transfers", async ({ body }) => json(await app.transfers(await body()), 202)),
    r("GET", "/api/transfer-plans", async () => json(await app.transferPlans())),
    r("POST", "/api/transfer-plans", async ({ body }) =>
      json(await app.saveTransferPlan(await body()), 201),
    ),
    r("GET", "/api/transfer-plans/:id", async ({ params }) =>
      json(await app.transferPlan(p(params))),
    ),
    r("DELETE", "/api/transfer-plans/:id", async ({ params }) => {
      await app.deleteTransferPlan(p(params));
      return { kind: "empty" };
    }),
    r("GET", "/api/squads", async () => json(await app.squads())),
    r("POST", "/api/squads", async ({ body }) => json(await app.saveSquad(await body()), 201)),
    r("GET", "/api/squads/:id", async ({ params }) => json(await app.squad(p(params)))),
    r("DELETE", "/api/squads/:id", async ({ params }) => {
      await app.deleteSquad(p(params));
      return { kind: "empty" };
    }),
    r("GET", "/api/squads/:id/export", async ({ params }) => ({
      kind: "text",
      value: await app.exportSquad(p(params)),
      fileName: `squad-${p(params)}.txt`,
    })),
  ];
}

function hostOk(req: IncomingMessage): boolean {
  const host = req.headers.host;
  if (!host) return false;
  let hostname: string;
  try {
    hostname = new URL(`http://${host}`).hostname;
  } catch {
    return false;
  }
  return LOOPBACK_HOSTS.has(hostname.replace(/^\[|\]$/g, ""));
}

function send(
  res: ServerResponse,
  status: number,
  headers: Record<string, string>,
  body?: string,
): void {
  res.writeHead(status, { ...SECURITY_HEADERS, ...headers });
  res.end(body);
}

function sendJson(res: ServerResponse, status: number, value: unknown): void {
  send(
    res,
    status,
    { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
    JSON.stringify(value),
  );
}

function sendError(
  res: ServerResponse,
  status: number,
  error: string,
  details?: readonly string[],
): void {
  const body: ApiError = details && details.length > 0 ? { error, details } : { error };
  sendJson(res, status, body);
}

async function readBody(req: IncomingMessage, limit: number): Promise<unknown> {
  const declared = Number(req.headers["content-length"] ?? "0");
  if (declared > limit) throw new HttpError(413, "Request body too large.");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, "Request body too large.");
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  if (text.length === 0) return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new HttpError(400, "Request body is not valid JSON.");
  }
}

async function serveStatic(
  root: string,
  pathname: string,
  method: string,
  res: ServerResponse,
): Promise<number> {
  if (method !== "GET" && method !== "HEAD") {
    sendError(res, 405, "Method not allowed.");
    return 405;
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    sendError(res, 400, "Bad path.");
    return 400;
  }
  if (decoded.includes("\0") || decoded.split("/").includes("..") || decoded.includes("\\")) {
    sendError(res, 400, "Bad path.");
    return 400;
  }
  const rootAbs = resolve(root);
  const rel = decoded === "/" ? "index.html" : decoded.replace(/^\/+/, "");
  let file = resolve(rootAbs, rel);
  if (file !== rootAbs && !file.startsWith(rootAbs + sep)) {
    sendError(res, 400, "Bad path.");
    return 400;
  }
  let info = await stat(file).catch(() => null);
  if (!info?.isFile()) {
    // The app uses hash routing, so only asset paths exist; unknown paths 404.
    if (extname(rel) !== "") {
      sendError(res, 404, "Not found.");
      return 404;
    }
    file = resolve(rootAbs, "index.html");
    info = await stat(file).catch(() => null);
    if (!info?.isFile()) {
      sendError(res, 404, "The web app has not been built. Run `npm run build`.");
      return 404;
    }
  }
  const type = MIME[extname(file).toLowerCase()];
  if (!type) {
    sendError(res, 404, "Not found.");
    return 404;
  }
  const immutable = file.includes(`${sep}assets${sep}`);
  res.writeHead(200, {
    ...SECURITY_HEADERS,
    "Content-Type": type,
    "Content-Length": String(info.size),
    "Cache-Control": immutable ? "public, max-age=31536000, immutable" : "no-cache",
  });
  if (method === "HEAD") {
    res.end();
    return 200;
  }
  createReadStream(file).pipe(res);
  return 200;
}

export function createAppServer(options: ServerOptions): Server {
  const table = routes(options.app);
  const log = options.log ?? (() => undefined);
  const extraOrigins = new Set(options.trustedOrigins ?? []);

  const originOk = (req: IncomingMessage, origin: string): boolean => {
    if (extraOrigins.has(origin)) return true;
    // Same origin as the request's own (loopback-checked) Host.
    const host = req.headers.host;
    return host !== undefined && origin === `http://${host}`;
  };

  return createServer((req, res) => {
    const started = Date.now();
    const method = req.method ?? "GET";
    let label = `${method} static`;
    const finish = (status: number) => {
      log(`${label} ${String(status)} ${String(Date.now() - started)}ms`);
    };

    void (async () => {
      if (!hostOk(req)) {
        sendError(res, 421, "Unrecognised host.");
        return 421;
      }
      const origin = req.headers.origin;
      if (origin !== undefined && !originOk(req, origin)) {
        sendError(res, 403, "Untrusted origin.");
        return 403;
      }
      const fetchSite = req.headers["sec-fetch-site"];
      if (fetchSite === "cross-site") {
        sendError(res, 403, "Cross-site requests are not allowed.");
        return 403;
      }
      let url: URL;
      try {
        url = new URL(req.url ?? "/", "http://localhost");
      } catch {
        sendError(res, 400, "Bad request.");
        return 400;
      }
      if (!url.pathname.startsWith("/api/")) {
        if (!options.staticDir) {
          sendError(res, 404, "Not found.");
          return 404;
        }
        return serveStatic(options.staticDir, url.pathname, method, res);
      }
      if (method === "OPTIONS") {
        // No CORS: preflights are never approved.
        sendError(res, 405, "Method not allowed.");
        return 405;
      }
      const route = table.find((r) => r.pattern.test(url.pathname) && r.method === method);
      if (!route) {
        const exists = table.some((r) => r.pattern.test(url.pathname));
        label = `${method} ${url.pathname.split("/").slice(0, 3).join("/")}`;
        sendError(res, exists ? 405 : 404, exists ? "Method not allowed." : "Not found.");
        return exists ? 405 : 404;
      }
      label = route.label;
      const changing = method !== "GET";
      if (changing) {
        if (req.headers[CLIENT_HEADER] !== CLIENT_HEADER_VALUE) {
          sendError(res, 403, "Missing client header.");
          return 403;
        }
        const ct = req.headers["content-type"] ?? "";
        if (!/^application\/json(;|$)/i.test(ct)) {
          sendError(res, 415, "Content-Type must be application/json.");
          return 415;
        }
      }
      const params = (route.pattern.exec(url.pathname) ?? []).slice(1);
      const limit = route.bodyLimit ?? JSON_LIMIT;
      try {
        const reply = await route.handler({
          req,
          params,
          query: url.searchParams,
          body: () => readBody(req, limit),
        });
        switch (reply.kind) {
          case "json":
            sendJson(res, reply.status ?? 200, reply.value);
            return reply.status ?? 200;
          case "text":
            send(
              res,
              200,
              {
                "Content-Type": "text/plain; charset=utf-8",
                "Content-Disposition": `attachment; filename="${reply.fileName}"`,
                "Cache-Control": "no-store",
              },
              reply.value,
            );
            return 200;
          case "empty":
            send(res, 204, { "Cache-Control": "no-store" });
            return 204;
        }
      } catch (err) {
        if (err instanceof HttpError) {
          sendError(res, err.status, err.message, err.details);
          return err.status;
        }
        // Never echo internal error details (they could include data).
        log(`error in ${route.label}: ${err instanceof Error ? err.name : "unknown"}`);
        sendError(res, 500, "Internal error.");
        return 500;
      }
    })().then(finish, () => {
      if (!res.headersSent) sendError(res, 500, "Internal error.");
      finish(500);
    });
  });
}
