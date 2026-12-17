/**
 * The DataFluxor HTTP transport: the only module in the application allowed
 * to make an outbound request. Used solely by the CLI import process; the
 * local web server never imports it (enforced by test/privacy.test.ts).
 *
 * Safeguards:
 *  - one fixed HTTPS origin; only documented GET endpoints and parameters;
 *  - the API key is read from DATAFLUXOR_API_KEY and sent only in a header;
 *    it is never part of a URL, a log line, the ledger or a saved response;
 *  - redirects are refused; every request has a timeout;
 *  - at least 3.5 s between requests, including across runs (ledger);
 *  - strictly sequential; never retried;
 *  - every request is counted before it is sent (persistent ledger);
 *  - after 401/402/403/429 the transport halts and sends nothing more.
 */
import type { DataFluxorTransport } from "../metadata/datafluxor/importer.js";
import type { RequestAccounting } from "./requestLedger.js";
import { RequestCapError } from "./requestLedger.js";

export const DATAFLUXOR_ORIGIN = "https://datafluxor.com";
export const API_KEY_ENV = "DATAFLUXOR_API_KEY";
export const MIN_REQUEST_SPACING_MS = 3_500;
export const REQUEST_TIMEOUT_MS = 20_000;
export const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
/** Measured cost of every documented read (evaluation, 10/10 requests). */
export const EXPECTED_CREDIT_COST = 1;
/** Responses after which no further request is sent. */
export const HALT_STATUSES: ReadonlySet<number> = new Set([401, 402, 403, 429]);

/** Documented FUT Data API query parameters per endpoint (OpenAPI 1.4.0). */
const CARDS_PARAMS = new Set([
  "q",
  "group",
  "rarity_id",
  "pos",
  "alt",
  "league_id",
  "nation_id",
  "club_id",
  "player_id",
  "min_rating",
  "max_rating",
  "market",
  "min_price",
  "max_price",
  "priced",
  "holo",
  "include_replaced",
  "include_unavailable",
  "signature",
  "added_since",
  "sort",
  "offset",
  "limit",
  "details",
]);
const PRICES_PARAMS = new Set(["ea_ids", "platform"]);

export const CREDIT_COST_HEADER = "x-datafluxor-credit-cost";

/** Response headers worth keeping with a saved response. Everything else is dropped. */
const KEPT_HEADERS = [
  "content-type",
  CREDIT_COST_HEADER,
  "x-ratelimit-limit",
  "x-ratelimit-remaining",
  "x-ratelimit-reset",
  "x-request-id",
] as const;

export class TransportConfigError extends Error {
  override readonly name = "TransportConfigError";
}

/**
 * True for a documented endpoint with documented parameters only:
 * /api/v1/fut/cards?…, /api/v1/fut/cards/{card_id}, /api/v1/fut/prices?…
 */
export function isDocumentedPath(path: string): boolean {
  if (!path.startsWith("/") || path.startsWith("//") || /[#\s\\]/.test(path)) return false;
  let url: URL;
  try {
    url = new URL(path, DATAFLUXOR_ORIGIN);
  } catch {
    return false;
  }
  if (url.origin !== DATAFLUXOR_ORIGIN) return false;
  const keys = [...url.searchParams.keys()];
  if (new Set(keys).size !== keys.length) return false;
  if (url.pathname === "/api/v1/fut/cards") return keys.every((k) => CARDS_PARAMS.has(k));
  if (url.pathname === "/api/v1/fut/prices") {
    return keys.length > 0 && keys.every((k) => PRICES_PARAMS.has(k));
  }
  return /^\/api\/v1\/fut\/cards\/\d{1,12}$/.test(url.pathname) && keys.length === 0;
}

/** Reads the key from the environment. Never logged; null when unset or malformed. */
export function apiKeyFromEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string | null {
  const key = env[API_KEY_ENV];
  if (key === undefined) return null;
  // A key that could break the header or leak into a URL is refused.
  return /^[\x21-\x7e]{8,512}$/.test(key) ? key : null;
}

export interface SavedResponse {
  readonly n: number;
  readonly at: string;
  readonly path: string;
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;
}

export interface HttpTransportOptions {
  readonly apiKey: string;
  readonly accounting: RequestAccounting;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly timeoutMs?: number;
  /** Persists a scrubbed copy of each response (local caching is licensed). */
  readonly saveResponse?: (r: SavedResponse) => Promise<void>;
}

type Outcome =
  "ok" | "http-error" | "network-error" | "timeout" | "redirect-refused" | "invalid-response";

export class DataFluxorHttpTransport implements DataFluxorTransport {
  readonly kind = "network" as const;
  #busy = false;
  #halted: string | null = null;
  #lastEnd: number | null = null;
  readonly #key: string;
  readonly #fetch: typeof fetch;
  readonly #now: () => number;
  readonly #sleep: (ms: number) => Promise<void>;

  constructor(private readonly options: HttpTransportOptions) {
    if (!/^[\x21-\x7e]{8,512}$/.test(options.apiKey)) {
      throw new TransportConfigError(`${API_KEY_ENV} is missing or malformed.`);
    }
    this.#key = options.apiKey;
    this.#fetch = options.fetchImpl ?? globalThis.fetch;
    this.#now = options.now ?? Date.now;
    this.#sleep = options.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  /** Why the transport stopped sending, or null. */
  get halted(): string | null {
    return this.#halted;
  }

  async get(path: string): Promise<{ status: number; body: unknown; error?: string }> {
    if (this.#halted !== null) return { status: 0, body: null, error: this.#halted };
    if (this.#busy) throw new Error("DataFluxor requests are strictly sequential.");
    if (!isDocumentedPath(path)) {
      throw new TransportConfigError(
        `Refusing an undocumented DataFluxor path: ${this.#scrub(path)}`,
      );
    }
    const url = new URL(path, DATAFLUXOR_ORIGIN);
    if (
      url.protocol !== "https:" ||
      url.origin !== DATAFLUXOR_ORIGIN ||
      url.username ||
      url.password
    ) {
      throw new TransportConfigError("Refusing a request outside the approved HTTPS origin.");
    }
    if (url.href.includes(this.#key))
      throw new TransportConfigError("Refusing a URL that contains the API key.");

    this.#busy = true;
    try {
      const last = Math.max(
        this.#lastEnd ?? -Infinity,
        this.options.accounting.lastRequestEndedAt ?? -Infinity,
      );
      const wait = last + MIN_REQUEST_SPACING_MS - this.#now();
      if (Number.isFinite(wait) && wait > 0) await this.#sleep(wait);

      let n: number;
      try {
        n = await this.options.accounting.reserve(path);
      } catch (err) {
        if (err instanceof RequestCapError) {
          this.#halted = err.message;
          return { status: 0, body: null, error: err.message };
        }
        throw err;
      }

      const started = this.#now();
      const at = new Date(started).toISOString();
      let status = 0;
      let body: unknown = null;
      let outcome: Outcome = "ok";
      let error: string | null = null;
      const headers: Record<string, string> = {};
      try {
        const res = await this.#fetch(url, {
          method: "GET",
          headers: { "X-API-Key": this.#key, Accept: "application/json" },
          redirect: "error",
          signal: AbortSignal.timeout(this.options.timeoutMs ?? REQUEST_TIMEOUT_MS),
        });
        status = res.status;
        for (const h of KEPT_HEADERS) {
          const v = res.headers.get(h);
          if (v !== null) headers[h] = this.#scrub(v);
        }
        if (res.redirected || (status >= 300 && status < 400)) {
          outcome = "redirect-refused";
          error = `Redirect refused (HTTP ${status}).`;
        } else {
          const declared = Number(res.headers.get("content-length") ?? "0");
          const text = declared > MAX_RESPONSE_BYTES ? null : await res.text();
          if (text === null || text.length > MAX_RESPONSE_BYTES) {
            outcome = "invalid-response";
            error = "Response too large.";
          } else {
            try {
              body = JSON.parse(this.#scrub(text)) as unknown;
            } catch {
              outcome = "invalid-response";
              error = "Response is not JSON.";
            }
            if (outcome === "ok" && status !== 200) {
              outcome = "http-error";
              error = `HTTP ${status}.`;
            }
          }
        }
      } catch (err) {
        const name = err instanceof Error ? err.name : "";
        const message = err instanceof Error ? err.message : String(err);
        if (name === "TimeoutError" || name === "AbortError") {
          outcome = "timeout";
          error = "Request timed out.";
        } else if (
          /redirect/i.test(message) ||
          /redirect/i.test(String((err as { cause?: unknown }).cause))
        ) {
          outcome = "redirect-refused";
          error = "Redirect refused.";
        } else {
          outcome = "network-error";
          error = `Network error: ${this.#scrub(message)}`;
        }
      }
      const ended = this.#now();
      this.#lastEnd = ended;
      const bodyCost =
        typeof body === "object" && body !== null && "credit_cost" in body
          ? body.credit_cost
          : undefined;
      const creditCost =
        numberOrNull(headers[CREDIT_COST_HEADER]) ??
        (typeof bodyCost === "number" && Number.isFinite(bodyCost) ? bodyCost : null);
      await this.options.accounting.complete(n, {
        status: status === 0 ? null : status,
        outcome,
        ms: Math.max(0, ended - started),
        creditCost,
        rateLimitRemaining: numberOrNull(headers["x-ratelimit-remaining"]),
        error,
      });
      if (HALT_STATUSES.has(status)) {
        this.#halted = `Stopped after HTTP ${status} (${status === 429 ? "rate limited" : "authentication or credits"}); nothing more is sent.`;
      } else if (outcome !== "ok") {
        this.#halted = `Stopped after ${outcome}; nothing more is sent.`;
      } else if (creditCost !== null && creditCost > EXPECTED_CREDIT_COST) {
        // Budgets assume the measured 1 credit per request; anything else stops the run.
        this.#halted = `Stopped: request ${String(n)} reported a credit cost of ${String(creditCost)} (expected ${String(EXPECTED_CREDIT_COST)}); nothing more is sent.`;
      }
      if (status !== 0 && this.options.saveResponse) {
        await this.options.saveResponse({ n, at, path, status, headers, body });
      }
      return outcome === "ok"
        ? { status, body }
        : { status: outcome === "http-error" ? status : 0, body: null, error: error ?? outcome };
    } finally {
      this.#busy = false;
    }
  }

  #scrub(text: string): string {
    return text.split(this.#key).join("[REDACTED]");
  }
}

function numberOrNull(v: string | undefined): number | null {
  if (v === undefined || v.trim() === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
