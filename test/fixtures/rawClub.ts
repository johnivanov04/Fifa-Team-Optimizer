/**
 * Synthetic raw EA club documents (the import file format) for server and
 * browser tests. Every ID and value is invented and deterministic.
 */
import { clubDoc, rawGoalkeeper, rawOutfielder, type RawRecord } from "./builders.js";
import { rng } from "./optimizer.js";

const ROLES: [string, string[], [number, number, number, number, number, number]][] = [
  ["GK", ["GK"], [84, 82, 76, 86, 55, 83]],
  ["CB", ["CB", "CDM"], [74, 48, 68, 70, 86, 84]],
  ["CB", ["CB"], [70, 45, 64, 66, 84, 86]],
  ["LB", ["LB", "LM", "LWB"], [86, 60, 76, 80, 78, 74]],
  ["RB", ["RB", "RM", "RWB"], [86, 60, 76, 80, 78, 74]],
  ["CDM", ["CDM", "CM"], [72, 68, 80, 78, 82, 82]],
  ["CM", ["CM", "CDM", "CAM"], [78, 76, 86, 84, 70, 76]],
  ["CAM", ["CAM", "CM", "ST"], [84, 84, 86, 88, 52, 70]],
  ["LW", ["LW", "LM", "ST"], [92, 82, 80, 88, 40, 70]],
  ["RW", ["RW", "RM", "ST"], [92, 82, 80, 88, 40, 70]],
  ["ST", ["ST", "CF"], [88, 88, 72, 84, 40, 80]],
];

const LEAGUES = [6101, 6102, 6103, 6104];
const NATIONS = [7101, 7102, 7103, 7104, 7105, 7106, 7107, 7108];

export interface RawClubOptions {
  readonly size?: number;
  readonly seed?: number;
  /** Number of match-loan cards included. */
  readonly loans?: number;
}

/** A synthetic club export. Item IDs start at 3_100_000_001. */
export function syntheticRawClub(options: RawClubOptions = {}): { itemData: unknown[] } {
  const size = options.size ?? 60;
  const rand = rng(options.seed ?? 7);
  const loans = options.loans ?? 2;
  const items: RawRecord[] = [];
  for (let i = 0; i < size; i++) {
    const role = ROLES[i % ROLES.length] ?? ROLES[0];
    if (!role) throw new Error("no roles");
    const [pos, possible, shape] = role;
    const league = LEAGUES[Math.floor(rand() * LEAGUES.length)] ?? 6101;
    const club = league * 10 + Math.floor(rand() * 5);
    const nation = NATIONS[Math.floor(rand() * NATIONS.length)] ?? 7101;
    const bump = Math.floor(rand() * 12) - 4;
    const attrs = shape.map((v) =>
      Math.max(30, Math.min(99, v + bump + Math.floor(rand() * 6) - 3)),
    );
    const rating = Math.max(60, Math.min(95, Math.round(attrs.reduce((a, b) => a + b, 0) / 6) + 4));
    const assetId = 810_001 + i;
    const special = i % 9 === 4;
    const base: RawRecord = {
      id: 3_100_000_001 + i,
      assetId,
      resourceId: special ? assetId + 50_331_648 : assetId,
      rating,
      preferredPosition: pos,
      possiblePositions: possible,
      teamid: club,
      leagueId: league,
      nation,
      attributeArray: attrs,
      untradeable: i % 3 === 0,
      rareflag: special ? 3 : 1,
      guidAssetId: null,
    };
    let card = pos === "GK" ? rawGoalkeeper(base) : rawOutfielder(base);
    if (i >= size - loans) {
      card = {
        ...card,
        untradeable: true,
        loans: 5,
        loansInfo: { loanType: "MATCH_LOAN", loanValue: 5 },
      };
      delete card["isCollected"];
    }
    items.push(card);
  }
  return clubDoc(...items);
}
