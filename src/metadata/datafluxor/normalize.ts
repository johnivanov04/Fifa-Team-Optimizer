/**
 * Normalizes one DataFluxor card record into the app's reference metadata.
 *
 * Identifier separation:
 *  - EA identifiers (resourceId = `ea_id`, assetId = `player_id`, club,
 *    league, nation, role codes) go into CardMetadata / PlayerMetadata.
 *  - Provider identifiers (`card_id`, DataFluxor PlayStyle ids, provider role
 *    names, card-type slug/group) go into a separate provider record that the
 *    enrichment pipeline never reads.
 *
 * Fail-closed rules:
 *  - DataFluxor PlayStyle ids are NOT EA trait codes (they differ). Only the
 *    published names are kept, and only when every entry has a name.
 *  - Role ids are kept as EA codes (see ROLE_ID_EVIDENCE). Role names are
 *    provider labels, never treated as verified tactical-role mappings.
 *  - Values outside their documented range are dropped with an issue, never
 *    clamped or guessed.
 *  - Price, sales, history, image and asset fields are never copied.
 */
import type {
  CardClassification,
  CardMetadata,
  DetailedAttribute,
  PlayerMetadata,
  PreferredFoot,
} from "../model.js";
import { DfCardSchema, type DfCard, type DfNamed } from "./responses.js";

/**
 * Evidence that DataFluxor role ids use EA's numbering: identical role-id
 * lists (same ids, same order) on 14 of 14 cards cross-checked against an EA
 * club export during the 2026-12-14 evaluation. Role NAMES are not covered.
 */
export const ROLE_ID_EVIDENCE =
  "DataFluxor roles_plus/roles_plus_plus ids equalled EA plusRoles/plusPlusRoles on 14/14 cross-checked cards (evaluation 2026-12-14).";

/** Outfield detailed attributes: DataFluxor key → app key (29 keys). */
export const OUTFIELD_DETAILED_KEYS: Readonly<Record<string, DetailedAttribute>> = {
  acceleration: "acceleration",
  sprint_speed: "sprintSpeed",
  positioning: "positioning",
  finishing: "finishing",
  shot_power: "shotPower",
  long_shots: "longShots",
  volleys: "volleys",
  penalties: "penalties",
  vision: "vision",
  crossing: "crossing",
  fk_accuracy: "freeKickAccuracy",
  short_passing: "shortPassing",
  long_passing: "longPassing",
  curve: "curve",
  agility: "agility",
  balance: "balance",
  reactions: "reactions",
  ball_control: "ballControl",
  dribbling: "dribbling",
  composure: "composure",
  interceptions: "interceptions",
  heading_accuracy: "headingAccuracy",
  defensive_awareness: "defensiveAwareness",
  standing_tackle: "standingTackle",
  sliding_tackle: "slidingTackle",
  jumping: "jumping",
  stamina: "stamina",
  strength: "strength",
  aggression: "aggression",
};

/** Goalkeeper detailed attributes: DataFluxor key → app key (5 keys). */
export const GOALKEEPER_DETAILED_KEYS: Readonly<Record<string, DetailedAttribute>> = {
  gk_diving: "gkDiving",
  gk_handling: "gkHandling",
  gk_kicking: "gkKicking",
  gk_positioning: "gkPositioning",
  gk_reflexes: "gkReflexes",
};

/** Face-attribute keys in EA `attributeArray` order. */
export const OUTFIELD_FACE_KEYS = ["pac", "sho", "pas", "dri", "def", "phy"] as const;
/**
 * Goalkeeper face keys in EA order (DIV HAN KIC REF SPD POS). Observed on one
 * goalkeeper during the evaluation; tests pin the order.
 */
export const GOALKEEPER_FACE_KEYS = ["div", "han", "kic", "ref", "spd", "pos"] as const;

export type CardKind = "outfield" | "goalkeeper";

export interface NormalizeIssue {
  readonly severity: "error" | "warning";
  /** Provider card id, when the record had one. */
  readonly providerCardId: number | null;
  readonly resourceId: number | null;
  readonly field: string;
  readonly message: string;
}

/** Provider-specific data kept apart from EA-keyed metadata. */
export interface DataFluxorProviderRecord {
  /** EA resourceId, only as the join key. */
  readonly resourceId: number;
  readonly providerCardId: number;
  /** DataFluxor's own PlayStyle numbering; not EA trait codes. */
  readonly providerPlayStyleIds: {
    readonly base: readonly number[];
    readonly plus: readonly number[];
  };
  /** Provider role labels, aligned with the role ids. Unverified; null = unnamed. */
  readonly providerRoleLabels: {
    readonly plus: readonly (string | null)[];
    readonly plusPlus: readonly (string | null)[];
  };
  readonly cardType: {
    readonly rarityId: number | null;
    readonly slug: string | null;
    readonly name: string | null;
    readonly group: string | null;
  };
  readonly kind: CardKind;
  readonly detailedCoverage: {
    readonly expected: number;
    readonly present: number;
    readonly missing: readonly string[];
  };
  readonly inGame: boolean | null;
  readonly replaced: boolean;
}

/** Names the provider publishes next to EA affiliation ids. */
export interface AffiliationLabels {
  readonly club: { readonly id: number; readonly name: string } | null;
  readonly league: { readonly id: number; readonly name: string } | null;
  readonly nation: { readonly id: number; readonly name: string } | null;
}

export interface NormalizedCard {
  readonly card: CardMetadata;
  readonly affiliationLabels: AffiliationLabels;
  /** Player identity fields from this record; merged across versions later. */
  readonly player: PlayerMetadata | null;
  readonly provider: DataFluxorProviderRecord;
}

export type NormalizeResult =
  | {
      readonly ok: true;
      readonly value: NormalizedCard;
      readonly issues: readonly NormalizeIssue[];
    }
  | { readonly ok: false; readonly issues: readonly NormalizeIssue[] };

export interface NormalizeOptions {
  /**
   * "ea-codes" (default): role ids are stored as EA role codes, on the
   * evidence in ROLE_ID_EVIDENCE. "omit": role ids are left out.
   */
  readonly roleIds?: "ea-codes" | "omit";
}

const GROUP_CLASSIFICATION: Readonly<Record<string, CardClassification>> = {
  icon: "icon",
  hero: "hero",
  gold: "standard",
  silver: "standard",
  bronze: "standard",
  // "promo" is deliberately absent: it includes Hall of FUT and other cards
  // whose chemistry treatment the provider's group does not describe.
};

const cleanText = (s: string | undefined): string | null => {
  if (s === undefined) return null;
  const t = s.normalize("NFC").replace(/\s+/g, " ").trim();
  return t === "" ? null : t;
};

const inRange = (v: number | undefined, min: number, max: number): v is number =>
  v !== undefined && Number.isInteger(v) && v >= min && v <= max;

export function normalizeDataFluxorCard(
  input: unknown,
  options: NormalizeOptions = {},
): NormalizeResult {
  const parsed = DfCardSchema.safeParse(input);
  if (!parsed.success) {
    const cardId =
      typeof input === "object" && input !== null && "card_id" in input
        ? Number(input.card_id)
        : null;
    return {
      ok: false,
      issues: [
        {
          severity: "error",
          providerCardId: Number.isInteger(cardId) ? cardId : null,
          resourceId: null,
          field: parsed.error.issues[0]?.path.map(String).join(".") ?? "(record)",
          message: `Record does not match the documented card schema: ${parsed.error.issues[0]?.message ?? "invalid"}`,
        },
      ],
    };
  }
  return normalizeParsed(parsed.data, options);
}

function normalizeParsed(r: DfCard, options: NormalizeOptions): NormalizeResult {
  const issues: NormalizeIssue[] = [];
  const issue = (severity: NormalizeIssue["severity"], field: string, message: string) =>
    issues.push({
      severity,
      providerCardId: r.card_id,
      resourceId: r.ea_id > 0 ? r.ea_id : null,
      field,
      message,
    });

  if (r.ea_id <= 0) {
    issue("error", "ea_id", "No exact EA item id; the record cannot be matched and is skipped.");
    return { ok: false, issues };
  }
  if (r.player_id <= 0) {
    issue("error", "player_id", "No base player id; the record cannot be matched and is skipped.");
    return { ok: false, issues };
  }
  if (r.in_game === false) issue("warning", "in_game", "Provider marks the card as not in game.");
  if (r.replaced === true) {
    issue("warning", "replaced", "Provider marks this record as a replaced club-move copy.");
  }

  const position = cleanText(r.position)?.toUpperCase() ?? null;
  const kind: CardKind = position === "GK" ? "goalkeeper" : "outfield";

  // --- card -------------------------------------------------------------------
  const card: Record<string, unknown> = { resourceId: r.ea_id, assetId: r.player_id };

  const versionName = cleanText(r.rarity_name);
  if (versionName) card["versionName"] = versionName;

  const group = cleanText(r.rarity_group)?.toLowerCase() ?? null;
  const classification = group === null ? undefined : GROUP_CLASSIFICATION[group];
  if (classification) card["classification"] = classification;
  else if (group !== null && group !== "promo") {
    issue("warning", "rarity_group", `Unknown card group "${group}"; classification left unset.`);
  }

  if (inRange(r.rating, 1, 99)) card["rating"] = r.rating;
  else issue("warning", "rating", `Rating ${String(r.rating)} is outside 1-99; dropped.`);

  if (position && r.alt_positions !== undefined) {
    const alternates = [
      ...new Set(r.alt_positions.map((p) => cleanText(p)?.toUpperCase() ?? "")),
    ].filter((p) => p !== "" && p !== position);
    card["positions"] = { preferred: position, alternates };
  }

  const face = faceAttributes(r.stats ?? null, kind, issue);
  if (face) card["faceAttributes"] = face;

  const detailed = detailedAttributes(r.details?.detailed_stats, kind, issue);
  if (detailed.values) card["detailedAttributes"] = detailed.values;

  if (r.skills !== undefined) {
    if (inRange(r.skills, 1, 5)) card["skillMoves"] = r.skills;
    else issue("warning", "skills", `Skill moves ${String(r.skills)} outside 1-5 stars; dropped.`);
  }
  if (r.weak_foot !== undefined) {
    if (inRange(r.weak_foot, 1, 5)) card["weakFoot"] = r.weak_foot;
    else issue("warning", "weak_foot", `Weak foot ${String(r.weak_foot)} outside 1-5; dropped.`);
  }

  const names = playStyleNames(r.details, issue);
  if (names) card["playStyleNames"] = names;

  const rolesPlus = r.details?.roles_plus ?? [];
  const rolesPlusPlus = r.details?.roles_plus_plus ?? [];
  if (
    (options.roleIds ?? "ea-codes") === "ea-codes" &&
    r.details?.roles_plus !== undefined &&
    r.details.roles_plus_plus !== undefined
  ) {
    card["roles"] = { plus: rolesPlus.map((x) => x.id), plusPlus: rolesPlusPlus.map((x) => x.id) };
  }

  const accelerate = cleanText(r.details?.accelerate_type)?.toUpperCase();
  if (accelerate) card["accelerateType"] = accelerate;

  const affiliation: Record<string, number> = {};
  if (r.club_id !== undefined && r.club_id > 0) affiliation["clubId"] = r.club_id;
  if (r.league_id !== undefined && r.league_id > 0) affiliation["leagueId"] = r.league_id;
  if (r.nation_id !== undefined && r.nation_id > 0) affiliation["nationId"] = r.nation_id;
  if (Object.keys(affiliation).length > 0) card["affiliation"] = affiliation;

  // --- player -----------------------------------------------------------------
  let player: PlayerMetadata | null = null;
  const display = cleanText(r.name);
  if (display) {
    const common = cleanText(r.short_name);
    const p: Record<string, unknown> = {
      assetId: r.player_id,
      name: common && common !== display ? { display, common } : { display },
    };
    if (r.height_cm !== undefined) {
      if (inRange(r.height_cm, 100, 250)) p["heightCm"] = r.height_cm;
      else
        issue("warning", "height_cm", `Height ${String(r.height_cm)} cm is implausible; dropped.`);
    }
    if (r.nation_id !== undefined && r.nation_id > 0) p["nationId"] = r.nation_id;
    const foot = preferredFoot(r.foot);
    if (foot) p["preferredFoot"] = foot;
    else if (r.foot !== undefined)
      issue("warning", "foot", `Unknown foot value "${r.foot}"; dropped.`);
    player = p as unknown as PlayerMetadata;
  } else {
    issue("warning", "name", "Record has no player name; player identity left out.");
  }

  const provider: DataFluxorProviderRecord = {
    resourceId: r.ea_id,
    providerCardId: r.card_id,
    providerPlayStyleIds: {
      base: (r.details?.play_styles ?? []).map((x) => x.id),
      plus: (r.details?.play_styles_plus ?? []).map((x) => x.id),
    },
    providerRoleLabels: {
      plus: rolesPlus.map((x) => cleanText(x.name)),
      plusPlus: rolesPlusPlus.map((x) => cleanText(x.name)),
    },
    cardType: {
      rarityId: r.rarity_id ?? null,
      slug: cleanText(r.rarity),
      name: versionName,
      group,
    },
    kind,
    detailedCoverage: detailed.coverage,
    inGame: r.in_game ?? null,
    replaced: r.replaced === true,
  };

  return {
    ok: true,
    value: {
      card: card as unknown as CardMetadata,
      player,
      provider,
      affiliationLabels: {
        club: label(r.club_id, r.club),
        league: label(r.league_id, r.league),
        nation: label(r.nation_id, r.nation),
      },
    },
    issues,
  };
}

function label(
  id: number | undefined,
  name: string | undefined,
): { id: number; name: string } | null {
  const n = cleanText(name);
  return id !== undefined && id > 0 && n !== null ? { id, name: n } : null;
}

function preferredFoot(value: string | undefined): PreferredFoot | null {
  const v = cleanText(value)?.toLowerCase();
  if (v === "r" || v === "right") return "right";
  if (v === "l" || v === "left") return "left";
  return null;
}

type IssueFn = (severity: NormalizeIssue["severity"], field: string, message: string) => void;

function faceAttributes(
  stats: Readonly<Record<string, number>> | null,
  kind: CardKind,
  issue: IssueFn,
): [number, number, number, number, number, number] | null {
  if (stats === null) return null;
  const keys = kind === "goalkeeper" ? GOALKEEPER_FACE_KEYS : OUTFIELD_FACE_KEYS;
  const other = kind === "goalkeeper" ? OUTFIELD_FACE_KEYS : GOALKEEPER_FACE_KEYS;
  if (other.some((k) => k in stats) && !keys.some((k) => k in stats)) {
    issue(
      "warning",
      "stats",
      `Face stats are for ${kind === "goalkeeper" ? "an outfield player" : "a goalkeeper"} but the position says ${kind}; face attributes dropped.`,
    );
    return null;
  }
  const values = keys.map((k) => stats[k]);
  if (values.some((v) => !inRange(v, 1, 99))) {
    issue("warning", "stats", "Face stats are incomplete or out of range; dropped.");
    return null;
  }
  return values as [number, number, number, number, number, number];
}

function detailedAttributes(
  stats: Readonly<Record<string, number>> | undefined,
  kind: CardKind,
  issue: IssueFn,
): {
  values: Partial<Record<DetailedAttribute, number>> | null;
  coverage: DataFluxorProviderRecord["detailedCoverage"];
} {
  const expectedMap = kind === "goalkeeper" ? GOALKEEPER_DETAILED_KEYS : OUTFIELD_DETAILED_KEYS;
  const expected = Object.keys(expectedMap);
  if (stats === undefined) {
    return { values: null, coverage: { expected: expected.length, present: 0, missing: expected } };
  }
  const values: Partial<Record<DetailedAttribute, number>> = {};
  for (const [key, value] of Object.entries(stats)) {
    // Goalkeepers have real outfield attributes in game; outfield cards'
    // goalkeeping attributes are not published and are not expected here.
    const target =
      expectedMap[key] ?? (kind === "goalkeeper" ? OUTFIELD_DETAILED_KEYS[key] : undefined);
    if (target === undefined) {
      issue(
        "warning",
        `details.detailed_stats.${key}`,
        GOALKEEPER_DETAILED_KEYS[key] !== undefined
          ? "Goalkeeping attribute on an outfield card; dropped."
          : "Unknown detailed attribute; dropped.",
      );
      continue;
    }
    if (!inRange(value, 1, 99)) {
      issue(
        "warning",
        `details.detailed_stats.${key}`,
        `Value ${String(value)} outside 1-99; dropped.`,
      );
      continue;
    }
    values[target] = value;
  }
  const missing = expected.filter((k) => {
    const target = expectedMap[k];
    return target === undefined || values[target] === undefined;
  });
  if (missing.length > 0 && missing.length < expected.length) {
    issue(
      "warning",
      "details.detailed_stats",
      `Incomplete ${kind} detailed attributes (missing ${missing.join(", ")}).`,
    );
  }
  return {
    values: Object.keys(values).length > 0 ? values : null,
    coverage: { expected: expected.length, present: expected.length - missing.length, missing },
  };
}

function playStyleNames(
  details: DfCard["details"],
  issue: IssueFn,
): { base: string[]; plus: string[] } | null {
  // Both lists must be present: an absent list is unknown, not empty.
  if (details?.play_styles === undefined || details.play_styles_plus === undefined) return null;
  const names = (list: readonly DfNamed[]): string[] | null => {
    const out = list.map((x) => cleanText(x.name));
    return out.every((n): n is string => n !== null) ? out : null;
  };
  const base = names(details.play_styles);
  const plus = names(details.play_styles_plus);
  if (base === null || plus === null) {
    issue(
      "warning",
      "details.play_styles",
      "At least one PlayStyle has no name; named PlayStyles left out rather than published incomplete.",
    );
    return null;
  }
  return { base, plus };
}
