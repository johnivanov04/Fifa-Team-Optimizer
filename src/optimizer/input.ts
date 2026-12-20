/**
 * Builds optimizer cards from owned cards. Chemistry classifications come
 * only from explicit declarations (never from rarity codes).
 */
import { toChemistryCard } from "../chemistry/lineupFile.js";
import type { ChemistryProfile } from "../chemistry/types.js";
import type { OwnedPlayer } from "../domain/player.js";
import { toScoringCard } from "../scoring/input.js";
import type { ScoringCard } from "../scoring/types.js";
import type { OptimizerCard } from "./types.js";

/**
 * `scoringCards` (by item ID) replaces the default face-attribute view, e.g.
 * with cards built for an enhanced scoring mode.
 */
export function toOptimizerCards(
  players: readonly OwnedPlayer[],
  declared: ReadonlyMap<number, ChemistryProfile> = new Map(),
  scoringCards?: ReadonlyMap<number, ScoringCard>,
): OptimizerCard[] {
  return players.map((p) => ({
    itemId: p.itemId,
    assetId: p.assetId,
    rating: p.rating,
    chemistry: toChemistryCard(p, declared.get(p.itemId) ?? { classification: "unknown" }),
    scoring: scoringCards?.get(p.itemId) ?? toScoringCard(p, null, { mode: "baseline" }),
    loan: p.loan
      ? {
          matchesRemaining: p.loan.matchesRemaining,
          expiresAtEpochSeconds: p.loan.expiresAtEpochSeconds,
        }
      : null,
  }));
}
