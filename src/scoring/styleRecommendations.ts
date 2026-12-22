/**
 * Chemistry-style recommendations (EXPERIMENTAL; provider-sourced boosts,
 * not verified in-game).
 *
 * For one card, position, scoring mode and individual chemistry level, every
 * compatible style of the card's style table is scored as if it replaced the
 * equipped style (styles never stack; the card is never changed), and the
 * styles are ranked by adjusted positional score.
 *
 * Rules:
 *  - Compatible = same kind as the card (outfield or goalkeeper).
 *  - Ties (within EPS) rank the equipped style first, then lower style ids,
 *    so the result is deterministic and never suggests a needless change.
 *  - A change is recommended only when it scores more than EPS above the
 *    equipped style. At chemistry 0 no style boosts anything, so no change.
 *  - No recommendation without compatible, consistency-checked detailed
 *    attributes (modified and Evolution cards, missing detail): the equipped
 *    style is kept and the reason is reported.
 *
 * The "optimize" policy scores a card at the best style for its slot and
 * chemistry. Chemistry styles do not affect chemistry, and a style changes
 * only its own card's score, so maximizing each card's style separately is
 * exact for the whole lineup (docs/chemistry-adjusted-scoring.md).
 */
import { adjustedModeScore, modeScore, scorePlayer } from "./engine.js";
import type { ChemistryLevel, ChemistryStyle, ChemistryStyleTable } from "./chemistryStyles.js";
import type {
  ChemistryAdjustment,
  ScoringCard,
  ScoringMode,
  ScoringPosition,
  ScoringProfile,
  WeightedBoost,
} from "./types.js";

/** "equipped": the card's own style (Phase 4C). "optimize": the best compatible style. */
export type StylePolicy = "equipped" | "optimize";
export const STYLE_POLICIES: readonly StylePolicy[] = ["equipped", "optimize"];

export const STYLE_EPS = 1e-9;

export interface StyleOption {
  readonly styleId: number;
  readonly styleName: string;
  readonly equipped: boolean;
  /** Adjusted positional score with this style at the level. */
  readonly score: number;
  /** score − unadjusted. */
  readonly delta: number;
  /** score − the equipped style's score. */
  readonly improvement: number;
  readonly boosts: readonly WeightedBoost[];
  /** Boosted attributes without a base value (not scored). */
  readonly unscored: readonly string[];
}

export interface StyleRecommendation {
  readonly level: ChemistryLevel;
  readonly position: ScoringPosition;
  readonly mode: ScoringMode;
  readonly tableId: string;
  /** Score without any style boost. */
  readonly unadjusted: number;
  /** Whether styles could be compared (compatible, consistency-checked detail). */
  readonly available: boolean;
  readonly reason: string;
  readonly equipped: {
    readonly styleId: number | null;
    readonly styleName: string | null;
    readonly score: number;
    /** Whether the equipped style's boosts could be evaluated. */
    readonly applied: boolean;
    readonly reason: string;
  };
  /** Every compatible style, best first (empty when not available). */
  readonly ranked: readonly StyleOption[];
  /** The recommended style: the equipped one unless another scores strictly higher. */
  readonly best: {
    readonly styleId: number | null;
    readonly styleName: string | null;
    readonly score: number;
    readonly improvement: number;
    readonly change: boolean;
  };
}

/** Styles a card of this kind can use, in table order. */
export function compatibleStyles(
  table: ChemistryStyleTable,
  kind: "outfield" | "goalkeeper",
): readonly ChemistryStyle[] {
  return table.styles.filter((s) => s.kind === kind);
}

const compatibleCache = new WeakMap<ChemistryStyleTable, Map<string, readonly ChemistryStyle[]>>();
function cachedCompatible(
  table: ChemistryStyleTable,
  kind: "outfield" | "goalkeeper",
): readonly ChemistryStyle[] {
  let byKind = compatibleCache.get(table);
  if (!byKind) {
    byKind = new Map();
    compatibleCache.set(table, byKind);
  }
  const hit = byKind.get(kind);
  if (hit) return hit;
  const v = compatibleStyles(table, kind);
  byKind.set(kind, v);
  return v;
}

const scoreOf = (a: ChemistryAdjustment, mode: ScoringMode): number | null =>
  mode === "baseline" ? a.baselineScore : a.enrichedScore;

/**
 * Ranks every compatible style for a card at one position and chemistry level.
 * Null when the card has no style view (no table) or no score at the position.
 */
export function recommendStyles(
  card: ScoringCard,
  position: ScoringPosition,
  profile: ScoringProfile,
  mode: ScoringMode,
  level: ChemistryLevel,
  table: ChemistryStyleTable,
  options: { readonly roleId?: string } = {},
): StyleRecommendation | null {
  const view = card.chemistryStyle;
  if (!view) return null;
  if (view.tableId !== table.id)
    throw new RangeError(
      `Card ${String(card.itemId)} carries style table ${view.tableId}, not ${table.id}.`,
    );
  const candidates = cachedCompatible(table, card.face.kind);
  const s = scorePlayer(card, position, profile, {
    ...(options.roleId !== undefined ? { roleId: options.roleId } : {}),
    chemistryLevel: level,
    styleCandidates: candidates,
  });
  const unadjusted = modeScore(s, mode);
  const own = s.chemistryAdjustment;
  const equippedScore = own ? adjustedModeScore(s, mode) : null;
  if (unadjusted === null || !own || equippedScore === null) return null;
  const equipped = {
    styleId: own.styleId,
    styleName: own.styleName,
    score: equippedScore,
    applied: own.applied,
    reason: own.reason,
  };
  const keep = {
    styleId: own.styleId,
    styleName: own.styleName,
    score: equippedScore,
    improvement: 0,
    change: false,
  };
  const base = { level, position, mode, tableId: table.id, unadjusted, equipped };

  const alternatives = s.styleAlternatives ?? [];
  // Detail is the same for every style: if the first candidate cannot be
  // evaluated for that reason, none can.
  const blocked = alternatives.find((a) => !a.applied);
  if (alternatives.length === 0 || blocked)
    return {
      ...base,
      available: false,
      reason:
        alternatives.length === 0
          ? `No ${card.face.kind} styles in table ${table.id}.`
          : `No recommendation: ${blocked?.reason ?? ""}`,
      ranked: [],
      best: keep,
    };

  const ranked: StyleOption[] = alternatives
    .map((a, i) => {
      const st = candidates[i];
      if (!st) throw new Error("Internal error: style alternative without a style.");
      const score = scoreOf(a, mode) ?? unadjusted;
      return {
        styleId: st.id,
        styleName: st.name,
        equipped: st.id === view.styleId,
        score,
        delta: score - unadjusted,
        improvement: score - equippedScore,
        boosts: a.boosts,
        unscored: a.unscored,
      };
    })
    .sort(
      (a, b) =>
        (Math.abs(b.score - a.score) > STYLE_EPS ? b.score - a.score : 0) ||
        Number(b.equipped) - Number(a.equipped) ||
        a.styleId - b.styleId,
    );
  const top = ranked[0];
  const change = top !== undefined && top.score > equippedScore + STYLE_EPS;
  return {
    ...base,
    available: true,
    reason:
      level === 0
        ? "Chemistry 0: no style boosts anything, so no change is recommended."
        : change
          ? `${top.styleName} scores ${(top.score - equippedScore).toFixed(2)} higher than the equipped ${equipped.styleName ?? "style"} (provider table, not verified in-game).`
          : `The equipped ${equipped.styleName ?? "style"} is already the best compatible style here.`,
    ranked,
    best: change
      ? {
          styleId: top.styleId,
          styleName: top.styleName,
          score: top.score,
          improvement: top.score - equippedScore,
          change: true,
        }
      : keep,
  };
}

/**
 * The score a style policy assigns: the equipped style's adjusted score, or
 * the recommended style's. Null when the card has no score at the position.
 */
export function policyScore(rec: StyleRecommendation | null, policy: StylePolicy): number | null {
  if (!rec) return null;
  return policy === "optimize" ? rec.best.score : rec.equipped.score;
}
