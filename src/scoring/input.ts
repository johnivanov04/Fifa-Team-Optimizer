/**
 * Builds the scoring engine's card view from an owned card and, optionally,
 * its enrichment. Only verified values pass through; inferred or missing
 * metadata becomes null (unknown), never a guess.
 */
import type { OwnedPlayer } from "../domain/player.js";
import type { EnrichedPlayer, Resolved } from "../enrichment/enrich.js";
import type { CodeResolution } from "../metadata/codes.js";
import type { CodeRef, ScoringCard } from "./types.js";

function verifiedValue<T>(r: Resolved<T> | undefined): T | null {
  return r?.status === "verified" ? r.value : null;
}

function refs(
  codes: readonly number[],
  resolved: readonly CodeResolution[] | undefined,
): CodeRef[] {
  return codes.map((code, i) => {
    const r = resolved?.[i];
    return { code, label: r?.status === "resolved" && r.code === code ? r.label : null };
  });
}

export function toScoringCard(owned: OwnedPlayer, enriched?: EnrichedPlayer | null): ScoringCard {
  const e = enriched ?? null;
  if (e && e.itemId !== owned.itemId)
    throw new RangeError("Enrichment belongs to a different item.");
  return {
    itemId: owned.itemId,
    rating: owned.rating,
    eligiblePositions: owned.positions.eligible,
    face: owned.attributes.face,
    detailed: verifiedValue(e?.fields.detailedAttributes),
    playStyles: {
      base: refs(owned.playStyles.base, e?.codes.playStyles),
      plus: refs(owned.playStyles.plus, e?.codes.playStylesPlus),
    },
    roles: {
      plus: refs(owned.roles.plus, e?.codes.rolesPlus),
      plusPlus: refs(owned.roles.plusPlus, e?.codes.rolesPlusPlus),
    },
    skillMoves: verifiedValue(e?.fields.skillMoves),
    weakFoot: verifiedValue(e?.fields.weakFoot),
    heightCm: verifiedValue(e?.fields.heightCm),
  };
}
