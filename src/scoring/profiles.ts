/**
 * Versioned scoring profiles.
 *
 * ALL WEIGHTS AND BONUS SIZES ARE SUBJECTIVE STARTING HYPOTHESES. They are
 * informed by EA's FC 27 notes and community observation (docs/meta-scoring.md)
 * but have not been fitted to measured gameplay outcomes.
 */
import { DETAILED_ATTRIBUTES } from "../metadata/model.js";
import {
  GOALKEEPER_FACE,
  OUTFIELD_FACE,
  SCORING_POSITIONS,
  type DetailedWeights,
  type FaceAttribute,
  type FaceWeights,
  type PositionScoringProfile,
  type ScoringAssumption,
  type ScoringPosition,
  type ScoringProfile,
  type TacticalRoleProfile,
} from "./types.js";

export const SCORING_PROFILE_VERSION = "2026-12-06";

// --- face weights (balanced) --------------------------------------------------------
// Order: pace, shooting, passing, dribbling, defending, physical (GK: diving,
// handling, kicking, reflexes, speed, positioning).

const o = (
  pac: number,
  sho: number,
  pas: number,
  dri: number,
  def: number,
  phy: number,
): FaceWeights => ({
  pace: pac,
  shooting: sho,
  passing: pas,
  dribbling: dri,
  defending: def,
  physical: phy,
});

const FACE: Readonly<Record<ScoringPosition, FaceWeights>> = {
  GK: { diving: 0.25, handling: 0.15, kicking: 0.05, reflexes: 0.3, speed: 0.05, positioning: 0.2 },
  CB: o(0.2, 0, 0.1, 0.05, 0.4, 0.25),
  LB: o(0.25, 0, 0.2, 0.15, 0.25, 0.15),
  RB: o(0.25, 0, 0.2, 0.15, 0.25, 0.15),
  LWB: o(0.25, 0, 0.2, 0.2, 0.2, 0.15),
  RWB: o(0.25, 0, 0.2, 0.2, 0.2, 0.15),
  CDM: o(0.1, 0, 0.25, 0.1, 0.35, 0.2),
  CM: o(0.1, 0.1, 0.3, 0.25, 0.15, 0.1),
  CAM: o(0.1, 0.25, 0.3, 0.3, 0, 0.05),
  LM: o(0.25, 0.15, 0.25, 0.25, 0.05, 0.05),
  RM: o(0.25, 0.15, 0.25, 0.25, 0.05, 0.05),
  LW: o(0.3, 0.2, 0.15, 0.3, 0, 0.05),
  RW: o(0.3, 0.2, 0.15, 0.3, 0, 0.05),
  CF: o(0.15, 0.3, 0.2, 0.3, 0, 0.05),
  ST: o(0.25, 0.4, 0.05, 0.2, 0, 0.1),
};

// --- detailed weights (used only with verified detailed attributes) ----------------

const DETAILED: Readonly<Record<string, DetailedWeights>> = {
  GK: {
    gkDiving: 0.22,
    gkReflexes: 0.26,
    gkHandling: 0.14,
    gkPositioning: 0.2,
    gkKicking: 0.07,
    reactions: 0.07,
    sprintSpeed: 0.04,
  },
  CB: {
    defensiveAwareness: 0.2,
    standingTackle: 0.16,
    slidingTackle: 0.08,
    interceptions: 0.12,
    strength: 0.1,
    jumping: 0.06,
    headingAccuracy: 0.06,
    aggression: 0.04,
    sprintSpeed: 0.08,
    acceleration: 0.05,
    reactions: 0.05,
  },
  FB: {
    sprintSpeed: 0.12,
    acceleration: 0.12,
    defensiveAwareness: 0.12,
    standingTackle: 0.1,
    interceptions: 0.08,
    slidingTackle: 0.05,
    stamina: 0.08,
    crossing: 0.08,
    shortPassing: 0.07,
    dribbling: 0.05,
    ballControl: 0.05,
    strength: 0.04,
    reactions: 0.04,
  },
  CDM: {
    defensiveAwareness: 0.16,
    interceptions: 0.16,
    standingTackle: 0.14,
    shortPassing: 0.1,
    longPassing: 0.06,
    strength: 0.08,
    stamina: 0.06,
    aggression: 0.06,
    reactions: 0.06,
    composure: 0.06,
    sprintSpeed: 0.03,
    slidingTackle: 0.03,
  },
  CM: {
    shortPassing: 0.16,
    longPassing: 0.1,
    vision: 0.1,
    ballControl: 0.1,
    dribbling: 0.06,
    reactions: 0.08,
    composure: 0.06,
    interceptions: 0.08,
    defensiveAwareness: 0.06,
    stamina: 0.08,
    standingTackle: 0.04,
    longShots: 0.04,
    acceleration: 0.04,
  },
  CAM: {
    vision: 0.14,
    shortPassing: 0.14,
    ballControl: 0.12,
    dribbling: 0.12,
    composure: 0.08,
    agility: 0.06,
    finishing: 0.08,
    longShots: 0.08,
    reactions: 0.08,
    acceleration: 0.05,
    longPassing: 0.05,
  },
  WIDE: {
    acceleration: 0.15,
    sprintSpeed: 0.12,
    agility: 0.08,
    dribbling: 0.14,
    ballControl: 0.12,
    crossing: 0.07,
    finishing: 0.08,
    shortPassing: 0.06,
    composure: 0.05,
    reactions: 0.06,
    balance: 0.04,
    vision: 0.03,
  },
  FWD: {
    finishing: 0.22,
    positioning: 0.12,
    shotPower: 0.08,
    composure: 0.08,
    acceleration: 0.12,
    sprintSpeed: 0.1,
    ballControl: 0.07,
    reactions: 0.08,
    strength: 0.05,
    headingAccuracy: 0.04,
    dribbling: 0.04,
  },
};

// --- PlayStyle bonuses (labels from EA's FC 27 PlayStyles list) ----------------------

const PS: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  GK: {
    "Far Reach": 1.5,
    Footwork: 1,
    "Cross Claimer": 1,
    Deflector: 1,
    "1v1 Close Down": 1,
    "Far Throw": 0.5,
  },
  CB: {
    Anticipate: 1.5,
    Intercept: 1.5,
    Block: 1,
    "Aerial Fortress": 1,
    Bruiser: 1,
    Jockey: 1,
    "Slide Tackle": 0.5,
    Enforcer: 0.5,
    "Quick Step": 0.5,
  },
  FB: {
    Jockey: 1,
    Intercept: 1,
    Anticipate: 1,
    "Whipped Pass": 1,
    "Quick Step": 1,
    Relentless: 1,
    Rapid: 0.5,
    "Slide Tackle": 0.5,
  },
  CDM: {
    Intercept: 1.5,
    Anticipate: 1.5,
    Bruiser: 1,
    "Press Proven": 1,
    Relentless: 1,
    Block: 0.5,
    Enforcer: 0.5,
    "Pinged Pass": 0.5,
    "Long Ball Pass": 0.5,
    Jockey: 0.5,
    "Slide Tackle": 0.5,
  },
  CM: {
    "Tiki Taka": 1,
    "Incisive Pass": 1,
    "Pinged Pass": 1,
    "Press Proven": 1,
    Intercept: 1,
    Relentless: 1,
    "Long Ball Pass": 0.5,
    Technical: 0.5,
    Anticipate: 0.5,
    Inventive: 0.5,
  },
  CAM: {
    "Incisive Pass": 1.5,
    Technical: 1.5,
    "Tiki Taka": 1,
    "First Touch": 1,
    "Finesse Shot": 1,
    "Press Proven": 1,
    Inventive: 1,
    "Quick Step": 0.5,
    Rapid: 0.5,
  },
  WIDE: {
    "Quick Step": 1.5,
    Rapid: 1.5,
    Technical: 1.5,
    "Finesse Shot": 1,
    "Whipped Pass": 1,
    Trickster: 0.5,
    "First Touch": 0.5,
    "Incisive Pass": 0.5,
    "Low Driven Shot": 0.5,
    Gamechanger: 0.5,
  },
  FWD: {
    "Finesse Shot": 1.5,
    "Quick Step": 1.5,
    "Low Driven Shot": 1,
    "Precision Header": 1,
    Rapid: 1,
    Technical: 1,
    "First Touch": 1,
    Gamechanger: 1,
    "Chip Shot": 0.5,
    Acrobatic: 0.5,
    "Press Proven": 0.5,
    Trickster: 0.5,
    Bruiser: 0.5,
  },
};

// --- tactical roles (names per community FC 27 role lists; not verified) -----------

const r = (id: string, name: string, faceMultipliers: FaceWeights = {}): TacticalRoleProfile => ({
  id,
  name,
  faceMultipliers,
});

const ROLES: Readonly<Record<string, readonly TacticalRoleProfile[]>> = {
  GK: [
    r("goalkeeper", "Goalkeeper"),
    r("sweeper-keeper", "Sweeper Keeper", { speed: 1.5, kicking: 1.3 }),
  ],
  CB: [
    r("defender", "Defender"),
    r("stopper", "Stopper", { defending: 1.2, physical: 1.2 }),
    r("ball-playing-defender", "Ball-Playing Defender", { passing: 1.6 }),
  ],
  FB: [
    r("fullback", "Fullback"),
    r("wingback", "Wingback", { pace: 1.2, dribbling: 1.2, defending: 0.85 }),
    r("falseback", "Falseback", { passing: 1.3, defending: 1.1, pace: 0.85 }),
  ],
  WB: [
    r("wingback", "Wingback"),
    r("attacking-wingback", "Attacking Wingback", { dribbling: 1.3, defending: 0.8 }),
  ],
  CDM: [
    r("holding", "Holding"),
    r("deep-lying-playmaker", "Deep-Lying Playmaker", { passing: 1.4 }),
    r("centre-half", "Centre-Half", { defending: 1.2, physical: 1.2 }),
  ],
  CM: [
    r("box-to-box", "Box-to-Box"),
    r("playmaker", "Playmaker", { passing: 1.3, dribbling: 1.1 }),
    r("holding", "Holding", { defending: 1.4 }),
  ],
  CAM: [
    r("playmaker", "Playmaker"),
    r("shadow-striker", "Shadow Striker", { shooting: 1.4, pace: 1.1 }),
  ],
  WM: [
    r("winger", "Winger"),
    r("wide-midfielder", "Wide Midfielder", { defending: 1.6, passing: 1.1 }),
  ],
  WF: [r("winger", "Winger"), r("inside-forward", "Inside Forward", { shooting: 1.4 })],
  CF: [
    r("false-9", "False 9"),
    r("shadow-striker", "Shadow Striker", { shooting: 1.3, pace: 1.1 }),
  ],
  ST: [
    r("advanced-forward", "Advanced Forward"),
    r("poacher", "Poacher", { shooting: 1.3, pace: 1.1 }),
    r("target-forward", "Target Forward", { physical: 1.6 }),
  ],
};

const GROUP: Readonly<Record<ScoringPosition, { detailed: string; ps: string; roles: string }>> = {
  GK: { detailed: "GK", ps: "GK", roles: "GK" },
  CB: { detailed: "CB", ps: "CB", roles: "CB" },
  LB: { detailed: "FB", ps: "FB", roles: "FB" },
  RB: { detailed: "FB", ps: "FB", roles: "FB" },
  LWB: { detailed: "FB", ps: "FB", roles: "WB" },
  RWB: { detailed: "FB", ps: "FB", roles: "WB" },
  CDM: { detailed: "CDM", ps: "CDM", roles: "CDM" },
  CM: { detailed: "CM", ps: "CM", roles: "CM" },
  CAM: { detailed: "CAM", ps: "CAM", roles: "CAM" },
  LM: { detailed: "WIDE", ps: "WIDE", roles: "WM" },
  RM: { detailed: "WIDE", ps: "WIDE", roles: "WM" },
  LW: { detailed: "WIDE", ps: "WIDE", roles: "WF" },
  RW: { detailed: "WIDE", ps: "WIDE", roles: "WF" },
  CF: { detailed: "FWD", ps: "FWD", roles: "CF" },
  ST: { detailed: "FWD", ps: "FWD", roles: "ST" },
};

const ATTACKING = new Set<ScoringPosition>(["CAM", "LM", "RM", "LW", "RW", "CF", "ST"]);
const WEAK_FOOT = new Set<ScoringPosition>(["CM", "CAM", "LM", "RM", "LW", "RW", "CF", "ST"]);
const HEIGHT = new Set<ScoringPosition>(["GK", "CB", "ST"]);

export const BASE_ASSUMPTIONS: readonly ScoringAssumption[] = [
  {
    id: "weights-subjective",
    kind: "subjective",
    statement:
      "Position weights, bonus sizes and caps are starting hypotheses, not fitted to gameplay data.",
  },
  {
    id: "face-proxy",
    kind: "engineering",
    statement:
      "The six face attributes summarise the detailed attributes; the baseline uses them as a proxy " +
      "for positional suitability.",
  },
  {
    id: "playstyle-labels",
    kind: "official",
    statement: "PlayStyle bonus tables use the names in EA's FC 27 PlayStyles list.",
    source: "https://www.ea.com/games/ea-sports-fc/fc-27/news/what-are-playstyles",
  },
  {
    id: "role-names",
    kind: "community",
    statement:
      "Tactical role names follow community FC 27 role lists; EA's FC 27 per-position list was not found.",
  },
  {
    id: "height",
    kind: "official",
    statement:
      "Height matters physically: FC 27 v1.3.0 made it harder for shorter players to bump much taller " +
      "opponents. Bonus size is subjective.",
    source: "https://www.ea.com/games/ea-sports-fc/fc-27/news/fc27-title-update-v1-3-0",
  },
  {
    id: "no-chemistry-boost",
    kind: "engineering",
    statement:
      "Chemistry-style attribute boosts are not applied: exact FC 27 per-attribute values are not verified.",
  },
];

function buildPosition(position: ScoringPosition): PositionScoringProfile {
  const g = GROUP[position];
  return {
    position,
    faceWeights: FACE[position],
    detailedWeights: DETAILED[g.detailed] ?? {},
    playStyleBonuses: PS[g.ps] ?? {},
    roles: ROLES[g.roles] ?? [],
    considers: {
      skillMoves: ATTACKING.has(position),
      weakFoot: WEAK_FOOT.has(position),
      height: HEIGHT.has(position),
    },
  };
}

const BASE_POSITIONS = Object.fromEntries(
  SCORING_POSITIONS.map((p) => [p, buildPosition(p)]),
) as Record<ScoringPosition, PositionScoringProfile>;

export const BALANCED: ScoringProfile = {
  id: "balanced",
  version: SCORING_PROFILE_VERSION,
  name: "Balanced",
  description: "Baseline weights for each position.",
  positions: BASE_POSITIONS,
  bonuses: {
    playStyleCap: 6,
    playStylePlusMultiplier: 2,
    rolePlus: 1.5,
    rolePlusPlus: 3,
    perStarAboveThree: 0.75,
    heightPer10cm: 0.5,
    heightReferenceCm: 182,
    heightCap: 1.5,
    detailedBlend: 0.5,
  },
  assumptions: BASE_ASSUMPTIONS,
};

/** Multiplies face weights (per attribute) and renormalizes every position. */
export function adjustProfile(
  base: ScoringProfile,
  multipliers: FaceWeights,
  meta: { id: string; name: string; description: string; version?: string },
): ScoringProfile {
  const positions = Object.fromEntries(
    SCORING_POSITIONS.map((p) => {
      const pos = base.positions[p];
      return [p, { ...pos, faceWeights: normalize(scale(pos.faceWeights, multipliers)) }];
    }),
  ) as Record<ScoringPosition, PositionScoringProfile>;
  return {
    ...base,
    id: meta.id,
    name: meta.name,
    description: meta.description,
    version: meta.version ?? base.version,
    positions,
  };
}

export const SCORING_PROFILES: readonly ScoringProfile[] = [
  BALANCED,
  adjustProfile(
    BALANCED,
    { pace: 1.5, dribbling: 1.15, passing: 0.9, physical: 0.9, speed: 1.4, kicking: 1.2 },
    {
      id: "counter",
      name: "Fast attacking / counterattacking",
      description:
        "Pace ×1.5, dribbling ×1.15; passing and physical ×0.9. GK speed and kicking up.",
    },
  ),
  adjustProfile(
    BALANCED,
    { passing: 1.4, dribbling: 1.2, pace: 0.8, physical: 0.85, kicking: 1.5 },
    {
      id: "possession",
      name: "Possession",
      description: "Passing ×1.4, dribbling ×1.2; pace ×0.8, physical ×0.85. GK kicking up.",
    },
  ),
  adjustProfile(
    BALANCED,
    {
      defending: 1.4,
      physical: 1.2,
      shooting: 0.8,
      dribbling: 0.9,
      positioning: 1.2,
      handling: 1.1,
    },
    {
      id: "defensive",
      name: "Defensive",
      description:
        "Defending ×1.4, physical ×1.2; shooting ×0.8, dribbling ×0.9. GK positioning up.",
    },
  ),
];

export function getScoringProfile(id: string): ScoringProfile | undefined {
  return SCORING_PROFILES.find((p) => p.id === id);
}

// --- helpers and validation -----------------------------------------------------------

export function scale(weights: FaceWeights, multipliers: FaceWeights): FaceWeights {
  return Object.fromEntries(
    Object.entries(weights).map(([k, w]) => [k, w * (multipliers[k as FaceAttribute] ?? 1)]),
  );
}

export function normalize<W extends Readonly<Record<string, number | undefined>>>(weights: W): W {
  const total = Object.values(weights).reduce<number>((n, w) => n + (w ?? 0), 0);
  if (total <= 0) return weights;
  return Object.fromEntries(Object.entries(weights).map(([k, w]) => [k, (w ?? 0) / total])) as W;
}

const TOLERANCE = 1e-9;
const OUTFIELD_SET: ReadonlySet<string> = new Set(OUTFIELD_FACE);
const GK_SET: ReadonlySet<string> = new Set(GOALKEEPER_FACE);
const DETAILED_SET: ReadonlySet<string> = new Set(DETAILED_ATTRIBUTES);

function checkWeights(
  label: string,
  weights: Readonly<Record<string, number | undefined>>,
  allowed: ReadonlySet<string>,
  out: string[],
  allowEmpty: boolean,
): void {
  const entries = Object.entries(weights);
  if (entries.length === 0) {
    if (!allowEmpty) out.push(`${label}: no weights`);
    return;
  }
  let total = 0;
  for (const [k, w] of entries) {
    if (!allowed.has(k)) out.push(`${label}: unknown attribute "${k}"`);
    if (w === undefined || !Number.isFinite(w) || w < 0)
      out.push(`${label}: weight for ${k} must be a non-negative number`);
    total += w ?? 0;
  }
  if (Math.abs(total - 1) > TOLERANCE)
    out.push(`${label}: weights sum to ${total.toFixed(6)}, not 1`);
}

/** Returns a list of problems; an empty list means the profile is valid. */
export function validateScoringProfile(profile: ScoringProfile): string[] {
  const out: string[] = [];
  if (profile.id.trim() === "") out.push("profile id is empty");
  if (profile.version.trim() === "") out.push("profile version is empty");
  for (const position of SCORING_POSITIONS) {
    const pos = profile.positions[position] as PositionScoringProfile | undefined;
    if (!pos) {
      out.push(`${position}: missing`);
      continue;
    }
    const allowed = position === "GK" ? GK_SET : OUTFIELD_SET;
    checkWeights(`${position} face`, pos.faceWeights, allowed, out, false);
    checkWeights(`${position} detailed`, pos.detailedWeights, DETAILED_SET, out, true);
    for (const [label, pts] of Object.entries(pos.playStyleBonuses)) {
      if (!Number.isFinite(pts) || pts < 0)
        out.push(`${position}: PlayStyle bonus "${label}" must be non-negative`);
    }
    if (pos.roles.length === 0) out.push(`${position}: at least one role is required`);
    for (const role of pos.roles) {
      for (const [k, m] of Object.entries(role.faceMultipliers)) {
        if (!allowed.has(k)) out.push(`${position} role ${role.id}: unknown attribute "${k}"`);
        if (!Number.isFinite(m) || m <= 0)
          out.push(`${position} role ${role.id}: multiplier for ${k} must be positive`);
      }
    }
  }
  for (const [k, v] of Object.entries(profile.bonuses)) {
    if (!Number.isFinite(v) || v < 0) out.push(`bonus ${k} must be non-negative`);
  }
  if (profile.bonuses.detailedBlend > 1) out.push("bonus detailedBlend must be at most 1");
  for (const [pos, gaps] of Object.entries(profile.detailedReference?.gaps ?? {})) {
    for (const [cat, v] of Object.entries(gaps)) {
      if (!Number.isFinite(v)) out.push(`detailed reference gap ${pos}.${cat} must be finite`);
    }
  }
  return out;
}

/** Parses "pace=1.3" style multiplier arguments. */
export function parseMultipliers(args: readonly string[]): FaceWeights {
  const known = new Set<string>([...OUTFIELD_FACE, ...GOALKEEPER_FACE]);
  const out: Partial<Record<FaceAttribute, number>> = {};
  for (const arg of args) {
    const m = /^([a-z]+)=(\d+(?:\.\d+)?)$/.exec(arg);
    const key = m?.[1];
    const value = Number(m?.[2]);
    if (!key || !known.has(key) || !(value > 0)) {
      throw new RangeError(
        `Invalid adjustment "${arg}" (expected attribute=positive number, e.g. pace=1.3).`,
      );
    }
    out[key as FaceAttribute] = value;
  }
  return out;
}
