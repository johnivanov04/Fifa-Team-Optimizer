/**
 * Synthetic chemistry fixtures. IDs are invented. By default every card has
 * its own unique club, league and nation, so it links with nobody; tests set
 * shared IDs explicitly and compute expected values by hand.
 */
import { getFormation } from "../../src/chemistry/formations.js";
import type {
  ChemistryCard,
  ChemistryProfile,
  Formation,
  StartingLineup,
} from "../../src/chemistry/types.js";

let seq = 0;

export interface CardSpec {
  club?: number | null;
  league?: number | null;
  nation?: number | null;
  positions?: string[];
  profile?: ChemistryProfile;
  assetId?: number;
  itemId?: number;
  gender?: number | null;
  loan?: ChemistryCard["loan"];
}

export const STANDARD: ChemistryProfile = { classification: "standard", basis: "declared" };
export const ICON: ChemistryProfile = { classification: "icon", basis: "declared" };
export const HERO: ChemistryProfile = { classification: "hero", basis: "declared" };
export const HOF: ChemistryProfile = { classification: "hall-of-fut", basis: "declared" };
export const UNKNOWN: ChemistryProfile = { classification: "unknown" };

/** A card; `positions` defaults to the slot it is placed in (see lineupOf). */
export function cc(spec: CardSpec = {}): ChemistryCard & { readonly _positions?: string[] } {
  seq++;
  return {
    origin: "snapshot",
    itemId: spec.itemId ?? 1_000 + seq,
    assetId: spec.assetId ?? 50_000 + seq,
    clubId: spec.club === undefined ? 10_000 + seq : spec.club,
    leagueId: spec.league === undefined ? 20_000 + seq : spec.league,
    nationId: spec.nation === undefined ? 30_000 + seq : spec.nation,
    genderCode: spec.gender === undefined ? 0 : spec.gender,
    eligiblePositions: spec.positions ?? [],
    profile: spec.profile ?? STANDARD,
    loan: spec.loan ?? null,
  };
}

export function formation(id: string): Formation {
  const f = getFormation(id);
  if (!f) throw new Error(`no formation ${id}`);
  return f;
}

/**
 * Places cards into the formation's slots in order. A card with no explicit
 * positions is made eligible for exactly its slot's position.
 */
export function lineupOf(formationId: string, cards: readonly ChemistryCard[]): StartingLineup {
  const f = formation(formationId);
  return {
    formation: f,
    assignments: f.slots.flatMap((slot, i) => {
      const card = cards[i];
      if (!card) return [];
      const eligible = card.eligiblePositions.length > 0 ? card.eligiblePositions : [slot.position];
      return [{ slotId: slot.id, card: { ...card, eligiblePositions: eligible } }];
    }),
    substitutes: [],
    reserves: [],
  };
}

/** n cards built by `spec(i)`, then filled to 11 with unlinked cards. */
export function squad(n: number, spec: (i: number) => CardSpec): ChemistryCard[] {
  return Array.from({ length: 11 }, (_, i) => (i < n ? cc(spec(i)) : cc()));
}

/** Deterministic pseudo-random generator (mulberry32) for property tests. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}
