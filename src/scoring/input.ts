/**
 * Builds the scoring engine's card view from an owned card and, optionally,
 * its enrichment. The scoring mode decides which evidence passes:
 *
 *  - enhanced-conservative (the default when enrichment is given): verified
 *    values only. Detailed attributes pass here and are used by the engine
 *    only if they reproduce the card's own face attributes. PlayStyle and
 *    role labels need verified code mappings.
 *  - enhanced-experimental: additionally, PlayStyle codes whose inferred
 *    mapping is "strong" (playStyleInference.ts) get their name, marked
 *    `evidence: "inferred"`. Labels come from the OWNED codes, so Evolutions
 *    and upgrades are reflected and nothing is borrowed from the reference.
 *
 * In both modes, skill moves and weak foot need verified values (their code
 * decoding is inferred), role labels need verified mappings (none exist), and
 * the reference height is withheld: it has no independent check against the
 * owned card. Nothing inferred is ever relabelled as verified.
 */
import type { OwnedPlayer } from "../domain/player.js";
import type { EnrichedPlayer, Resolved } from "../enrichment/enrich.js";
import type { CodeResolution } from "../metadata/codes.js";
import type { CodeRef, ComponentId, ScoringCard, ScoringMode } from "./types.js";

export interface ScoringInputOptions {
  /** Default "enhanced-conservative". "baseline" ignores the enrichment. */
  readonly mode?: ScoringMode;
  /** code → name of strongly supported inferred PlayStyle mappings (experimental mode). */
  readonly inferredPlayStyles?: ReadonlyMap<number, string>;
}

function verifiedValue<T>(r: Resolved<T> | undefined): T | null {
  return r?.status === "verified" ? r.value : null;
}

function refs(
  codes: readonly number[],
  resolved: readonly CodeResolution[] | undefined,
  inferred?: ReadonlyMap<number, string>,
): CodeRef[] {
  return codes.map((code, i) => {
    const r = resolved?.[i];
    if (r?.status === "resolved" && r.code === code) return { code, label: r.label };
    const name = inferred?.get(code);
    return name === undefined ? { code, label: null } : { code, label: name, evidence: "inferred" };
  });
}

export function toScoringCard(
  owned: OwnedPlayer,
  enriched?: EnrichedPlayer | null,
  options: ScoringInputOptions = {},
): ScoringCard {
  const mode = options.mode ?? "enhanced-conservative";
  const e = mode === "baseline" ? null : (enriched ?? null);
  if (e && e.itemId !== owned.itemId)
    throw new RangeError("Enrichment belongs to a different item.");
  const inferred = mode === "enhanced-experimental" ? options.inferredPlayStyles : undefined;
  const exclusions: Partial<Record<ComponentId, string>> = {};
  if (e?.fields.heightCm.status === "verified")
    exclusions.physical =
      "Reference height withheld: it has no independent check against the owned card.";
  if (e?.fields.skillMoves.status === "inferred")
    exclusions["skill-moves"] = "Skill-move code decoding is inferred, not verified.";
  if (e?.fields.weakFoot.status === "inferred")
    exclusions["weak-foot"] = "Weak-foot code decoding is inferred, not verified.";
  if (mode === "enhanced-conservative")
    exclusions.playstyles =
      "No verified PlayStyle mappings (inferred mappings: experimental mode only).";
  if (mode === "enhanced-experimental")
    exclusions.playstyles = "No verified or strongly supported inferred mapping for these codes.";
  if (e) exclusions.roles = "No verified role mappings; inferred role labels are never scored.";
  if (e?.modifiedFromReference)
    exclusions["detailed-attributes"] =
      "Owned card differs from its reference (Evolution, update or stale data); reference attributes withheld.";
  return {
    itemId: owned.itemId,
    rating: owned.rating,
    eligiblePositions: owned.positions.eligible,
    face: owned.attributes.face,
    detailed: verifiedValue(e?.fields.detailedAttributes),
    playStyles: {
      base: refs(owned.playStyles.base, e?.codes.playStyles, inferred),
      plus: refs(owned.playStyles.plus, e?.codes.playStylesPlus, inferred),
    },
    roles: {
      plus: refs(owned.roles.plus, e?.codes.rolesPlus),
      plusPlus: refs(owned.roles.plusPlus, e?.codes.rolesPlusPlus),
    },
    skillMoves: verifiedValue(e?.fields.skillMoves),
    weakFoot: verifiedValue(e?.fields.weakFoot),
    heightCm: null,
    ...(Object.keys(exclusions).length > 0 ? { exclusions } : {}),
  };
}
