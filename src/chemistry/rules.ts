/**
 * Versioned chemistry rulesets. See docs/chemistry-rules.md for sources.
 *
 * FC27_RULESET status: special-card rules are official (EA Launch Update Pitch
 * Notes, 14 Sep 2026). Thresholds, manager, out-of-position and substitute
 * rules are community-documented and not yet validated in-game.
 */
import type { ChemistryRuleset, ProfileRule } from "./types.js";

const STANDARD: ProfileRule = {
  fullChemistryInPosition: false,
  club: 1,
  nation: 1,
  league: { mode: "own", amount: 1 },
};

const EA_LAUNCH_NOTES =
  "EA, Pitch Notes: FC 27 Launch Update (14 Sep 2026), https://www.ea.com/games/ea-sports-fc/fc-27/news/pitch-notes-fc27-launch-update";
const FIFPLAY = "FIFPlay, FC 27 Chemistry, https://www.fifplay.com/fc-27-chemistry/";
const TIMESAVER =
  "Timesaver.gg, FC 27 chemistry explained (15 Sep 2026), https://timesaver.gg/blog/fc-27-chemistry-explained-icon-hero-link-changes";
const EA_FIFA23 =
  "EA, FIFA 23 FUT Chemistry Pitch Notes (reported via search summary; page now redirects)";

export const FC27_RULESET: ChemistryRuleset = {
  id: "fc27",
  version: "2026-12-05",
  gameYear: 27,
  thresholds: { club: [2, 4, 7], nation: [2, 5, 8], league: [3, 5, 8] },
  maxPlayerChemistry: 3,
  managerMode: "threshold-count",
  alternativeManagerMode: "direct-point",
  profiles: {
    standard: STANDARD,
    icon: {
      fullChemistryInPosition: true,
      club: 1,
      nation: 1,
      league: { mode: "every-league", amount: 1 },
    },
    hero: { fullChemistryInPosition: true, club: 1, nation: 1, league: { mode: "own", amount: 1 } },
    "hall-of-fut": {
      fullChemistryInPosition: true,
      club: 1,
      nation: 1,
      league: { mode: "own", amount: 1 },
    },
  },
  evidence: [
    {
      id: "thresholds",
      statement:
        "Club 2/4/7, Nation 2/5/8, League 3/5/8 players for 1/2/3 points; the player counts himself.",
      level: "community",
      source: `${FIFPLAY}; ${TIMESAVER} (says carried over from FC 26). No FC 27 EA statement found.`,
      disputed: false,
    },
    {
      id: "player-range",
      statement:
        "Individual chemistry 0-3; squad chemistry is the sum over the starting XI (max 33).",
      level: "community",
      source: FIFPLAY,
      disputed: false,
    },
    {
      id: "out-of-position",
      statement:
        "A player outside his eligible positions gets 0 chemistry and adds nothing to club/league/nation counts.",
      level: "community",
      source: FIFPLAY,
      disputed: false,
    },
    {
      id: "substitutes",
      statement:
        "Only the starting XI counts; substitutes and reserves neither receive nor give chemistry.",
      level: "community",
      source: `${FIFPLAY}; ${TIMESAVER}`,
      disputed: false,
    },
    {
      id: "manager",
      statement:
        "threshold-count: the manager adds one increment to the nation and league counts (EA FIFA 23 wording). " +
        "direct-point: starters sharing the manager's nation or league get +1, capped at +1 (FC 27 community guides).",
      level: "community",
      source: `${EA_FIFA23}; ${FIFPLAY}; ${TIMESAVER}`,
      disputed: true,
    },
    {
      id: "icon",
      statement:
        "ICONs get full chemistry in position, give +1 League to every League, and +1 Nation (reduced from +2).",
      level: "official",
      source: EA_LAUNCH_NOTES,
      disputed: false,
    },
    {
      id: "hero",
      statement:
        "Heroes get full chemistry in position, +1 League (reduced from +2) and +1 Nation.",
      level: "official",
      source: EA_LAUNCH_NOTES,
      disputed: false,
    },
    {
      id: "hall-of-fut",
      statement: "Hall of FUT items follow the same chemistry rules as Heroes.",
      level: "official",
      source: EA_LAUNCH_NOTES,
      disputed: false,
    },
    {
      id: "special-club",
      statement:
        "ICON / Hero / Hall of FUT items contribute +1 to their own club count like standard cards.",
      level: "assumption",
      source:
        "Not covered by any source found. Matters only if a standard starter shares their club ID.",
      disputed: false,
    },
    {
      id: "boosted-campaign",
      statement:
        "Some campaign / special items receive boosted chemistry; which ones and by how much is not published.",
      level: "official",
      source: `${EA_LAUNCH_NOTES} ("more selective about when Campaign Items … receive boosted Chemistry")`,
      disputed: false,
    },
    {
      id: "affiliated-clubs",
      statement:
        "Players of affiliated men's and women's clubs link through club (and nation), never league.",
      level: "community",
      source: `${FIFPLAY}; ${TIMESAVER}. No verified club-ID pairs exist.`,
      disputed: false,
    },
  ],
};

export const RULESETS: Readonly<Record<string, ChemistryRuleset>> = {
  [FC27_RULESET.id]: FC27_RULESET,
};

/** Points earned for a count: the number of thresholds reached. */
export function tierPoints(count: number, thresholds: readonly number[]): number {
  let points = 0;
  for (const t of thresholds) if (count >= t) points++;
  return points;
}

/** Validates a ruleset's internal consistency; returns a list of problems. */
export function checkRuleset(r: ChemistryRuleset): string[] {
  const problems: string[] = [];
  for (const [kind, list] of Object.entries(r.thresholds)) {
    if (list.length === 0) problems.push(`${kind} thresholds are empty`);
    for (let i = 0; i < list.length; i++) {
      const t = list[i] ?? 0;
      if (!Number.isInteger(t) || t < 1)
        problems.push(`${kind} threshold ${String(t)} is not a positive integer`);
      if (i > 0 && t <= (list[i - 1] ?? 0))
        problems.push(`${kind} thresholds are not strictly ascending`);
    }
  }
  if (r.alternativeManagerMode === r.managerMode)
    problems.push("alternative manager mode equals the primary mode");
  return problems;
}
