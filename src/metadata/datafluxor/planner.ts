/**
 * Offline import planner. Estimates how many DataFluxor requests a metadata
 * import would need, from the owned club's composition, cached metadata and
 * the documented catalogue filters. It makes no requests.
 *
 * Measured basis (evaluation, 2026-12-14): every read costs 1 credit; a
 * catalogue page returns up to 100 records with details for 1 credit; list
 * records carry the EA id; the provider allows 30 requests per minute, and
 * imports space requests at least 3.5 s apart (about 17 per minute).
 */
import { z } from "zod";
import type { OwnedPlayer } from "../../domain/player.js";
import type { LicenseScope } from "./license.js";

export const PAGE_SIZE = 100;
export const PRICES_BATCH = 500;
/** Minimum spacing between requests used by imports. */
export const REQUEST_SPACING_MS = 3_500;
const CARDS_PATH = "/api/v1/fut/cards";

export const CatalogueStatsSchema = z.strictObject({
  /** Cards in the catalogue (default listing). */
  total: z.number().int().nonnegative().exactOptional(),
  byGroup: z
    .partialRecord(
      z.enum(["gold", "silver", "bronze", "promo", "icon", "hero"]),
      z.number().int().nonnegative(),
    )
    .exactOptional(),
  /** Where the counts came from (e.g. a saved /rarities response). */
  source: z.string().trim().min(1).exactOptional(),
});
export type CatalogueStats = z.infer<typeof CatalogueStatsSchema>;

export type StrategyId = "league-partitions" | "per-card" | "gold-and-special" | "full-catalogue";

export interface PlannedRequest {
  readonly method: "GET";
  readonly path: string;
  readonly purpose: string;
  /** Pages this request may expand to (1 unless paginated). */
  readonly maxPages: number;
}

export interface Strategy {
  readonly id: StrategyId;
  readonly description: string;
  readonly available: boolean;
  readonly unavailableReason: string | null;
  /** Best and worst case request counts (equal when exact). */
  readonly requests: { readonly lower: number; readonly upper: number };
  /** "all": every target can be found; "partial": some targets may be outside. */
  readonly coverage: "all" | "partial";
  readonly scopes: readonly LicenseScope[];
  readonly planned: readonly PlannedRequest[];
  readonly notes: readonly string[];
}

export interface PartitionPlan {
  readonly leagueId: number;
  readonly minRating: number;
  readonly maxRating: number;
  readonly targets: readonly number[];
}

export interface ImportPlan {
  readonly counts: {
    readonly ownedItems: number;
    /** Distinct card versions (copies of one version are fetched once). */
    readonly distinctVersions: number;
    readonly cachedFresh: number;
    readonly cachedStale: number;
    readonly toFetch: number;
    readonly withoutLeague: number;
  };
  /** EA resourceIds still to fetch, ascending. */
  readonly targets: readonly number[];
  readonly partitions: readonly PartitionPlan[];
  readonly strategies: readonly Strategy[];
  readonly recommended: StrategyId | null;
  readonly recommendationReason: string;
  /** Worst case of the recommended strategy with 3.5 s between requests. */
  readonly minDurationSeconds: number;
  readonly remainingCredits: number | null;
  readonly withinBudget: boolean | null;
  readonly notes: readonly string[];
}

export interface PlannerInput {
  readonly owned: readonly OwnedPlayer[];
  /** resourceId → ISO time its metadata was retrieved (from cached datasets). */
  readonly cached?: ReadonlyMap<number, string>;
  readonly now: Date;
  /** Cached metadata older than this is refetched (default 30 days). */
  readonly maxAgeDays?: number;
  readonly catalogue?: CatalogueStats;
  readonly remainingCredits?: number;
  /** Pages allowed per league partition before it is reported as truncated (default 2). */
  readonly maxPagesPerPartition?: number;
}

export function planImport(input: PlannerInput): ImportPlan {
  const maxAgeDays = input.maxAgeDays ?? 30;
  const maxPages = input.maxPagesPerPartition ?? 2;
  if (!Number.isInteger(maxPages) || maxPages < 1) {
    throw new RangeError("maxPagesPerPartition must be a positive integer.");
  }
  if (!(maxAgeDays >= 0)) throw new RangeError("maxAgeDays must be non-negative.");

  // Distinct versions; the first owned copy supplies league and rating.
  const versions = new Map<number, OwnedPlayer>();
  for (const p of input.owned) if (!versions.has(p.resourceId)) versions.set(p.resourceId, p);

  let cachedFresh = 0;
  let cachedStale = 0;
  const targets: OwnedPlayer[] = [];
  const cutoff = input.now.getTime() - maxAgeDays * 86_400_000;
  for (const [resourceId, p] of versions) {
    const at = input.cached?.get(resourceId);
    const t = at === undefined ? Number.NaN : Date.parse(at);
    if (!Number.isNaN(t) && t >= cutoff) {
      cachedFresh++;
      continue;
    }
    if (at !== undefined) cachedStale++;
    targets.push(p);
  }
  targets.sort((a, b) => a.resourceId - b.resourceId);

  const byLeague = new Map<number, OwnedPlayer[]>();
  const noLeague: OwnedPlayer[] = [];
  for (const p of targets) {
    const league = p.affiliation.leagueId;
    if (league === null || league <= 0) {
      noLeague.push(p);
      continue;
    }
    const list = byLeague.get(league) ?? [];
    list.push(p);
    byLeague.set(league, list);
  }
  const partitions: PartitionPlan[] = [...byLeague]
    .sort(([a], [b]) => a - b)
    .map(([leagueId, list]) => ({
      leagueId,
      minRating: Math.min(...list.map((p) => p.rating)),
      maxRating: Math.max(...list.map((p) => p.rating)),
      targets: list.map((p) => p.resourceId),
    }));

  const n = targets.length;
  const strategies: Strategy[] = [
    leaguePartitions(partitions, noLeague, maxPages),
    perCard(targets.map((p) => p.resourceId)),
    goldAndSpecial(input.catalogue),
    fullCatalogue(input.catalogue),
  ];

  // Bulk catalogue retrieval is never recommended automatically: it needs
  // the separate "catalogue-mirror" license scope.
  const byUpper = (a: Strategy, b: Strategy) => a.requests.upper - b.requests.upper;
  const complete = strategies.filter(
    (s) => s.available && s.coverage === "all" && !s.scopes.includes("catalogue-mirror"),
  );
  const best = [...complete].sort(byUpper)[0] ?? null;
  const bulk = strategies.find((s) => s.id === "full-catalogue");
  const remaining = input.remainingCredits ?? null;
  const upper = best?.requests.upper ?? 0;

  const notes = [
    "Estimates only: no request was made. Each read costs 1 credit (measured).",
    "Owned card data stays authoritative; fetched metadata only adds reference fields.",
  ];
  if (n === 0) notes.push("Nothing to fetch: every owned card version has fresh cached metadata.");
  if (bulk?.available === true && best !== null && bulk.requests.upper < best.requests.upper) {
    notes.push(
      `A full catalogue copy (${bulk.requests.upper} requests) would be cheaper, but needs the catalogue-mirror license scope.`,
    );
  }

  return {
    counts: {
      ownedItems: input.owned.length,
      distinctVersions: versions.size,
      cachedFresh,
      cachedStale,
      toFetch: n,
      withoutLeague: noLeague.length,
    },
    targets: targets.map((p) => p.resourceId),
    partitions,
    strategies,
    recommended: n === 0 ? null : (best?.id ?? null),
    recommendationReason:
      n === 0
        ? "No requests needed."
        : best
          ? `Lowest worst-case request count (${best.requests.upper}) among club-scoped strategies that cover every card.`
          : "No strategy covers every card.",
    minDurationSeconds: Math.ceil((upper * REQUEST_SPACING_MS) / 1000),
    remainingCredits: remaining,
    withinBudget: remaining === null ? null : upper <= remaining,
    notes,
  };
}

const BASE_SCOPES: readonly LicenseScope[] = ["api-access", "local-storage", "derived-metrics"];

export function partitionPath(p: PartitionPlan): string {
  return (
    `${CARDS_PATH}?league_id=${p.leagueId}&min_rating=${p.minRating}&max_rating=${p.maxRating}` +
    `&sort=rating_desc&limit=${PAGE_SIZE}&details=1`
  );
}

export function pricesPath(ids: readonly number[]): string {
  return `/api/v1/fut/prices?ea_ids=${ids.join(",")}&platform=ps`;
}

function perCardRequests(ids: readonly number[]): PlannedRequest[] {
  const out: PlannedRequest[] = [];
  for (let i = 0; i < ids.length; i += PRICES_BATCH) {
    out.push({
      method: "GET",
      path: pricesPath(ids.slice(i, i + PRICES_BATCH)),
      purpose: "resolve EA ids to provider card ids",
      maxPages: 1,
    });
  }
  for (const id of ids) {
    out.push({
      method: "GET",
      path: `${CARDS_PATH}/{card_id of ${id}}`,
      purpose: `card detail for EA id ${id}`,
      maxPages: 1,
    });
  }
  return out;
}

function leaguePartitions(
  partitions: readonly PartitionPlan[],
  noLeague: readonly OwnedPlayer[],
  maxPages: number,
): Strategy {
  const fallbackIds = noLeague.map((p) => p.resourceId);
  const fallback =
    fallbackIds.length === 0
      ? 0
      : fallbackIds.length + Math.ceil(fallbackIds.length / PRICES_BATCH);
  return {
    id: "league-partitions",
    description:
      "One catalogue query per owned league, limited to the owned rating range, with details (up to 100 cards per request).",
    available: partitions.length + fallbackIds.length > 0,
    unavailableReason: partitions.length + fallbackIds.length > 0 ? null : "Nothing to fetch.",
    requests: {
      lower: partitions.length + fallback,
      upper: partitions.length * maxPages + fallback,
    },
    coverage: "all",
    scopes: BASE_SCOPES,
    planned: [
      ...partitions.map((p) => ({
        method: "GET" as const,
        path: partitionPath(p),
        purpose: `league ${p.leagueId}: ${p.targets.length} owned version(s)`,
        maxPages,
      })),
      ...(fallbackIds.length > 0 ? perCardRequests(fallbackIds) : []),
    ],
    notes: [
      `A partition whose total exceeds ${maxPages * PAGE_SIZE} cards is reported as truncated, never paged further automatically.`,
      "Cards not found in their partition (e.g. replaced club-move copies) are reported for a new plan, not fetched automatically.",
      "Pagination is offset-based with no cursor; results are deduplicated by EA id and checked against `total`.",
      "List records have no alternate positions; owned positions are authoritative anyway.",
      ...(fallbackIds.length > 0
        ? [`${fallbackIds.length} card(s) without a league id use the per-card method.`]
        : []),
    ],
  };
}

function perCard(ids: readonly number[]): Strategy {
  const count = ids.length === 0 ? 0 : ids.length + Math.ceil(ids.length / PRICES_BATCH);
  return {
    id: "per-card",
    description: "Resolve EA ids in batches of 500, then fetch each card's detail.",
    available: ids.length > 0,
    unavailableReason: ids.length > 0 ? null : "Nothing to fetch.",
    requests: { lower: count, upper: count },
    coverage: "all",
    scopes: BASE_SCOPES,
    planned: perCardRequests(ids),
    notes: ["Exact count. Includes alternate positions (single-card endpoint only)."],
  };
}

function groupPages(count: number): number {
  return Math.ceil(count / PAGE_SIZE);
}

function goldAndSpecial(catalogue: CatalogueStats | undefined): Strategy {
  const g = catalogue?.byGroup;
  const groups = ["gold", "promo", "icon", "hero"] as const;
  const known = g !== undefined && groups.every((k) => g[k] !== undefined);
  const cards = known ? groups.reduce((s, k) => s + (g[k] ?? 0), 0) : 0;
  const pages = groupPages(cards);
  return {
    id: "gold-and-special",
    description: "Every gold, promo, icon and hero card in the catalogue, 100 per request.",
    available: known,
    unavailableReason: known ? null : "Needs catalogue counts per group (--catalogue).",
    requests: { lower: pages, upper: pages },
    coverage: "partial",
    scopes: [...BASE_SCOPES, "catalogue-mirror"],
    planned: known
      ? [
          {
            method: "GET",
            path: `${CARDS_PATH}?group=gold,promo,icon,hero&sort=newest&limit=${PAGE_SIZE}&details=1&offset={0..${(pages - 1) * PAGE_SIZE}}`,
            purpose: `${cards} cards`,
            maxPages: pages,
          },
        ]
      : [],
    notes: [
      "Bronze and silver cards are not covered.",
      "Retrieves far more than the club; requires the catalogue-mirror license scope.",
    ],
  };
}

function fullCatalogue(catalogue: CatalogueStats | undefined): Strategy {
  const total = catalogue?.total;
  const pages = total === undefined ? 0 : groupPages(total);
  return {
    id: "full-catalogue",
    description: "The whole catalogue, 100 cards per request.",
    available: total !== undefined,
    unavailableReason: total !== undefined ? null : "Needs the catalogue size (--catalogue).",
    requests: { lower: pages, upper: pages },
    coverage: "all",
    scopes: [...BASE_SCOPES, "catalogue-mirror"],
    planned:
      total === undefined
        ? []
        : [
            {
              method: "GET",
              path: `${CARDS_PATH}?sort=newest&limit=${PAGE_SIZE}&details=1&offset={0..${(pages - 1) * PAGE_SIZE}}`,
              purpose: `${total} cards`,
              maxPages: pages,
            },
          ],
    notes: [
      "Requires the catalogue-mirror license scope; not permitted during evaluation.",
      "Offset pages can shift while the catalogue changes; a mirror must reconcile against `total`.",
    ],
  };
}
