/**
 * Joins intrinsic positional scores with Phase 3 chemistry for a lineup,
 * keeping them separate. No chemistry-adjusted score is produced: FC 27
 * chemistry-style boost values are not verified (docs/meta-scoring.md).
 *
 * For the future optimizer: intrinsic scores exclude chemistry entirely, so
 * chemistry must be added exactly once, from SquadChemistryResult.
 */
import type { SquadChemistryResult, StartingLineup } from "../chemistry/types.js";
import { scorePlayer } from "./engine.js";
import {
  SCORING_POSITIONS,
  type PlayerScore,
  type ScoringCard,
  type ScoringPosition,
  type ScoringProfile,
} from "./types.js";

export interface SlotEvaluation {
  readonly slotId: string;
  readonly position: string;
  readonly itemId: number | null;
  /** Null for empty slots, observed records without attributes, or unsupported positions. */
  readonly intrinsic: PlayerScore | null;
  readonly chemistry: number;
  readonly chemistryAdjustedScore: null;
  readonly notes: readonly string[];
}

export interface LineupEvaluation {
  readonly profileId: string;
  readonly profileVersion: string;
  readonly slots: readonly SlotEvaluation[];
  /** Mean baseline score of slots with a score (not chemistry-adjusted). */
  readonly meanIntrinsic: number | null;
  readonly chemistryTotal: number;
  readonly chemistryProvisional: boolean;
  readonly chemistryAssumptions: readonly string[];
  readonly chemistryAdjustment: { readonly supported: false; readonly reason: string };
  readonly warnings: readonly string[];
}

const POSITIONS: ReadonlySet<string> = new Set(SCORING_POSITIONS);

export function evaluateLineup(
  lineup: StartingLineup,
  cards: ReadonlyMap<number, ScoringCard>,
  chemistry: SquadChemistryResult,
  profile: ScoringProfile,
): LineupEvaluation {
  const bySlot = new Map(chemistry.players.map((p) => [p.slotId, p]));
  const warnings: string[] = [];
  const slots = lineup.formation.slots.map((slot): SlotEvaluation => {
    const chem = bySlot.get(slot.id);
    const itemId = chem?.itemId ?? null;
    const notes: string[] = [];
    let intrinsic: PlayerScore | null = null;
    const card = itemId === null ? undefined : cards.get(itemId);
    if (!POSITIONS.has(slot.position)) {
      notes.push(`Position ${slot.position} has no scoring profile.`);
    } else if (card) {
      intrinsic = scorePlayer(card, slot.position as ScoringPosition, profile);
      if (!intrinsic.eligible)
        notes.push("Out of position: intrinsic score shown for reference only.");
    } else if (chem?.origin === "observed") {
      notes.push("Manually observed record: no attributes recorded, so no intrinsic score.");
    } else if (itemId === null) {
      notes.push("Empty slot.");
    } else {
      notes.push(`Item ${String(itemId)} has no scoring data.`);
    }
    return {
      slotId: slot.id,
      position: slot.position,
      itemId,
      intrinsic,
      chemistry: chem?.points ?? 0,
      chemistryAdjustedScore: null,
      notes,
    };
  });
  const scored = slots.flatMap((s) =>
    s.intrinsic?.baselineScore == null ? [] : [s.intrinsic.baselineScore],
  );
  if (scored.length < slots.length)
    warnings.push(`${String(slots.length - scored.length)} slot(s) have no intrinsic score.`);
  return {
    profileId: profile.id,
    profileVersion: profile.version,
    slots,
    meanIntrinsic: scored.length === 0 ? null : scored.reduce((a, b) => a + b, 0) / scored.length,
    chemistryTotal: chemistry.total,
    chemistryProvisional: chemistry.provisional,
    chemistryAssumptions: chemistry.assumptions,
    chemistryAdjustment: {
      supported: false,
      reason:
        "FC 27 chemistry-style attribute boosts are not verified, so intrinsic score and chemistry are " +
        "reported separately rather than combined.",
    },
    warnings,
  };
}
