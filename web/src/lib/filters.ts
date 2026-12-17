/**
 * Pure club-card filtering, searching and sorting (unit tested).
 */
import type { ClubCardDto } from "../types.js";

export type Tri = "any" | "yes" | "no";

export interface CardFilters {
  readonly search: string;
  readonly position: string; // "" = any; matches any eligible position
  readonly leagueId: number | null;
  readonly nationId: number | null;
  readonly clubId: number | null;
  readonly special: Tri;
  readonly tradeability: "any" | "tradeable" | "untradeable" | "unknown";
  readonly loans: Tri;
  readonly status: "any" | "locked" | "excluded";
}

export const EMPTY_FILTERS: CardFilters = {
  search: "",
  position: "",
  leagueId: null,
  nationId: null,
  clubId: null,
  special: "any",
  tradeability: "any",
  loans: "any",
  status: "any",
};

export type SortKey = "rating" | "score" | "position-score" | "ref";

export interface SortSpec {
  readonly key: SortKey;
  /** Position used by "position-score". */
  readonly position: string;
  readonly descending: boolean;
}

const tri = (t: Tri, v: boolean) => t === "any" || (t === "yes") === v;

/** Lower-case, accents removed, so "Mbappe" finds "Mbappé". */
function fold(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

/**
 * Matches verified player names (full or short), the card version, known
 * club/league/nation names, the local reference ("#123456") or the item ID.
 */
export function matchesSearch(card: ClubCardDto, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (q === "") return true;
  const fq = fold(q);
  const m = card.metadata;
  const names = [
    card.name,
    card.shortName,
    m.versionName.status === "verified" ? m.versionName.value : null,
    m.club.name,
    m.league.name,
    m.nation.name,
  ];
  if (names.some((n) => n !== null && fold(n).includes(fq))) return true;
  const ref = card.ref.toLowerCase();
  if (ref.includes(q) || ref.slice(1).includes(q.replace(/^#/, ""))) return true;
  return String(card.itemId).includes(q.replace(/^#/, ""));
}

export function filterCards(cards: readonly ClubCardDto[], f: CardFilters): ClubCardDto[] {
  return cards.filter(
    (c) =>
      matchesSearch(c, f.search) &&
      (f.position === "" || c.eligible.includes(f.position)) &&
      (f.leagueId === null || c.leagueId === f.leagueId) &&
      (f.nationId === null || c.nationId === f.nationId) &&
      (f.clubId === null || c.clubId === f.clubId) &&
      tri(f.special, c.specialVersion) &&
      (f.tradeability === "any" || c.tradeability === f.tradeability) &&
      tri(f.loans, c.loan !== null) &&
      (f.status === "any" || (f.status === "locked" ? c.locked : c.excluded)),
  );
}

export function scoreAt(card: ClubCardDto, position: string): number | null {
  return card.scores.find((s) => s.position === position)?.score ?? null;
}

export function sortCards(cards: readonly ClubCardDto[], sort: SortSpec): ClubCardDto[] {
  const value = (c: ClubCardDto): number | null => {
    switch (sort.key) {
      case "rating":
        return c.rating;
      case "score":
        return c.bestScore?.score ?? null;
      case "position-score":
        return scoreAt(c, sort.position);
      case "ref":
        return null;
    }
  };
  const dir = sort.descending ? -1 : 1;
  return [...cards].sort((a, b) => {
    if (sort.key === "ref") return dir * a.ref.localeCompare(b.ref);
    const va = value(a);
    const vb = value(b);
    // Cards without a value (e.g. ineligible for the position) always go last.
    if (va === null && vb === null) return a.ref.localeCompare(b.ref);
    if (va === null) return 1;
    if (vb === null) return -1;
    return dir * (va - vb) || b.rating - a.rating || a.ref.localeCompare(b.ref);
  });
}

export interface Option {
  readonly value: number;
  readonly count: number;
  /** Known name for the id, when a code mapping provides one. */
  readonly label: string | null;
}

/** Distinct IDs with counts, most common first. */
export function idOptions(
  cards: readonly ClubCardDto[],
  pick: (c: ClubCardDto) => number | null,
  name: (c: ClubCardDto) => string | null = () => null,
): Option[] {
  const m = new Map<number, number>();
  const labels = new Map<number, string>();
  for (const c of cards) {
    const v = pick(c);
    if (v === null) continue;
    m.set(v, (m.get(v) ?? 0) + 1);
    const n = name(c);
    if (n !== null && !labels.has(v)) labels.set(v, n);
  }
  return [...m]
    .map(([value, count]) => ({ value, count, label: labels.get(value) ?? null }))
    .sort((a, b) => b.count - a.count || a.value - b.value);
}

export function activeFilterCount(f: CardFilters): number {
  let n = 0;
  if (f.position !== "") n++;
  if (f.leagueId !== null) n++;
  if (f.nationId !== null) n++;
  if (f.clubId !== null) n++;
  if (f.special !== "any") n++;
  if (f.tradeability !== "any") n++;
  if (f.loans !== "any") n++;
  if (f.status !== "any") n++;
  return n;
}
