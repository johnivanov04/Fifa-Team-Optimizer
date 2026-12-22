/**
 * How the six face attributes summarise the detailed attributes, and the
 * category-preserving detailed adjustment used by enhanced scoring.
 *
 * FACE_FORMULAS give each outfield face attribute as a weighted mean of
 * detailed attributes. PAC, SHO, PAS, DEF and PHY use the long-standing
 * community formulas; the DRI weights were found by fitting and rounding.
 * Applied to the reference detailed attributes of every unmodified outfield
 * card in the local club sample (checked 2026-12-17), all six reproduce the
 * owned EA face values to within rounding (|difference| ≤ 0.5).
 *
 * That agreement makes a CONSISTENCY CHECK possible (`faceConsistency`): a
 * card's provider detailed attributes are used only if they reproduce its own
 * EA face attributes. The check bounds each category's weighted mean. It does
 * not verify individual attributes: an error in a low-weight attribute, or
 * errors that offset each other, can pass (see `undetectedErrorBound`).
 *
 * The adjustment never replaces or adds to the face score. Within each face
 * category it swaps EA's sub-attribute mix for a position-specific mix:
 *
 *   raw        = Σ_c w_c · α · G_c,   G_c = Σ_k (t_ck − a_ck) · d_k
 *   adjustment = raw − Σ_c w_c · α · Ḡ_c(position)
 *
 * w_c: the position's face weight for category c (after role multipliers);
 * a_ck: EA's formula weight; t_ck: the position's detailed weights restricted
 * to category c and renormalized; d_k: detailed attribute; α: blend (0-1);
 * Ḡ_c: the mean gap over a FROZEN reference population (DetailedReference).
 * Because Σ_k t_ck = Σ_k a_ck = 1, a card whose sub-attributes are equal
 * within a category has G_c = 0, and α = 0 gives the baseline exactly. A card
 * without checked detailed attributes gets 0, i.e. the reference average.
 */
import type { FaceAttributes } from "../domain/player.js";
import type { DetailedAttribute, DetailedAttributes } from "../metadata/model.js";
import type {
  DetailedWeights,
  FaceWeights,
  OutfieldFace,
  ScoreTerm,
  DetailedReference,
  ScoringCard,
  ScoringPosition,
  ScoringProfile,
} from "./types.js";
import { SCORING_POSITIONS } from "./types.js";

export const FACE_FORMULAS: Readonly<
  Record<OutfieldFace, Readonly<Partial<Record<DetailedAttribute, number>>>>
> = {
  pace: { acceleration: 0.45, sprintSpeed: 0.55 },
  shooting: {
    positioning: 0.05,
    finishing: 0.45,
    shotPower: 0.2,
    longShots: 0.2,
    volleys: 0.05,
    penalties: 0.05,
  },
  passing: {
    vision: 0.2,
    crossing: 0.2,
    freeKickAccuracy: 0.05,
    shortPassing: 0.35,
    longPassing: 0.15,
    curve: 0.05,
  },
  dribbling: {
    agility: 0.1,
    balance: 0.05,
    reactions: 0.05,
    ballControl: 0.3,
    dribbling: 0.45,
    composure: 0.05,
  },
  defending: {
    interceptions: 0.2,
    headingAccuracy: 0.1,
    defensiveAwareness: 0.3,
    standingTackle: 0.3,
    slidingTackle: 0.1,
  },
  physical: { jumping: 0.05, stamina: 0.25, strength: 0.5, aggression: 0.2 },
};

/** Goalkeeper face attributes that are themselves detailed attributes (speed is not). */
export const GK_FACE_DETAILED = {
  diving: "gkDiving",
  handling: "gkHandling",
  kicking: "gkKicking",
  reflexes: "gkReflexes",
  positioning: "gkPositioning",
} as const;

/** Largest accepted |face − formula| per category (observed maximum: 0.5). */
export const FACE_TOLERANCE = 1;

export interface FaceConsistency {
  readonly consistent: boolean;
  /** face − formula value, per checked face attribute. */
  readonly residuals: Readonly<Record<string, number>>;
  /** Detailed attributes a formula needs but the card lacks. */
  readonly missing: readonly DetailedAttribute[];
  readonly detail: string;
}

/** Whether detailed attributes reproduce the card's own face attributes. */
export function faceConsistency(
  face: FaceAttributes,
  detailed: DetailedAttributes,
  tolerance = FACE_TOLERANCE,
): FaceConsistency {
  const residuals: Record<string, number> = {};
  const missing: DetailedAttribute[] = [];
  const f = face as unknown as Readonly<Record<string, number>>;
  if (face.kind === "goalkeeper") {
    for (const [faceKey, d] of Object.entries(GK_FACE_DETAILED)) {
      const v = detailed[d];
      if (v === undefined) missing.push(d);
      else residuals[faceKey] = (f[faceKey] ?? NaN) - v;
    }
  } else {
    for (const [faceKey, formula] of Object.entries(FACE_FORMULAS)) {
      let v = 0;
      let complete = true;
      for (const [k, w] of Object.entries(formula) as [DetailedAttribute, number][]) {
        const x = detailed[k];
        if (x === undefined) {
          missing.push(k);
          complete = false;
        } else v += w * x;
      }
      if (complete) residuals[faceKey] = (f[faceKey] ?? NaN) - v;
    }
  }
  const off = Object.entries(residuals).filter(([, r]) => !(Math.abs(r) <= tolerance));
  const consistent = missing.length === 0 && off.length === 0;
  const detail = consistent
    ? "Provider detailed attributes are consistent with this card's own face attributes (a consistency check, not verification of each value)."
    : missing.length > 0
      ? `Detailed attributes incomplete (missing ${missing.join(", ")}).`
      : `Detailed attributes do not reproduce the owned face attributes (${off
          .map(([k, r]) => `${k} off by ${r.toFixed(1)}`)
          .join(", ")}).`;
  return { consistent, residuals, missing, detail };
}

export interface DetailedAdjustment {
  /** Sum of the terms. */
  readonly points: number;
  /** One term per sub-attribute with a non-zero coefficient; contributions sum to `points`. */
  readonly terms: readonly ScoreTerm[];
}

/**
 * The category-preserving adjustment for an outfield card (0 for goalkeepers,
 * whose face attributes already are their detailed attributes).
 */
export function detailedAdjustment(
  faceWeights: FaceWeights,
  positionDetailed: DetailedWeights,
  detailed: DetailedAttributes,
  blend: number,
): DetailedAdjustment {
  const terms: ScoreTerm[] = [];
  if (blend <= 0) return { points: 0, terms };
  for (const [category, formula] of Object.entries(FACE_FORMULAS) as [
    OutfieldFace,
    Readonly<Partial<Record<DetailedAttribute, number>>>,
  ][]) {
    const wc = faceWeights[category] ?? 0;
    if (wc === 0) continue;
    const keys = Object.keys(formula) as DetailedAttribute[];
    const emphasis = keys.reduce((n, k) => n + (positionDetailed[k] ?? 0), 0);
    if (emphasis <= 0) continue; // no position emphasis inside this category: EA's mix stands
    for (const k of keys) {
      const target = (positionDetailed[k] ?? 0) / emphasis;
      const coefficient = wc * blend * (target - (formula[k] ?? 0));
      const value = detailed[k];
      if (Math.abs(coefficient) < 1e-12 || value === undefined) continue;
      terms.push({
        key: `${k} (${category} mix)`,
        weight: coefficient,
        value,
        contribution: coefficient * value,
      });
    }
  }
  return { points: terms.reduce((n, t) => n + t.contribution, 0), terms };
}

/**
 * What one point of each detailed attribute is worth at a position, through
 * the face formulas: `baseline` = w_c · a_ck, and `enriched` adds the
 * sub-attribute mix coefficient w_c · α · (t_ck − a_ck) when `mix` is true
 * (exactly the coefficient detailedAdjustment uses). Within a category the
 * weights sum to w_c, so a boosted point counts once. Goalkeeping face
 * attributes are themselves detailed attributes (weight w_c, no mix); the
 * goalkeeper speed face has no checked formula and gets no weight.
 */
export function attributeWeights(
  kind: "outfield" | "goalkeeper",
  faceWeights: FaceWeights,
  positionDetailed: DetailedWeights,
  blend: number,
  mix: boolean,
): Map<DetailedAttribute, { readonly baseline: number; readonly enriched: number }> {
  const out = new Map<DetailedAttribute, { baseline: number; enriched: number }>();
  if (kind === "goalkeeper") {
    for (const [faceKey, d] of Object.entries(GK_FACE_DETAILED) as [
      keyof typeof GK_FACE_DETAILED,
      DetailedAttribute,
    ][]) {
      const w = faceWeights[faceKey] ?? 0;
      if (w !== 0) out.set(d, { baseline: w, enriched: w });
    }
    return out;
  }
  for (const [category, formula] of Object.entries(FACE_FORMULAS) as [
    OutfieldFace,
    Readonly<Partial<Record<DetailedAttribute, number>>>,
  ][]) {
    const wc = faceWeights[category] ?? 0;
    if (wc === 0) continue;
    const keys = Object.keys(formula) as DetailedAttribute[];
    const emphasis = keys.reduce((n, k) => n + (positionDetailed[k] ?? 0), 0);
    for (const k of keys) {
      const a = formula[k] ?? 0;
      const coefficient =
        mix && blend > 0 && emphasis > 0
          ? wc * blend * ((positionDetailed[k] ?? 0) / emphasis - a)
          : 0;
      out.set(k, { baseline: wc * a, enriched: wc * a + coefficient });
    }
  }
  return out;
}

/** Within-category mix gaps G_c for one card at one position group. */
export function mixGaps(
  positionDetailed: DetailedWeights,
  detailed: DetailedAttributes,
): Partial<Record<OutfieldFace, number>> {
  const out: Partial<Record<OutfieldFace, number>> = {};
  for (const [category, formula] of Object.entries(FACE_FORMULAS) as [
    OutfieldFace,
    Readonly<Partial<Record<DetailedAttribute, number>>>,
  ][]) {
    const keys = Object.keys(formula) as DetailedAttribute[];
    const emphasis = keys.reduce((n, k) => n + (positionDetailed[k] ?? 0), 0);
    if (emphasis <= 0) continue;
    let g = 0;
    for (const k of keys)
      g += ((positionDetailed[k] ?? 0) / emphasis - (formula[k] ?? 0)) * (detailed[k] ?? 0);
    out[category] = g;
  }
  return out;
}

/** The centring offset Σ_c w_c · α · Ḡ_c for one position (0 without a reference). */
export function referenceOffset(
  faceWeights: FaceWeights,
  gaps: Readonly<Partial<Record<OutfieldFace, number>>> | undefined,
  blend: number,
): number {
  if (!gaps || blend <= 0) return 0;
  let n = 0;
  for (const [c, g] of Object.entries(gaps) as [OutfieldFace, number][])
    n += (faceWeights[c] ?? 0) * blend * g;
  return n;
}

/**
 * Builds a DetailedReference from a population of scoring cards: for every
 * outfield position, the mean gap per category over the cards eligible there
 * whose detailed attributes pass `faceConsistency` (all such cards when none
 * is eligible). The result is meant to be FROZEN and versioned, not rebuilt on
 * every request, so scores do not move when unrelated cards enter the club.
 */
export function buildDetailedReference(
  id: string,
  profile: ScoringProfile,
  cards: readonly ScoringCard[],
): DetailedReference & { readonly cardsUsed: number } {
  const checked = cards.filter(
    (c) =>
      c.face.kind === "outfield" && c.detailed && faceConsistency(c.face, c.detailed).consistent,
  );
  const gaps: Partial<Record<ScoringPosition, Partial<Record<OutfieldFace, number>>>> = {};
  for (const position of SCORING_POSITIONS) {
    if (position === "GK") continue;
    const eligible = checked.filter((c) => c.eligiblePositions.includes(position));
    const pool = eligible.length > 0 ? eligible : checked;
    if (pool.length === 0) continue;
    const sum: Partial<Record<OutfieldFace, number>> = {};
    for (const c of pool) {
      if (!c.detailed) continue;
      for (const [cat, g] of Object.entries(
        mixGaps(profile.positions[position].detailedWeights, c.detailed),
      ) as [OutfieldFace, number][])
        sum[cat] = (sum[cat] ?? 0) + g;
    }
    gaps[position] = Object.fromEntries(Object.entries(sum).map(([k, v]) => [k, v / pool.length]));
  }
  return { id, gaps, cardsUsed: checked.length };
}

/** `profile` with a frozen detailed reference attached. */
export function withDetailedReference(
  profile: ScoringProfile,
  reference: DetailedReference | null | undefined,
): ScoringProfile {
  if (!reference) return profile;
  return { ...profile, detailedReference: { id: reference.id, gaps: reference.gaps } };
}

/**
 * Largest adjustment change an undetected error in ONE detailed attribute could
 * cause at a position: an error e_k in attribute k shifts its category's
 * formula value by a_ck · e_k, so the check (tolerance τ) can miss up to
 * |e_k| = τ / a_ck, which moves the adjustment by w_c · α · |t_ck − a_ck| · τ / a_ck.
 */
export function undetectedErrorBound(
  faceWeights: FaceWeights,
  positionDetailed: DetailedWeights,
  blend: number,
  tolerance = FACE_TOLERANCE,
): { attribute: DetailedAttribute; maxError: number; points: number }[] {
  const out: { attribute: DetailedAttribute; maxError: number; points: number }[] = [];
  for (const [category, formula] of Object.entries(FACE_FORMULAS) as [
    OutfieldFace,
    Readonly<Partial<Record<DetailedAttribute, number>>>,
  ][]) {
    const keys = Object.keys(formula) as DetailedAttribute[];
    const emphasis = keys.reduce((n, k) => n + (positionDetailed[k] ?? 0), 0);
    for (const k of keys) {
      const a = formula[k] ?? 0;
      const t = emphasis > 0 ? (positionDetailed[k] ?? 0) / emphasis : a;
      const maxError = tolerance / a;
      out.push({
        attribute: k,
        maxError,
        points: (faceWeights[category] ?? 0) * blend * Math.abs(t - a) * maxError,
      });
    }
  }
  return out.sort((x, y) => y.points - x.points);
}
