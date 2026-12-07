/**
 * Pure, deterministic chemistry calculation.
 *
 * Algorithm (see docs/chemistry-rules.md):
 *  1. A starter is a contributor only if the slot position is among his
 *     eligible positions. Empty slots, out-of-position starters, substitutes
 *     and reserves contribute nothing and receive 0.
 *  2. Each contributor adds increments to club (affiliation group), nation and
 *     league counts according to his profile. ICONs add to every league
 *     represented by contributors.
 *  3. In "threshold-count" mode the manager adds one increment to his nation
 *     and league counts.
 *  4. A contributor's chemistry = club tier + league tier + nation tier
 *     (+1 in "direct-point" mode when sharing the manager's nation or
 *     league), capped at the ruleset maximum. Full-chemistry profiles get the
 *     maximum outright.
 *
 * Lineup validity (duplicates, loans, etc.) is checked separately in
 * validate.ts; this function scores whatever lineup it is given.
 */
import { tierPoints } from "./rules.js";
import type {
  ChemistryCard,
  ChemistryRuleset,
  ClubAffiliations,
  ContributionOverride,
  GroupBreakdown,
  LinkDetail,
  Manager,
  ManagerMode,
  PlayerChemistryResult,
  ProfileRule,
  SquadChemistryResult,
  StartingLineup,
} from "./types.js";

export interface ChemistryOptions {
  readonly ruleset: ChemistryRuleset;
  readonly manager?: Manager | null;
  /** Verified affiliated club groups. None are built in. */
  readonly affiliations?: ClubAffiliations;
}

interface EffectiveRule {
  readonly fullChemistryInPosition: boolean;
  readonly club: number;
  readonly nation: number;
  readonly league: { readonly mode: "own" | "every-league"; readonly amount: number };
}

function effectiveRule(card: ChemistryCard, ruleset: ChemistryRuleset): EffectiveRule {
  const p = card.profile;
  switch (p.classification) {
    case "standard":
    case "unknown":
      return ruleset.profiles.standard;
    case "icon":
    case "hero":
    case "hall-of-fut":
      return ruleset.profiles[p.classification];
    case "custom-boost":
      return fromOverride(p.contributions);
  }
}

function fromOverride(c: ContributionOverride): ProfileRule {
  return {
    fullChemistryInPosition: c.fullChemistryInPosition,
    club: c.club,
    nation: c.nation,
    league: { mode: "own", amount: c.league },
  };
}

class Counter {
  private readonly counts = new Map<number, number>();
  private readonly contributors = new Map<number, string[]>();
  add(id: number | null, amount: number, slotId: string | null): void {
    if (id === null || amount === 0) return;
    this.counts.set(id, (this.counts.get(id) ?? 0) + amount);
    if (slotId !== null) {
      const list = this.contributors.get(id) ?? [];
      if (!list.includes(slotId)) list.push(slotId);
      this.contributors.set(id, list);
    }
  }
  get(id: number | null): number {
    return id === null ? 0 : (this.counts.get(id) ?? 0);
  }
  ids(): number[] {
    return [...this.counts.keys()];
  }
  slots(id: number): readonly string[] {
    return this.contributors.get(id) ?? [];
  }
}

/** Maps each club ID to its affiliation group key (lowest ID in the group). */
function clubGroupKey(affiliations: ClubAffiliations): (id: number | null) => number | null {
  const key = new Map<number, number>();
  for (const group of affiliations) {
    if (group.length === 0) continue;
    const min = Math.min(...group);
    for (const id of group) key.set(id, Math.min(min, key.get(id) ?? Infinity));
  }
  return (id) => (id === null ? null : (key.get(id) ?? id));
}

export function calculateChemistry(
  lineup: StartingLineup,
  options: ChemistryOptions,
): SquadChemistryResult {
  const primary = score(lineup, options, options.ruleset.managerMode);
  const manager = options.manager ?? null;

  let alternative: SquadChemistryResult["alternative"] = null;
  const altMode = options.ruleset.alternativeManagerMode;
  if (manager && altMode) {
    const alt = score(lineup, options, altMode);
    const differingSlots = primary.players
      .filter((p, i) => p.points !== alt.players[i]?.points)
      .map((p) => p.slotId);
    if (differingSlots.length > 0) {
      alternative = { managerMode: altMode, total: alt.total, differingSlots };
    }
  }

  const assumptions = [...primary.assumptions];
  if (alternative) {
    assumptions.push(
      `Manager rule is disputed: under "${alternative.managerMode}" the total would be ` +
        `${String(alternative.total)} instead of ${String(primary.total)} ` +
        `(slots ${alternative.differingSlots.join(", ")}).`,
    );
  }
  return { ...primary, assumptions, provisional: assumptions.length > 0, alternative };
}

type Scored = Omit<SquadChemistryResult, "alternative" | "provisional">;

function score(
  lineup: StartingLineup,
  options: ChemistryOptions,
  managerMode: ManagerMode,
): Scored {
  const { ruleset } = options;
  const manager = options.manager ?? null;
  const groupOf = clubGroupKey(options.affiliations ?? []);
  const bySlot = new Map(lineup.assignments.map((a) => [a.slotId, a.card]));

  const starters = lineup.formation.slots.map((slot) => {
    const card = bySlot.get(slot.id) ?? null;
    const inPosition = card?.eligiblePositions.includes(slot.position) ?? false;
    return { slot, card, inPosition };
  });
  const contributors = starters.filter(
    (s): s is typeof s & { card: ChemistryCard } => s.inPosition && s.card !== null,
  );

  // Counts.
  const clubs = new Counter();
  const nations = new Counter();
  const leagues = new Counter();
  const representedLeagues = new Set<number>();
  for (const { card } of contributors)
    if (card.leagueId !== null) representedLeagues.add(card.leagueId);

  for (const { slot, card } of contributors) {
    const rule = effectiveRule(card, ruleset);
    clubs.add(groupOf(card.clubId), rule.club, slot.id);
    nations.add(card.nationId, rule.nation, slot.id);
    if (rule.league.mode === "own") {
      leagues.add(card.leagueId, rule.league.amount, slot.id);
    } else {
      for (const id of representedLeagues) leagues.add(id, rule.league.amount, slot.id);
    }
  }
  if (manager && managerMode === "threshold-count") {
    nations.add(manager.nationId, 1, null);
    leagues.add(manager.leagueId, 1, null);
  }

  const max = ruleset.maxPlayerChemistry;
  const players: PlayerChemistryResult[] = starters.map(({ slot, card, inPosition }) => {
    const link = (
      counter: Counter,
      id: number | null,
      thresholds: readonly number[],
    ): LinkDetail => {
      const count = inPosition ? counter.get(id) : 0;
      const points = inPosition ? tierPoints(count, thresholds) : 0;
      const reached = points > 0 ? (thresholds[points - 1] ?? null) : null;
      return { id, count, thresholdReached: reached, points };
    };
    const club = link(clubs, card ? groupOf(card.clubId) : null, ruleset.thresholds.club);
    const league = link(leagues, card?.leagueId ?? null, ruleset.thresholds.league);
    const nation = link(nations, card?.nationId ?? null, ruleset.thresholds.nation);

    const assumptions: string[] = [];
    if (!card) {
      return emptySlot(slot.id, slot.position, club, league, nation);
    }
    const sharesManager =
      manager !== null &&
      ((manager.nationId !== null && manager.nationId === card.nationId) ||
        (manager.leagueId !== null && manager.leagueId === card.leagueId));
    const managerPoints = inPosition && managerMode === "direct-point" && sharesManager ? 1 : 0;
    const managerCounted = inPosition && managerMode === "threshold-count" && sharesManager;

    const rule = effectiveRule(card, ruleset);
    const uncapped = club.points + league.points + nation.points + managerPoints;
    let points = inPosition ? Math.min(uncapped, max) : 0;
    let special: string | null = null;
    if (inPosition && rule.fullChemistryInPosition) {
      points = max;
      special = `${card.profile.classification}: full chemistry in position`;
    } else if (card.profile.classification === "custom-boost") {
      special = "custom-boost: declared contributions";
    }

    if (card.profile.classification === "unknown" && inPosition) {
      assumptions.push("Chemistry classification not declared; calculated as a standard card.");
    }
    if (inPosition && card.clubId === null) assumptions.push("No club ID; club link not counted.");
    if (inPosition && card.leagueId === null)
      assumptions.push("No league ID; league link not counted.");
    if (inPosition && card.nationId === null)
      assumptions.push("No nation ID; nation link not counted.");

    return {
      slotId: slot.id,
      position: slot.position,
      itemId: card.itemId,
      origin: card.origin,
      inPosition,
      classification: card.profile.classification,
      club,
      league,
      nation,
      managerPoints,
      managerCounted,
      special,
      uncappedPoints: inPosition ? uncapped : 0,
      points,
      assumptions,
    };
  });

  const assumptions = squadAssumptions(
    contributors.map((c) => c.card),
    options,
    groupOf,
  );
  if (manager && managerMode === "threshold-count") {
    assumptions.push(...managerAssumptions(players, manager, ruleset));
  }
  const warnings: string[] = [];
  for (const s of starters) {
    if (!s.card) warnings.push(`Slot ${s.slot.id} (${s.slot.position}) is empty.`);
    else if (!s.inPosition) {
      warnings.push(
        `Slot ${s.slot.id}: ${describeCard(s.card)} is out of position for ${s.slot.position} ` +
          `(eligible: ${s.card.eligiblePositions.join("/") || "none"}); 0 chemistry, no contributions.`,
      );
    }
  }
  const unknownCount = players.filter((p) => p.inPosition && p.classification === "unknown").length;
  if (unknownCount > 0) {
    assumptions.push(
      `${String(unknownCount)} in-position starter(s) have no declared chemistry classification ` +
        "and were treated as standard cards. If any is an ICON, Hero, Hall of FUT or boosted item, " +
        "the result changes.",
    );
  }

  const breakdown = (
    counter: Counter,
    thresholds: readonly number[],
    managerId: number | null,
  ): GroupBreakdown[] =>
    counter
      .ids()
      .map((id) => ({
        id,
        count: counter.get(id),
        contributors: counter.slots(id),
        managerContributes:
          managerMode === "threshold-count" && manager !== null && managerId === id,
        points: tierPoints(counter.get(id), thresholds),
      }))
      .sort((a, b) => b.count - a.count || a.id - b.id);

  return {
    rulesetId: ruleset.id,
    rulesetVersion: ruleset.version,
    formationId: lineup.formation.id,
    total: players.reduce((n, p) => n + p.points, 0),
    maxTotal: max * lineup.formation.slots.length,
    players,
    breakdown: {
      clubs: breakdown(clubs, ruleset.thresholds.club, null),
      leagues: breakdown(leagues, ruleset.thresholds.league, manager?.leagueId ?? null),
      nations: breakdown(nations, ruleset.thresholds.nation, manager?.nationId ?? null),
    },
    manager,
    managerMode,
    assumptions,
    warnings,
  };
}

function emptySlot(
  slotId: string,
  position: string,
  club: LinkDetail,
  league: LinkDetail,
  nation: LinkDetail,
): PlayerChemistryResult {
  return {
    slotId,
    position,
    itemId: null,
    origin: null,
    inPosition: false,
    classification: "unknown",
    club,
    league,
    nation,
    managerPoints: 0,
    managerCounted: false,
    special: null,
    uncappedPoints: 0,
    points: 0,
    assumptions: [],
  };
}

/**
 * Manager cases not yet reproduced in-game (docs/chemistry-rules.md, V1-X2):
 * a nation increment that raises a tier, and a league increment that does not
 * (where a "league-only +1" reading would differ).
 */
function managerAssumptions(
  players: readonly PlayerChemistryResult[],
  manager: Manager,
  ruleset: ChemistryRuleset,
): string[] {
  const nationRaised: string[] = [];
  const leagueFlat: string[] = [];
  for (const p of players) {
    if (!p.inPosition || p.special !== null) continue;
    if (manager.nationId !== null && p.nation.id === manager.nationId) {
      if (tierPoints(p.nation.count - 1, ruleset.thresholds.nation) < p.nation.points) {
        nationRaised.push(p.slotId);
      }
    }
    if (manager.leagueId !== null && p.league.id === manager.leagueId) {
      const unchanged =
        tierPoints(p.league.count - 1, ruleset.thresholds.league) === p.league.points;
      if (unchanged && p.points < ruleset.maxPlayerChemistry) leagueFlat.push(p.slotId);
    }
  }
  const out: string[] = [];
  if (nationRaised.length > 0) {
    out.push(
      `Manager's nation increment raises a nation tier (slots ${nationRaised.join(", ")}); ` +
        "this case has not been observed in-game yet.",
    );
  }
  if (leagueFlat.length > 0) {
    out.push(
      `Manager shares a league without raising its tier (slots ${leagueFlat.join(", ")}); ` +
        "a flat +1-for-league reading would differ and has not been excluded in-game.",
    );
  }
  return out;
}

export function describeCard(card: ChemistryCard): string {
  return card.itemId === null ? "observed record" : `item ${String(card.itemId)}`;
}

/** Squad-level assumptions that could change the result. */
function squadAssumptions(
  contributors: readonly ChemistryCard[],
  options: ChemistryOptions,
  groupOf: (id: number | null) => number | null,
): string[] {
  const out: string[] = [];

  // Men's/women's affiliation: a hidden club link needs an unmapped club on
  // each side (two different gender codes). Verified groups are complete pairs.
  const mapped = new Set((options.affiliations ?? []).flat());
  const unmappedByGender = new Map<number, Set<number>>();
  for (const c of contributors) {
    if (c.genderCode === null || c.clubId === null || mapped.has(c.clubId)) continue;
    const set = unmappedByGender.get(c.genderCode) ?? new Set<number>();
    set.add(c.clubId);
    unmappedByGender.set(c.genderCode, set);
  }
  if (unmappedByGender.size > 1) {
    const clubs = [...unmappedByGender.values()].flatMap((set) => [...set]).sort((x, y) => x - y);
    out.push(
      "Starters have different gender codes; affiliated men's/women's clubs would link through club, " +
        `but no verified affiliation covers clubs ${clubs.join(", ")}, so any such links are not counted.`,
    );
  }

  // Special cards' own club contribution is an assumption; it matters only
  // when a standard (or unknown) starter shares that club.
  const specials = contributors.filter((c) =>
    ["icon", "hero", "hall-of-fut"].includes(c.profile.classification),
  );
  const others = contributors.filter((c) => !specials.includes(c));
  for (const s of specials) {
    const g = groupOf(s.clubId);
    if (g !== null && others.some((o) => groupOf(o.clubId) === g)) {
      out.push(
        `A ${s.profile.classification} shares club ${String(g)} with other starters; its club contribution ` +
          "(+1, like a standard card) is an assumption no source confirms.",
      );
    }
  }

  // Observed records carry only what the user recorded.
  const observed = contributors.filter((c) => c.origin === "observed");
  if (observed.length > 0) {
    out.push(
      `${String(observed.length)} starter(s) are manually observed records, not snapshot cards; ` +
        "their club/league/nation values are as recorded, and unknown values are not counted.",
    );
  }

  // Custom boosts are user-declared, not verified rules.
  const boosted = contributors.filter((c) => c.profile.classification === "custom-boost");
  if (boosted.length > 0) {
    out.push(`${String(boosted.length)} starter(s) use user-declared boosted contributions.`);
  }
  return out;
}
