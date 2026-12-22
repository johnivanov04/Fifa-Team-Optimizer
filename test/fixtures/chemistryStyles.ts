/**
 * Synthetic chemistry-style data for tests. Every id, name and boost is
 * invented (not the provider's table, which stays local and git-ignored).
 * Boosts are deliberately NOT proportional to chemistry, so nothing can pass
 * by assuming 1×/2×/3× scaling.
 */
import { convertChemistryStyles } from "../../src/metadata/datafluxor/chemistryStyles.js";
import type { ChemistryStyleTable } from "../../src/scoring/chemistryStyles.js";

export const STRIKER = 901;
export const WALL = 902;
export const ALL_ROUND = 903;
export const GLOVE = 950;

const OUTFIELD_KEYS = [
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
];
const all = (v: number) => Object.fromEntries(OUTFIELD_KEYS.map((k) => [k, v]));

/** A provider-shaped response body (`{ success, data }`). */
export function syntheticStylesBody(): Record<string, unknown> {
  return {
    success: true,
    credit_cost: 1,
    data: {
      game: "test",
      max_attribute: 99,
      updated_at: "2026-01-01T00:00:00Z",
      version: 7,
      chemistry_styles: [
        {
          ea_id: STRIKER,
          name: "Striker Kit",
          slug: "striker-kit",
          type: "outfield",
          boosts: {
            "1": { finishing: 1, shot_power: 1, positioning: 1 },
            "2": { finishing: 3, shot_power: 2, positioning: 2 },
            "3": { finishing: 4, shot_power: 3, positioning: 3 },
          },
        },
        {
          ea_id: WALL,
          name: "Wall Kit",
          slug: "wall-kit",
          type: "outfield",
          boosts: {
            "1": { defensive_awareness: 1, standing_tackle: 1, strength: 1 },
            "2": { defensive_awareness: 2, standing_tackle: 2, strength: 2 },
            "3": { defensive_awareness: 3, standing_tackle: 3, strength: 3, jumping: 2 },
          },
        },
        {
          ea_id: ALL_ROUND,
          name: "All Round",
          slug: "all-round",
          type: "outfield",
          boosts: { "1": all(1), "2": all(2), "3": all(3) },
        },
        {
          ea_id: GLOVE,
          name: "Glove Kit",
          slug: "glove-kit",
          type: "goalkeeper",
          boosts: {
            "1": { gk_diving: 2, gk_handling: 1, acceleration: 1 },
            "2": { gk_diving: 4, gk_handling: 2, acceleration: 2 },
            "3": { gk_diving: 6, gk_handling: 3, acceleration: 3 },
          },
        },
      ],
    },
  };
}

export function syntheticStyleTable(): ChemistryStyleTable {
  const r = convertChemistryStyles(syntheticStylesBody(), "2026-01-02T00:00:00.000Z");
  if (!r.ok) throw new Error(`synthetic table rejected: ${r.problems.join("; ")}`);
  return r.table;
}

export const REACH = 951;
export const WALL_TWIN = 904;

/**
 * The synthetic table plus a second goalkeeper style (so goalkeepers have a
 * real choice) and an outfield style with exactly Wall Kit's boosts (so ties
 * and the tie-break are exercised).
 */
export function richStyleTable(): ChemistryStyleTable {
  const body = syntheticStylesBody() as {
    data: { chemistry_styles: Record<string, unknown>[] };
  };
  const wall = body.data.chemistry_styles.find((s) => s["ea_id"] === WALL);
  body.data.chemistry_styles.push(
    { ...wall, ea_id: WALL_TWIN, name: "Wall Twin", slug: "wall-twin" },
    {
      ea_id: REACH,
      name: "Reach Kit",
      slug: "reach-kit",
      type: "goalkeeper",
      boosts: {
        "1": { gk_reflexes: 1, gk_positioning: 1 },
        "2": { gk_reflexes: 3, gk_positioning: 2 },
        "3": { gk_reflexes: 5, gk_positioning: 2, gk_kicking: 1 },
      },
    },
  );
  const r = convertChemistryStyles(body, "2026-01-02T00:00:00.000Z");
  if (!r.ok) throw new Error(`synthetic table rejected: ${r.problems.join("; ")}`);
  return r.table;
}
