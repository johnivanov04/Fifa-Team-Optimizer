/**
 * Chemistry-style recommendations laid out for display (EXPERIMENTAL:
 * provider-sourced boosts, not verified in-game; hypothetical, the owned card
 * is never changed).
 */
import type { StyleRecommendation } from "../scoring/styleRecommendations.js";
import type { ScoringMode } from "../scoring/types.js";
import type { StyleOptionDto, StyleRecommendationDto } from "./api.js";

export const STYLE_TOP = 5;

export function styleRecommendationDto(
  rec: StyleRecommendation,
  mode: ScoringMode,
  top = STYLE_TOP,
): StyleRecommendationDto {
  const enhanced = mode !== "baseline";
  return {
    level: rec.level,
    position: rec.position,
    scoringMode: mode,
    tableId: rec.tableId,
    evidence: "provider",
    unadjusted: rec.unadjusted,
    available: rec.available,
    reason: rec.reason,
    equipped: rec.equipped,
    best: rec.best,
    top: rec.ranked.slice(0, top).map((o): StyleOptionDto => ({
      styleId: o.styleId,
      styleName: o.styleName,
      equipped: o.equipped,
      score: o.score,
      delta: o.delta,
      improvement: o.improvement,
      boosts: o.boosts.map((b) => {
        const weight = enhanced ? b.enrichedWeight : b.baselineWeight;
        return {
          attribute: b.attribute,
          base: b.base,
          boost: b.boost,
          boosted: b.boosted,
          applied: b.applied,
          weight,
          points: weight * b.applied,
        };
      }),
      unscored: o.unscored,
    })),
    compatible: rec.ranked.length,
  };
}
