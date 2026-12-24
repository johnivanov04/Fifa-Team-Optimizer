/**
 * Exact branch-and-bound for one formation and one manager choice.
 *
 * Variables: which card fills each slot. All selected cards are eligible for
 * their slot, so every starter contributes to chemistry, and squad chemistry
 * depends only on the selected SET (not on the slot assignment).
 *
 * Objective: Σ positional score / 11 + wc × chemistry, with wc = w/33
 * (or a lexicographic weight for chemistry-first).
 *
 * Bound at a node (valid upper bound on every completion):
 *   assigned:  score/11 + wc × chemUB(card)
 *   remaining: per slot, max over still-usable candidates of
 *              score/11 + wc × chemUB(candidate)
 * where chemUB uses current link counts plus the most the remaining slots
 * could add (bounded by the number of unused cards sharing that ID).
 * Nothing is pruned except by this bound, the hard constraints, and
 * symmetry between identical-position slots (swapping two cards between
 * them changes neither score nor chemistry).
 *
 * Chemistry-adjusted objective (`levels` set, wc = 0): a card's score depends
 * on its own chemistry k, score = levels[k][card][slot]. Every bound then uses
 * the best score at any level the card can still reach, max_{k ≤ chemUB}
 * levels[k], which is valid because chemUB bounds the final chemistry and
 * nothing assumes scores rise with chemistry. Swap dominance must hold at
 * every pair of levels. The leaf evaluates each card at its exact chemistry.
 *
 * Transfers (Phase 7A, `budget` set): market cards carry a price (owned cards
 * cost 0). A branch is pruned when its spend so far exceeds the budget or it
 * has bought more than `maxPurchases` cards; prices are non-negative, so no
 * completion can bring it back. Every bound above drops these constraints and
 * so stays a valid upper bound, and swap dominance exchanges two placed cards
 * (the same set, the same spend). With `spendFloor` the search instead finds
 * the cheapest lineup (spend, then purchases) whose objective is at least the
 * floor: a branch is pruned when its bound is below the floor or its spend so
 * far already exceeds the cheapest found.
 */
import { tierPoints } from "../chemistry/rules.js";
import type { ChemistryRuleset, ClubAffiliations, Formation, Manager } from "../chemistry/types.js";

export const EPS = 1e-9;

/** Per-card data compiled for fast evaluation. */
export interface CompiledCard {
  readonly itemId: number;
  readonly assetId: number;
  readonly club: number; // dense index or -1
  readonly league: number;
  readonly nation: number;
  readonly clubC: number;
  readonly nationC: number;
  readonly leagueC: number; // own-league contribution (0 for every-league cards)
  readonly everyC: number; // every-league contribution
  readonly full: boolean; // full chemistry in position
  /** Purchase price in coins (market candidates); 0 for owned cards. */
  readonly cost: number;
  readonly market: boolean;
}

export interface CompiledProblem {
  readonly cards: readonly CompiledCard[];
  readonly slots: readonly { readonly id: string; readonly position: string }[];
  /** score[cardIndex][slotIndex], or NaN when ineligible. */
  readonly score: readonly Float64Array[];
  /**
   * Chemistry-adjusted objective only: levels[k][cardIndex][slotIndex] is the
   * score at individual chemistry k (0-3); levels[0] equals `score`. Null otherwise.
   */
  readonly levels: readonly (readonly Float64Array[])[] | null;
  /** Candidate card indices per slot, sorted by score descending then item ID. */
  readonly candidates: readonly (readonly number[])[];
  readonly tiers: {
    readonly club: Int8Array;
    readonly league: Int8Array;
    readonly nation: Int8Array;
  };
  readonly managerMode: ChemistryRuleset["managerMode"];
  readonly manager: {
    readonly nation: number;
    readonly league: number;
    readonly nationId: number | null;
    readonly leagueId: number | null;
  } | null;
  readonly dims: { readonly clubs: number; readonly leagues: number; readonly nations: number };
  readonly max: { readonly clubC: number; readonly leagueC: number; readonly nationC: number };
}

const MAX_COUNT = 64;

function tierTable(thresholds: readonly number[]): Int8Array {
  const t = new Int8Array(MAX_COUNT + 1);
  for (let n = 0; n <= MAX_COUNT; n++) t[n] = tierPoints(n, thresholds);
  return t;
}

export interface CompileInput {
  readonly formation: Formation;
  readonly cards: readonly {
    readonly itemId: number;
    readonly assetId: number;
    readonly clubId: number | null;
    readonly leagueId: number | null;
    readonly nationId: number | null;
    readonly contributions: {
      readonly club: number;
      readonly nation: number;
      readonly league: number;
      readonly every: number;
      readonly full: boolean;
    };
    /** Positional score per formation slot position, null when ineligible. */
    readonly scoreFor: (position: string) => number | null;
    /** Chemistry-adjusted objective: scores at chemistry 0-3 for a position (null when ineligible). */
    readonly levelsFor?: (position: string) => readonly number[] | null;
    /** Market candidates only: the purchase price in coins. */
    readonly cost?: number;
  }[];
  /** Build `levels` from `levelsFor` (chemistry-adjusted objective). */
  readonly adjusted?: boolean;
  readonly ruleset: ChemistryRuleset;
  readonly affiliations: ClubAffiliations;
  readonly manager: Manager | null;
}

export function compile(input: CompileInput): CompiledProblem {
  const groupKey = new Map<number, number>();
  for (const group of input.affiliations) {
    const min = Math.min(...group);
    for (const id of group) groupKey.set(id, Math.min(min, groupKey.get(id) ?? Infinity));
  }
  const dense = () => {
    const m = new Map<number, number>();
    return {
      m,
      idx: (id: number | null) =>
        id === null ? -1 : (m.get(id) ?? (m.set(id, m.size), m.size - 1)),
    };
  };
  const clubs = dense();
  const leagues = dense();
  const nations = dense();
  const cards: CompiledCard[] = input.cards.map((c) => ({
    itemId: c.itemId,
    assetId: c.assetId,
    club: clubs.idx(c.clubId === null ? null : (groupKey.get(c.clubId) ?? c.clubId)),
    league: leagues.idx(c.leagueId),
    nation: nations.idx(c.nationId),
    clubC: c.contributions.club,
    nationC: c.contributions.nation,
    leagueC: c.contributions.league,
    everyC: c.contributions.every,
    full: c.contributions.full,
    cost: c.cost ?? 0,
    market: c.cost !== undefined,
  }));
  const slots = input.formation.slots.map((s) => ({ id: s.id, position: s.position }));
  const score = input.cards.map((c) =>
    Float64Array.from(slots, (s) => c.scoreFor(s.position) ?? NaN),
  );
  const levels =
    input.adjusted === true
      ? [0, 1, 2, 3].map((k) =>
          input.cards.map((c, ci) =>
            Float64Array.from(slots, (s, si) => {
              if (Number.isNaN(score[ci]?.[si] ?? NaN)) return NaN;
              const v = c.levelsFor?.(s.position)?.[k];
              if (v === undefined || !Number.isFinite(v))
                throw new Error(
                  `Internal error: no chemistry-${String(k)} score for item ${String(c.itemId)} at ${s.position}.`,
                );
              return v;
            }),
          ),
        )
      : null;
  const candidates = slots.map((_, si) =>
    cards
      .map((_, ci) => ci)
      .filter((ci) => !Number.isNaN(score[ci]?.[si] ?? NaN))
      .sort(
        (a, b) =>
          (score[b]?.[si] ?? 0) - (score[a]?.[si] ?? 0) ||
          (cards[a]?.itemId ?? 0) - (cards[b]?.itemId ?? 0),
      ),
  );
  const m = input.manager;
  return {
    cards,
    slots,
    score,
    levels,
    candidates,
    tiers: {
      club: tierTable(input.ruleset.thresholds.club),
      league: tierTable(input.ruleset.thresholds.league),
      nation: tierTable(input.ruleset.thresholds.nation),
    },
    managerMode: input.ruleset.managerMode,
    manager: m
      ? {
          nation: m.nationId === null ? -1 : (nations.m.get(m.nationId) ?? -1),
          league: m.leagueId === null ? -1 : (leagues.m.get(m.leagueId) ?? -1),
          nationId: m.nationId,
          leagueId: m.leagueId,
        }
      : null,
    dims: { clubs: clubs.m.size, leagues: leagues.m.size, nations: nations.m.size },
    max: {
      clubC: Math.max(0, ...cards.map((c) => c.clubC)),
      leagueC: Math.max(0, ...cards.map((c) => Math.max(c.leagueC, c.everyC))),
      nationC: Math.max(0, ...cards.map((c) => c.nationC)),
    },
  };
}

const cap = (n: number) => (n > MAX_COUNT ? MAX_COUNT : n);

/** Exact squad chemistry for a set of card indices (mirrors the Phase 3 engine). */
export function setChemistry(
  p: CompiledProblem,
  members: readonly number[],
): { total: number; perMember: number[] } {
  const club = new Map<number, number>();
  const league = new Map<number, number>();
  const nation = new Map<number, number>();
  const add = (m: Map<number, number>, k: number, v: number) => {
    if (k >= 0 && v !== 0) m.set(k, (m.get(k) ?? 0) + v);
  };
  const represented = new Set<number>();
  for (const i of members) {
    const c = p.cards[i];
    if (c && c.league >= 0) represented.add(c.league);
  }
  for (const i of members) {
    const c = p.cards[i];
    if (!c) continue;
    add(club, c.club, c.clubC);
    add(nation, c.nation, c.nationC);
    add(league, c.league, c.leagueC);
    if (c.everyC > 0) for (const l of represented) add(league, l, c.everyC);
  }
  const mg = p.manager;
  const threshold = mg !== null && p.managerMode === "threshold-count";
  if (threshold) {
    add(nation, mg.nation, 1);
    add(league, mg.league, 1);
  }
  const perMember = members.map((i) => {
    const c = p.cards[i];
    if (!c) return 0;
    if (c.full) return 3;
    let pts =
      (c.club >= 0 ? (p.tiers.club[cap(club.get(c.club) ?? 0)] ?? 0) : 0) +
      (c.league >= 0 ? (p.tiers.league[cap(league.get(c.league) ?? 0)] ?? 0) : 0) +
      (c.nation >= 0 ? (p.tiers.nation[cap(nation.get(c.nation) ?? 0)] ?? 0) : 0);
    if (
      mg &&
      p.managerMode === "direct-point" &&
      ((mg.nation >= 0 && mg.nation === c.nation) || (mg.league >= 0 && mg.league === c.league))
    )
      pts += 1;
    return pts > 3 ? 3 : pts;
  });
  return { total: perMember.reduce((a, b) => a + b, 0), perMember };
}

/** Spend of a lineup: coins on market cards and the number bought. */
export function spendOf(
  p: CompiledProblem,
  members: readonly number[],
): { coins: number; purchases: number } {
  let coins = 0;
  let purchases = 0;
  for (const ci of members) {
    const c = p.cards[ci];
    if (c?.market) {
      coins += c.cost;
      purchases++;
    }
  }
  return { coins, purchases };
}

/**
 * Lexicographic spend key: coins first, then purchases. Prices are whole
 * coins and a lineup buys at most 11 cards, so 12 × coins + purchases orders
 * exactly by coins and then by purchases.
 */
export function spendKey(s: { coins: number; purchases: number }): number {
  return 12 * s.coins + s.purchases;
}

/** The inverse of `spendKey` (a solver value is rounded first). */
export function decodeSpendKey(key: number): { coins: number; purchases: number } {
  const k = Math.max(0, Math.round(key));
  const coins = Math.floor(k / 12);
  return { coins, purchases: k - 12 * coins };
}

/** A card's score in a slot at individual chemistry `chem` (the plain score without levels). */
export function scoreAt(p: CompiledProblem, ci: number, si: number, chem: number): number {
  const table = p.levels ? p.levels[chem > 3 ? 3 : chem < 0 ? 0 : chem] : p.score;
  return table?.[ci]?.[si] ?? NaN;
}

/** The best score a card can have in a slot at any chemistry up to `ub` (upper bound use). */
export function bestScoreUpTo(p: CompiledProblem, ci: number, si: number, ub: number): number {
  if (!p.levels) return p.score[ci]?.[si] ?? NaN;
  let best = -Infinity;
  const top = ub >= 3 ? 3 : Math.floor(ub);
  for (let k = 0; k <= top; k++) {
    const v = p.levels[k]?.[ci]?.[si] ?? NaN;
    if (Number.isNaN(v)) return NaN;
    if (v > best) best = v;
  }
  return best;
}

/**
 * Exact objective parts of a slot assignment: each card scored at its own
 * chemistry when the problem is chemistry-adjusted. NaN scoreSum when a card
 * is ineligible for its slot.
 */
export function assignmentValue(
  p: CompiledProblem,
  assignment: readonly number[],
  wc: number,
): { objective: number; scoreSum: number; chemistry: number } {
  const { total, perMember } = setChemistry(p, assignment);
  let scoreSum = 0;
  assignment.forEach((ci, si) => {
    scoreSum += scoreAt(p, ci, si, p.levels ? (perMember[si] ?? 0) : 0);
  });
  return { objective: scoreSum / assignment.length + wc * total, scoreSum, chemistry: total };
}

// --- branch and bound -------------------------------------------------------------

export interface SearchOptions {
  readonly wc: number; // weight per chemistry point
  readonly minChemistry: number;
  readonly lockedCards: readonly number[]; // card indices (any slot)
  readonly positionLocks: ReadonlyMap<number, number>; // slotIndex -> card index
  /** Earlier solutions (card index sets) and the minimum difference required from each. */
  readonly forbidden: readonly ReadonlySet<number>[];
  readonly minDifferent: number;
  readonly deadline: number; // epoch ms
  readonly maxNodes: number;
  /** `spend`: with `spendFloor`, the spend of the cheapest lineup so far. */
  readonly onProgress?: (
    nodes: number,
    incumbent: number | null,
    spend: { coins: number; purchases: number } | null,
  ) => void;
  readonly signal?: AbortSignal;
  readonly shouldStop?: () => boolean;
  /** A known feasible solution (satisfying every constraint) to start from. */
  readonly initial?: SearchSolution | null;
  /** Keep the best `keep` distinct lineups (by card set) in one pass (default 1). */
  readonly keep?: number;
  /** Transfers: at most `coins` spent on, and `maxPurchases` of, market cards. */
  readonly budget?: TransferBudget;
  /**
   * Transfers, second pass: keep only lineups with objective ≥ spendFloor and
   * return the cheapest (spend key, then higher objective, then item IDs). keep = 1.
   */
  readonly spendFloor?: number;
}

export interface TransferBudget {
  readonly coins: number;
  readonly maxPurchases: number;
}

export interface SearchSolution {
  readonly assignment: readonly number[]; // card index per slot (formation order)
  readonly objective: number;
  readonly scoreSum: number;
  readonly chemistry: number;
}

export interface SearchOutcome {
  readonly best: SearchSolution | null;
  /** Up to `keep` best distinct solutions, best first. */
  readonly solutions: readonly SearchSolution[];
  readonly nodes: number;
  readonly termination: "completed" | "time-limit" | "node-limit" | "cancelled";
  /** Upper bound on any solution not yet found (≥ best when incomplete). */
  readonly upperBound: number | null;
}

function tieKey(p: CompiledProblem, assignment: readonly number[]): string {
  return assignment
    .map((i) => p.cards[i]?.itemId ?? 0)
    .sort((a, b) => a - b)
    .join(",");
}

/**
 * Maximum-weight assignment of n rows to distinct columns (n ≤ columns),
 * Hungarian algorithm with potentials. `w[i][j]` = weight, NaN = forbidden.
 * Returns -Infinity when no complete assignment exists.
 */
export function maxAssignment(w: readonly (readonly number[])[], cols: number): number {
  return hungarian(w, cols).total;
}

function hungarian(
  w: readonly (readonly number[])[],
  cols: number,
): { total: number; rowToCol: Int32Array } {
  const n = w.length;
  const rowToCol = new Int32Array(n).fill(-1);
  if (n === 0) return { total: 0, rowToCol };
  if (cols < n) return { total: -Infinity, rowToCol };
  const BIG = 1e9;
  const cost = (i: number, j: number) => {
    const v = w[i - 1]?.[j - 1] ?? NaN;
    return Number.isNaN(v) ? BIG : -v;
  };
  const u = new Float64Array(n + 1);
  const v = new Float64Array(cols + 1);
  const pRow = new Int32Array(cols + 1);
  const way = new Int32Array(cols + 1);
  for (let i = 1; i <= n; i++) {
    pRow[0] = i;
    let j0 = 0;
    const minv = new Float64Array(cols + 1).fill(Infinity);
    const used = new Uint8Array(cols + 1);
    do {
      used[j0] = 1;
      const i0 = pRow[j0] ?? 0;
      let delta = Infinity;
      let j1 = 0;
      for (let j = 1; j <= cols; j++) {
        if (used[j]) continue;
        const cur = cost(i0, j) - (u[i0] ?? 0) - (v[j] ?? 0);
        if (cur < (minv[j] ?? Infinity)) {
          minv[j] = cur;
          way[j] = j0;
        }
        if ((minv[j] ?? Infinity) < delta) {
          delta = minv[j] ?? Infinity;
          j1 = j;
        }
      }
      for (let j = 0; j <= cols; j++) {
        if (used[j]) {
          const r = pRow[j] ?? 0;
          u[r] = (u[r] ?? 0) + delta;
          v[j] = (v[j] ?? 0) - delta;
        } else minv[j] = (minv[j] ?? 0) - delta;
      }
      j0 = j1;
    } while ((pRow[j0] ?? 0) !== 0);
    do {
      const j1 = way[j0] ?? 0;
      pRow[j0] = pRow[j1] ?? 0;
      j0 = j1;
    } while (j0 !== 0);
  }
  let total = 0;
  for (let j = 1; j <= cols; j++) {
    const i = pRow[j] ?? 0;
    if (i === 0) continue;
    const c = cost(i, j);
    if (c >= BIG) return { total: -Infinity, rowToCol };
    total -= c;
    rowToCol[i - 1] = j - 1;
  }
  return { total, rowToCol };
}

/** Best assignment of one card per row (slot) from each row's candidate list, or null. */
export function maxAssignmentWithRows(
  rows: readonly (readonly number[])[],
  weight: (row: number, ci: number) => number,
): number[] | null {
  const cols = [...new Set(rows.flat())];
  const w = rows.map((_, i) => cols.map((ci) => (rows[i]?.includes(ci) ? weight(i, ci) : NaN)));
  const { total, rowToCol } = hungarian(w, cols.length);
  if (total === -Infinity) return null;
  return Array.from(rowToCol, (j) => cols[j] ?? -1);
}

/** Keeps the k largest (value, card) pairs. */
function pushTop(list: { v: number; ci: number }[], k: number, v: number, ci: number): void {
  if (list.length < k) {
    list.push({ v, ci });
    list.sort((a, b) => b.v - a.v);
  } else if (v > (list[k - 1]?.v ?? -Infinity)) {
    list[k - 1] = { v, ci };
    list.sort((a, b) => b.v - a.v);
  }
}

/** Assignment bound for remaining slots, each restricted to its top-k columns (exact for k ≥ rows). */
function assignmentBound(
  rows: readonly { v: number; ci: number }[][],
  weight: (row: number, ci: number) => number,
): number {
  const cols = [...new Set(rows.flatMap((r) => r.map((x) => x.ci)))];
  const w = rows.map((_, i) => cols.map((ci) => weight(i, ci)));
  return maxAssignment(w, cols.length);
}

export function branchAndBound(p: CompiledProblem, o: SearchOptions): SearchOutcome {
  const nSlots = p.slots.length;
  const nCards = p.cards.length;
  const adjusted = p.levels !== null;

  // Slot order: position-locked first, then identical-position groups by
  // ascending candidate count (most constrained first).
  const lockedSlots = [...o.positionLocks.keys()];
  const free = p.slots.map((_, i) => i).filter((i) => !o.positionLocks.has(i));
  const groups = new Map<string, number[]>();
  for (const i of free) {
    const pos = p.slots[i]?.position ?? "";
    groups.set(pos, [...(groups.get(pos) ?? []), i]);
  }
  const orderedGroups = [...groups.values()].sort(
    (a, b) =>
      (p.candidates[a[0] ?? 0]?.length ?? 0) - (p.candidates[b[0] ?? 0]?.length ?? 0) ||
      (a[0] ?? 0) - (b[0] ?? 0),
  );
  const order = [...lockedSlots, ...orderedGroups.flat()];
  const symPrev = order.map((si, d) => {
    if (d === 0 || o.positionLocks.has(si)) return -1;
    const prev = order[d - 1] ?? -1;
    return !o.positionLocks.has(prev) && p.slots[prev]?.position === p.slots[si]?.position
      ? d - 1
      : -1;
  });

  // Mutable state.
  const assigned = new Int32Array(nSlots).fill(-1); // by depth
  const usedItem = new Uint8Array(nCards);
  const usedAsset = new Map<number, number>();
  const clubCnt = new Float64Array(p.dims.clubs);
  const leagueCnt = new Float64Array(p.dims.leagues);
  const nationCnt = new Float64Array(p.dims.nations);
  const availClub = new Float64Array(p.dims.clubs);
  const availLeague = new Float64Array(p.dims.leagues);
  const availNation = new Float64Array(p.dims.nations);
  let availEvery = 0;
  let availFull = 0;
  let fullAssigned = 0;
  const memClub = new Float64Array(p.dims.clubs);
  const memLeague = new Float64Array(p.dims.leagues);
  const memNation = new Float64Array(p.dims.nations);
  let everyAmt = 0;
  // Transfers: coins spent and cards bought by the current partial lineup.
  let spentCoins = 0;
  let bought = 0;
  const budget = o.budget;
  const floor = o.spendFloor;
  for (const c of p.cards) {
    if (c.club >= 0) availClub[c.club] = (availClub[c.club] ?? 0) + 1;
    if (c.league >= 0) availLeague[c.league] = (availLeague[c.league] ?? 0) + 1;
    if (c.nation >= 0) availNation[c.nation] = (availNation[c.nation] ?? 0) + 1;
    if (c.everyC > 0) availEvery++;
    if (c.full) availFull++;
  }
  const mg = p.manager;
  const mThreshold = mg !== null && p.managerMode === "threshold-count";
  const mDirect = mg !== null && p.managerMode === "direct-point";
  const lockedSet = new Set(o.lockedCards);
  const lockEligibleSlots = new Map(
    o.lockedCards.map((ci) => [
      ci,
      p.slots.map((_, si) => si).filter((si) => !Number.isNaN(p.score[ci]?.[si] ?? NaN)),
    ]),
  );
  const forbiddenMasks = o.forbidden.map((set) => {
    const mask = new Uint8Array(nCards);
    for (const i of set) mask[i] = 1;
    return mask;
  });

  const place = (ci: number, sign: 1 | -1) => {
    const c = p.cards[ci];
    if (!c) return;
    usedItem[ci] = sign > 0 ? 1 : 0;
    if (c.market) {
      spentCoins += sign * c.cost;
      bought += sign;
    }
    if (c.full) {
      fullAssigned += sign;
      availFull -= sign;
    }
    if (c.club >= 0) memClub[c.club] = (memClub[c.club] ?? 0) + sign;
    if (c.league >= 0) memLeague[c.league] = (memLeague[c.league] ?? 0) + sign;
    if (c.nation >= 0) memNation[c.nation] = (memNation[c.nation] ?? 0) + sign;
    usedAsset.set(c.assetId, (usedAsset.get(c.assetId) ?? 0) + sign);
    if (c.club >= 0) {
      clubCnt[c.club] = (clubCnt[c.club] ?? 0) + sign * c.clubC;
      availClub[c.club] = (availClub[c.club] ?? 0) - sign;
    }
    if (c.league >= 0) {
      leagueCnt[c.league] = (leagueCnt[c.league] ?? 0) + sign * c.leagueC;
      availLeague[c.league] = (availLeague[c.league] ?? 0) - sign;
    }
    if (c.nation >= 0) {
      nationCnt[c.nation] = (nationCnt[c.nation] ?? 0) + sign * c.nationC;
      availNation[c.nation] = (availNation[c.nation] ?? 0) - sign;
    }
    if (c.everyC > 0) {
      everyAmt += sign * c.everyC;
      availEvery -= sign;
    }
  };

  /** Optimistic chemistry for card ci; `own` adds ci's own contribution (unassigned candidate). */
  const chemUB = (ci: number, rem: number, own: boolean): number => {
    const c = p.cards[ci];
    if (!c) return 0;
    if (c.full) return 3;
    const others = own ? rem - 1 : rem;
    let pts = 0;
    if (c.club >= 0) {
      const n =
        (clubCnt[c.club] ?? 0) +
        (own ? c.clubC : 0) +
        p.max.clubC * Math.min(others, availClub[c.club] ?? 0);
      pts += p.tiers.club[cap(Math.floor(n))] ?? 0;
    }
    if (c.league >= 0) {
      const n =
        (leagueCnt[c.league] ?? 0) +
        everyAmt +
        (own ? c.leagueC + c.everyC : 0) +
        (mThreshold && mg.league === c.league ? 1 : 0) +
        p.max.leagueC * Math.min(others, (availLeague[c.league] ?? 0) + availEvery);
      pts += p.tiers.league[cap(Math.floor(n))] ?? 0;
    }
    if (c.nation >= 0) {
      const n =
        (nationCnt[c.nation] ?? 0) +
        (own ? c.nationC : 0) +
        (mThreshold && mg.nation === c.nation ? 1 : 0) +
        p.max.nationC * Math.min(others, availNation[c.nation] ?? 0);
      pts += p.tiers.nation[cap(Math.floor(n))] ?? 0;
    }
    if (
      mDirect &&
      ((mg.nation >= 0 && mg.nation === c.nation) || (mg.league >= 0 && mg.league === c.league))
    )
      pts += 1;
    return pts > 3 ? 3 : pts;
  };

  const slotCandidates = (si: number): readonly number[] => {
    const locked = o.positionLocks.get(si);
    return locked === undefined ? (p.candidates[si] ?? []) : [locked];
  };
  const lockedByPosition = new Set(o.positionLocks.values());

  /** Still affordable with the coins and purchases left (owned cards always are). */
  const affordable = (c: CompiledCard): boolean =>
    budget === undefined ||
    !c.market ||
    (spentCoins + c.cost <= budget.coins && bought + 1 <= budget.maxPurchases);
  const usable = (ci: number): boolean => {
    const c = p.cards[ci];
    return (
      c !== undefined &&
      usedItem[ci] === 0 &&
      (usedAsset.get(c.assetId) ?? 0) === 0 &&
      affordable(c)
    );
  };

  // Joint chemistry bound (see docs/lineup-optimization.md, "Bounds"): every
  // future starter adds to exactly one club, one league and one nation, so
  // per dimension the r remaining starters are allocated by a small knapsack.
  // Each id x contributes members × tier(count). Skipped when every-league
  // (ICON-style) cards are present, whose contributions do not fit this form.
  const hasEvery = p.cards.some((c) => c.everyC > 0);
  const relevantIds = (
    dim: "club" | "league" | "nation",
    size: number,
    maxC: number,
    extra: number,
  ): Int32Array => {
    const total = new Float64Array(size);
    for (const c of p.cards) {
      const x = c[dim];
      if (x >= 0) total[x] = (total[x] ?? 0) + 1;
    }
    const first = (
      dim === "club" ? p.tiers.club : dim === "league" ? p.tiers.league : p.tiers.nation
    ).indexOf(1);
    const ids: number[] = [];
    total.forEach((t, x) => {
      if (first >= 0 && t * Math.max(1, maxC) + extra >= first) ids.push(x);
    });
    return Int32Array.from(ids);
  };
  const clubIds = relevantIds("club", p.dims.clubs, p.max.clubC, 0);
  const leagueIds = relevantIds("league", p.dims.leagues, p.max.leagueC, mThreshold ? 1 : 0);
  const nationIds = relevantIds("nation", p.dims.nations, p.max.nationC, mThreshold ? 1 : 0);
  const dp = new Float64Array(nSlots + 1);
  const dimBound = (
    ids: Int32Array,
    cnt: Float64Array,
    mem: Float64Array,
    avail: Float64Array,
    tiers: Int8Array,
    maxC: number,
    extraId: number,
    r: number,
  ): number => {
    dp.fill(0);
    let base = 0;
    for (const x of ids) {
      const m = mem[x] ?? 0;
      const c0 = (cnt[x] ?? 0) + (x === extraId ? 1 : 0);
      const v0 = m * (tiers[cap(Math.floor(c0))] ?? 0);
      base += v0;
      const a = Math.min(r, avail[x] ?? 0);
      for (let cIdx = r; cIdx >= 1; cIdx--) {
        let bestHere = dp[cIdx] ?? 0;
        const lim = Math.min(a, cIdx);
        for (let d = 1; d <= lim; d++) {
          const v =
            (dp[cIdx - d] ?? 0) + (m + d) * (tiers[cap(Math.floor(c0 + maxC * d))] ?? 0) - v0;
          if (v > bestHere) bestHere = v;
        }
        dp[cIdx] = bestHere;
      }
    }
    return base + (dp[r] ?? 0);
  };
  const jointChemBound = (r: number): number => {
    if (hasEvery) return Infinity;
    const f =
      dimBound(clubIds, clubCnt, memClub, availClub, p.tiers.club, p.max.clubC, -1, r) +
      dimBound(
        leagueIds,
        leagueCnt,
        memLeague,
        availLeague,
        p.tiers.league,
        p.max.leagueC,
        mThreshold ? mg.league : -1,
        r,
      ) +
      dimBound(
        nationIds,
        nationCnt,
        memNation,
        availNation,
        p.tiers.nation,
        p.max.nationC,
        mThreshold ? mg.nation : -1,
        r,
      );
    const full = 3 * (fullAssigned + Math.min(r, availFull));
    return Math.min(3 * nSlots, f + full + (mDirect ? nSlots : 0));
  };

  // Deficit bound: assigned players' chemistry at current counts plus the most
  // the r future starters can add to the players still below 3 (per dimension,
  // knapsack over the ids those players belong to), plus 3 per future starter.
  const tierOf = (dim: "club" | "league" | "nation", n: number): number =>
    (dim === "club" ? p.tiers.club : dim === "league" ? p.tiers.league : p.tiers.nation)[
      cap(Math.floor(n))
    ] ?? 0;
  const dimGain = (
    dim: "club" | "league" | "nation",
    members: Map<number, number[]>,
    cnt: Float64Array,
    avail: Float64Array,
    maxC: number,
    extraId: number,
    r: number,
  ): number => {
    dp.fill(0);
    for (const [x, deficits] of members) {
      const c0 = (cnt[x] ?? 0) + (x === extraId ? 1 : 0) + (dim === "league" ? everyAmt : 0);
      const t0 = tierOf(dim, c0);
      const a = Math.min(r, avail[x] ?? 0);
      for (let cIdx = r; cIdx >= 1; cIdx--) {
        let bestHere = dp[cIdx] ?? 0;
        const lim = Math.min(a, cIdx);
        for (let d = 1; d <= lim; d++) {
          const dt = tierOf(dim, c0 + maxC * d) - t0;
          if (dt <= 0) continue;
          let g = 0;
          for (const def of deficits) g += def < dt ? def : dt;
          const v = (dp[cIdx - d] ?? 0) + g;
          if (v > bestHere) bestHere = v;
        }
        dp[cIdx] = bestHere;
      }
    }
    return dp[r] ?? 0;
  };
  const deficitBound = (depth: number, r: number, futureChem: number): number => {
    if (hasEvery || mDirect) return Infinity;
    let current = 0;
    let totalDeficit = 0;
    const byClub = new Map<number, number[]>();
    const byLeague = new Map<number, number[]>();
    const byNation = new Map<number, number[]>();
    for (let d = 0; d < depth; d++) {
      const c = p.cards[assigned[d] ?? 0];
      if (!c) continue;
      if (c.full) {
        current += 3;
        continue;
      }
      const club = c.club >= 0 ? tierOf("club", clubCnt[c.club] ?? 0) : 0;
      const league =
        c.league >= 0
          ? tierOf(
              "league",
              (leagueCnt[c.league] ?? 0) +
                everyAmt +
                (mThreshold && mg.league === c.league ? 1 : 0),
            )
          : 0;
      const nation =
        c.nation >= 0
          ? tierOf(
              "nation",
              (nationCnt[c.nation] ?? 0) + (mThreshold && mg.nation === c.nation ? 1 : 0),
            )
          : 0;
      const chem = Math.min(3, club + league + nation);
      current += chem;
      const def = 3 - chem;
      if (def <= 0) continue;
      totalDeficit += def;
      const push = (m: Map<number, number[]>, x: number) => {
        if (x >= 0) m.set(x, [...(m.get(x) ?? []), def]);
      };
      push(byClub, c.club);
      push(byLeague, c.league);
      push(byNation, c.nation);
    }
    const gain =
      dimGain("club", byClub, clubCnt, availClub, p.max.clubC, -1, r) +
      dimGain(
        "league",
        byLeague,
        leagueCnt,
        availLeague,
        p.max.leagueC,
        mThreshold ? mg.league : -1,
        r,
      ) +
      dimGain(
        "nation",
        byNation,
        nationCnt,
        availNation,
        p.max.nationC,
        mThreshold ? mg.nation : -1,
        r,
      );
    return current + Math.min(totalDeficit, gain) + Math.min(3 * r, futureChem);
  };

  const keep = Math.max(1, o.keep ?? 1);
  const top: { sol: SearchSolution; key: string }[] = o.initial
    ? [{ sol: o.initial, key: tieKey(p, o.initial.assignment) }]
    : [];
  /**
   * Objective a new solution must reach to matter, or null while fewer than
   * `keep` are known. With a spend floor: the floor itself (spend decides among
   * the lineups above it).
   */
  const threshold = (): number | null =>
    floor ?? (top.length < keep ? null : (top[keep - 1]?.sol.objective ?? null));
  const spendKeyOf = (a: readonly number[]) => spendKey(spendOf(p, a));
  /** Spend-floor pass: the cheapest lineup's spend key so far (Infinity before one). */
  const cheapest = (): number =>
    top[0] === undefined ? Infinity : spendKeyOf(top[0].sol.assignment);
  let nodes = 0;
  let termination: SearchOutcome["termination"] = "completed";
  const ctl = { stopped: false };
  const isStopped = (): boolean => ctl.stopped;
  const frameBounds: number[] = [];
  let scoreSum = 0;

  const leaf = () => {
    const members = Array.from(assigned);
    for (const ci of lockedSet) if (!usedItem[ci]) return;
    if (
      forbiddenMasks.some((mask) => members.filter((ci) => mask[ci] !== 1).length < o.minDifferent)
    )
      return;
    const chemistry = setChemistry(p, members);
    const chem = chemistry.total;
    if (chem < o.minChemistry) return;
    let leafSum = scoreSum;
    if (adjusted) {
      leafSum = 0;
      members.forEach((ci, d) => {
        leafSum += scoreAt(p, ci, order[d] ?? 0, chemistry.perMember[d] ?? 0);
      });
    }
    const objective = leafSum / nSlots + o.wc * chem;
    const assignment = new Array<number>(nSlots);
    order.forEach((si, d) => (assignment[si] = members[d] ?? -1));
    if (floor !== undefined) {
      if (objective < floor) return;
      const key = tieKey(p, assignment);
      const current = top[0];
      const mine = spendKeyOf(assignment);
      if (current) {
        const theirs = spendKeyOf(current.sol.assignment);
        const better =
          mine !== theirs
            ? mine < theirs
            : Math.abs(objective - current.sol.objective) > EPS
              ? objective > current.sol.objective
              : key < current.key;
        if (!better) return;
      }
      top.length = 0;
      top.push({ sol: { assignment, objective, scoreSum: leafSum, chemistry: chem }, key });
      return;
    }
    const th = threshold();
    if (th !== null && objective < th - EPS) return;
    const key = tieKey(p, assignment);
    const existing = top.findIndex((t) => t.key === key);
    if (existing >= 0) {
      if (objective <= (top[existing]?.sol.objective ?? Infinity) + EPS) return;
      top.splice(existing, 1);
    }
    top.push({ sol: { assignment, objective, scoreSum: leafSum, chemistry: chem }, key });
    top.sort((a, b) =>
      Math.abs(a.sol.objective - b.sol.objective) <= EPS
        ? a.key.localeCompare(b.key)
        : b.sol.objective - a.sol.objective,
    );
    if (top.length > keep) top.length = keep;
  };
  const recurse = (depth: number): void => {
    if (ctl.stopped) return;
    nodes++;
    if ((nodes & 1023) === 0) {
      if (Date.now() > o.deadline) {
        ctl.stopped = true;
        termination = "time-limit";
        return;
      }
      if (o.signal?.aborted === true || o.shouldStop?.() === true) {
        ctl.stopped = true;
        termination = "cancelled";
        return;
      }
      const lead = top[0];
      o.onProgress?.(
        nodes,
        lead?.sol.objective ?? null,
        floor !== undefined && lead ? spendOf(p, lead.sol.assignment) : null,
      );
    }
    if (nodes > o.maxNodes) {
      ctl.stopped = true;
      termination = "node-limit";
      return;
    }
    if (depth === nSlots) {
      leaf();
      return;
    }
    const rem = nSlots - depth;

    // Locked cards must still fit.
    let unplacedLocks = 0;
    for (const ci of lockedSet) {
      if (usedItem[ci]) continue;
      unplacedLocks++;
      if (!(lockEligibleSlots.get(ci) ?? []).some((si) => order.indexOf(si) >= depth)) return;
    }
    if (unplacedLocks > rem) return;
    // Spend-floor pass: no completion of a costlier partial lineup can be cheapest.
    if (floor !== undefined && spendKey({ coins: spentCoins, purchases: bought }) > cheapest())
      return;
    // Diversity: impossible to differ enough from a forbidden set.
    for (const mask of forbiddenMasks) {
      let diff = 0;
      for (let d = 0; d < depth; d++) if (mask[assigned[d] ?? 0] !== 1) diff++;
      if (diff + rem < o.minDifferent) return;
    }

    // Bound.
    let bound = adjusted ? 0 : scoreSum / nSlots;
    let chemBound = 0;
    let futureChem = 0;
    for (let d = 0; d < depth; d++) {
      const ci = assigned[d] ?? 0;
      const ub = chemUB(ci, rem, false);
      bound += o.wc * ub;
      if (adjusted) bound += bestScoreUpTo(p, ci, order[d] ?? 0, ub) / nSlots;
      chemBound += ub;
    }
    const combinedTop: { v: number; ci: number }[][] = [];
    const scoreTop: { v: number; ci: number }[][] = [];
    const remSlots: number[] = [];
    const ubCache = new Map<number, number>();
    for (let d = depth; d < nSlots; d++) {
      const si = order[d] ?? 0;
      remSlots.push(si);
      const top: { v: number; ci: number }[] = [];
      const sTop: { v: number; ci: number }[] = [];
      let bestChem = 0;
      for (const ci of slotCandidates(si)) {
        if (!usable(ci) || (lockedByPosition.has(ci) && o.positionLocks.get(si) !== ci)) continue;
        const s0 = (p.score[ci]?.[si] ?? 0) / nSlots;
        if (!adjusted) {
          // Candidates are sorted by plain score, so later ones cannot beat this
          // bound. Not valid with levels (a later card may gain more from chemistry).
          if (sTop.length < rem) sTop.push({ v: s0, ci });
          const kth = top.length < rem ? -Infinity : (top[rem - 1]?.v ?? -Infinity);
          if (s0 + o.wc * 3 <= kth && bestChem >= 3 && sTop.length >= rem) break;
        }
        let ub = ubCache.get(ci);
        if (ub === undefined) {
          ub = chemUB(ci, rem, true);
          ubCache.set(ci, ub);
        }
        const s = adjusted ? bestScoreUpTo(p, ci, si, ub) / nSlots : s0;
        pushTop(top, rem, s + o.wc * ub, ci);
        if (ub > bestChem) bestChem = ub;
      }
      if (top.length === 0) return; // slot cannot be filled
      combinedTop.push(top);
      scoreTop.push(sTop);
      chemBound += bestChem;
      futureChem += bestChem;
    }
    if (chemBound < o.minChemistry) return;
    const combined = assignmentBound(combinedTop, (i, ci) => {
      const si = remSlots[i] ?? 0;
      const ub = ubCache.get(ci) ?? 3;
      const sc = adjusted ? bestScoreUpTo(p, ci, si, ub) : (p.score[ci]?.[si] ?? NaN);
      return Number.isNaN(sc) ? NaN : sc / nSlots + o.wc * ub;
    });
    if (combined === -Infinity) return;
    bound += combined;
    const th = threshold();
    if (th !== null && bound < th - EPS) return;
    if (o.wc > 0 || o.minChemistry > 0) {
      const joint = Math.min(chemBound, jointChemBound(rem), deficitBound(depth, rem, futureChem));
      if (joint < o.minChemistry) return;
      // The positional part of this bound uses plain scores, so it is skipped
      // with levels (chemistry can raise a score above its plain value).
      if (th !== null && !adjusted) {
        const pos = assignmentBound(scoreTop, (i, ci) => {
          const sc = p.score[ci]?.[remSlots[i] ?? 0] ?? NaN;
          return Number.isNaN(sc) ? NaN : sc / nSlots;
        });
        const bound2 = scoreSum / nSlots + pos + o.wc * joint;
        if (bound2 < th - EPS) return;
        if (bound2 < bound) bound = bound2;
      }
    }

    const si = order[depth] ?? 0;
    const prevCard = symPrev[depth] === -1 ? -1 : (assigned[symPrev[depth] ?? 0] ?? -1);
    const children: { ci: number; v: number }[] = [];
    for (const ci of slotCandidates(si)) {
      if (!usable(ci) || ci <= prevCard) continue;
      if (lockedByPosition.has(ci) && o.positionLocks.get(si) !== ci) continue;
      // Swap dominance: if exchanging ci with an already placed card raises the
      // positional sum, the swapped branch has the same card set and chemistry
      // and a strictly better objective, so this branch can be skipped.
      // With levels each card keeps its chemistry k after the swap (same set), so
      // the swap must gain at every level: min_k Δci(k) + min_j Δce(j) > 0.
      let dominated = false;
      const sHere = p.score[ci]?.[si] ?? 0;
      // A position-locked card must stay in its slot, so it is never swapped.
      for (let e = 0; e < depth && !dominated && !o.positionLocks.has(si); e++) {
        const se = order[e] ?? 0;
        if (o.positionLocks.has(se)) continue;
        const ce = assigned[e] ?? 0;
        if (adjusted) {
          let gainCi = Infinity;
          let gainCe = Infinity;
          for (const lv of p.levels) {
            gainCi = Math.min(gainCi, (lv[ci]?.[se] ?? NaN) - (lv[ci]?.[si] ?? NaN));
            gainCe = Math.min(gainCe, (lv[ce]?.[si] ?? NaN) - (lv[ce]?.[se] ?? NaN));
          }
          if (Number.isNaN(gainCi) || Number.isNaN(gainCe)) continue;
          if (gainCi + gainCe > EPS) dominated = true;
          continue;
        }
        const a1 = p.score[ci]?.[se] ?? NaN;
        const a2 = p.score[ce]?.[si] ?? NaN;
        if (Number.isNaN(a1) || Number.isNaN(a2)) continue;
        if (a1 + a2 > sHere + (p.score[ce]?.[se] ?? 0) + EPS) dominated = true;
      }
      if (dominated) continue;
      const ub = chemUB(ci, rem, true);
      const sv = adjusted ? bestScoreUpTo(p, ci, si, ub) : (p.score[ci]?.[si] ?? 0);
      children.push({ ci, v: sv / nSlots + o.wc * ub });
    }
    children.sort((a, b) => b.v - a.v || a.ci - b.ci);

    frameBounds.push(bound);
    for (const { ci } of children) {
      assigned[depth] = ci;
      const s = p.score[ci]?.[si] ?? 0;
      scoreSum += s;
      place(ci, 1);
      recurse(depth + 1);
      place(ci, -1);
      scoreSum -= s;
      assigned[depth] = -1;
      if (isStopped()) break;
    }
    if (!isStopped()) frameBounds.pop();
  };

  recurse(0);
  const finalBest: SearchSolution | null = top[0]?.sol ?? null;
  const upperBound = ctl.stopped
    ? Math.max(finalBest?.objective ?? -Infinity, ...frameBounds)
    : (finalBest?.objective ?? null);
  return {
    best: finalBest,
    solutions: top.map((t) => t.sol),
    nodes,
    termination,
    upperBound: upperBound === -Infinity ? null : upperBound,
  };
}
