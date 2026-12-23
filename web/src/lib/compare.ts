/**
 * Comparing two lineups (pure; unit tested). Positional scores and objectives
 * are compared only when both lineups were scored by the same model (profile,
 * scoring mode and scoring reference) and objective; chemistry, ratings and
 * players are always comparable.
 */
import type { DisplayLineupDto, ObjectiveMode, ScoringMode, StylePolicy } from "../types.js";
import { OBJECTIVE_LABEL, SCORING_MODE_LABEL, STYLE_POLICY_LABEL } from "./format.js";

export interface CompareSide {
  readonly label: string;
  readonly lineup: DisplayLineupDto;
  readonly profileId: string;
  readonly profileVersion: string;
  readonly profileName: string;
  readonly objective: ObjectiveMode;
  readonly chemistryWeight: number;
  readonly scoringMode: ScoringMode;
  /** The frozen reference behind an enhanced mode (null for baseline). */
  readonly scoringReferenceId: string | null;
  /** Chemistry-adjusted lineups: the frozen style table (null otherwise). */
  readonly chemistryStylesId?: string | null;
  /** Chemistry-adjusted lineups: equipped (default) or optimized (hypothetical) styles. */
  readonly stylePolicy?: StylePolicy;
}

export interface SlotDiff {
  readonly slotId: string;
  readonly position: string;
  readonly a: {
    readonly itemId: number;
    readonly score: number;
    readonly chemistry: number;
  } | null;
  readonly b: {
    readonly itemId: number;
    readonly score: number;
    readonly chemistry: number;
  } | null;
  readonly same: boolean;
}

export interface LineupComparison {
  readonly sameFormation: boolean;
  /** Scores come from the same profile and version, so they are comparable. */
  readonly scoresComparable: boolean;
  /** Objectives are on the same scale (same model, objective mode and weight). */
  readonly objectivesComparable: boolean;
  readonly shared: readonly number[];
  /** In B, not in A. */
  readonly entering: readonly number[];
  /** In A, not in B. */
  readonly leaving: readonly number[];
  readonly slots: readonly SlotDiff[];
  readonly chemistryDelta: number;
  readonly avgRatingDelta: number;
  readonly scoreDelta: number | null;
  readonly objectiveDelta: number | null;
  /** Plain-language explanation of the quality/chemistry trade-off. */
  readonly tradeoff: string;
}

const avg = (xs: readonly number[]) =>
  xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length;
const fmt = (n: number, d = 2) => `${n > 0 ? "+" : ""}${n.toFixed(d)}`;

/**
 * The searches of an objective comparison. Each sets its own chemistry
 * weight: the base request may come from the chemistry-adjusted objective,
 * whose weight is always 0, and must not leak into the balanced search.
 */
export function objectiveVariants(
  adjustedAvailable: boolean,
  chemistryWeight: number,
): { objective: ObjectiveMode; chemistryWeight: number }[] {
  const modes: ObjectiveMode[] = ["balanced", "quality", "chemistry-first"];
  if (adjustedAvailable) modes.push("chemistry-adjusted");
  return modes.map((objective) => ({
    objective,
    chemistryWeight: objective === "chemistry-adjusted" ? 0 : chemistryWeight,
  }));
}

export function compareLineups(A: CompareSide, B: CompareSide): LineupComparison {
  const a = A.lineup;
  const b = B.lineup;
  const aIds = new Set(a.slots.map((s) => s.itemId));
  const bIds = new Set(b.slots.map((s) => s.itemId));
  const sameFormation = a.formation.id === b.formation.id;
  // Chemistry-adjusted scores include style boosts: comparable only with the same
  // table and the same style policy (optimized styles are hypothetical).
  const adjKey = (S: CompareSide) =>
    S.objective === "chemistry-adjusted"
      ? `${S.chemistryStylesId ?? "?"}|${S.stylePolicy ?? "equipped"}`
      : null;
  const adjA = adjKey(A);
  const adjB = adjKey(B);
  const policyOnly =
    adjA !== null &&
    adjB !== null &&
    A.chemistryStylesId === B.chemistryStylesId &&
    (A.stylePolicy ?? "equipped") !== (B.stylePolicy ?? "equipped");
  const sameMode =
    A.scoringMode === B.scoringMode &&
    A.scoringReferenceId === B.scoringReferenceId &&
    adjA === adjB;
  const scoresComparable =
    sameMode && A.profileId === B.profileId && A.profileVersion === B.profileVersion;
  const objectivesComparable =
    scoresComparable &&
    A.objective === B.objective &&
    (A.objective !== "balanced" || A.chemistryWeight === B.chemistryWeight);

  const slotIds = sameFormation
    ? a.slots.map((s) => s.slotId)
    : [...new Set([...a.slots.map((s) => s.slotId), ...b.slots.map((s) => s.slotId)])];
  const pick = (l: DisplayLineupDto, id: string) => {
    const s = l.slots.find((x) => x.slotId === id);
    return s ? { itemId: s.itemId, score: s.positionalScore, chemistry: s.chemistry } : null;
  };
  const slots = slotIds.map((id) => {
    const sa = pick(a, id);
    const sb = pick(b, id);
    const position =
      (a.slots.find((x) => x.slotId === id) ?? b.slots.find((x) => x.slotId === id))?.position ??
      "";
    return {
      slotId: id,
      position,
      a: sa,
      b: sb,
      same: sa !== null && sb !== null && sa.itemId === sb.itemId,
    };
  });

  const chemistryDelta = b.chemistry - a.chemistry;
  const scoreDelta = scoresComparable ? b.meanPositionalScore - a.meanPositionalScore : null;
  const objectiveDelta = objectivesComparable ? b.objective - a.objective : null;
  const avgRatingDelta = avg(b.slots.map((s) => s.rating)) - avg(a.slots.map((s) => s.rating));

  let tradeoff: string;
  if (scoreDelta === null && policyOnly && A.scoringMode === B.scoringMode) {
    tradeoff =
      `One lineup is scored with equipped chemistry styles and the other with optimized (hypothetical) styles, ` +
      `so their positional scores are not compared directly; the lineup's style summary shows the gain from styles alone. ` +
      `${B.label} has ${fmt(chemistryDelta, 0)} chemistry and ${fmt(avgRatingDelta, 1)} average OVR relative to ${A.label}.`;
  } else if (scoreDelta === null && !sameMode) {
    tradeoff =
      `These lineups were scored in different scoring modes (${SCORING_MODE_LABEL[A.scoringMode]} vs ${SCORING_MODE_LABEL[B.scoringMode]}` +
      (adjA !== adjB
        ? ", and only one, or each with a different table, includes chemistry-style boosts"
        : A.scoringMode === B.scoringMode
          ? ", with different scoring references"
          : "") +
      `), so their positional scores are on different scales and are not compared. ` +
      `${B.label} has ${fmt(chemistryDelta, 0)} chemistry and ${fmt(avgRatingDelta, 1)} average OVR relative to ${A.label}.`;
  } else if (scoreDelta === null) {
    tradeoff =
      `These lineups use different tactical profiles (${A.profileName} vs ${B.profileName}), so their positional scores are on different scales and are not compared. ` +
      `${B.label} has ${fmt(chemistryDelta, 0)} chemistry and ${fmt(avgRatingDelta, 1)} average OVR relative to ${A.label}.`;
  } else if (chemistryDelta === 0 && Math.abs(scoreDelta) < 1e-9) {
    tradeoff = "Both lineups have the same chemistry and the same average positional score.";
  } else if ((chemistryDelta >= 0 && scoreDelta >= 0) || (chemistryDelta <= 0 && scoreDelta <= 0)) {
    const better = chemistryDelta + scoreDelta >= 0 ? B.label : A.label;
    tradeoff = `${better} is at least as good on both chemistry and average positional score, so there is no trade-off between them.`;
  } else {
    const chemWinner = chemistryDelta > 0 ? B.label : A.label;
    const qualWinner = chemistryDelta > 0 ? A.label : B.label;
    const worth = (5 / 33) * Math.abs(chemistryDelta);
    tradeoff =
      `${chemWinner} trades individual quality for squad chemistry: ${Math.abs(chemistryDelta)} more chemistry point${Math.abs(chemistryDelta) === 1 ? "" : "s"}, ` +
      `but ${Math.abs(scoreDelta).toFixed(2)} lower average positional score than ${qualWinner}. ` +
      `Under the default balanced objective each chemistry point is worth 5/33 ≈ 0.15 score points, so the chemistry gain is worth ${worth.toFixed(2)}` +
      ` — ${worth > Math.abs(scoreDelta) ? "more" : worth < Math.abs(scoreDelta) ? "less" : "exactly as much"} than the quality given up. ` +
      `The weight is a modelling assumption, not a measured in-game effect.`;
  }

  return {
    sameFormation,
    scoresComparable,
    objectivesComparable,
    shared: [...aIds].filter((id) => bIds.has(id)),
    entering: [...bIds].filter((id) => !aIds.has(id)),
    leaving: [...aIds].filter((id) => !bIds.has(id)),
    slots,
    chemistryDelta,
    avgRatingDelta,
    scoreDelta,
    objectiveDelta,
    tradeoff,
  };
}

// ---------- comparison runs (one per kind) ----------

export type ComparisonKind = "objectives" | "profiles" | "modes" | "frontier";

/** The settings a comparison holds fixed (the varied one is left out). */
export interface ComparisonInputs {
  readonly formationIds: readonly string[];
  readonly profileName: string;
  readonly scoringMode: ScoringMode;
  readonly objective: ObjectiveMode;
  readonly stylePolicy: StylePolicy;
  readonly minChemistry: number;
  readonly includeActiveLoans: boolean;
}

/**
 * A readable summary of a comparison's fixed inputs and scoring context. Each
 * kind leaves out what it varies; it is stored with the comparison so its
 * results are always shown with the settings they were run with.
 */
export function comparisonContext(kind: ComparisonKind, s: ComparisonInputs): string {
  const parts: string[] = [s.formationIds.join(", ")];
  if (kind !== "profiles") parts.push(s.profileName);
  if (kind !== "modes" && kind !== "frontier") parts.push(SCORING_MODE_LABEL[s.scoringMode]);
  if (kind === "frontier") parts.push(SCORING_MODE_LABEL[s.scoringMode]);
  if (kind === "profiles" || kind === "modes") {
    parts.push(OBJECTIVE_LABEL[s.objective]);
    if (s.objective === "chemistry-adjusted") parts.push(STYLE_POLICY_LABEL[s.stylePolicy]);
  }
  if (kind !== "frontier")
    parts.push(
      s.minChemistry > 0 ? `min chemistry ${String(s.minChemistry)}` : "no minimum chemistry",
    );
  parts.push(s.includeActiveLoans ? "loans included" : "loans excluded");
  return parts.join(" · ");
}

/**
 * Applies `patch` to the comparison of `kind` only if it is still the run
 * `id`. A late update from an earlier run, or from another kind, never
 * touches the comparison shown now.
 */
export function patchComparison<C extends { readonly id: number }>(
  all: Readonly<Partial<Record<ComparisonKind, C>>>,
  kind: ComparisonKind,
  id: number,
  patch: (c: C) => C,
): Partial<Record<ComparisonKind, C>> {
  const c = all[kind];
  if (c?.id !== id) return all;
  return { ...all, [kind]: patch(c) };
}
