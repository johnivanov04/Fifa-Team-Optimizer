/**
 * Lineup evaluation, slot inspection and manual editing.
 *
 * Every number is recalculated with the same engines and objective as the
 * optimizer: Phase 4 baseline positional scores, the Phase 3 chemistry engine
 * for the whole squad, and the Phase 3 validator. Manual edits never carry an
 * optimality claim. Under the chemistry-adjusted objective every starter is
 * scored at the chemistry the engine gives it in THIS lineup, so a swap that
 * changes anyone's chemistry changes their score too, and (under the
 * "optimize" style policy) its recommended style is chosen again for the new
 * slot and chemistry.
 */
import { calculateChemistry } from "../chemistry/engine.js";
import { FC27_RULESET } from "../chemistry/rules.js";
import type {
  ChemistryProfile,
  Formation,
  Manager,
  SquadChemistryResult,
  StartingLineup,
} from "../chemistry/types.js";
import { validateLineup, type LoanPolicy } from "../chemistry/validate.js";
import type { OwnedPlayer } from "../domain/player.js";
import { toOptimizerCards } from "../optimizer/input.js";
import { DEFAULT_CHEMISTRY_WEIGHT, LEXICOGRAPHIC_WEIGHT } from "../optimizer/optimize.js";
import type {
  ObjectiveMode,
  OptimizerCard,
  RecommendedLineup,
  SlotChemistryAdjustment,
} from "../optimizer/types.js";
import { slotStyleAdjustment, summarizeStyles } from "../optimizer/styleSummary.js";
import { adjustedModeScore, modeScore, scorePlayer } from "../scoring/engine.js";
import {
  findStyle,
  type ChemistryLevel,
  type ChemistryStyleTable,
} from "../scoring/chemistryStyles.js";
import {
  recommendStyles,
  type StylePolicy,
  type StyleRecommendation,
} from "../scoring/styleRecommendations.js";
import {
  SCORING_POSITIONS,
  type PlayerScore,
  type ScoringCard,
  type ScoringMode,
  type ScoringPosition,
  type ScoringProfile,
} from "../scoring/types.js";
import type { DisplayLineupDto, EditStepDto, LineupMetricsDto, LineupSlotRef } from "./api.js";

const SCORING: ReadonlySet<string> = new Set(SCORING_POSITIONS);

export const EDITED_NOTE =
  "Edited by hand: scores and chemistry are recalculated for the whole squad, but this lineup " +
  "has not been re-optimized, so no optimality is claimed.";

export class LineupRequestError extends Error {
  override readonly name = "LineupRequestError";
}

export interface LineupContext {
  readonly players: readonly OwnedPlayer[];
  readonly declared: ReadonlyMap<number, ChemistryProfile>;
  readonly formation: Formation;
  readonly manager: Manager | null;
  readonly profile: ScoringProfile;
  readonly objective: ObjectiveMode;
  readonly chemistryWeight: number;
  readonly nowEpochSeconds: number;
  /** Loan policy used for validation (default: active loans allowed). */
  readonly loanPolicy?: "exclude" | "active";
  /** Scoring mode (default baseline). Enhanced modes need `scoringCards` and a referenced profile. */
  readonly scoringMode?: ScoringMode;
  /** Mode-specific scoring cards by item ID (default: face attributes only). */
  readonly scoringCards?: ReadonlyMap<number, ScoringCard>;
  /** The scoring reference behind an enhanced mode (null for baseline). */
  readonly scoringReferenceId?: string | null;
  /** Chemistry-adjusted objective: the style table the scoring cards carry. */
  readonly chemistryStylesId?: string | null;
  /** Chemistry-adjusted objective: that table (style recommendations need it). */
  readonly chemistryStyles?: ChemistryStyleTable | null;
  /** Chemistry-adjusted objective: the style policy (default equipped, as in Phase 4C). */
  readonly stylePolicy?: StylePolicy;
}

/** Constraints a manual replacement must respect (mirrors the optimizer's). */
export interface ReplacementRules {
  readonly loanPolicy: "exclude" | "active";
  readonly strictChemistry: boolean;
  /** The result's hard minimum squad chemistry (0 = none). */
  readonly minChemistry: number;
  /** Excluded from optimization (preferences). */
  readonly excluded: ReadonlySet<number>;
  /** Locked into every XI (preferences). */
  readonly lockedInXi: ReadonlySet<number>;
  /** Slot → item locks for this formation (preferences). */
  readonly slotLocks: ReadonlyMap<string, number>;
}

export function chemistryCoefficient(mode: ObjectiveMode, weight: number): number {
  // chemistry-adjusted: chemistry acts through the style boosts only (never twice).
  if (mode === "quality" || mode === "chemistry-adjusted") return 0;
  if (mode === "chemistry-first") return LEXICOGRAPHIC_WEIGHT;
  return (Number.isFinite(weight) ? weight : DEFAULT_CHEMISTRY_WEIGHT) / 33;
}

interface Prepared {
  readonly cards: ReadonlyMap<number, OptimizerCard>;
  readonly ordered: readonly OptimizerCard[];
}

function prepare(ctx: LineupContext, slots: readonly LineupSlotRef[]): Prepared {
  const cards = new Map(
    toOptimizerCards(ctx.players, ctx.declared, ctx.scoringCards).map((c) => [c.itemId, c]),
  );
  for (const s of slots) {
    if (!ctx.formation.slots.some((f) => f.id === s.slotId))
      throw new LineupRequestError(`Unknown slot ${s.slotId} for ${ctx.formation.id}.`);
  }
  const bySlot = new Map(slots.map((s) => [s.slotId, s.itemId]));
  if (bySlot.size !== slots.length) throw new LineupRequestError("A slot is assigned twice.");
  const ordered = ctx.formation.slots.map((slot) => {
    const id = bySlot.get(slot.id);
    if (id === undefined) throw new LineupRequestError(`Slot ${slot.id} is empty.`);
    const c = cards.get(id);
    if (!c) throw new LineupRequestError(`Card ${String(id)} is not in this snapshot.`);
    return c;
  });
  return { cards, ordered };
}

function toLineup(formation: Formation, cards: readonly OptimizerCard[]): StartingLineup {
  return {
    formation,
    assignments: formation.slots.map((s, i) => {
      const c = cards[i];
      if (!c) throw new Error("Internal error: lineup length mismatch.");
      return { slotId: s.id, card: c.chemistry };
    }),
    substitutes: [],
    reserves: [],
  };
}

const adjustedObjective = (ctx: LineupContext) => ctx.objective === "chemistry-adjusted";

const levelOf = (chem: number): ChemistryLevel =>
  (chem <= 0 ? 0 : chem >= 3 ? 3 : Math.round(chem)) as ChemistryLevel;

const policyOf = (ctx: LineupContext): StylePolicy => ctx.stylePolicy ?? "equipped";

/** Recommendations are pure in (context, card, position, level): cached per context. */
const recCache = new WeakMap<LineupContext, Map<string, StyleRecommendation | null>>();

/** Style recommendation for a card at a position and chemistry (chemistry-adjusted with a table). */
export function recommendationOf(
  card: OptimizerCard,
  position: string,
  ctx: LineupContext,
  chem: number,
): StyleRecommendation | null {
  const table = ctx.chemistryStyles;
  if (!adjustedObjective(ctx) || !table) return null;
  if (!card.chemistry.eligiblePositions.includes(position) || !SCORING.has(position)) return null;
  let cache = recCache.get(ctx);
  if (!cache) {
    cache = new Map();
    recCache.set(ctx, cache);
  }
  const level = levelOf(chem);
  const k = `${String(card.itemId)}|${position}|${String(level)}`;
  const hit = cache.get(k);
  if (hit !== undefined) return hit;
  const v = recommendStyles(
    card.scoring,
    position as ScoringPosition,
    ctx.profile,
    ctx.scoringMode ?? "baseline",
    level,
    table,
  );
  cache.set(k, v);
  return v;
}

/**
 * The PlayerScore behind a slot: with the style boosts at `chem` under the
 * chemistry-adjusted objective (the recommended style under "optimize").
 */
function slotScore(
  card: OptimizerCard,
  position: ScoringPosition,
  ctx: LineupContext,
  chem: number,
): PlayerScore {
  if (!adjustedObjective(ctx)) return scorePlayer(card.scoring, position, ctx.profile);
  const rec = policyOf(ctx) === "optimize" ? recommendationOf(card, position, ctx, chem) : null;
  const override =
    rec?.best.change && ctx.chemistryStyles
      ? (findStyle(ctx.chemistryStyles, rec.best.styleId) ?? undefined)
      : undefined;
  return scorePlayer(card.scoring, position, ctx.profile, {
    chemistryLevel: levelOf(chem),
    ...(override ? { styleOverride: override } : {}),
  });
}

/**
 * A card's positional score in the context's scoring mode (the optimizer's
 * scoreFor, exactly); under the chemistry-adjusted objective, at chemistry `chem`.
 */
function scoreOf(
  card: OptimizerCard,
  position: string,
  ctx: LineupContext,
  chem = 0,
): number | null {
  if (!card.chemistry.eligiblePositions.includes(position) || !SCORING.has(position)) return null;
  const s = slotScore(card, position as ScoringPosition, ctx, chem);
  const mode = ctx.scoringMode ?? "baseline";
  if (!adjustedObjective(ctx)) return modeScore(s, mode);
  // The style scored by slotScore is the policy's style, so both agree (checked in tests).
  return adjustedModeScore(s, mode);
}

/** How a chemistry-adjusted slot score was reached (null for every other objective). */
function adjustmentOf(
  card: OptimizerCard,
  position: string,
  ctx: LineupContext,
  chem: number,
): SlotChemistryAdjustment | null {
  if (!adjustedObjective(ctx)) return null;
  if (!card.chemistry.eligiblePositions.includes(position) || !SCORING.has(position)) return null;
  const s = slotScore(card, position as ScoringPosition, ctx, chem);
  const mode = ctx.scoringMode ?? "baseline";
  const unadjusted = modeScore(s, mode);
  const adjusted = adjustedModeScore(s, mode);
  if (unadjusted === null || adjusted === null || !s.chemistryAdjustment) return null;
  // slotStyleAdjustment checks that the score is the policy's style score.
  const rec = recommendationOf(card, position, ctx, chem);
  return slotStyleAdjustment({
    card: card.scoring,
    position: position as ScoringPosition,
    profile: ctx.profile,
    mode,
    level: levelOf(chem),
    policy: policyOf(ctx),
    score: adjusted,
    unadjusted,
    recommendation: rec,
    ...(ctx.chemistryStyles ? { table: ctx.chemistryStyles } : {}),
  });
}

function loanPolicyFor(p: "exclude" | "active" | undefined): LoanPolicy {
  return p === "exclude" ? "disallow" : "allow-active";
}

function metrics(
  ctx: LineupContext,
  ordered: readonly OptimizerCard[],
): {
  dto: LineupMetricsDto;
  chem: SquadChemistryResult;
} {
  const lineup = toLineup(ctx.formation, ordered);
  const chem = calculateChemistry(lineup, { ruleset: FC27_RULESET, manager: ctx.manager });
  const perSlot = ctx.formation.slots.map((slot, i) => {
    const c = ordered[i];
    const points = chem.players[i]?.points ?? 0;
    return {
      slotId: slot.id,
      score: c ? scoreOf(c, slot.position, ctx, points) : null,
      chemistry: points,
      adjustment: c ? adjustmentOf(c, slot.position, ctx, points) : null,
    };
  });
  // Out-of-position cards contribute 0, as in the optimizer (where they cannot occur).
  const mean = perSlot.reduce((n, s) => n + (s.score ?? 0), 0) / ctx.formation.slots.length;
  const styleSummary =
    adjustedObjective(ctx) && ctx.chemistryStyles
      ? summarizeStyles(
          policyOf(ctx),
          perSlot.map((s, i) => ({
            slotId: s.slotId,
            itemId: ordered[i]?.itemId ?? 0,
            position: ctx.formation.slots[i]?.position ?? "",
            chemistry: s.chemistry,
            positionalScore: s.score ?? 0,
            chemistryAdjustment: s.adjustment,
          })),
        )
      : null;
  const validation = validateLineup(lineup, {
    loanPolicy: loanPolicyFor(ctx.loanPolicy),
    nowEpochSeconds: ctx.nowEpochSeconds,
  });
  return {
    chem,
    dto: {
      meanPositionalScore: mean,
      chemistry: chem.total,
      objective: mean + chemistryCoefficient(ctx.objective, ctx.chemistryWeight) * chem.total,
      perSlot,
      ...(adjustedObjective(ctx) ? { styleSummary } : {}),
      provisional: chem.provisional,
      assumptions: chem.assumptions,
      valid: validation.valid,
      issues: validation.issues.map((i) => i.message),
    },
  };
}

export function evaluate(ctx: LineupContext, slots: readonly LineupSlotRef[]): LineupMetricsDto {
  return metrics(ctx, prepare(ctx, slots).ordered).dto;
}

// --- replacement rules ----------------------------------------------------------------

function loanUsable(card: OptimizerCard, policy: "exclude" | "active", now: number): boolean {
  if (!card.loan) return true;
  if (policy === "exclude") return false;
  const { matchesRemaining: m, expiresAtEpochSeconds: t } = card.loan;
  if (m !== null) return m > 0;
  if (t !== null) return t > now;
  return false;
}

/** Why the card in slot `index` cannot be replaced at all, or null. */
export function slotBlock(
  ctx: LineupContext,
  ordered: readonly OptimizerCard[],
  index: number,
  rules: ReplacementRules,
): string | null {
  const slot = ctx.formation.slots[index];
  const current = ordered[index];
  if (!slot || !current) return `Unknown slot.`;
  const locked = rules.slotLocks.get(slot.id);
  if (locked !== undefined)
    return `${slot.id} is locked for ${ctx.formation.id} (in your settings or in this result's). Unlock the slot and generate again to change it.`;
  if (rules.lockedInXi.has(current.itemId))
    return "This card is locked into every XI. Unlock it in My Club before replacing it.";
  return null;
}

/** Why `candidate` cannot replace the card in slot `index`, or null when it can. */
export function replacementBlock(
  ctx: LineupContext,
  ordered: readonly OptimizerCard[],
  index: number,
  candidate: OptimizerCard,
  rules: ReplacementRules,
): string | null {
  const slot = ctx.formation.slots[index];
  if (!slot) return "Unknown slot.";
  const block = slotBlock(ctx, ordered, index, rules);
  if (block !== null) return block;
  if (ordered[index]?.itemId === candidate.itemId) return "Already in this slot.";
  if (!candidate.chemistry.eligiblePositions.includes(slot.position))
    return `Not eligible for ${slot.position}.`;
  const elsewhere = ordered.findIndex((c, i) => i !== index && c.itemId === candidate.itemId);
  if (elsewhere !== -1)
    return `Already in the XI at ${ctx.formation.slots[elsewhere]?.id ?? "another slot"}.`;
  if (ordered.some((c, i) => i !== index && c.assetId === candidate.assetId))
    return "Another version of this player is already in the XI.";
  if (rules.excluded.has(candidate.itemId))
    return "Excluded from optimization (in your settings or in this result's). Include it and generate again to use it.";
  if (!loanUsable(candidate, rules.loanPolicy, ctx.nowEpochSeconds))
    return rules.loanPolicy === "exclude"
      ? "Loan cards are excluded by the optimization settings."
      : "This loan has expired or has no matches left.";
  if (rules.strictChemistry && candidate.chemistry.profile.classification === "unknown")
    return "No declared classification (the settings require one).";
  if (rules.minChemistry > 0) {
    const swapped = ordered.map((c, i) => (i === index ? candidate : c));
    const chem = metrics(ctx, swapped).dto.chemistry;
    if (chem < rules.minChemistry)
      return `Squad chemistry would drop to ${String(chem)}/33, below this result's minimum of ${String(rules.minChemistry)}. To allow it, lower the minimum chemistry and generate again.`;
  }
  return null;
}

/** Applies one replacement after checking every rule; returns the new slot list. */
export function applyReplacement(
  ctx: LineupContext,
  slots: readonly LineupSlotRef[],
  slotId: string,
  itemId: number,
  rules: ReplacementRules,
): LineupSlotRef[] {
  const { cards, ordered } = prepare(ctx, slots);
  const index = ctx.formation.slots.findIndex((s) => s.id === slotId);
  if (index === -1) throw new LineupRequestError(`Unknown slot ${slotId}.`);
  const candidate = cards.get(itemId);
  if (!candidate) throw new LineupRequestError(`Card ${String(itemId)} is not in this snapshot.`);
  const reason = replacementBlock(ctx, ordered, index, candidate, rules);
  if (reason !== null) throw new LineupRequestError(reason);
  return ctx.formation.slots.map((s, i) => ({
    slotId: s.id,
    itemId: i === index ? itemId : (ordered[i]?.itemId ?? 0),
  }));
}

/** Replays edit steps on the solver's slots (later steps win). */
export function replaySteps(
  original: readonly LineupSlotRef[],
  steps: readonly Pick<EditStepDto, "slotId" | "toItemId">[],
): LineupSlotRef[] {
  const by = new Map(original.map((s) => [s.slotId, s.itemId]));
  for (const st of steps) by.set(st.slotId, st.toItemId);
  return original.map((s) => ({ slotId: s.slotId, itemId: by.get(s.slotId) ?? s.itemId }));
}

// --- display lineups ------------------------------------------------------------------

/** The solver's lineup in display form, with its original optimality claim. */
export function displayFromSolver(
  l: RecommendedLineup,
  scoring: {
    readonly mode: ScoringMode;
    readonly referenceId: string | null;
    readonly chemistryStylesId?: string | null;
  },
): DisplayLineupDto {
  return {
    rank: l.rank,
    origin: "solver",
    optimality: l.optimality,
    formation: l.formation,
    manager: l.manager,
    slots: l.slots.map((s) => ({
      slotId: s.slotId,
      position: s.position,
      itemId: s.itemId,
      rating: s.rating,
      positionalScore: s.positionalScore,
      positionalRank: s.positionalRank,
      chemistry: s.chemistry,
      classification: s.classification,
      loan: s.loan,
      why: s.why,
      edited: false,
      ...(s.chemistryAdjustment ? { chemistryAdjustment: s.chemistryAdjustment } : {}),
    })),
    meanPositionalScore: l.meanPositionalScore,
    chemistry: l.chemistry,
    objective: l.objective,
    objectiveDescription: l.objectiveDescription,
    profileId: l.profileId,
    profileVersion: l.profileVersion,
    scoringMode: scoring.mode,
    scoringReferenceId: scoring.referenceId,
    ...(scoring.chemistryStylesId ? { chemistryStylesId: scoring.chemistryStylesId } : {}),
    ...(l.stylePolicy ? { stylePolicy: l.stylePolicy } : {}),
    ...(l.styleSummary !== undefined ? { styleSummary: l.styleSummary } : {}),
    chemistryProvisional: l.chemistryProvisional,
    chemistryAssumptions: l.chemistryAssumptions,
    valid: l.validation.valid,
    issues: l.validation.issues.map((i) => i.message),
    notes: l.notes,
  };
}

export function slotsOf(l: Pick<DisplayLineupDto, "slots">): LineupSlotRef[] {
  return l.slots.map((s) => ({ slotId: s.slotId, itemId: s.itemId }));
}

/**
 * Recalculates an edited lineup from scratch. Returns null when the slots are
 * identical to the original (the original lineup, and its claim, still apply).
 */
export function displayEdited(
  ctx: LineupContext,
  original: DisplayLineupDto,
  slots: readonly LineupSlotRef[],
): DisplayLineupDto | null {
  const before = new Map(original.slots.map((s) => [s.slotId, s.itemId]));
  if (slots.every((s) => before.get(s.slotId) === s.itemId)) return null;
  const { ordered } = prepare(ctx, slots);
  const m = metrics(ctx, ordered);
  return {
    rank: original.rank,
    origin: "edited",
    optimality: "edited",
    formation: original.formation,
    manager: ctx.manager,
    slots: ctx.formation.slots.map((slot, i) => {
      const c = ordered[i];
      if (!c) throw new Error("Internal error: lineup length mismatch.");
      return {
        slotId: slot.id,
        position: slot.position,
        itemId: c.itemId,
        rating: c.rating,
        positionalScore: m.dto.perSlot[i]?.score ?? 0,
        positionalRank: null,
        chemistry: m.dto.perSlot[i]?.chemistry ?? 0,
        classification: c.chemistry.profile.classification,
        loan: c.loan !== null,
        why: null,
        edited: before.get(slot.id) !== c.itemId,
        ...((a) => (a ? { chemistryAdjustment: a } : {}))(m.dto.perSlot[i]?.adjustment),
      };
    }),
    meanPositionalScore: m.dto.meanPositionalScore,
    chemistry: m.dto.chemistry,
    objective: m.dto.objective,
    objectiveDescription: original.objectiveDescription,
    profileId: ctx.profile.id,
    profileVersion: ctx.profile.version,
    scoringMode: ctx.scoringMode ?? "baseline",
    scoringReferenceId: ctx.scoringReferenceId ?? null,
    ...(adjustedObjective(ctx)
      ? {
          chemistryStylesId: ctx.chemistryStylesId ?? null,
          stylePolicy: policyOf(ctx),
          styleSummary: m.dto.styleSummary ?? null,
        }
      : {}),
    chemistryProvisional: m.dto.provisional,
    chemistryAssumptions: m.dto.assumptions,
    valid: m.dto.valid,
    issues: m.dto.issues,
    notes: [EDITED_NOTE],
  };
}

// --- inspection -----------------------------------------------------------------------

export interface SlotInspection {
  readonly itemId: number;
  readonly position: string;
  readonly score: PlayerScore;
  readonly chemistry: SquadChemistryResult["players"][number];
  readonly lineup: LineupMetricsDto;
  readonly eligibleCount: number;
  /** Chemistry-adjusted with a style table: compatible styles for this slot at its chemistry. */
  readonly styles: StyleRecommendation | null;
  readonly alternatives: readonly {
    readonly itemId: number;
    readonly score: number;
    readonly deltaMean: number;
    readonly deltaChemistry: number;
    readonly deltaObjective: number;
    readonly blocked: string | null;
  }[];
}

/**
 * Explains one slot and lists eligible replacements (not already in the XI),
 * strongest first, each with whole-squad effects and whether the rules allow it.
 */
export function inspect(
  ctx: LineupContext,
  slots: readonly LineupSlotRef[],
  slotId: string,
  rules: ReplacementRules,
  maxAlternatives = 40,
): SlotInspection {
  const { cards, ordered } = prepare(ctx, slots);
  const index = ctx.formation.slots.findIndex((s) => s.id === slotId);
  const slot = ctx.formation.slots[index];
  const card = ordered[index];
  if (!slot || !card) throw new LineupRequestError(`Unknown slot ${slotId}.`);
  if (!SCORING.has(slot.position))
    throw new LineupRequestError(`Position ${slot.position} has no scoring profile.`);
  const base = metrics(ctx, ordered);
  const pc = base.chem.players[index];
  if (!pc) throw new Error("Internal error: chemistry result missing a slot.");
  const inXi = new Set(ordered.map((c) => c.itemId));
  const swapIn = (c: OptimizerCard) => ordered.map((o, i) => (i === index ? c : o));
  // Chemistry-adjusted: a candidate's score depends on its chemistry in the
  // swapped squad, so each candidate is evaluated in that squad.
  const eligible = [...cards.values()]
    .filter((c) => !inXi.has(c.itemId))
    .flatMap((c): { c: OptimizerCard; v: number; m: LineupMetricsDto | null }[] => {
      if (scoreOf(c, slot.position, ctx) === null) return [];
      if (!adjustedObjective(ctx)) return [{ c, v: scoreOf(c, slot.position, ctx) ?? 0, m: null }];
      const m = metrics(ctx, swapIn(c)).dto;
      return [{ c, v: m.perSlot[index]?.score ?? 0, m }];
    })
    .sort((a, b) => b.v - a.v || a.c.itemId - b.c.itemId);
  const alternatives = eligible.slice(0, maxAlternatives).map(({ c, v, m: known }) => {
    const m = known ?? metrics(ctx, swapIn(c)).dto;
    return {
      itemId: c.itemId,
      score: v,
      deltaMean: m.meanPositionalScore - base.dto.meanPositionalScore,
      deltaChemistry: m.chemistry - base.dto.chemistry,
      deltaObjective: m.objective - base.dto.objective,
      blocked: replacementBlock(ctx, ordered, index, c, rules),
    };
  });
  return {
    itemId: card.itemId,
    position: slot.position,
    score: slotScore(card, slot.position as ScoringPosition, ctx, pc.points),
    chemistry: pc,
    lineup: base.dto,
    eligibleCount: eligible.length,
    styles: recommendationOf(card, slot.position, ctx, pc.points),
    alternatives,
  };
}
