/**
 * Synthetic DataFluxor FUT Data API responses, shaped after the documented
 * response schema (OpenAPI 1.4.0). Every name, id and value is invented. No
 * real provider response is stored in the repository.
 *
 * `dfCard(n)` describes the same card as the synthetic owned `card(n)` from
 * fixtures/sync.ts (EA resourceId = assetId = 800000 + n). Provider card ids
 * (`card_id`) use a different range on purpose, so tests can prove they never
 * leak into EA-keyed metadata.
 */
type Doc = Record<string, unknown>;

export const PROVIDER_CARD_ID_BASE = 5_000_000;

/** Provider PlayStyle ids: deliberately NOT the owned card's EA trait codes (3, 7 / 12). */
export const SYNTHETIC_PLAYSTYLES = {
  base: [
    { id: 901, name: "Synthetic Style A" },
    { id: 902, name: "Synthetic Style B" },
  ],
  plus: [{ id: 903, name: "Synthetic Style C" }],
};

export function outfieldDetailedStats(value = 70): Doc {
  return Object.fromEntries(
    [
      "acceleration",
      "sprint_speed",
      "positioning",
      "finishing",
      "shot_power",
      "long_shots",
      "volleys",
      "penalties",
      "vision",
      "crossing",
      "fk_accuracy",
      "short_passing",
      "long_passing",
      "curve",
      "agility",
      "balance",
      "reactions",
      "ball_control",
      "dribbling",
      "composure",
      "interceptions",
      "heading_accuracy",
      "defensive_awareness",
      "standing_tackle",
      "sliding_tackle",
      "jumping",
      "stamina",
      "strength",
      "aggression",
    ].map((k, i) => [k, value + (i % 10)]),
  );
}

export function dfDetails(overrides: Doc = {}): Doc {
  return {
    accelerate_type: "CONTROLLED",
    age: 27,
    detailed_stats: outfieldDetailedStats(),
    play_styles: SYNTHETIC_PLAYSTYLES.base,
    play_styles_plus: SYNTHETIC_PLAYSTYLES.plus,
    roles_plus: [{ id: 20 }],
    roles_plus_plus: [{ id: 131, name: "Synthetic Role" }],
    ...overrides,
  };
}

/** A list/search record (no alt_positions) matching owned card(n). */
export function dfCard(n: number, overrides: Doc = {}): Doc {
  return {
    game: "fc27",
    year: 27,
    card_id: PROVIDER_CARD_ID_BASE + n,
    ea_id: 800_000 + n,
    player_id: 800_000 + n,
    name: `Synthetic Player ${n}`,
    short_name: `S. Player${n}`,
    rating: 84,
    position: "CM",
    role_plus: "++",
    rarity_id: 0,
    rarity: "gold",
    rarity_name: "Gold",
    rarity_group: "gold",
    holo: false,
    nation: "Synthetic Nation",
    league: "Synthetic League",
    club: "Synthetic Club",
    nation_id: 7001,
    league_id: 6001,
    club_id: 5001,
    stats: { pac: 70, sho: 71, pas: 82, dri: 80, def: 65, phy: 72 },
    skills: 3,
    weak_foot: 3,
    foot: "R",
    height_cm: 181,
    accelerate: "Controlled",
    in_game: true,
    replaced: false,
    replaced_by: 0,
    // Documented fields the adapter must never copy (prices, artwork).
    assets: ["face", "club"],
    has_image: true,
    image_url: "synthetic-artwork-reference",
    price: { value: 1234 },
    prices: { console: 1234 },
    quotes: { console: { availability: "listed" } },
    details: dfDetails(),
    ...overrides,
  };
}

/** A goalkeeper record: GK face keys and the five goalkeeping detailed attributes. */
export function dfGoalkeeper(n: number, overrides: Doc = {}): Doc {
  return dfCard(n, {
    position: "GK",
    rating: 86,
    stats: { div: 85, han: 83, kic: 75, ref: 87, spd: 50, pos: 84 },
    details: dfDetails({
      detailed_stats: {
        gk_diving: 85,
        gk_handling: 83,
        gk_kicking: 75,
        gk_positioning: 84,
        gk_reflexes: 87,
      },
      play_styles: [{ id: 928, name: "Synthetic Keeper Style" }],
      play_styles_plus: [],
      roles_plus: [],
      roles_plus_plus: [{ id: 145 }],
    }),
    ...overrides,
  });
}

/** The single-card endpoint adds alternate positions. */
export function dfDetailRecord(n: number, overrides: Doc = {}): Doc {
  return dfCard(n, { alt_positions: ["CDM"], slug: `synthetic-${n}`, ...overrides });
}

export function dfPage(cards: readonly Doc[], opts: { total?: number; offset?: number } = {}): Doc {
  return {
    success: true,
    credit_cost: 1,
    latency_ms: 10,
    timestamp: "2026-12-15T00:00:00Z",
    data: {
      cards,
      total: opts.total ?? cards.length,
      offset: opts.offset ?? 0,
      limit: 100,
      quote_contract: 3,
    },
  };
}

export function dfDetailEnvelope(card: Doc): Doc {
  return { success: true, credit_cost: 1, data: card };
}

export function dfPrices(items: readonly { ea_id: number; card_id: number }[]): Doc {
  return { success: true, credit_cost: 1, data: { items, unresolved: [] } };
}

/** A complete grant restricted to synthetic fixtures. Never valid for real imports. */
export function fixtureLicense(overrides: Doc = {}): Doc {
  return {
    provider: "datafluxor",
    status: "granted",
    licensor: "Synthetic Licensor",
    documentRef: "synthetic test grant",
    recordedAt: "2026-01-01",
    grantedAt: "2026-01-01",
    scopes: ["api-access", "local-storage", "derived-metrics"],
    dataProvenance: "Synthetic fixtures written for tests",
    licenseSummary: "Synthetic test data only",
    confirmedByUser: true,
    fixtureOnly: true,
    ...overrides,
  };
}
