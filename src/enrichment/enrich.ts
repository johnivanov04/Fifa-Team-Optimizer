/**
 * Metadata enrichment: owned cards + reference metadata -> EnrichedPlayer.
 *
 * Precedence rules:
 *  1. The owned card is authoritative for everything it carries (rating,
 *     positions, face attributes, PlayStyles, Roles, affiliation, codes).
 *     Reference data never overwrites it. Differences are reported as
 *     conflicts, and the card is flagged as modified relative to the reference
 *     (an Evolution, an in-game rating update, or a stale reference).
 *  2. Fields only the reference has (name, height, detailed attributes...)
 *     are "verified" only when they come from the exact card version
 *     (resourceId) or the player identity (assetId), with matching identifiers.
 *     Card-level values borrowed from a different version of the same player
 *     are "inferred". Detailed attributes are never borrowed, and are
 *     withheld when the owned card differs from its reference.
 *  3. Matching uses identifiers only, never names. A reference record whose
 *     identifiers contradict the owned card is a wrong match and is ignored.
 *  4. Missing or ambiguous metadata leaves fields "missing". The owned
 *     record is never rejected.
 */
import type { OwnedPlayer } from "../domain/player.js";
import { canonicalJson } from "../parser/util.js";
import type { MetadataCatalog, Lookup } from "../metadata/catalog.js";
import type { CodeResolution } from "../metadata/codes.js";
import type {
  CardClassification,
  CardMetadata,
  CodeDomain,
  DatasetRef,
  DetailedAttributes,
  PlayerMetadata,
  PreferredFoot,
} from "../metadata/model.js";

/** Where an enriched value came from. */
export type ValueOrigin =
  | "owned-card"
  | "code-table"
  | "player-metadata"
  | "card-metadata"
  /** Card metadata of a different version (the base card) of the same player. */
  | "base-card-metadata";

export type Resolved<T> =
  | {
      readonly status: "verified";
      readonly value: T;
      readonly origin: ValueOrigin;
      readonly source: DatasetRef | null;
    }
  | {
      readonly status: "inferred";
      readonly value: T;
      readonly origin: ValueOrigin;
      readonly source: DatasetRef | null;
      readonly reason: string;
    }
  | { readonly status: "missing"; readonly reason: string };

export type MatchStatus =
  /** Exactly one consistent reference record. */
  | "matched"
  | "missing"
  /** Sources disagree about this identifier; not used. */
  | "ambiguous"
  /** The record's identifiers contradict the owned card; not used. */
  | "identity-mismatch";

export type CardMatchStatus = MatchStatus | "base-version-only";

export interface PlayStyleNames {
  readonly base: readonly string[];
  readonly plus: readonly string[];
}

export interface FieldConflict {
  readonly field: string;
  /** The value that was kept (from the owned card). */
  readonly owned: unknown;
  readonly reference: unknown;
  readonly source: DatasetRef;
}

export interface EnrichedPlayer {
  readonly itemId: number;
  readonly assetId: number;
  readonly resourceId: number;
  /** The owned record, unchanged. */
  readonly owned: OwnedPlayer;
  readonly isSpecialVersion: boolean;
  readonly isLoan: boolean;
  readonly match: { readonly player: MatchStatus; readonly card: CardMatchStatus };
  /**
   * True when the owned card differs from its exact-version reference in a
   * card-defining field: an Evolution, an in-game update, or a stale reference.
   */
  readonly modifiedFromReference: boolean;
  readonly fields: {
    readonly name: Resolved<string>;
    /** Short or common name (e.g. the name printed on the card). */
    readonly commonName: Resolved<string>;
    readonly heightCm: Resolved<number>;
    readonly bodyType: Resolved<string>;
    readonly versionName: Resolved<string>;
    readonly classification: Resolved<CardClassification>;
    readonly detailedAttributes: Resolved<DetailedAttributes>;
    /**
     * Named PlayStyles of the exact card version. "verified" only when every
     * owned trait code decodes through a verified mapping to exactly these
     * names; otherwise "inferred" (the names describe the reference card, and
     * equal counts do not prove the owned card has the same PlayStyles).
     */
    readonly playStyleNames: Resolved<PlayStyleNames>;
    readonly skillMoves: Resolved<number>;
    readonly weakFoot: Resolved<number>;
    readonly preferredFoot: Resolved<PreferredFoot>;
    /** AcceleRATE of the exact card version; withheld when the owned card differs. */
    readonly accelerateType: Resolved<string>;
  };
  /** Every numeric code on the owned card, resolved or explicitly unresolved. */
  readonly codes: {
    readonly nation: CodeResolution | null;
    readonly league: CodeResolution | null;
    readonly club: CodeResolution | null;
    readonly chemistryStyle: CodeResolution | null;
    readonly rarity: CodeResolution | null;
    readonly skillMoves: CodeResolution | null;
    readonly weakFoot: CodeResolution | null;
    readonly preferredFoot: CodeResolution | null;
    readonly playStyles: readonly CodeResolution[];
    readonly playStylesPlus: readonly CodeResolution[];
    readonly rolesPlus: readonly CodeResolution[];
    readonly rolesPlusPlus: readonly CodeResolution[];
  };
  readonly conflicts: readonly FieldConflict[];
}

export function enrichPlayer(owned: OwnedPlayer, catalog: MetadataCatalog): EnrichedPlayer {
  const player = checkPlayer(owned, catalog.player(owned.assetId));
  const card = findCard(owned, catalog);

  const conflicts: FieldConflict[] = card.exact
    ? compareWithReference(owned, card.exact.record, card.exact.source)
    : [];
  if (player.record) conflicts.push(...comparePlayer(owned, player.record, player.record.source));
  const modifiedFromReference = conflicts.some((c) => CARD_DEFINING.has(c.field));

  const resolve = (domain: CodeDomain, code: number | null): CodeResolution | null =>
    code === null ? null : catalog.codes.resolve(domain, code);
  const resolveAll = (domain: CodeDomain, codes: readonly number[]): CodeResolution[] =>
    codes.map((c) => catalog.codes.resolve(domain, c));

  const playStyleCodes = resolveAll("playStyle", owned.playStyles.base);
  const playStylePlusCodes = resolveAll("playStylePlus", owned.playStyles.plus);
  const skillMovesCode = resolve("skillMoves", owned.skillMovesCode);
  const weakFootCode = resolve("weakFoot", owned.weakFootCode);
  const footCode = resolve("preferredFoot", owned.preferredFootCode);

  return {
    itemId: owned.itemId,
    assetId: owned.assetId,
    resourceId: owned.resourceId,
    owned,
    isSpecialVersion: owned.versionKind === "alternate",
    isLoan: owned.loan !== null,
    match: { player: player.status, card: card.status },
    modifiedFromReference,
    fields: {
      name: fromPlayer(player.record, (p) => p.name.display),
      commonName: fromPlayer(player.record, (p) => p.name.common),
      heightCm: fromPlayer(player.record, (p) => p.heightCm),
      bodyType: fromPlayer(player.record, (p) => p.bodyType),
      versionName: fromExactCard(card, (c) => c.versionName),
      classification: fromCard(card, (c) => c.classification, "classification"),
      detailedAttributes: detailedAttributes(card, modifiedFromReference),
      playStyleNames: playStyleNames(
        card,
        modifiedFromReference,
        playStyleCodes,
        playStylePlusCodes,
      ),
      skillMoves: codedStars(skillMovesCode, card, (c) => c.skillMoves, "skill moves"),
      weakFoot: codedStars(weakFootCode, card, (c) => c.weakFoot, "weak foot"),
      preferredFoot: preferredFoot(footCode, player.record),
      accelerateType: modifiedFromReference
        ? missing("owned card differs from the reference; reference AcceleRATE withheld")
        : fromExactCard(card, (c) => c.accelerateType),
    },
    codes: {
      nation: resolve("nation", owned.affiliation.nationId),
      league: resolve("league", owned.affiliation.leagueId),
      club: resolve("club", owned.affiliation.clubId),
      chemistryStyle: resolve("chemistryStyle", owned.chemistryStyleId),
      rarity: resolve("rarity", owned.rarity.rareFlag),
      skillMoves: skillMovesCode,
      weakFoot: weakFootCode,
      preferredFoot: footCode,
      playStyles: playStyleCodes,
      playStylesPlus: playStylePlusCodes,
      rolesPlus: resolveAll("rolePlus", owned.roles.plus),
      rolesPlusPlus: resolveAll("rolePlusPlus", owned.roles.plusPlus),
    },
    conflicts,
  };
}

export function enrichPlayers(
  players: readonly OwnedPlayer[],
  catalog: MetadataCatalog,
): EnrichedPlayer[] {
  return players.map((p) => enrichPlayer(p, catalog));
}

// --- matching ------------------------------------------------------------------

interface Sourced<T> {
  readonly record: T;
  readonly source: DatasetRef;
}

function checkPlayer(
  owned: OwnedPlayer,
  lookup: Lookup<PlayerMetadata>,
): { status: MatchStatus; record: (PlayerMetadata & { source: DatasetRef }) | null } {
  if (lookup.status !== "found") return { status: lookup.status, record: null };
  // The index is keyed by assetId, so a mismatch here is impossible; kept for safety.
  if (lookup.record.assetId !== owned.assetId) return { status: "identity-mismatch", record: null };
  return { status: "matched", record: { ...lookup.record, source: lookup.source } };
}

interface CardMatch {
  readonly status: CardMatchStatus;
  /** Reference for this exact card version. */
  readonly exact: Sourced<CardMetadata> | null;
  /** Reference for the base version, used only for inferences. */
  readonly base: Sourced<CardMetadata> | null;
}

function findCard(owned: OwnedPlayer, catalog: MetadataCatalog): CardMatch {
  const exact = catalog.card(owned.resourceId);
  if (exact.status === "found") {
    return exact.record.assetId === owned.assetId
      ? { status: "matched", exact: exact, base: null }
      : { status: "identity-mismatch", exact: null, base: null };
  }
  if (exact.status === "ambiguous") return { status: "ambiguous", exact: null, base: null };

  // No exact version. A special card may still borrow from its base version
  // (resourceId === assetId), but only as an inference.
  if (owned.resourceId !== owned.assetId) {
    const base = catalog.card(owned.assetId);
    if (base.status === "found" && base.record.assetId === owned.assetId) {
      return { status: "base-version-only", exact: null, base: base };
    }
  }
  return { status: "missing", exact: null, base: null };
}

// --- field resolution ------------------------------------------------------------

function verified<T>(value: T, origin: ValueOrigin, source: DatasetRef | null): Resolved<T> {
  return { status: "verified", value, origin, source };
}
function missing<T>(reason: string): Resolved<T> {
  return { status: "missing", reason };
}

function fromPlayer<T>(
  record: (PlayerMetadata & { source: DatasetRef }) | null,
  get: (p: PlayerMetadata) => T | undefined,
): Resolved<T> {
  if (!record) return missing("no player metadata");
  const value = get(record);
  return value === undefined
    ? missing("not in player metadata")
    : verified(value, "player-metadata", record.source);
}

function fromExactCard<T>(card: CardMatch, get: (c: CardMetadata) => T | undefined): Resolved<T> {
  if (!card.exact) return missing(cardMissingReason(card));
  const value = get(card.exact.record);
  return value === undefined
    ? missing("not in card metadata")
    : verified(value, "card-metadata", card.exact.source);
}

/** Exact version is verified; a base-version value is an inference. */
function fromCard<T>(
  card: CardMatch,
  get: (c: CardMetadata) => T | undefined,
  label: string,
): Resolved<T> {
  if (card.exact) return fromExactCard(card, get);
  if (card.base) {
    const value = get(card.base.record);
    if (value !== undefined) {
      return {
        status: "inferred",
        value,
        origin: "base-card-metadata",
        source: card.base.source,
        reason: `${label} taken from the player's base card; this version may differ`,
      };
    }
  }
  return missing(cardMissingReason(card));
}

function detailedAttributes(card: CardMatch, modified: boolean): Resolved<DetailedAttributes> {
  if (!card.exact) {
    return missing(
      card.base
        ? "only the base version has reference data; its attributes do not apply to this version"
        : cardMissingReason(card),
    );
  }
  if (modified) {
    return missing(
      "owned card differs from the reference (Evolution, update, or stale data); reference attributes withheld",
    );
  }
  return fromExactCard(card, (c) => c.detailedAttributes);
}

/**
 * Named PlayStyles never come from another card version, and are withheld
 * when the owned card differs from its reference. They are "verified" only
 * when the owned trait codes decode (through verified mappings) to exactly
 * the reference names; a matching count alone is not evidence.
 */
function playStyleNames(
  card: CardMatch,
  modified: boolean,
  base: readonly CodeResolution[],
  plus: readonly CodeResolution[],
): Resolved<PlayStyleNames> {
  if (!card.exact) {
    return missing(
      card.base
        ? "PlayStyles are not borrowed from another version of the player"
        : cardMissingReason(card),
    );
  }
  const names = card.exact.record.playStyleNames;
  if (!names) return missing("not in card metadata");
  if (modified) {
    return missing(
      "owned card differs from the reference (Evolution, update, or stale data); reference PlayStyles withheld",
    );
  }
  type ResolvedCode = Extract<CodeResolution, { status: "resolved" }>;
  const labels = (rs: readonly CodeResolution[]): string[] | null =>
    rs.every((r): r is ResolvedCode => r.status === "resolved") ? rs.map((r) => r.label) : null;
  const ownedBase = labels(base);
  const ownedPlus = labels(plus);
  const value = { base: [...names.base], plus: [...names.plus] };
  if (
    ownedBase &&
    ownedPlus &&
    canonicalJson(sorted(ownedBase)) === canonicalJson(sorted(names.base)) &&
    canonicalJson(sorted(ownedPlus)) === canonicalJson(sorted(names.plus))
  ) {
    return verified(value, "card-metadata", card.exact.source);
  }
  return {
    status: "inferred",
    value,
    origin: "card-metadata",
    source: card.exact.source,
    reason:
      ownedBase && ownedPlus
        ? "owned PlayStyle codes decode to different names than the reference"
        : "owned PlayStyle codes have no verified mapping, so the names cannot be confirmed for this item (equal counts are not proof)",
  };
}

/**
 * Skill moves / weak foot: the owned card carries a raw code. A verified code
 * mapping decodes it ("verified"). Otherwise a reference star value cannot be
 * checked against the owned code, so it is "inferred".
 */
function codedStars(
  code: CodeResolution | null,
  card: CardMatch,
  get: (c: CardMetadata) => number | undefined,
  label: string,
): Resolved<number> {
  if (code?.status === "resolved" && code.value !== null) {
    return verified(code.value, "code-table", code.source);
  }
  const ref = card.exact ?? card.base;
  const value = ref ? get(ref.record) : undefined;
  if (ref && value !== undefined) {
    return {
      status: "inferred",
      value,
      origin: card.exact ? "card-metadata" : "base-card-metadata",
      source: ref.source,
      reason: `owned ${label} code has no verified mapping; reference value cannot be checked against it`,
    };
  }
  return missing(
    code === null ? `owned card has no ${label} code` : `no verified ${label} mapping`,
  );
}

function preferredFoot(
  code: CodeResolution | null,
  player: (PlayerMetadata & { source: DatasetRef }) | null,
): Resolved<PreferredFoot> {
  if (code?.status === "resolved") {
    const label = code.label.toLowerCase();
    if (label === "left" || label === "right") return verified(label, "code-table", code.source);
  }
  if (player?.preferredFoot !== undefined) {
    return {
      status: "inferred",
      value: player.preferredFoot,
      origin: "player-metadata",
      source: player.source,
      reason: "owned preferred-foot code has no verified mapping",
    };
  }
  return missing("no verified preferred-foot mapping");
}

function cardMissingReason(card: CardMatch): string {
  switch (card.status) {
    case "ambiguous":
      return "sources disagree about this card version";
    case "identity-mismatch":
      return "card reference belongs to a different player (identifier mismatch)";
    default:
      return "no metadata for this card version";
  }
}

// --- owned vs reference comparison -----------------------------------------------

/** Fields whose difference means the owned card is not the reference card. */
const CARD_DEFINING = new Set([
  "rating",
  "positions.preferred",
  "positions.alternates",
  "faceAttributes",
  "playStyles.base",
  "playStyles.plus",
  "playStyleNames.baseCount",
  "playStyleNames.plusCount",
  "roles.plus",
  "roles.plusPlus",
]);

function compareWithReference(
  owned: OwnedPlayer,
  ref: CardMetadata,
  source: DatasetRef,
): FieldConflict[] {
  const pairs: [string, unknown, unknown][] = [
    ["rating", owned.rating, ref.rating],
    ["positions.preferred", owned.positions.preferred, ref.positions?.preferred],
    [
      "positions.alternates",
      sorted(owned.positions.alternates),
      ref.positions && sorted(ref.positions.alternates),
    ],
    ["faceAttributes", owned.attributes.raw, ref.faceAttributes],
    [
      "playStyles.base",
      sorted(owned.playStyles.base),
      ref.playStyles && sorted(ref.playStyles.base),
    ],
    [
      "playStyles.plus",
      sorted(owned.playStyles.plus),
      ref.playStyles && sorted(ref.playStyles.plus),
    ],
    // Named PlayStyles cannot be compared with owned codes, but a different
    // count does prove the owned card differs (e.g. an Evolution added one).
    ["playStyleNames.baseCount", owned.playStyles.base.length, ref.playStyleNames?.base.length],
    ["playStyleNames.plusCount", owned.playStyles.plus.length, ref.playStyleNames?.plus.length],
    ["roles.plus", sorted(owned.roles.plus), ref.roles && sorted(ref.roles.plus)],
    ["roles.plusPlus", sorted(owned.roles.plusPlus), ref.roles && sorted(ref.roles.plusPlus)],
    ["affiliation.clubId", owned.affiliation.clubId, ref.affiliation?.clubId],
    ["affiliation.leagueId", owned.affiliation.leagueId, ref.affiliation?.leagueId],
    ["affiliation.nationId", owned.affiliation.nationId, ref.affiliation?.nationId],
  ];
  return pairs
    .filter(([, o, r]) => r !== undefined && o !== null && canonicalJson(o) !== canonicalJson(r))
    .map(([field, o, r]) => ({ field, owned: o, reference: r, source }));
}

function comparePlayer(
  owned: OwnedPlayer,
  ref: PlayerMetadata,
  source: DatasetRef,
): FieldConflict[] {
  const o = owned.affiliation.nationId;
  if (ref.nationId === undefined || o === null || o === ref.nationId) return [];
  return [{ field: "player.nationId", owned: o, reference: ref.nationId, source }];
}

function sorted<T extends string | number>(values: readonly T[]): T[] {
  return [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}
