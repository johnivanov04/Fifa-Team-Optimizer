/**
 * Pure, deterministic positional scoring.
 *
 *   baselineScore = Σ faceWeight(position, role) × faceAttribute          (0-100)
 *   enrichedScore = baselineScore + detailedAdjustment + playStyles + roles
 *                   + skillMoves + weakFoot + physical, clamped to 0-100
 *
 * detailedAdjustment (faceModel.ts) re-mixes sub-attributes inside each face
 * category; it is applied only when the card's detailed attributes reproduce
 * its own face attributes, so face and detailed values are never counted
 * twice. Bonuses use only the data the card view admits (verified, or for the
 * enhanced-experimental mode, strongly supported inferred PlayStyle labels,
 * which stay marked "inferred"). Unknown data adds nothing and is reported as
 * unavailable, never as absence. Rankings use the baseline by default because
 * it is comparable across cards with different metadata.
 */
import { validateScoringProfile } from "./profiles.js";
import { adjustProfile, normalize, scale } from "./profiles.js";
import {
  attributeWeights,
  detailedAdjustment,
  faceConsistency,
  referenceOffset,
} from "./faceModel.js";
import { applyStyle, type ChemistryLevel, type ChemistryStyle } from "./chemistryStyles.js";
import type {
  ChemistryAdjustment,
  CodeRef,
  ComponentId,
  FaceAttribute,
  FaceWeights,
  PlayerScore,
  PositionScoringProfile,
  ScoreComponent,
  ScoreCoverage,
  ScoreTerm,
  ScoringCard,
  ScoringMode,
  ScoringPosition,
  ScoringProfile,
  WeightedBoost,
} from "./types.js";

export interface ScoreOptions {
  /** Tactical role id; defaults to the position's first role. */
  readonly roleId?: string;
  /**
   * Individual chemistry (0-3) for the chemistry-adjusted objective: adds
   * `chemistryAdjustment` with the equipped style's boosts at this level.
   * Omitted: no adjustment (every other objective).
   */
  readonly chemistryLevel?: ChemistryLevel;
  /**
   * Score `chemistryAdjustment` with this style instead of the equipped one
   * (a hypothetical recommendation; the card is never changed). Needs a
   * chemistry level and a style view from the same table.
   */
  readonly styleOverride?: ChemistryStyle;
  /**
   * Also evaluate each of these styles at `chemistryLevel` (returned as
   * `styleAlternatives`, in the same order). Weights are computed once.
   */
  readonly styleCandidates?: readonly ChemistryStyle[];
}

/** The 0-100 score contract, applied to every adjusted score. */
const clampScore = (v: number): number => Math.max(0, Math.min(100, v));

const validated = new WeakSet<ScoringProfile>();
function assertValid(profile: ScoringProfile): void {
  if (validated.has(profile)) return;
  const problems = validateScoringProfile(profile);
  if (problems.length > 0)
    throw new RangeError(`Invalid scoring profile ${profile.id}: ${problems.join("; ")}`);
  validated.add(profile);
}

/** The positional score a scoring mode ranks by: baseline, or the enriched score. */
export function modeScore(score: PlayerScore, mode: ScoringMode): number | null {
  return mode === "baseline" ? score.baselineScore : score.enrichedScore;
}

/** modeScore with the chemistry adjustment applied, when the score carries one. */
export function adjustedModeScore(score: PlayerScore, mode: ScoringMode): number | null {
  const a = score.chemistryAdjustment;
  if (!a) return modeScore(score, mode);
  return mode === "baseline" ? a.baselineScore : a.enrichedScore;
}

export function roleWeights(
  pos: PositionScoringProfile,
  roleId?: string,
): { roleId: string; weights: FaceWeights } {
  const role =
    (roleId === undefined ? undefined : pos.roles.find((r) => r.id === roleId)) ?? pos.roles[0];
  if (roleId !== undefined && role?.id !== roleId) {
    throw new RangeError(
      `Unknown role "${roleId}" for ${pos.position} (${pos.roles.map((r) => r.id).join(", ")}).`,
    );
  }
  if (!role) return { roleId: "default", weights: pos.faceWeights };
  return { roleId: role.id, weights: normalize(scale(pos.faceWeights, role.faceMultipliers)) };
}

function faceValue(card: ScoringCard, key: FaceAttribute): number | undefined {
  const f = card.face as unknown as Readonly<Record<string, unknown>>;
  const v = f[key];
  return typeof v === "number" ? v : undefined;
}

function weightedTerms(
  weights: Readonly<Record<string, number | undefined>>,
  value: (k: string) => number | undefined,
): ScoreTerm[] | null {
  const terms: ScoreTerm[] = [];
  for (const [key, weight] of Object.entries(weights)) {
    if (!weight) continue;
    const v = value(key);
    if (v === undefined) return null;
    terms.push({ key, weight, value: v, contribution: weight * v });
  }
  return terms;
}

const sum = (terms: readonly ScoreTerm[]) => terms.reduce((n, t) => n + t.contribution, 0);

function component(
  id: ComponentId,
  status: ScoreComponent["status"],
  points: number,
  detail: string,
  extra: Partial<Pick<ScoreComponent, "terms" | "potentialPoints" | "basis">> = {},
): ScoreComponent {
  return {
    id,
    status,
    points,
    basis: extra.basis ?? (status === "evaluated" || status === "partial" ? "verified" : "none"),
    detail,
    terms: extra.terms ?? [],
    potentialPoints: extra.potentialPoints ?? 0,
  };
}

function playStyles(
  card: ScoringCard,
  pos: PositionScoringProfile,
  profile: ScoringProfile,
): ScoreComponent {
  const { playStyleCap: cap, playStylePlusMultiplier: mult } = profile.bonuses;
  const table = pos.playStyleBonuses;
  const all: { ref: CodeRef; plus: boolean }[] = [
    ...card.playStyles.base.map((ref) => ({ ref, plus: false })),
    ...card.playStyles.plus.map((ref) => ({ ref, plus: true })),
  ];
  const unresolved = all.filter((x) => x.ref.label === null);
  const inferredUsed = all.some((x) => x.ref.label !== null && x.ref.evidence === "inferred");
  const terms: ScoreTerm[] = [];
  for (const { ref, plus } of all) {
    if (ref.label === null) continue;
    const base = table[ref.label] ?? 0;
    const pts = plus ? base * mult : base;
    if (pts > 0)
      terms.push({
        key: `${ref.label}${plus ? "+" : ""}${ref.evidence === "inferred" ? " (inferred)" : ""}`,
        weight: 1,
        value: pts,
        contribution: pts,
        evidence: ref.evidence ?? "verified",
        plus,
      });
  }
  const raw = sum(terms);
  const points = Math.min(raw, cap);
  if (points < raw)
    terms.push({ key: "cap", weight: 1, value: points - raw, contribution: points - raw });

  const best = Object.values(table).sort((a, b) => b - a);
  let potential = 0;
  unresolved.forEach((u, i) => (potential += (best[i] ?? 0) * (u.plus ? mult : 1)));
  potential = Math.max(0, Math.min(potential, cap - points));

  if (all.length === 0) return component("playstyles", "evaluated", 0, "Card lists no PlayStyles.");
  if (unresolved.length === all.length) {
    return component(
      "playstyles",
      "unavailable",
      0,
      card.exclusions?.playstyles ??
        `${String(all.length)} PlayStyle code(s), none with a verified mapping.`,
      {
        potentialPoints: potential,
      },
    );
  }
  const status = unresolved.length > 0 ? "partial" : "evaluated";
  const inferredCount = all.filter(
    (x) => x.ref.label !== null && x.ref.evidence === "inferred",
  ).length;
  return component(
    "playstyles",
    status,
    points,
    `${String(all.length - unresolved.length)} of ${String(all.length)} PlayStyle code(s) resolved` +
      (inferredCount > 0 ? ` (${String(inferredCount)} through inferred mappings).` : ".") +
      (terms.length > 0
        ? ` Points: ${terms.map((t) => `${t.key} ${String(t.contribution)}`).join(", ")}` +
          (points < terms.reduce((n, t) => n + t.contribution, 0)
            ? ` (capped at ${String(points)}).`
            : ".")
        : ""),
    { terms, potentialPoints: potential, basis: inferredUsed ? "inferred" : "verified" },
  );
}

function roles(card: ScoringCard, roleName: string, profile: ScoringProfile): ScoreComponent {
  const { rolePlus, rolePlusPlus } = profile.bonuses;
  const all = [...card.roles.plus, ...card.roles.plusPlus];
  const unresolvedPP = card.roles.plusPlus.some((x) => x.label === null);
  const unresolvedP = card.roles.plus.some((x) => x.label === null);
  if (card.roles.plusPlus.some((x) => x.label === roleName)) {
    return component("roles", "evaluated", rolePlusPlus, `Role++ in ${roleName}.`, {
      terms: [{ key: `${roleName}++`, weight: 1, value: rolePlusPlus, contribution: rolePlusPlus }],
    });
  }
  const potential = unresolvedPP ? rolePlusPlus : unresolvedP ? rolePlus : 0;
  if (card.roles.plus.some((x) => x.label === roleName)) {
    return component(
      "roles",
      unresolvedPP ? "partial" : "evaluated",
      rolePlus,
      `Role+ in ${roleName}.`,
      {
        terms: [{ key: `${roleName}+`, weight: 1, value: rolePlus, contribution: rolePlus }],
        potentialPoints: unresolvedPP ? rolePlusPlus - rolePlus : 0,
      },
    );
  }
  if (all.length === 0) return component("roles", "evaluated", 0, `No Role+ or Role++ listed.`);
  if (all.every((x) => x.label === null)) {
    return component(
      "roles",
      "unavailable",
      0,
      card.exclusions?.roles ?? `${String(all.length)} role code(s), none with a verified mapping.`,
      {
        potentialPoints: potential,
      },
    );
  }
  return component(
    "roles",
    potential > 0 ? "partial" : "evaluated",
    0,
    `No Role+ / Role++ in ${roleName} among resolved codes.`,
    {
      potentialPoints: potential,
    },
  );
}

function stars(
  id: "skill-moves" | "weak-foot",
  value: number | null,
  considered: boolean,
  profile: ScoringProfile,
  excluded?: string,
): ScoreComponent {
  const label = id === "skill-moves" ? "skill moves" : "weak foot";
  if (!considered)
    return component(id, "not-applicable", 0, `${label} not weighted at this position.`);
  if (value === null)
    return component(id, "unavailable", 0, excluded ?? `No verified ${label} value.`);
  const pts = (value - 3) * profile.bonuses.perStarAboveThree;
  return component(id, "evaluated", pts, `${String(value)}★ ${label}.`, {
    terms: [{ key: `${label} ${String(value)}★`, weight: 1, value: pts, contribution: pts }],
  });
}

function physical(card: ScoringCard, considered: boolean, profile: ScoringProfile): ScoreComponent {
  if (!considered)
    return component("physical", "not-applicable", 0, "Height not weighted at this position.");
  if (card.heightCm === null)
    return component(
      "physical",
      "unavailable",
      0,
      card.exclusions?.physical ?? "No verified height.",
    );
  const b = profile.bonuses;
  const raw = ((card.heightCm - b.heightReferenceCm) / 10) * b.heightPer10cm;
  const pts = Math.max(-b.heightCap, Math.min(b.heightCap, raw));
  return component("physical", "evaluated", pts, `${String(card.heightCm)} cm.`, {
    terms: [{ key: `height ${String(card.heightCm)}cm`, weight: 1, value: pts, contribution: pts }],
  });
}

export function scorePlayer(
  card: ScoringCard,
  position: ScoringPosition,
  profile: ScoringProfile,
  options: ScoreOptions = {},
): PlayerScore {
  assertValid(profile);
  const pos = profile.positions[position];
  const { roleId, weights } = roleWeights(pos, options.roleId);
  const roleName = pos.roles.find((r) => r.id === roleId)?.name ?? roleId;
  const eligible = card.eligiblePositions.includes(position);
  const kindFits = (position === "GK") === (card.face.kind === "goalkeeper");

  const components: ScoreComponent[] = [
    component(
      "eligibility",
      "evaluated",
      0,
      eligible ? `Eligible for ${position}.` : `Not eligible for ${position}.`,
    ),
  ];
  const limitations: string[] = [
    "Heuristic suitability estimate with subjective weights; not measured gameplay performance.",
  ];

  if (!kindFits) {
    components.push(
      component(
        "attributes",
        "not-applicable",
        0,
        `${card.face.kind} attributes cannot be scored at ${position}.`,
      ),
    );
    return finish(card, position, profile, roleId, eligible, null, null, components, [], [], 0, [
      ...limitations,
      `A ${card.face.kind} card has no attribute score at ${position}.`,
    ]);
  }

  const faceTerms = weightedTerms(weights, (k) => faceValue(card, k as FaceAttribute)) ?? [];
  const baseline = sum(faceTerms);
  components.push(
    component("attributes", "evaluated", 0, `Face attributes (${roleName} weights).`, {
      terms: faceTerms,
    }),
  );

  // Detailed attributes never replace or add to the face score: when they
  // reproduce the card's own face attributes, they re-mix sub-attributes
  // inside each face category (faceModel.ts). Otherwise the card is scored on
  // its face attributes alone, with no penalty.
  let detailedTerms: readonly ScoreTerm[] = [];
  let mixApplied = false;
  if (!card.detailed) {
    components.push(
      component(
        "detailed-attributes",
        "unavailable",
        0,
        card.exclusions?.["detailed-attributes"] ??
          "No detailed attributes for this card; adjustment 0 (the reference average).",
      ),
    );
  } else {
    const check = faceConsistency(card.face, card.detailed);
    if (!check.consistent) {
      components.push(
        component(
          "detailed-attributes",
          "unavailable",
          0,
          `${check.detail} Not used; adjustment 0 (the reference average).`,
        ),
      );
    } else if (card.face.kind === "goalkeeper") {
      components.push(
        component(
          "detailed-attributes",
          "evaluated",
          0,
          "Goalkeeping face attributes are the detailed attributes; nothing to re-mix.",
          { basis: "consistency-checked" },
        ),
      );
    } else {
      const adj = detailedAdjustment(
        weights,
        pos.detailedWeights,
        card.detailed,
        profile.bonuses.detailedBlend,
      );
      const ref = profile.detailedReference;
      const offset = referenceOffset(weights, ref?.gaps[position], profile.bonuses.detailedBlend);
      const terms =
        offset === 0
          ? adj.terms
          : [
              ...adj.terms,
              {
                key: `reference average at ${position} (${ref?.id ?? ""})`,
                weight: -1,
                value: offset,
                contribution: -offset,
              },
            ];
      detailedTerms = terms;
      mixApplied = true;
      const points = adj.points - offset;
      const signed = (x: number) => `${x >= 0 ? "+" : ""}${x.toFixed(2)}`;
      components.push(
        component(
          "detailed-attributes",
          "evaluated",
          points,
          `${check.detail} Position-specific sub-attribute mix (blend ${String(
            profile.bonuses.detailedBlend,
          )}): ${signed(adj.points)}` +
            (offset === 0
              ? "."
              : `, ${signed(-offset)} reference-average centring = ${signed(points)}.`),
          { terms, basis: "consistency-checked" },
        ),
      );
    }
  }

  const bonusComponents = [
    playStyles(card, pos, profile),
    roles(card, roleName, profile),
    stars(
      "skill-moves",
      card.skillMoves,
      pos.considers.skillMoves,
      profile,
      card.exclusions?.["skill-moves"],
    ),
    stars(
      "weak-foot",
      card.weakFoot,
      pos.considers.weakFoot,
      profile,
      card.exclusions?.["weak-foot"],
    ),
    physical(card, pos.considers.height, profile),
  ];
  const level = options.chemistryLevel;
  // Shared by every style evaluated in this call (weights and the face check do not depend on the style).
  let shared: StyleScoringBasis | undefined;
  const basis = (): StyleScoringBasis =>
    (shared ??= {
      weights: attributeWeights(
        card.face.kind,
        weights,
        pos.detailedWeights,
        profile.bonuses.detailedBlend,
        mixApplied,
      ),
      check: card.chemistryStyle?.detailed
        ? faceConsistency(card.face, card.chemistryStyle.detailed)
        : null,
    });
  const adjust = (style: ChemistryStyle | undefined) =>
    level === undefined ? null : chemistryAdjustment(card, level, basis, style);
  const chem = adjust(options.styleOverride);
  bonusComponents.push(
    chem === null
      ? component(
          "chemistry-style",
          "unavailable",
          0,
          "Chemistry-style boosts not applied: FC 27 per-attribute values are unverified. Chemistry is reported separately.",
        )
      : component(
          "chemistry-style",
          chem.applied ? "evaluated" : "unavailable",
          0,
          chem.applied
            ? `${chem.reason} Reported as the chemistry adjustment, not in the enriched score.`
            : chem.reason,
          {
            basis: chem.applied ? "provider" : "none",
            terms: chem.boosts.map((b) => ({
              key: `${b.attribute} +${String(b.applied)}`,
              weight: b.enrichedWeight,
              value: b.applied,
              contribution: b.enrichedWeight * b.applied,
            })),
          },
        ),
  );
  components.push(...bonusComponents);

  const bonusTerms: ScoreTerm[] = bonusComponents
    .filter((c) => c.points !== 0)
    .map((c) => ({ key: c.id, weight: 1, value: c.points, contribution: c.points }));
  const enrichedTerms = [...faceTerms, ...detailedTerms, ...bonusTerms];
  const raw = sum(enrichedTerms);
  const enriched = Math.max(0, Math.min(100, raw));

  for (const c of components) {
    if (c.status === "unavailable") limitations.push(`${c.id}: ${c.detail}`);
    if (c.potentialPoints > 0)
      limitations.push(
        `${c.id}: up to +${c.potentialPoints.toFixed(1)} if unresolved data is favourable.`,
      );
  }
  const result = finish(
    card,
    position,
    profile,
    roleId,
    eligible,
    baseline,
    enriched,
    components,
    faceTerms,
    enrichedTerms,
    enriched - raw,
    limitations,
  );
  if (chem === null) return result;
  // Both adjusted scores keep the 0-100 contract (the enriched one from its unclamped raw total).
  const scored = (
    a: Omit<ChemistryAdjustment, "baselineScore" | "enrichedScore">,
  ): ChemistryAdjustment => ({
    ...a,
    baselineScore: clampScore(baseline + a.baselineDelta),
    enrichedScore: clampScore(raw + a.enrichedDelta),
  });
  return {
    ...result,
    chemistryAdjustment: scored(chem),
    ...(options.styleCandidates
      ? {
          styleAlternatives: options.styleCandidates.map((st) => {
            const a = adjust(st);
            if (a === null) throw new Error("Internal error: no chemistry level.");
            return scored(a);
          }),
        }
      : {}),
  };
}

/**
 * The equipped style's (or, as a hypothetical, `override`'s) boosts at one
 * chemistry level, weighted through the face formulas (attributeWeights).
 * Applied only to detailed attributes that reproduce the card's own face
 * attributes; anything else gives no boost and a reason, never an estimate.
 */
interface StyleScoringBasis {
  readonly weights: ReturnType<typeof attributeWeights>;
  readonly check: ReturnType<typeof faceConsistency> | null;
}

function chemistryAdjustment(
  card: ScoringCard,
  level: ChemistryLevel,
  basis: () => StyleScoringBasis,
  override?: ChemistryStyle,
): Omit<ChemistryAdjustment, "baselineScore" | "enrichedScore"> {
  const view = card.chemistryStyle;
  const hypothetical = override !== undefined && override.id !== view?.styleId;
  const none = (reason: string) => ({
    level,
    tableId: view?.tableId ?? null,
    styleId: override ? override.id : (view?.styleId ?? null),
    styleName: override ? override.name : (view?.style?.name ?? null),
    hypothetical,
    applied: false,
    reason,
    boosts: [],
    unscored: [],
    baselineDelta: 0,
    enrichedDelta: 0,
  });
  if (!view) return none("No chemistry-style table is loaded; no boost applied.");
  const style = override ?? view.style;
  if (!override && view.styleId === null)
    return none("No equipped chemistry style is recorded for this card.");
  if (!style)
    return none(
      `Chemistry style ${String(view.styleId)} is not in table ${view.tableId}; no boost applied.`,
    );
  if (style.kind !== card.face.kind)
    return none(
      `${style.name} is a ${style.kind} style on a ${card.face.kind} card; no boost applied.`,
    );
  if (!view.detailed)
    return none(
      `${view.withheld ?? "No detailed attributes for this card."} Boosts need unboosted detailed attributes, so none is applied.`,
    );
  const { check, weights: w } = basis();
  if (!check?.consistent)
    return none(`${check?.detail ?? "No consistency check."} Boosts are not applied to them.`);
  if (level === 0)
    return {
      ...none(`${style.name} at chemistry 0: no boost.`),
      applied: true,
    };
  const { boosts, missing } = applyStyle(style, level, view.detailed, view.maxAttribute);
  const weighted: WeightedBoost[] = boosts.map((b) => ({
    ...b,
    baselineWeight: w.get(b.attribute)?.baseline ?? 0,
    enrichedWeight: w.get(b.attribute)?.enriched ?? 0,
  }));
  const baselineDelta = weighted.reduce((n, b) => n + b.baselineWeight * b.applied, 0);
  const enrichedDelta = weighted.reduce((n, b) => n + b.enrichedWeight * b.applied, 0);
  const capped = weighted.filter((b) => b.applied < b.boost).length;
  return {
    level,
    tableId: view.tableId,
    styleId: style.id,
    styleName: style.name,
    hypothetical,
    applied: true,
    reason:
      `${hypothetical ? "Hypothetical " : ""}${style.name} at chemistry ${String(level)} (provider table ${view.tableId}, not verified in-game): ` +
      `${String(weighted.length)} attribute(s) boosted` +
      (capped > 0 ? `, ${String(capped)} limited by the ${String(view.maxAttribute)} cap` : "") +
      (missing.length > 0 ? `; ${missing.join(", ")} not scored (no base value)` : "") +
      ".",
    boosts: weighted,
    unscored: missing,
    baselineDelta,
    enrichedDelta,
  };
}

function finish(
  card: ScoringCard,
  position: ScoringPosition,
  profile: ScoringProfile,
  roleId: string,
  eligible: boolean,
  baseline: number | null,
  enriched: number | null,
  components: ScoreComponent[],
  baselineTerms: ScoreTerm[],
  enrichedTerms: ScoreTerm[],
  clampAdjustment: number,
  limitations: string[],
): PlayerScore {
  const coverage = coverageOf(components);
  const top = [...baselineTerms].sort((a, b) => b.contribution - a.contribution).slice(0, 3);
  const summary =
    baseline === null
      ? `No ${position} score: attribute kind does not fit the position.`
      : `${position} baseline ${baseline.toFixed(1)} from face attributes (top: ${top
          .map((t) => `${t.key} ${t.weight.toFixed(2)}×${String(t.value)}`)
          .join(
            ", ",
          )}); enriched ${(enriched ?? 0).toFixed(1)}; coverage ${(coverage.ratio * 100).toFixed(0)}%.`;
  return {
    kind: "heuristic",
    itemId: card.itemId,
    position,
    profileId: profile.id,
    profileVersion: profile.version,
    roleId,
    eligible,
    baselineScore: baseline,
    enrichedScore: enriched,
    ratingBaseline: card.rating,
    components,
    coverage,
    explanation: { summary, baselineTerms, enrichedTerms, clampAdjustment, limitations },
  };
}

function coverageOf(components: readonly ScoreComponent[]): ScoreCoverage {
  const considered = components.filter(
    (c) => c.id !== "eligibility" && c.status !== "not-applicable",
  );
  const evaluated = considered.filter((c) => c.status === "evaluated").map((c) => c.id);
  const partial = considered.filter((c) => c.status === "partial").map((c) => c.id);
  const unavailable = considered
    .filter((c) => c.status === "unavailable")
    .map((c) => ({ component: c.id, reason: c.detail }));
  const ratio =
    considered.length === 0 ? 0 : (evaluated.length + 0.5 * partial.length) / considered.length;
  const signature = considered.map((c) => `${c.id}:${c.status}`).join("|");
  return { evaluated, partial, unavailable, ratio, signature };
}

// --- ranking --------------------------------------------------------------------

export type RankBy = "baseline" | "enriched" | "rating";

export interface RankEntry {
  readonly rank: number;
  /** Rank by overall rating among the same cards, for comparison. */
  readonly ratingRank: number;
  readonly score: PlayerScore;
}

export interface Ranking {
  readonly position: ScoringPosition;
  readonly profileId: string;
  readonly roleId: string;
  readonly rankBy: RankBy;
  readonly entries: readonly RankEntry[];
  /** True when every ranked card has the same coverage signature. */
  readonly enrichedComparable: boolean;
  readonly warnings: readonly string[];
}

export interface RankOptions extends ScoreOptions {
  readonly rankBy?: RankBy;
  readonly includeIneligible?: boolean;
}

function key(s: PlayerScore, by: RankBy): number {
  if (by === "rating") return s.ratingBaseline;
  return (by === "enriched" ? s.enrichedScore : s.baselineScore) ?? -Infinity;
}

/** Standard competition ranking (ties share a rank); ties ordered by item ID. */
function assignRanks(scores: readonly PlayerScore[], by: RankBy): Map<PlayerScore, number> {
  const sorted = [...scores].sort(
    (a, b) => key(b, by) - key(a, by) || (a.itemId ?? 0) - (b.itemId ?? 0),
  );
  const ranks = new Map<PlayerScore, number>();
  sorted.forEach((s, i) => {
    const prev = sorted[i - 1];
    ranks.set(s, prev && key(prev, by) === key(s, by) ? (ranks.get(prev) ?? i + 1) : i + 1);
  });
  return ranks;
}

export function rankPlayers(
  cards: readonly ScoringCard[],
  position: ScoringPosition,
  profile: ScoringProfile,
  options: RankOptions = {},
): Ranking {
  const by = options.rankBy ?? "baseline";
  const scores = cards
    .map((c) => scorePlayer(c, position, profile, options))
    .filter((s) => s.baselineScore !== null && (options.includeIneligible === true || s.eligible));
  const ranks = assignRanks(scores, by);
  const ratingRanks = assignRanks(scores, "rating");
  const entries = [...scores]
    .sort((a, b) => (ranks.get(a) ?? 0) - (ranks.get(b) ?? 0) || (a.itemId ?? 0) - (b.itemId ?? 0))
    .map((score) => ({
      rank: ranks.get(score) ?? 0,
      ratingRank: ratingRanks.get(score) ?? 0,
      score,
    }));
  const signatures = new Set(scores.map((s) => s.coverage.signature));
  const enrichedComparable = signatures.size <= 1;
  const warnings: string[] = [];
  if (by === "enriched" && !enrichedComparable) {
    warnings.push(
      "Enriched scores are not comparable: cards have different metadata coverage. Use the baseline ranking " +
        "for a like-for-like comparison.",
    );
  }
  return {
    position,
    profileId: profile.id,
    roleId:
      entries[0]?.score.roleId ?? roleWeights(profile.positions[position], options.roleId).roleId,
    rankBy: by,
    entries,
    enrichedComparable,
    warnings,
  };
}

// --- comparison -----------------------------------------------------------------

export interface Driver {
  readonly attribute: string;
  readonly weight: number;
  readonly higherValue: number;
  readonly lowerValue: number;
  /** weight × (higherValue − lowerValue); drivers sum to baselineDiff. */
  readonly contribution: number;
}

export interface PairComparison {
  readonly higher: PlayerScore;
  readonly lower: PlayerScore;
  readonly baselineDiff: number;
  readonly ratingDiff: number;
  readonly tie: boolean;
  readonly drivers: readonly Driver[];
  readonly summary: string;
}

export interface Comparison {
  readonly position: ScoringPosition;
  readonly ranking: Ranking;
  /** The top-ranked card against each other card. */
  readonly pairs: readonly PairComparison[];
  readonly notes: readonly string[];
}

export function comparePair(a: PlayerScore, b: PlayerScore): PairComparison {
  const [higher, lower] =
    (a.baselineScore ?? -Infinity) >= (b.baselineScore ?? -Infinity) ? [a, b] : [b, a];
  const lowerTerms = new Map(lower.explanation.baselineTerms.map((t) => [t.key, t]));
  const drivers = higher.explanation.baselineTerms
    .map((t) => {
      const lv = lowerTerms.get(t.key)?.value ?? 0;
      return {
        attribute: t.key,
        weight: t.weight,
        higherValue: t.value,
        lowerValue: lv,
        contribution: t.weight * (t.value - lv),
      };
    })
    .sort((x, y) => Math.abs(y.contribution) - Math.abs(x.contribution));
  const baselineDiff = (higher.baselineScore ?? 0) - (lower.baselineScore ?? 0);
  const ratingDiff = higher.ratingBaseline - lower.ratingBaseline;
  const tie = baselineDiff === 0;
  const fmt = (d: Driver) =>
    `${d.attribute} ${d.contribution >= 0 ? "+" : ""}${d.contribution.toFixed(1)}`;
  const pos = drivers.filter((d) => d.contribution > 0).slice(0, 3);
  const neg = drivers.filter((d) => d.contribution < 0).slice(0, 2);
  const summary = tie
    ? "Equal baseline scores."
    : `Item ${String(higher.itemId)} leads by ${baselineDiff.toFixed(1)}` +
      (ratingDiff < 0 ? ` despite a ${String(-ratingDiff)}-point lower overall rating` : "") +
      `: ${pos.map(fmt).join(", ")}` +
      (neg.length > 0
        ? `; item ${String(lower.itemId)} is stronger in ${neg.map((d) => d.attribute).join(", ")}`
        : "") +
      ".";
  return { higher, lower, baselineDiff, ratingDiff, tie, drivers, summary };
}

export function comparePlayers(
  cards: readonly ScoringCard[],
  position: ScoringPosition,
  profile: ScoringProfile,
  options: ScoreOptions = {},
): Comparison {
  const ranking = rankPlayers(cards, position, profile, { ...options, includeIneligible: true });
  const [top, ...rest] = ranking.entries.map((e) => e.score);
  const pairs = top ? rest.map((s) => comparePair(top, s)) : [];
  const notes: string[] = [];
  for (const e of ranking.entries) {
    const s = e.score;
    if (!s.eligible) notes.push(`Item ${String(s.itemId)} is not eligible for ${position}.`);
    const potential = s.components.reduce((n, c) => n + c.potentialPoints, 0);
    if (potential > 0) {
      notes.push(
        `Item ${String(s.itemId)}: unresolved PlayStyle/Role data could add up to +${potential.toFixed(1)}.`,
      );
    }
    const missing = s.coverage.unavailable
      .map((u) => u.component)
      .filter((c) => c !== "chemistry-style");
    if (missing.length > 0)
      notes.push(`Item ${String(s.itemId)}: unavailable ${missing.join(", ")}.`);
  }
  if (!ranking.enrichedComparable)
    notes.push("Cards have different metadata coverage; compare baseline scores.");
  return { position, ranking, pairs, notes };
}

// --- sensitivity ----------------------------------------------------------------

export interface SensitivityVariant {
  readonly label: string;
  readonly top: readonly (number | null)[];
  /** How many of the baseline top-N remain in this variant's top-N. */
  readonly overlap: number;
  /** Whether the first-ranked card changed. */
  readonly leaderChanged: boolean;
}

export interface Sensitivity {
  readonly position: ScoringPosition;
  readonly topN: number;
  readonly base: readonly (number | null)[];
  readonly variants: readonly SensitivityVariant[];
}

/** Re-ranks under ±perturbation on each weighted attribute, and under alternative profiles. */
export function rankingSensitivity(
  cards: readonly ScoringCard[],
  position: ScoringPosition,
  profile: ScoringProfile,
  opts: { perturbation?: number; topN?: number; alternatives?: readonly ScoringProfile[] } = {},
): Sensitivity {
  const p = opts.perturbation ?? 0.2;
  const n = opts.topN ?? 5;
  const topOf = (prof: ScoringProfile) =>
    rankPlayers(cards, position, prof)
      .entries.slice(0, n)
      .map((e) => e.score.itemId);
  const base = topOf(profile);
  const variant = (label: string, prof: ScoringProfile): SensitivityVariant => {
    const top = topOf(prof);
    return {
      label,
      top,
      overlap: top.filter((id) => base.includes(id)).length,
      leaderChanged: top[0] !== base[0],
    };
  };
  const variants: SensitivityVariant[] = [];
  for (const [attr, w] of Object.entries(profile.positions[position].faceWeights)) {
    if (!w) continue;
    for (const f of [1 + p, 1 - p]) {
      const label = `${attr} ${f > 1 ? "+" : "-"}${String(Math.round(p * 100))}%`;
      variants.push(
        variant(
          label,
          adjustProfile(
            profile,
            { [attr]: f },
            { id: `${profile.id}~${label}`, name: label, description: label },
          ),
        ),
      );
    }
  }
  for (const alt of opts.alternatives ?? []) {
    if (alt.id !== profile.id) variants.push(variant(`profile ${alt.id}`, alt));
  }
  return { position, topN: n, base, variants };
}
