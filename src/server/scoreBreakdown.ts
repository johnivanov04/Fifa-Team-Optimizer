/**
 * Lays a PlayerScore out for display in one scoring mode. Pure: it only
 * reorganizes what the engine computed, so the numbers shown always equal the
 * numbers the optimizer and lineup evaluation use.
 */
import { adjustedModeScore, modeScore } from "../scoring/engine.js";
import type { PlayerScore, ScoreComponent, ScoringMode } from "../scoring/types.js";
import type { ScoreBreakdownDto } from "./api.js";

const COMPONENT_LABEL: Readonly<Record<string, string>> = {
  roles: "Roles",
  "skill-moves": "Skill moves",
  "weak-foot": "Weak foot",
  physical: "Height and physical",
  "chemistry-style": "Chemistry style",
};

function find(score: PlayerScore, id: ScoreComponent["id"]): ScoreComponent | undefined {
  return score.components.find((c) => c.id === id);
}

/** Term keys are "Name", "Name+" or either with " (inferred)"; the label is the bare name. */
function bareLabel(key: string, plus: boolean): string {
  const name = key.replace(/ \(inferred\)$/, "");
  return plus ? name.replace(/\+$/, "") : name;
}

export function scoreBreakdown(score: PlayerScore, mode: ScoringMode): ScoreBreakdownDto | null {
  const final = modeScore(score, mode);
  const baseline = score.baselineScore;
  if (final === null || baseline === null) return null;
  const enhanced = mode !== "baseline";
  const det = find(score, "detailed-attributes");
  const ps = find(score, "playstyles");
  const refTerm = det?.terms.find((t) => t.key.startsWith("reference average"));

  const detailedApplied = enhanced && det?.status === "evaluated";
  const detailed: ScoreBreakdownDto["detailed"] = !enhanced
    ? {
        status: "not-in-mode",
        points: 0,
        evidence: null,
        referenceOffset: null,
        note: "Baseline mode scores face attributes only.",
      }
    : {
        status: detailedApplied ? "applied" : "not-applied",
        points: detailedApplied ? det.points : 0,
        evidence: detailedApplied ? "consistency-checked" : null,
        referenceOffset: detailedApplied && refTerm ? refTerm.value : null,
        note: det?.detail ?? "No detailed attributes.",
      };

  const psTerms = ps?.terms.filter((t) => t.key !== "cap") ?? [];
  const cap = ps?.terms.find((t) => t.key === "cap");
  const playStyles: ScoreBreakdownDto["playStyles"] = !enhanced
    ? {
        status: "not-in-mode",
        points: 0,
        items: [],
        uncapped: null,
        note: "Baseline mode adds no PlayStyle points.",
      }
    : {
        status:
          ps?.status === "evaluated"
            ? "applied"
            : ps?.status === "partial"
              ? "partial"
              : "not-applied",
        points: ps && (ps.status === "evaluated" || ps.status === "partial") ? ps.points : 0,
        items: psTerms.map((t) => ({
          label: bareLabel(t.key, t.plus ?? false),
          plus: t.plus ?? false,
          points: t.contribution,
          evidence: t.evidence ?? "verified",
        })),
        uncapped: cap ? psTerms.reduce((n, t) => n + t.contribution, 0) : null,
        note: ps?.detail ?? "No PlayStyles.",
      };

  const adj = score.chemistryAdjustment;
  const notScored = enhanced
    ? score.components
        // With a chemistry adjustment the style is shown in its own section.
        .filter((c) => c.id in COMPONENT_LABEL && c.points === 0)
        .filter((c) => !(adj && c.id === "chemistry-style"))
        .map((c) => ({ component: COMPONENT_LABEL[c.id] ?? c.id, reason: c.detail }))
    : [];
  const adjusted = adj ? adjustedModeScore(score, mode) : null;
  const chemistry: ScoreBreakdownDto["chemistry"] =
    adj && adjusted !== null
      ? {
          level: adj.level,
          tableId: adj.tableId,
          style: { id: adj.styleId, name: adj.styleName },
          hypothetical: adj.hypothetical,
          applied: adj.applied,
          reason: adj.reason,
          boosts: adj.boosts.map((b) => {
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
          unscored: adj.unscored,
          unadjusted: final,
          delta: adjusted - final,
          adjusted,
          evidence: "provider",
        }
      : undefined;

  const usesInferred = playStyles.items.some((i) => i.evidence === "inferred");
  return {
    mode,
    position: score.position,
    baseline,
    detailed,
    playStyles,
    notScored,
    clampAdjustment: enhanced ? score.explanation.clampAdjustment : 0,
    final,
    evidence: usesInferred
      ? "includes-inferred"
      : detailedApplied || playStyles.points !== 0
        ? "consistency-checked"
        : "face-only",
    ...(chemistry ? { chemistry } : {}),
  };
}
