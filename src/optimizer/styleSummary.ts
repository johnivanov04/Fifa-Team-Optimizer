/**
 * Per-slot and squad-level chemistry-style details for chemistry-adjusted
 * lineups (EXPERIMENTAL; provider boosts, not verified in-game). Shared by the
 * optimizer and by manual edits, so both report the same numbers.
 */
import {
  findStyle,
  type ChemistryLevel,
  type ChemistryStyleTable,
} from "../scoring/chemistryStyles.js";
import { scorePlayer } from "../scoring/engine.js";
import type { StylePolicy, StyleRecommendation } from "../scoring/styleRecommendations.js";
import type {
  ScoringCard,
  ScoringMode,
  ScoringPosition,
  ScoringProfile,
} from "../scoring/types.js";
import type { SlotChemistryAdjustment, StyleSummary } from "./types.js";

const CONSISTENCY_EPS = 1e-9;

/**
 * How a chemistry-adjusted slot score was reached: the style it uses, the
 * equipped style's score and the best compatible style. `score` must be the
 * score the policy assigns (checked against the recommendation).
 */
export function slotStyleAdjustment(a: {
  readonly card: ScoringCard;
  readonly position: ScoringPosition;
  readonly profile: ScoringProfile;
  readonly mode: ScoringMode;
  readonly level: ChemistryLevel;
  readonly policy: StylePolicy;
  readonly score: number;
  readonly unadjusted: number;
  readonly recommendation: StyleRecommendation | null;
  readonly table?: ChemistryStyleTable;
}): SlotChemistryAdjustment {
  const rec = a.recommendation;
  const useRecommended = a.policy === "optimize" && rec?.best.change === true;
  if (rec) {
    const expected = useRecommended ? rec.best.score : rec.equipped.score;
    if (Math.abs(expected - a.score) > CONSISTENCY_EPS)
      throw new Error(
        `Internal error: slot score ${String(a.score)} ≠ ${a.policy} style score ${String(expected)}.`,
      );
  }
  const override =
    useRecommended && a.table ? (findStyle(a.table, rec.best.styleId) ?? undefined) : undefined;
  const used = scorePlayer(a.card, a.position, a.profile, {
    chemistryLevel: a.level,
    ...(override ? { styleOverride: override } : {}),
  }).chemistryAdjustment;
  return {
    unadjusted: a.unadjusted,
    delta: a.score - a.unadjusted,
    styleId: used?.styleId ?? null,
    styleName: used?.styleName ?? null,
    applied: used?.applied ?? false,
    reason: used?.reason ?? "No chemistry adjustment.",
    styleSource: useRecommended ? "recommended" : "equipped",
    ...(rec
      ? {
          equipped: {
            styleId: rec.equipped.styleId,
            styleName: rec.equipped.styleName,
            score: rec.equipped.score,
            applied: rec.equipped.applied,
          },
          recommended: {
            available: rec.available,
            reason: rec.reason,
            styleId: rec.best.styleId,
            styleName: rec.best.styleName,
            score: rec.best.score,
            improvement: rec.best.improvement,
            change: rec.best.change,
          },
        }
      : { recommended: null }),
  };
}

/** Squad summary: every recommended change and the gain from styles alone (same XI and chemistry). */
export function summarizeStyles(
  policy: StylePolicy,
  slots: readonly {
    readonly slotId: string;
    readonly itemId: number;
    readonly position: string;
    readonly chemistry: number;
    readonly positionalScore: number;
    readonly chemistryAdjustment?: SlotChemistryAdjustment | null;
  }[],
): StyleSummary {
  const n = Math.max(1, slots.length);
  let equippedSum = 0;
  let recommendedSum = 0;
  const changes: StyleSummary["changes"][number][] = [];
  const unavailable: StyleSummary["unavailable"][number][] = [];
  for (const s of slots) {
    const adj = s.chemistryAdjustment ?? null;
    const eq = adj?.equipped?.score ?? s.positionalScore;
    const rec = adj?.recommended ?? null;
    const best = rec?.change ? rec.score : eq;
    equippedSum += eq;
    recommendedSum += best;
    if (rec && !rec.available)
      unavailable.push({ slotId: s.slotId, itemId: s.itemId, reason: rec.reason });
    if (rec?.change)
      changes.push({
        slotId: s.slotId,
        itemId: s.itemId,
        position: s.position,
        chemistry: s.chemistry,
        from: {
          styleId: adj?.equipped?.styleId ?? null,
          styleName: adj?.equipped?.styleName ?? null,
        },
        to: { styleId: rec.styleId, styleName: rec.styleName },
        equippedScore: eq,
        recommendedScore: rec.score,
        improvement: rec.score - eq,
      });
  }
  return {
    policy,
    equippedMean: equippedSum / n,
    recommendedMean: recommendedSum / n,
    meanImprovement: (recommendedSum - equippedSum) / n,
    changes,
    unavailable,
  };
}
