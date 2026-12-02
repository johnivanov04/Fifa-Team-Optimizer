/**
 * Synthetic, anonymized EA club records for tests.
 *
 * The shape mirrors real EA responses, but every ID, price and attribute is
 * invented. No value is copied from a real club.
 */

export type RawRecord = Record<string, unknown>;

let nextId = 1_000_000_001;

/** A plain base-version outfield card with every field EA normally sends. */
export function rawOutfielder(overrides: RawRecord = {}): RawRecord {
  const id = nextId++;
  return {
    id,
    timestamp: 1_700_000_000,
    formation: "f442",
    untradeable: false,
    assetId: 900_001,
    rating: 84,
    itemType: "player",
    resourceId: 900_001,
    owners: 1,
    discardValue: 600,
    untradableDiscardValue: 600,
    itemState: "free",
    cardsubtypeid: 2,
    lastSalePrice: 0,
    injuryType: "none",
    injuryGames: 0,
    preferredPosition: "CM",
    contract: 7,
    teamid: 5001,
    rareflag: 0,
    playStyle: 250,
    leagueId: 6001,
    assists: 0,
    lifetimeAssists: 0,
    loyaltyBonus: 1,
    pile: 7,
    nation: 7001,
    marketDataMinPrice: 500,
    marketDataMaxPrice: 10_000,
    resourceGameYear: 2027,
    guidAssetId: "00000000-0000-4000-8000-000000000001",
    attributeArray: [70, 71, 82, 80, 65, 72],
    statsArray: [0, 0, 0, 0, 0],
    lifetimeStatsArray: [0, 0, 0, 0, 0],
    skillmoves: 2,
    weakfootabilitytypecode: 3,
    preferredfoot: 1,
    rankId: 0,
    marketAverage: 1500,
    possiblePositions: ["CM", "CDM"],
    gender: 0,
    baseTraits: [3, 7],
    iconTraits: [12],
    plusRoles: [20],
    plusPlusRoles: [131],
    gradingScore: 2000,
    isCollected: true,
    ...overrides,
  };
}

/** A special (alternate-version) card: resourceId differs from assetId. */
export function rawSpecialCard(overrides: RawRecord = {}): RawRecord {
  return rawOutfielder({
    assetId: 900_002,
    resourceId: 900_002 + 50_331_648,
    rating: 89,
    rareflag: 33,
    cardsubtypeid: 1,
    untradeable: true,
    preferredPosition: "RW",
    possiblePositions: ["RW", "RM", "ST", "LW"],
    plusRoles: undefined,
    plusPlusRoles: [101, 102, 103, 104],
    ...overrides,
  });
}

export function rawGoalkeeper(overrides: RawRecord = {}): RawRecord {
  return rawOutfielder({
    assetId: 900_003,
    resourceId: 900_003,
    rating: 86,
    preferredPosition: "GK",
    possiblePositions: ["GK"],
    playStyle: 273,
    skillmoves: 0,
    attributeArray: [85, 83, 75, 87, 50, 84],
    baseTraits: [30],
    iconTraits: undefined,
    plusRoles: undefined,
    plusPlusRoles: [145],
    ...overrides,
  });
}

export function rawMatchLoan(matches: number, overrides: RawRecord = {}): RawRecord {
  const card = rawOutfielder({
    assetId: 900_004,
    resourceId: 900_004,
    untradeable: true,
    loans: matches,
    loansInfo: { loanType: "MATCH_LOAN", loanValue: matches },
    ...overrides,
  });
  delete card["isCollected"];
  return card;
}

export function rawTimeLimitedLoan(expiresAt: number, overrides: RawRecord = {}): RawRecord {
  const card = rawOutfielder({
    assetId: 900_005,
    resourceId: 900_005,
    untradeable: true,
    loansInfo: { loanType: "USER_TIME_LIMIT_LOAN", loanValue: expiresAt },
    ...overrides,
  });
  delete card["isCollected"];
  return card;
}

/** Removes keys whose value is `undefined` (mimics EA omitting fields). */
export function compact(record: RawRecord): RawRecord {
  return Object.fromEntries(Object.entries(record).filter(([, v]) => v !== undefined));
}

export function clubDoc(...items: unknown[]): { itemData: unknown[] } {
  return { itemData: items.map((i) => (isRecord(i) ? compact(i) : i)) };
}

function isRecord(v: unknown): v is RawRecord {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
