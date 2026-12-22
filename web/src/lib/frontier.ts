/**
 * Chemistry-versus-quality frontier (pure; unit tested): the best
 * chemistry-adjusted XI under increasing minimum-chemistry requirements, for
 * each style policy. Values are compared only within one policy (the
 * optimized-styles policy scores hypothetical styles).
 */
import type { OptimizeRequestDto, ResultRecordDto, StylePolicy } from "../types.js";

/** Minimum team chemistry requirements (0 = unrestricted). */
export const FRONTIER_MINIMUMS: readonly number[] = [0, 26, 28, 30, 31, 32, 33];
export const FRONTIER_POLICIES: readonly StylePolicy[] = ["equipped", "optimize"];

export interface FrontierVariant {
  readonly key: string;
  readonly policy: StylePolicy;
  readonly minChemistry: number;
  readonly patch: Partial<OptimizeRequestDto>;
}

export function frontierVariants(): FrontierVariant[] {
  return FRONTIER_POLICIES.flatMap((policy) =>
    FRONTIER_MINIMUMS.map((minChemistry) => ({
      key: `${policy}:${String(minChemistry)}`,
      policy,
      minChemistry,
      patch: {
        objective: "chemistry-adjusted" as const,
        chemistryWeight: 0,
        minChemistry,
        stylePolicy: policy,
      },
    })),
  );
}

export interface FrontierRow {
  readonly key: string;
  readonly policy: StylePolicy;
  readonly minChemistry: number;
  /** Search status; "missing" when the run produced no record (stopped or failed). */
  readonly status: string;
  readonly chemistry: number | null;
  readonly quality: number | null;
  /** quality − the unrestricted optimum of the same policy. */
  readonly deltaVsUnrestricted: number | null;
  /** Recommended style changes (applied under "optimize", potential under "equipped"). */
  readonly styleChanges: number | null;
  /** Starters not in the same policy's unrestricted XI. */
  readonly xiChanges: number | null;
  readonly runtimeMs: number | null;
}

export function frontierRows(
  runs: readonly { readonly key: string; readonly record: ResultRecordDto | null }[],
): FrontierRow[] {
  const byKey = new Map(runs.map((r) => [r.key, r.record]));
  return frontierVariants().flatMap((v) => {
    if (!byKey.has(v.key)) return [];
    const record = byKey.get(v.key) ?? null;
    const l = record?.lineups[0]?.original ?? null;
    const base = byKey.get(`${v.policy}:0`)?.lineups[0]?.original ?? null;
    const baseIds = new Set(base?.slots.map((s) => s.itemId) ?? []);
    return [
      {
        key: v.key,
        policy: v.policy,
        minChemistry: v.minChemistry,
        status: record?.result.status ?? "missing",
        chemistry: l?.chemistry ?? null,
        quality: l?.meanPositionalScore ?? null,
        deltaVsUnrestricted: l && base ? l.meanPositionalScore - base.meanPositionalScore : null,
        styleChanges: l?.styleSummary?.changes.length ?? null,
        xiChanges: l && base ? l.slots.filter((s) => !baseIds.has(s.itemId)).length : null,
        runtimeMs: record?.result.runtimeMs ?? null,
      },
    ];
  });
}
