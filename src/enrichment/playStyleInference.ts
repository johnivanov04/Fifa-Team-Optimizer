/**
 * Infers EA PlayStyle code → name mappings from enriched cards: the owned
 * card's trait codes (baseTraits / iconTraits) against the reference card's
 * named PlayStyles.
 *
 * Every result is INFERRED. It rests on the reference source naming each
 * card's PlayStyles correctly; it is never a verified mapping and must never
 * be reported as one. Enrichment's verified code mappings are unaffected.
 *
 * Method (deterministic elimination, not counting):
 *  - Usable cards: an exact reference version, not modified (no Evolution or
 *    update difference), with as many reference names as owned codes in each
 *    tier (PlayStyle and PlayStyle+).
 *  - A name agrees with a code on a card when both are absent, or both are
 *    present in the same tier. Candidates are the names that agree on every
 *    usable card.
 *  - Separation from a rival name = distinct players (asset IDs) on which the
 *    rival disagrees. The closest rival is the one with the smallest separation.
 *
 * Strength "strong" requires: exactly one candidate, no other code with the
 * same candidate, at least `minPlayers` independent players carrying the code,
 * and a closest rival separated by at least `minSeparation` players.
 */
import type { EnrichedPlayer } from "./enrich.js";

export interface PlayStyleInferencePolicy {
  /** Distinct players that must carry the code (default 2). */
  readonly minPlayers: number;
  /** Distinct players that must rule out the closest rival name (default 5). */
  readonly minSeparation: number;
}

export const DEFAULT_PLAYSTYLE_POLICY: PlayStyleInferencePolicy = {
  minPlayers: 2,
  minSeparation: 5,
};

export type InferenceStrength = "strong" | "weak" | "ambiguous" | "contradicted";

export interface PlayStyleCodeEvidence {
  readonly code: number;
  /** The single agreeing name, or null when none or several agree. */
  readonly name: string | null;
  readonly candidates: readonly string[];
  readonly evidence: "inferred";
  readonly strength: InferenceStrength;
  /** Usable cards carrying the code (either tier). */
  readonly cards: number;
  /** Distinct players (asset IDs) among them. */
  readonly players: number;
  /** Cards carrying it as PlayStyle+. */
  readonly plusCards: number;
  /** For a single best name: usable cards where it disagrees with the code. */
  readonly contradictions: number;
  readonly closestRival: { readonly name: string; readonly separatingPlayers: number } | null;
  readonly reason: string;
}

export interface PlayStyleInference {
  readonly policy: PlayStyleInferencePolicy;
  readonly usableCards: number;
  readonly excludedCards: number;
  readonly codes: readonly PlayStyleCodeEvidence[];
}

interface Obs {
  readonly asset: number;
  readonly codeTier: ReadonlyMap<number, "base" | "plus">;
  readonly nameTier: ReadonlyMap<string, "base" | "plus">;
}

function observations(enriched: readonly EnrichedPlayer[]): { obs: Obs[]; excluded: number } {
  const obs: Obs[] = [];
  let excluded = 0;
  for (const e of enriched) {
    const names = e.fields.playStyleNames;
    const owned = e.owned.playStyles;
    if (
      e.modifiedFromReference ||
      names.status === "missing" ||
      names.value.base.length !== owned.base.length ||
      names.value.plus.length !== owned.plus.length
    ) {
      excluded++;
      continue;
    }
    const codeTier = new Map<number, "base" | "plus">();
    for (const c of owned.base) codeTier.set(c, "base");
    for (const c of owned.plus) codeTier.set(c, "plus");
    const nameTier = new Map<string, "base" | "plus">();
    for (const n of names.value.base) nameTier.set(n, "base");
    for (const n of names.value.plus) nameTier.set(n, "plus");
    obs.push({ asset: e.assetId, codeTier, nameTier });
  }
  return { obs, excluded };
}

export function inferPlayStyleMappings(
  enriched: readonly EnrichedPlayer[],
  policy: PlayStyleInferencePolicy = DEFAULT_PLAYSTYLE_POLICY,
): PlayStyleInference {
  const { obs, excluded } = observations(enriched);
  const codes = [...new Set(obs.flatMap((o) => [...o.codeTier.keys()]))].sort((a, b) => a - b);
  const names = [...new Set(obs.flatMap((o) => [...o.nameTier.keys()]))].sort();

  const disagreeing = (code: number, name: string): Obs[] =>
    obs.filter((o) => o.codeTier.get(code) !== o.nameTier.get(name));

  const draft = codes.map((code) => {
    const carriers = obs.filter((o) => o.codeTier.has(code));
    const scored = names
      .map((name) => {
        const d = disagreeing(code, name);
        return { name, cards: d.length, players: new Set(d.map((o) => o.asset)).size };
      })
      .sort((a, b) => a.cards - b.cards || a.name.localeCompare(b.name));
    const candidates = scored.filter((s) => s.cards === 0).map((s) => s.name);
    return { code, carriers, scored, candidates };
  });
  const nameUse = new Map<string, number>();
  for (const d of draft)
    if (d.candidates.length === 1) {
      const n = d.candidates[0] ?? "";
      nameUse.set(n, (nameUse.get(n) ?? 0) + 1);
    }

  const out = draft.map(({ code, carriers, scored, candidates }): PlayStyleCodeEvidence => {
    const players = new Set(carriers.map((o) => o.asset)).size;
    const plusCards = carriers.filter((o) => o.codeTier.get(code) === "plus").length;
    const best = scored[0];
    const single = candidates.length === 1 ? (candidates[0] ?? null) : null;
    const rivalEntry = single
      ? scored
          .filter((s) => s.name !== single)
          .sort((a, b) => a.players - b.players || a.name.localeCompare(b.name))[0]
      : undefined;
    const closestRival = rivalEntry
      ? { name: rivalEntry.name, separatingPlayers: rivalEntry.players }
      : null;
    const base = {
      code,
      candidates,
      evidence: "inferred" as const,
      cards: carriers.length,
      players,
      plusCards,
      closestRival,
    };
    if (candidates.length === 0) {
      return {
        ...base,
        name: null,
        strength: "contradicted",
        contradictions: best?.cards ?? 0,
        reason: `No name agrees on every card (best: ${best?.name ?? "none"}, ${String(best?.cards ?? 0)} disagreement(s)).`,
      };
    }
    if (!single) {
      return {
        ...base,
        name: null,
        strength: "ambiguous",
        contradictions: 0,
        reason: `${String(candidates.length)} names agree on every card: ${candidates.join(", ")}.`,
      };
    }
    if ((nameUse.get(single) ?? 0) > 1) {
      return {
        ...base,
        name: null,
        strength: "ambiguous",
        contradictions: 0,
        reason: `${single} is also the only candidate for another code.`,
      };
    }
    const sep = closestRival?.separatingPlayers ?? Infinity;
    const strong = players >= policy.minPlayers && sep >= policy.minSeparation;
    return {
      ...base,
      name: single,
      strength: strong ? "strong" : "weak",
      contradictions: 0,
      reason: strong
        ? `Only candidate; ${String(players)} players carry it; closest rival ${closestRival?.name ?? "none"} ruled out by ${String(sep)} players.`
        : `Only candidate, but thin: ${String(players)} player(s) carry it (need ${String(policy.minPlayers)}); closest rival ${closestRival?.name ?? "none"} ruled out by ${String(sep)} (need ${String(policy.minSeparation)}).`,
    };
  });
  return { policy, usableCards: obs.length, excludedCards: excluded, codes: out };
}

/** code → name for the mappings strong enough for the enhanced-experimental mode. */
export function strongPlayStyleLabels(inference: PlayStyleInference): ReadonlyMap<number, string> {
  return new Map(
    inference.codes.flatMap((c) => (c.strength === "strong" && c.name ? [[c.code, c.name]] : [])),
  );
}
