/**
 * Pure, deterministic positional scoring.
 *
 *   baselineScore = Σ faceWeight(position, role) × faceAttribute          (0-100)
 *   enrichedScore = attributeScore + playStyles + roles + skillMoves
 *                   + weakFoot + physical, clamped to 0-100
 *
 * attributeScore uses verified detailed attributes when every weighted one is
 * present, otherwise the face score (never both, to avoid double counting).
 * Bonuses apply only to verified data. Unknown data adds nothing and is
 * reported as unavailable, never as absence. Rankings use the baseline by
 * default because it is comparable across cards with different metadata.
 */
import { validateScoringProfile } from "./profiles.js";
import { adjustProfile, normalize, scale } from "./profiles.js";
import type {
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
  ScoringPosition,
  ScoringProfile,
} from "./types.js";

export interface ScoreOptions {
  /** Tactical role id; defaults to the position's first role. */
  readonly roleId?: string;
}

const validated = new WeakSet<ScoringProfile>();
function assertValid(profile: ScoringProfile): void {
  if (validated.has(profile)) return;
  const problems = validateScoringProfile(profile);
  if (problems.length > 0)
    throw new RangeError(`Invalid scoring profile ${profile.id}: ${problems.join("; ")}`);
  validated.add(profile);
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
  const terms: ScoreTerm[] = [];
  for (const { ref, plus } of all) {
    if (ref.label === null) continue;
    const base = table[ref.label] ?? 0;
    const pts = plus ? base * mult : base;
    if (pts > 0)
      terms.push({
        key: `${ref.label}${plus ? "+" : ""}`,
        weight: 1,
        value: pts,
        contribution: pts,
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
      `${String(all.length)} PlayStyle code(s), none with a verified mapping.`,
      {
        potentialPoints: potential,
      },
    );
  }
  const status = unresolved.length > 0 ? "partial" : "evaluated";
  return component(
    "playstyles",
    status,
    points,
    `${String(all.length - unresolved.length)} of ${String(all.length)} PlayStyle code(s) resolved.`,
    { terms, potentialPoints: potential },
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
      `${String(all.length)} role code(s), none with a verified mapping.`,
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
): ScoreComponent {
  const label = id === "skill-moves" ? "skill moves" : "weak foot";
  if (!considered)
    return component(id, "not-applicable", 0, `${label} not weighted at this position.`);
  if (value === null) return component(id, "unavailable", 0, `No verified ${label} value.`);
  const pts = (value - 3) * profile.bonuses.perStarAboveThree;
  return component(id, "evaluated", pts, `${String(value)}★ ${label}.`, {
    terms: [{ key: `${label} ${String(value)}★`, weight: 1, value: pts, contribution: pts }],
  });
}

function physical(card: ScoringCard, considered: boolean, profile: ScoringProfile): ScoreComponent {
  if (!considered)
    return component("physical", "not-applicable", 0, "Height not weighted at this position.");
  if (card.heightCm === null) return component("physical", "unavailable", 0, "No verified height.");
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

  // Detailed attributes replace (never add to) the face score when complete.
  let attributeTerms = faceTerms;
  const detailedWeights = pos.detailedWeights;
  const detailedTerms =
    card.detailed && Object.keys(detailedWeights).length > 0
      ? weightedTerms(detailedWeights, (k) => card.detailed?.[k as keyof typeof card.detailed])
      : null;
  if (detailedTerms) {
    attributeTerms = detailedTerms;
    components.push(
      component(
        "detailed-attributes",
        "evaluated",
        0,
        "Verified detailed attributes replace the face score.",
        {
          terms: detailedTerms,
        },
      ),
    );
  } else {
    const missing = card.detailed
      ? Object.keys(detailedWeights).filter(
          (k) => card.detailed?.[k as keyof typeof card.detailed] === undefined,
        )
      : [];
    components.push(
      component(
        "detailed-attributes",
        "unavailable",
        0,
        card.detailed
          ? `Verified detailed attributes incomplete (missing ${missing.join(", ")}).`
          : "No verified detailed attributes.",
      ),
    );
  }

  const bonusComponents = [
    playStyles(card, pos, profile),
    roles(card, roleName, profile),
    stars("skill-moves", card.skillMoves, pos.considers.skillMoves, profile),
    stars("weak-foot", card.weakFoot, pos.considers.weakFoot, profile),
    physical(card, pos.considers.height, profile),
    component(
      "chemistry-style",
      "unavailable",
      0,
      "Chemistry-style boosts not applied: FC 27 per-attribute values are unverified. Chemistry is reported separately.",
    ),
  ];
  components.push(...bonusComponents);

  const bonusTerms: ScoreTerm[] = bonusComponents
    .filter((c) => c.points !== 0)
    .map((c) => ({ key: c.id, weight: 1, value: c.points, contribution: c.points }));
  const enrichedTerms = [...attributeTerms, ...bonusTerms];
  const raw = sum(enrichedTerms);
  const enriched = Math.max(0, Math.min(100, raw));

  for (const c of components) {
    if (c.status === "unavailable") limitations.push(`${c.id}: ${c.detail}`);
    if (c.potentialPoints > 0)
      limitations.push(
        `${c.id}: up to +${c.potentialPoints.toFixed(1)} if unresolved data is favourable.`,
      );
  }
  return finish(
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
