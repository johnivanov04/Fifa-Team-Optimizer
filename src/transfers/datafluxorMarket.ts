/**
 * DataFluxor market adapter (Phase 7B-A): real transfer candidates and
 * quoted prices, normalized into the Phase 7A market candidate model.
 *
 * Pure: it plans documented queries and turns saved responses into a market
 * dataset plus a validation report. It makes no request (the CLI import does,
 * through the one HTTP transport) and keeps no credentials.
 *
 * Rules (see docs/transfer-optimization.md, "Real market data"):
 *  - identity is the exact EA item id (card version) and the base player id;
 *    a record without either, a replaced club-move copy or a card the
 *    provider marks as not in game is rejected;
 *  - list records carry only the main position. A card returned by a
 *    single-position query with alternative positions included (pos=X&alt=1)
 *    is eligible at X by the documented filter; nothing else is assumed;
 *  - detailed attributes are kept only when they reproduce the card's own
 *    face attributes (the same consistency check as owned cards);
 *  - PlayStyles are kept as the provider's names (never mapped to EA codes
 *    here); the provider's card group is recorded as a provider claim and
 *    never activates a chemistry classification;
 *  - a price is a quote on one platform at one observed time. The dedicated
 *    price endpoint is preferred; list quotes are the fallback. A missing,
 *    zero ("nothing listed"), pending or no-market price is unknown, never 0;
 *  - each platform is a separate candidate (console and PC never mix).
 */
import { z } from "zod";
import { isKnownPosition } from "../domain/player.js";
import { normalizeDataFluxorCard } from "../metadata/datafluxor/normalize.js";
import { DfCardPageEnvelopeSchema } from "../metadata/datafluxor/responses.js";
import type { DetailedAttributes } from "../metadata/model.js";
import { faceConsistency } from "../scoring/faceModel.js";
import {
  candidateProblems,
  MARKET_SCHEMA_VERSION,
  type MarketCandidate,
  type MarketPlatform,
  type QuoteProblem,
  quoteSupport,
} from "./market.js";

export const DATAFLUXOR_MARKET_SOURCE = "DataFluxor FUT Data API (real market quotes)";
/** Documented maximum of EA ids per price request. */
export const PRICE_BATCH_SIZE = 500;
/** Documented page-size clamp for catalogue pages. */
export const CARD_PAGE_SIZE = 100;

// --- documented price fields (OpenAPI 1.4.0) ------------------------------------------

const int = z.number().int();
const isoTime = z.string().refine((v) => Number.isFinite(Date.parse(v)), "invalid time");

/** `price` / `price_pc` on list records: the best known summary price. */
const BestPriceSchema = z.object({
  lowest: int,
  at: isoTime,
  /** True: the per-card read; false: the players-list price. */
  exact: z.boolean().optional(),
  stale: z.boolean().optional(),
});
/** `quotes.*` on list records. */
const MarketQuoteSchema = z.object({
  market: z.string(),
  price: int,
  observed_at: isoTime,
  age_seconds: int.optional(),
  stale: z.boolean().optional(),
  no_market: z.boolean().optional(),
  unconfirmed: z.boolean().optional(),
  exact: z.boolean().optional(),
});
/**
 * `prices.*` on list records: the provider's latest per-card read for that
 * market (ResultV1FutPrice). Its listings and price range belong to that read;
 * `lowest` 0 means the read found nothing listed.
 */
const PerCardPriceSchema = z.object({
  lowest: int,
  listings: z.array(int).nullable().optional(),
  range_min: int.optional(),
  range_max: int.optional(),
  observed_at: isoTime.optional(),
  at_range_max: z.boolean().optional(),
  sentinel_withheld: z.boolean().optional(),
});
/** Each field is read on its own: one malformed field never borrows or blocks another. */
const ListPriceFieldsSchema = z.object({
  prices: z.record(z.string(), z.unknown()).nullable().optional().catch(null),
  price: BestPriceSchema.nullable().optional().catch(null),
  price_pc: BestPriceSchema.nullable().optional().catch(null),
  price_unconfirmed: z.boolean().optional().catch(undefined),
  price_pc_no_market: z.boolean().optional().catch(undefined),
  quotes: z.record(z.string(), z.unknown()).nullable().optional().catch(null),
});

/** One item of GET /api/v1/fut/prices. */
const PriceItemSchema = z.object({
  ea_id: int,
  card_id: int,
  market: z.enum(["console", "pc"]),
  price: int,
  observed_at: isoTime.optional(),
  age_seconds: int.optional(),
  stale: z.boolean().optional(),
  pending: z.boolean().optional(),
  no_market: z.boolean().optional(),
  unconfirmed: z.boolean().optional(),
  /** True: the per-card read ("card"); false: the players-list price ("list"). */
  exact: z.boolean().optional(),
  /** Belong to the per-card read (documented: present with price_source "card"). */
  listings: z.array(int).nullable().optional(),
  price_range_min: int.optional(),
  price_range_max: int.optional(),
});
const PricesEnvelopeSchema = z.object({
  data: z.object({
    items: z.array(z.unknown()),
    unresolved: z
      .array(z.object({ ea_id: int, status: z.string(), reason: z.string().optional() }))
      .optional(),
  }),
});

// --- query plan ---------------------------------------------------------------------------

export interface MarketQuery {
  readonly id: string;
  readonly purpose: string;
  /** Path and query only (relative to the provider origin). */
  readonly path: string;
  /** Position every returned card is eligible at (single-position alt filter), or null. */
  readonly confirmsPosition: string | null;
}

export interface MarketPilotOptions {
  /** Highest console price to retrieve (coins). */
  readonly maxPrice: number;
  /** Positions to query one by one, alternative positions included. */
  readonly positions: readonly string[];
  readonly minRatingByPosition: number;
  /** League ids to query for chemistry links. */
  readonly leagues: readonly number[];
  readonly minRatingByLeague: number;
  /** A cheapest-first page at this rating floor (spread of prices), or null. */
  readonly valueMinRating: number | null;
}

export const PILOT_DEFAULTS: Omit<MarketPilotOptions, "leagues"> = {
  maxPrice: 250_000,
  positions: ["GK", "CB", "LB", "RB", "CM", "LW", "RW", "ST"],
  minRatingByPosition: 86,
  minRatingByLeague: 85,
  valueMinRating: 87,
};

function cardsPath(params: Readonly<Record<string, string | number>>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) q.set(k, String(v));
  return `/api/v1/fut/cards?${q.toString()}`;
}

/**
 * The pilot's catalogue pages: one page each (100 cards, details included,
 * console-priced only, at most `maxPrice`). Documented parameters only.
 */
export function planMarketQueries(o: MarketPilotOptions): MarketQuery[] {
  const common = {
    priced: "1",
    market: "console",
    max_price: o.maxPrice,
    details: "1",
    limit: CARD_PAGE_SIZE,
  };
  const out: MarketQuery[] = [];
  for (const pos of o.positions) {
    out.push({
      id: `pos-${pos}`,
      purpose: `best-rated ${pos} (alternative positions included) up to ${String(o.maxPrice)} coins`,
      path: cardsPath({
        pos,
        alt: "1",
        min_rating: o.minRatingByPosition,
        sort: "rating_desc",
        ...common,
      }),
      confirmsPosition: pos,
    });
  }
  for (const league of o.leagues) {
    out.push({
      id: `league-${String(league)}`,
      purpose: `league ${String(league)} (chemistry links) up to ${String(o.maxPrice)} coins`,
      path: cardsPath({
        league_id: league,
        min_rating: o.minRatingByLeague,
        sort: "rating_desc",
        ...common,
      }),
      confirmsPosition: null,
    });
  }
  if (o.valueMinRating !== null) {
    out.push({
      id: "value",
      purpose: `cheapest cards rated ${String(o.valueMinRating)}+ (spread of prices)`,
      path: cardsPath({ min_rating: o.valueMinRating, sort: "price_asc", ...common }),
      confirmsPosition: null,
    });
  }
  return out;
}

/** GET /api/v1/fut/prices paths for the ids, at most 500 per request. */
export function pricePaths(eaIds: readonly number[], platform: MarketPlatform): string[] {
  const ids = [...new Set(eaIds)].filter((id) => Number.isInteger(id) && id > 0);
  const out: string[] = [];
  for (let i = 0; i < ids.length; i += PRICE_BATCH_SIZE) {
    const q = new URLSearchParams({
      ea_ids: ids.slice(i, i + PRICE_BATCH_SIZE).join(","),
      platform: platform === "console" ? "ps" : "pc",
    });
    // Commas are documented as separators; keep them literal.
    out.push(`/api/v1/fut/prices?${q.toString().replace(/%2C/g, ",")}`);
  }
  return out;
}

// --- building the dataset ---------------------------------------------------------------

export interface PageObservation {
  readonly queryId: string;
  readonly confirmsPosition: string | null;
  readonly retrievedAt: string;
  readonly body: unknown;
}

export interface PriceObservation {
  readonly platform: MarketPlatform;
  readonly retrievedAt: string;
  readonly requestedIds: readonly number[];
  readonly body: unknown;
}

export interface BuildRealMarketInput {
  readonly pages: readonly PageObservation[];
  readonly prices: readonly PriceObservation[];
  readonly importId: string;
  readonly importedAt: string;
  readonly requestsMade: number;
  /** Platforms to build candidates for. */
  readonly platforms: readonly MarketPlatform[];
}

export type PriceSource = "prices-endpoint" | "list-quote" | "list-summary";

export interface RealMarketReport {
  readonly importId: string;
  readonly importedAt: string;
  readonly requestsMade: number;
  readonly queries: readonly {
    readonly queryId: string;
    readonly returned: number;
    readonly matchedTotal: number | null;
    readonly problem: string | null;
  }[];
  readonly records: number;
  readonly uniqueCards: number;
  readonly acceptedCards: number;
  readonly candidates: Readonly<Record<MarketPlatform, number>>;
  readonly identity: {
    readonly withEaId: number;
    readonly withPlayerId: number;
    readonly conflicts: number;
    readonly priceIdsRequested: number;
    readonly priceIdsResolved: number;
    readonly priceIdsUnresolved: number;
    readonly priceCardIdMismatches: number;
  };
  readonly positions: {
    readonly byPreferred: Readonly<Record<string, number>>;
    readonly primaryOnly: number;
    readonly withFilterEvidence: number;
  };
  readonly detailed: {
    readonly consistent: number;
    readonly inconsistentDropped: number;
    readonly none: number;
  };
  readonly playStyles: { readonly named: number; readonly withPlus: number; readonly none: number };
  readonly groups: Readonly<Record<string, number>>;
  readonly prices: Readonly<
    Record<
      MarketPlatform,
      {
        readonly bySource: Readonly<Record<PriceSource, number>>;
        readonly unknown: number;
        readonly unconfirmed: number;
        /** Accepted quotes that are players-list prices (not per-card reads). */
        readonly inexact: number;
        /** Quotes the provider's own per-card evidence does not support (see `quoteSupport`). */
        readonly unsupported: Record<QuoteProblem, number>;
        /** Age at import time, from the observation time. */
        readonly ageBuckets: Readonly<Record<string, number>>;
      }
    >
  >;
  /** Dedicated price endpoint vs list summary price, same card and platform. */
  readonly comparison: Readonly<
    Record<
      MarketPlatform,
      {
        readonly pairs: number;
        readonly identical: number;
        readonly medianAbsPctDiff: number | null;
        readonly maxAbsPctDiff: number | null;
        readonly endpointNewer: number;
      }
    >
  >;
  readonly rejected: readonly { readonly ref: string; readonly reasons: readonly string[] }[];
  readonly warnings: readonly string[];
}

interface Quote {
  readonly coins: number;
  readonly observedAt: string;
  readonly source: PriceSource;
  readonly ageSeconds: number | null;
  readonly unconfirmed: boolean;
  /** Provider's exactness flag (per-card read vs players-list price); null when absent. */
  readonly exact: boolean | null;
  /** The per-card read behind (or beside) this quote, when the response carries one. */
  readonly perCardRead: PerCardRead | null;
}

/** The provider's latest per-card read for one market, as recorded with a quote. */
export interface PerCardRead {
  readonly observedAt: string | null;
  /** Lowest listing that read found; 0 = nothing listed. */
  readonly lowest: number;
  readonly listings: number;
  /** EA price range of the card at that read (0 when absent). */
  readonly rangeMin: number;
  readonly rangeMax: number;
  /** The lowest listing sat at the range maximum (ambiguous). */
  readonly atRangeMax: boolean;
  readonly withheld: boolean;
}

function nestedPerCardRead(
  fields: z.infer<typeof ListPriceFieldsSchema>,
  platform: MarketPlatform,
): PerCardRead | null {
  const r = PerCardPriceSchema.safeParse(fields.prices?.[platform]);
  if (!r.success) return null;
  const p = r.data;
  const rangeMax = p.range_max ?? 0;
  return {
    observedAt: p.observed_at ?? null,
    lowest: p.lowest,
    listings: p.listings?.length ?? 0,
    rangeMin: p.range_min ?? 0,
    rangeMax,
    atRangeMax: p.at_range_max === true || (rangeMax > 0 && p.lowest >= rangeMax),
    withheld: p.sentinel_withheld === true,
  };
}

const AGE_BUCKETS: readonly [string, number][] = [
  ["< 15 min", 15 * 60],
  ["15-60 min", 3600],
  ["1-6 h", 6 * 3600],
  ["6-24 h", 24 * 3600],
  ["> 24 h", Infinity],
];

function ageBucket(seconds: number): string {
  for (const [name, max] of AGE_BUCKETS) if (seconds < max) return name;
  return "> 24 h";
}

const OUTFIELD_NAMES = ["pace", "shooting", "passing", "dribbling", "defending", "physical"];
const GK_NAMES = ["diving", "handling", "kicking", "reflexes", "speed", "positioning"];

function faceFrom(
  tuple: readonly number[],
  kind: "outfield" | "goalkeeper",
): MarketCandidate["face"] {
  const names = kind === "goalkeeper" ? GK_NAMES : OUTFIELD_NAMES;
  const out: Record<string, unknown> = { kind };
  names.forEach((n, i) => (out[n] = tuple[i]));
  return out as unknown as MarketCandidate["face"];
}

/** The list record's quote for a platform: the per-market quote, else the summary price. */
function listQuote(
  fields: z.infer<typeof ListPriceFieldsSchema>,
  platform: MarketPlatform,
): Quote | null {
  for (const raw of Object.values(fields.quotes ?? {})) {
    const q = MarketQuoteSchema.safeParse(raw);
    if (!q.success || q.data.market !== platform) continue;
    if (q.data.no_market === true || q.data.price <= 0) continue;
    return {
      coins: q.data.price,
      observedAt: q.data.observed_at,
      source: "list-quote",
      ageSeconds: q.data.age_seconds ?? null,
      unconfirmed: q.data.unconfirmed === true,
      exact: q.data.exact ?? null,
      perCardRead: null,
    };
  }
  const best = platform === "console" ? fields.price : fields.price_pc;
  if (platform === "pc" && fields.price_pc_no_market === true) return null;
  if (!best || best.lowest <= 0) return null;
  return {
    coins: best.lowest,
    observedAt: best.at,
    source: "list-summary",
    ageSeconds: null,
    unconfirmed: platform === "console" && fields.price_unconfirmed === true,
    exact: best.exact ?? null,
    perCardRead: null,
  };
}

/** The summary price only (for the list vs endpoint comparison). */
function summaryPrice(
  fields: z.infer<typeof ListPriceFieldsSchema>,
  platform: MarketPlatform,
): { coins: number; at: string } | null {
  const best = platform === "console" ? fields.price : fields.price_pc;
  return best && best.lowest > 0 ? { coins: best.lowest, at: best.at } : null;
}

const median = (xs: number[]): number | null => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? (s[m] ?? null) : ((s[m - 1] ?? 0) + (s[m] ?? 0)) / 2;
};

interface CardEntry {
  readonly raw: unknown;
  readonly cardId: number;
  readonly eaId: number;
  readonly playerId: number;
  readonly rating: number;
  readonly positions: Set<string>;
  readonly retrievedAt: string;
  conflict: string | null;
}

/**
 * Builds a real market dataset (schema version 1, `synthetic: false`) and its
 * validation report from saved responses. Nothing is repaired or guessed.
 */
export function buildRealMarket(input: BuildRealMarketInput): {
  readonly dataset: {
    readonly schemaVersion: typeof MARKET_SCHEMA_VERSION;
    readonly synthetic: false;
    readonly source: string;
    readonly generatedAt: string;
    readonly import: {
      readonly provider: string;
      readonly importId: string;
      readonly importedAt: string;
      readonly requestsMade: number;
      readonly platforms: MarketPlatform[];
      readonly note: string;
    };
    readonly candidates: MarketCandidate[];
  };
  readonly report: RealMarketReport;
} {
  const nowMs = Date.parse(input.importedAt);
  const warnings: string[] = [];
  const rejected: { ref: string; reasons: string[] }[] = [];
  const queries: {
    queryId: string;
    returned: number;
    matchedTotal: number | null;
    problem: string | null;
  }[] = [];
  const cards = new Map<number, CardEntry>();
  let records = 0;
  let withEaId = 0;
  let withPlayerId = 0;

  for (const page of input.pages) {
    const env = DfCardPageEnvelopeSchema.safeParse(page.body);
    if (!env.success) {
      queries.push({
        queryId: page.queryId,
        returned: 0,
        matchedTotal: null,
        problem: "response does not match the documented page schema",
      });
      continue;
    }
    queries.push({
      queryId: page.queryId,
      returned: env.data.data.cards.length,
      matchedTotal: env.data.data.total,
      problem: null,
    });
    for (const raw of env.data.data.cards) {
      records++;
      const ids = z
        .object({ card_id: int, ea_id: int, player_id: int, rating: int, position: z.string() })
        .safeParse(raw);
      if (!ids.success) {
        rejected.push({
          ref: `${page.queryId}#${String(records)}`,
          reasons: ["unreadable record"],
        });
        continue;
      }
      if (ids.data.ea_id > 0) withEaId++;
      if (ids.data.player_id > 0) withPlayerId++;
      const existing = cards.get(ids.data.ea_id);
      if (existing) {
        if (
          existing.cardId !== ids.data.card_id ||
          existing.playerId !== ids.data.player_id ||
          existing.rating !== ids.data.rating
        )
          existing.conflict =
            "the same EA item id came back with a different provider card, player or rating";
        if (page.confirmsPosition) existing.positions.add(page.confirmsPosition);
        continue;
      }
      cards.set(ids.data.ea_id, {
        raw,
        cardId: ids.data.card_id,
        eaId: ids.data.ea_id,
        playerId: ids.data.player_id,
        rating: ids.data.rating,
        positions: new Set(page.confirmsPosition ? [page.confirmsPosition] : []),
        retrievedAt: page.retrievedAt,
        conflict: null,
      });
    }
  }

  // Dedicated price reads, per platform and EA id.
  const endpoint = new Map<string, Quote>();
  let priceIdsRequested = 0;
  let priceIdsResolved = 0;
  let priceIdsUnresolved = 0;
  let priceCardIdMismatches = 0;
  for (const obs of input.prices) {
    priceIdsRequested += obs.requestedIds.length;
    const env = PricesEnvelopeSchema.safeParse(obs.body);
    if (!env.success) {
      warnings.push(
        `A ${obs.platform} price response does not match the documented schema; its prices are not used.`,
      );
      continue;
    }
    priceIdsUnresolved += env.data.data.unresolved?.length ?? 0;
    const requested = new Set(obs.requestedIds);
    for (const rawItem of env.data.data.items) {
      const item = PriceItemSchema.safeParse(rawItem);
      if (!item.success) continue;
      const it = item.data;
      if (!requested.has(it.ea_id)) continue;
      priceIdsResolved++;
      const card = cards.get(it.ea_id);
      if (card && card.cardId !== it.card_id) {
        priceCardIdMismatches++;
        continue;
      }
      if (it.market !== obs.platform) continue;
      if (it.pending === true || it.no_market === true || it.price <= 0) continue;
      if (it.observed_at === undefined) continue;
      endpoint.set(`${obs.platform}:${String(it.ea_id)}`, {
        coins: it.price,
        observedAt: it.observed_at,
        source: "prices-endpoint",
        ageSeconds: it.age_seconds ?? null,
        unconfirmed: it.unconfirmed === true,
        exact: it.exact ?? null,
        // A per-card read carries its own listings and range; a players-list
        // price takes the card's nested per-card read below.
        perCardRead:
          it.exact === true
            ? {
                observedAt: it.observed_at,
                lowest: it.price,
                listings: it.listings?.length ?? 0,
                rangeMin: it.price_range_min ?? 0,
                rangeMax: it.price_range_max ?? 0,
                atRangeMax: (it.price_range_max ?? 0) > 0 && it.price >= (it.price_range_max ?? 0),
                withheld: false,
              }
            : null,
      });
    }
  }

  const emptyUnsupported = (): Record<QuoteProblem, number> => ({
    "list-without-listing": 0,
    "list-outside-range": 0,
    "at-ea-maximum": 0,
  });
  const emptySources = (): Record<PriceSource, number> => ({
    "prices-endpoint": 0,
    "list-quote": 0,
    "list-summary": 0,
  });
  const emptyBuckets = (): Record<string, number> =>
    Object.fromEntries(AGE_BUCKETS.map(([n]) => [n, 0]));
  const priceStats = {
    console: {
      bySource: emptySources(),
      unknown: 0,
      unconfirmed: 0,
      inexact: 0,
      unsupported: emptyUnsupported(),
      ageBuckets: emptyBuckets(),
    },
    pc: {
      bySource: emptySources(),
      unknown: 0,
      unconfirmed: 0,
      inexact: 0,
      unsupported: emptyUnsupported(),
      ageBuckets: emptyBuckets(),
    },
  };
  const diffs: Record<MarketPlatform, { pct: number[]; identical: number; newer: number }> = {
    console: { pct: [], identical: 0, newer: 0 },
    pc: { pct: [], identical: 0, newer: 0 },
  };
  const byPreferred: Record<string, number> = {};
  const groups: Record<string, number> = {};
  let primaryOnly = 0;
  let withFilterEvidence = 0;
  let consistent = 0;
  let inconsistentDropped = 0;
  let noDetail = 0;
  let named = 0;
  let withPlus = 0;
  let noPlayStyles = 0;
  let acceptedCards = 0;
  let conflicts = 0;
  const candidates: MarketCandidate[] = [];

  for (const entry of cards.values()) {
    const ref = `card ${String(entry.cardId)} (EA ${String(entry.eaId)})`;
    if (entry.conflict) {
      conflicts++;
      rejected.push({ ref, reasons: [entry.conflict] });
      continue;
    }
    const n = normalizeDataFluxorCard(entry.raw, { roleIds: "omit" });
    if (!n.ok) {
      rejected.push({ ref, reasons: n.issues.map((i) => i.message) });
      continue;
    }
    const { card, player, provider } = n.value;
    const reasons: string[] = [];
    if (provider.replaced) reasons.push("a replaced club-move copy");
    if (provider.inGame === false) reasons.push("the provider marks the card as not in game");
    const preferred = (entry.raw as { position?: string }).position?.trim().toUpperCase() ?? "";
    if (!isKnownPosition(preferred)) reasons.push(`unknown position "${preferred}"`);
    if (!card.versionName) reasons.push("no card version name");
    if (card.rating === undefined) reasons.push("no rating");
    if (!card.faceAttributes) reasons.push("no usable face attributes");
    if (!player) reasons.push("no player name");
    if (reasons.length > 0 || !card.faceAttributes || !player || card.rating === undefined) {
      rejected.push({ ref, reasons });
      continue;
    }
    const kind = provider.kind;
    const face = faceFrom(card.faceAttributes, kind);
    let detailed: DetailedAttributes | null = card.detailedAttributes ?? null;
    if (detailed === null) noDetail++;
    else if (faceConsistency(face, detailed).consistent) consistent++;
    else {
      inconsistentDropped++;
      detailed = null;
      warnings.push(
        `${ref}: detailed attributes do not reproduce the face attributes; left out (scored like a card without detail).`,
      );
    }
    const confirmed = [...entry.positions].filter((p) => p !== preferred && isKnownPosition(p));
    // A goalkeeper is only ever a goalkeeper; an outfield card never at GK.
    const eligible = [preferred, ...confirmed.filter((p) => (preferred === "GK") === (p === "GK"))];
    if (eligible.length > 1) withFilterEvidence++;
    else primaryOnly++;
    byPreferred[preferred] = (byPreferred[preferred] ?? 0) + 1;
    const group = provider.cardType.group ?? "unknown";
    groups[group] = (groups[group] ?? 0) + 1;
    const names = card.playStyleNames;
    if (names) {
      named++;
      if (names.plus.length > 0) withPlus++;
    } else noPlayStyles++;

    const fields = ListPriceFieldsSchema.safeParse(entry.raw);
    let any = false;
    for (const platform of input.platforms) {
      const stats = priceStats[platform];
      const listFields = fields.success ? fields.data : null;
      const ep = endpoint.get(`${platform}:${String(entry.eaId)}`);
      const raw = ep ?? (listFields ? listQuote(listFields, platform) : null);
      const nested = listFields ? nestedPerCardRead(listFields, platform) : null;
      const q = raw?.perCardRead === null ? { ...raw, perCardRead: nested } : raw;
      const summary = listFields ? summaryPrice(listFields, platform) : null;
      if (ep && summary) {
        const d = diffs[platform];
        if (ep.coins === summary.coins) d.identical++;
        d.pct.push((Math.abs(ep.coins - summary.coins) / summary.coins) * 100);
        if (Date.parse(ep.observedAt) > Date.parse(summary.at)) d.newer++;
      }
      if (!q) {
        stats.unknown++;
        continue;
      }
      const ageSec = Math.max(0, (nowMs - Date.parse(q.observedAt)) / 1000);
      stats.bySource[q.source]++;
      if (q.unconfirmed) stats.unconfirmed++;
      if (q.exact === false) stats.inexact++;
      const verdict = quoteSupport({ coins: q.coins, exact: q.exact, perCardRead: q.perCardRead });
      if (verdict !== null) stats.unsupported[verdict]++;
      const bucket = ageBucket(ageSec);
      stats.ageBuckets[bucket] = (stats.ageBuckets[bucket] ?? 0) + 1;
      const candidate: MarketCandidate = {
        candidateId: `df-${String(entry.eaId)}-${platform}`,
        resourceId: entry.eaId,
        assetId: entry.playerId,
        name: player.name.display,
        shortName: player.name.common ?? null,
        versionName: card.versionName ?? "",
        rating: card.rating,
        positions: { preferred, eligible },
        positionsEvidence: eligible.length > 1 ? "primary-and-filter" : "primary-only",
        affiliation: {
          clubId: card.affiliation?.clubId ?? null,
          leagueId: card.affiliation?.leagueId ?? null,
          nationId: card.affiliation?.nationId ?? null,
        },
        genderCode: null,
        classification: { value: card.classification ?? "unknown", basis: "provider" },
        face,
        detailed,
        playStyles: {
          base: [],
          plus: [],
          ...(names ? { names: { base: [...names.base], plus: [...names.plus] } } : {}),
        },
        chemistryStyleId: null,
        price: {
          coins: q.coins,
          platform,
          observedAt: new Date(Date.parse(q.observedAt)).toISOString(),
          kind: "quoted",
          source: q.source,
          ...(q.ageSeconds !== null && q.ageSeconds >= 0
            ? { ageSecondsAtRetrieval: q.ageSeconds }
            : {}),
          ...(q.unconfirmed ? { unconfirmed: true } : {}),
          ...(q.exact !== null ? { exact: q.exact } : {}),
          ...(q.perCardRead
            ? {
                perCardRead: {
                  ...(q.perCardRead.observedAt
                    ? { observedAt: new Date(Date.parse(q.perCardRead.observedAt)).toISOString() }
                    : {}),
                  lowest: q.perCardRead.lowest,
                  listings: q.perCardRead.listings,
                  rangeMin: q.perCardRead.rangeMin,
                  rangeMax: q.perCardRead.rangeMax,
                  atRangeMax: q.perCardRead.atRangeMax,
                  withheld: q.perCardRead.withheld,
                },
              }
            : {}),
        },
        provenance: {
          source: "datafluxor",
          note: `Provider card group "${group}" (a provider claim). Retrieved ${entry.retrievedAt}.`,
          providerCardId: entry.cardId,
        },
      };
      const problems = candidateProblems(candidate, nowMs);
      if (problems.length > 0) {
        rejected.push({ ref: `${ref} ${platform}`, reasons: problems });
        continue;
      }
      candidates.push(candidate);
      any = true;
    }
    if (any) acceptedCards++;
  }

  const count = (p: MarketPlatform) => candidates.filter((c) => c.price.platform === p).length;
  const comparison = (p: MarketPlatform) => {
    const d = diffs[p];
    return {
      pairs: d.pct.length,
      identical: d.identical,
      medianAbsPctDiff: median(d.pct),
      maxAbsPctDiff: d.pct.length > 0 ? Math.max(...d.pct) : null,
      endpointNewer: d.newer,
    };
  };
  return {
    dataset: {
      schemaVersion: MARKET_SCHEMA_VERSION,
      synthetic: false,
      source: DATAFLUXOR_MARKET_SOURCE,
      generatedAt: input.importedAt,
      import: {
        provider: "datafluxor",
        importId: input.importId,
        importedAt: input.importedAt,
        requestsMade: input.requestsMade,
        platforms: [...input.platforms],
        note: "A bounded pilot sample of real candidates, not the whole market. Prices are quoted observations, not guaranteed listings.",
      },
      candidates,
    },
    report: {
      importId: input.importId,
      importedAt: input.importedAt,
      requestsMade: input.requestsMade,
      queries,
      records,
      uniqueCards: cards.size,
      acceptedCards,
      candidates: { console: count("console"), pc: count("pc") },
      identity: {
        withEaId,
        withPlayerId,
        conflicts,
        priceIdsRequested,
        priceIdsResolved,
        priceIdsUnresolved,
        priceCardIdMismatches,
      },
      positions: { byPreferred, primaryOnly, withFilterEvidence },
      detailed: { consistent, inconsistentDropped, none: noDetail },
      playStyles: { named, withPlus, none: noPlayStyles },
      groups,
      prices: priceStats,
      comparison: { console: comparison("console"), pc: comparison("pc") },
      rejected,
      warnings,
    },
  };
}
