/**
 * Aggregate statistics over imported players. Pure; works on any subset.
 */
import type { OwnedPlayer } from "../domain/player.js";

export interface Bucket<K> {
  readonly key: K;
  readonly count: number;
}

export interface ClubSummary {
  readonly totalCards: number;
  /** Distinct assetIds: the same player across versions/copies counts once. */
  readonly uniquePlayers: number;
  /** Distinct resourceIds: each card version counts once. */
  readonly uniqueCardVersions: number;
  /** Players (assetIds) represented by more than one card. */
  readonly playersWithMultipleCards: number;
  readonly goalkeepers: number;
  readonly versionKinds: { readonly base: number; readonly alternate: number };
  /** Highest rating first. */
  readonly ratingDistribution: readonly Bucket<number>[];
  /** By preferred position, most common first. */
  readonly preferredPositionDistribution: readonly Bucket<string>[];
  /** Cards eligible at each position (a card counts once per eligible position). */
  readonly eligiblePositionDistribution: readonly Bucket<string>[];
  /** By raw EA leagueId; `null` = league unknown. Most common first. */
  readonly leagueDistribution: readonly Bucket<number | null>[];
  readonly tradeability: {
    readonly tradeable: number;
    readonly untradeable: number;
    readonly unknown: number;
  };
  readonly loans: {
    readonly total: number;
    /** By raw loan type; `null` = loan of unknown type. */
    readonly byType: readonly Bucket<string | null>[];
  };
}

export function summarizeClub(players: readonly OwnedPlayer[]): ClubSummary {
  const assetCounts = countBy(players, (p) => p.assetId);
  const loans = players.filter((p) => p.loan !== null);

  return {
    totalCards: players.length,
    uniquePlayers: assetCounts.size,
    uniqueCardVersions: new Set(players.map((p) => p.resourceId)).size,
    playersWithMultipleCards: [...assetCounts.values()].filter((n) => n > 1).length,
    goalkeepers: players.filter((p) => p.isGoalkeeper).length,
    versionKinds: {
      base: players.filter((p) => p.versionKind === "base").length,
      alternate: players.filter((p) => p.versionKind === "alternate").length,
    },
    ratingDistribution: toBuckets(countBy(players, (p) => p.rating)).sort((a, b) => b.key - a.key),
    preferredPositionDistribution: byCountDesc(
      toBuckets(countBy(players, (p) => p.positions.preferred)),
    ),
    eligiblePositionDistribution: byCountDesc(
      toBuckets(countMany(players, (p) => p.positions.eligible)),
    ),
    leagueDistribution: byCountDesc(toBuckets(countBy(players, (p) => p.affiliation.leagueId))),
    tradeability: {
      tradeable: players.filter((p) => p.tradeability === "tradeable").length,
      untradeable: players.filter((p) => p.tradeability === "untradeable").length,
      unknown: players.filter((p) => p.tradeability === "unknown").length,
    },
    loans: {
      total: loans.length,
      byType: byCountDesc(toBuckets(countBy(loans, (p) => p.loan?.type ?? null))),
    },
  };
}

function countBy<T, K>(items: readonly T[], key: (item: T) => K): Map<K, number> {
  const counts = new Map<K, number>();
  for (const item of items) {
    const k = key(item);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return counts;
}

function countMany<T, K>(items: readonly T[], keys: (item: T) => readonly K[]): Map<K, number> {
  const counts = new Map<K, number>();
  for (const item of items) {
    for (const k of keys(item)) counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return counts;
}

function toBuckets<K>(counts: Map<K, number>): Bucket<K>[] {
  return [...counts].map(([key, count]) => ({ key, count }));
}

/** Most common first; ties broken by key for deterministic output. */
function byCountDesc<K extends string | number | null>(buckets: Bucket<K>[]): Bucket<K>[] {
  return buckets.sort((a, b) => b.count - a.count || String(a.key).localeCompare(String(b.key)));
}
