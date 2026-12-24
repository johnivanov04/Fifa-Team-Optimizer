/**
 * Transfer market candidates (Phase 7A): hypothetical purchases, kept apart
 * from owned cards. See docs/transfer-optimization.md.
 *
 * A candidate is one exact card version (resource ID) of one player (asset
 * ID) with a QUOTED price on one platform at one time. It is never an owned
 * item: it has no item ID, and the optimizer sees it under a negative solver
 * key with its price attached. Quoted prices are observations, not
 * guaranteed purchase prices.
 *
 * Validation fails closed: a candidate with a missing, non-integer or
 * non-positive price, an unknown identity, positions or face attributes that
 * do not fit, or detailed attributes that do not reproduce its own face
 * attributes is rejected with a reason. A price is never read as zero.
 */
import { z } from "zod";
import type { ChemistryClassification, ChemistryProfile } from "../chemistry/types.js";
import { isKnownPosition } from "../domain/player.js";
import { DETAILED_ATTRIBUTES, type DetailedAttributes } from "../metadata/model.js";
import type { OptimizerCard } from "../optimizer/types.js";
import { findStyle, type ChemistryStyleTable } from "../scoring/chemistryStyles.js";
import { faceConsistency } from "../scoring/faceModel.js";
import type { CodeRef, ComponentId, ScoringCard, ScoringMode } from "../scoring/types.js";

export const MARKET_SCHEMA_VERSION = 1;
export const MARKET_PLATFORMS = ["console", "pc"] as const;
export type MarketPlatform = (typeof MARKET_PLATFORMS)[number];

/** Default price freshness: older quotes are flagged stale. */
export const DEFAULT_MAX_PRICE_AGE_HOURS = 24;
/**
 * Real (imported) markets: the provider marks a quote stale after 15
 * minutes, so real plans default to that threshold, exclude stale quotes and
 * use per-card reads only. Explicit settings override each default.
 */
export const REAL_MARKET_DEFAULTS = {
  maxPriceAgeHours: 0.25,
  stale: "exclude",
  quoteQuality: "per-card",
} as const;

const Id = z.number().int().positive();
const Attr = z.number().int().min(1).max(99);
const OutfieldFace = z.strictObject({
  kind: z.literal("outfield"),
  pace: Attr,
  shooting: Attr,
  passing: Attr,
  dribbling: Attr,
  defending: Attr,
  physical: Attr,
});
const GoalkeeperFace = z.strictObject({
  kind: z.literal("goalkeeper"),
  diving: Attr,
  handling: Attr,
  kicking: Attr,
  reflexes: Attr,
  speed: Attr,
  positioning: Attr,
});

export const MarketCandidateSchema = z.strictObject({
  /** Unique within the dataset. */
  candidateId: z.string().min(1).max(80),
  /** Exact card version. */
  resourceId: Id,
  /** Underlying player: one version per player in a squad. */
  assetId: Id,
  name: z.string().min(1).max(120),
  shortName: z.string().min(1).max(60).nullable(),
  versionName: z.string().min(1).max(80),
  rating: z.number().int().min(40).max(99),
  positions: z.strictObject({
    preferred: z.string(),
    eligible: z.array(z.string()).min(1).max(8),
  }),
  affiliation: z.strictObject({
    clubId: Id.nullable(),
    leagueId: Id.nullable(),
    nationId: Id.nullable(),
  }),
  /** Raw EA gender code (affiliation flags only); null when unknown. */
  genderCode: z.number().int().min(0).max(1).nullable(),
  /**
   * Chemistry classification of this card version, with its basis. "unknown"
   * is provisional chemistry (excluded in strict mode), as for owned cards.
   */
  classification: z.strictObject({
    value: z.enum(["standard", "icon", "hero", "hall-of-fut", "unknown"]),
    basis: z.enum(["provider", "synthetic", "declared"]),
  }),
  face: z.discriminatedUnion("kind", [OutfieldFace, GoalkeeperFace]),
  /** Reference detailed attributes of this exact version, or null. */
  detailed: z.partialRecord(z.enum(DETAILED_ATTRIBUTES), Attr).nullable(),
  /** EA PlayStyle codes, as on owned cards (names come from the same mappings). */
  playStyles: z.strictObject({
    base: z.array(z.number().int().nonnegative()).max(20),
    plus: z.array(z.number().int().nonnegative()).max(10),
    /**
     * PlayStyle names as the provider publishes them, when the listing has
     * no EA codes. Scored only in experimental mode, and only for names the
     * frozen reference maps (as inferred), exactly as for owned cards.
     */
    names: z
      .strictObject({
        base: z.array(z.string().min(1).max(60)).max(20),
        plus: z.array(z.string().min(1).max(60)).max(10),
      })
      .exactOptional(),
  }),
  /**
   * How complete `positions.eligible` is. "complete": every eligible
   * position is known. "primary-only": only the main position is known.
   * "primary-and-filter": the main position plus positions a documented
   * position filter confirmed. Unknown positions are never added.
   */
  positionsEvidence: z.enum(["complete", "primary-only", "primary-and-filter"]).exactOptional(),
  /**
   * The chemistry style on the listing, when the quote records one. Null: no
   * style is assumed (no boosts with equipped styles). A price never includes
   * a chemistry-style consumable.
   */
  chemistryStyleId: z.number().int().nonnegative().nullable(),
  price: z.strictObject({
    /** Whole coins. Missing, zero, negative or fractional prices are rejected. */
    coins: z.number(),
    platform: z.enum(MARKET_PLATFORMS),
    /** When the price was observed (ISO 8601). */
    observedAt: z.iso.datetime({ offset: true }),
    /** Always a quote: what the card was listed or sold for, not a guaranteed price. */
    kind: z.literal("quoted"),
    /** Which provider read the quote came from (real markets). */
    source: z.enum(["prices-endpoint", "list-quote", "list-summary"]).exactOptional(),
    /** Age the provider reported when the quote was retrieved. */
    ageSecondsAtRetrieval: z.number().int().nonnegative().exactOptional(),
    /** The provider holds a newer, unconfirmed read; this is the last confirmed one. */
    unconfirmed: z.boolean().exactOptional(),
    /**
     * Real markets: true for the provider's per-card read (with listings and
     * a price range), false for its coarser players-list price. Unset for
     * demonstration data.
     */
    exact: z.boolean().exactOptional(),
    /**
     * Real markets: the provider's latest per-card read for this market (its
     * listings and EA price range), recorded beside the quote so the quote
     * can be checked against it. See `quoteSupport`.
     */
    perCardRead: z
      .strictObject({
        observedAt: z.iso.datetime({ offset: true }).exactOptional(),
        lowest: z.number().int().nonnegative(),
        listings: z.number().int().nonnegative(),
        rangeMin: z.number().int().nonnegative(),
        rangeMax: z.number().int().nonnegative(),
        atRangeMax: z.boolean(),
        withheld: z.boolean(),
      })
      .exactOptional(),
  }),
  provenance: z.strictObject({
    source: z.string().min(1).max(80),
    note: z.string().max(300).nullable(),
    /** Provider's own card id (never an EA id). */
    providerCardId: z.number().int().positive().exactOptional(),
  }),
});
export type MarketCandidate = z.infer<typeof MarketCandidateSchema>;

export const MarketDatasetSchema = z.strictObject({
  schemaVersion: z.literal(MARKET_SCHEMA_VERSION),
  /** True for generated demonstration data (labelled as such everywhere). */
  synthetic: z.boolean(),
  source: z.string().min(1).max(120),
  generatedAt: z.iso.datetime({ offset: true }),
  /** Real imports: how and when the candidates were retrieved. */
  import: z
    .strictObject({
      provider: z.string().min(1).max(40),
      importId: z.string().min(1).max(80),
      importedAt: z.iso.datetime({ offset: true }),
      requestsMade: z.number().int().nonnegative(),
      platforms: z.array(z.enum(MARKET_PLATFORMS)).min(1),
      note: z.string().max(500),
    })
    .exactOptional(),
  candidates: z.array(z.unknown()).max(50_000),
});
export type MarketDataset = Omit<z.infer<typeof MarketDatasetSchema>, "candidates"> & {
  readonly candidates: readonly MarketCandidate[];
};

export interface MarketPolicy {
  readonly platform: MarketPlatform;
  /** Quotes older than this are stale. */
  readonly maxPriceAgeHours: number;
  /** "flag" (default): keep stale quotes and say so. "exclude": drop them. */
  readonly stale: "flag" | "exclude";
  readonly nowEpochMs: number;
  /**
   * "per-card": in a real market, use only quotes the provider marks as a
   * per-card read (`price.exact` true); players-list prices and unflagged
   * quotes are left out. "any" (default here): use every valid quote.
   * Demonstration quotes are never affected.
   */
  readonly quoteQuality?: QuoteQuality;
  /** Default "assume-standard". */
  readonly special?: SpecialPolicy;
}

export const QUOTE_QUALITIES = ["per-card", "any"] as const;
export type QuoteQuality = (typeof QUOTE_QUALITIES)[number];

/**
 * Candidates whose special chemistry type is unresolved: real cards the
 * provider labels Icon, Hero, or a promo group that does not settle the
 * type. "assume-standard" (default) scores them as standard cards for
 * chemistry, which may over- or underestimate chemistry; "exclude" leaves
 * them out. Demonstration candidates are unaffected.
 */
export const SPECIAL_POLICIES = ["assume-standard", "exclude"] as const;
export type SpecialPolicy = (typeof SPECIAL_POLICIES)[number];

/** Why a quote is not supported by the provider's own per-card evidence. */
export type QuoteProblem = "list-without-listing" | "list-outside-range" | "at-ea-maximum";
export const QUOTE_PROBLEM_TEXT: Record<QuoteProblem, string> = {
  "list-without-listing":
    "a players-list price that the card's last per-card read does not support (nothing listed, no EA price range)",
  "list-outside-range": "a players-list price outside the card's EA price range",
  "at-ea-maximum": "the lowest listing is at the card's EA maximum price (ambiguous)",
};

/**
 * Checks a real quote against the provider's per-card evidence. A per-card
 * read is supported unless its lowest listing sits at the EA maximum. A
 * players-list price is supported only when the card's last per-card read on
 * the same market found listings and an EA price range, and the price lies
 * inside that range. Quotes without an exactness flag (demonstration data)
 * are not checked.
 */
export function quoteSupport(q: {
  readonly coins: number;
  readonly exact?: boolean | null | undefined;
  readonly perCardRead?:
    | {
        readonly lowest: number;
        readonly listings: number;
        readonly rangeMin: number;
        readonly rangeMax: number;
        readonly atRangeMax: boolean;
      }
    | null
    | undefined;
}): QuoteProblem | null {
  const r = q.perCardRead ?? null;
  if (q.exact === true) return r?.atRangeMax === true ? "at-ea-maximum" : null;
  if (q.exact !== false) return null;
  if (r === null || r.lowest <= 0 || r.listings === 0 || r.rangeMax <= 0)
    return "list-without-listing";
  if (q.coins < r.rangeMin || q.coins > r.rangeMax) return "list-outside-range";
  return null;
}

/** A real candidate whose special chemistry type the provider label does not settle. */
export function unresolvedSpecial(c: MarketCandidate): boolean {
  return c.classification.basis === "provider" && c.classification.value !== "standard";
}

export interface AcceptedCandidate {
  readonly candidate: MarketCandidate;
  readonly ageHours: number;
  readonly stale: boolean;
}

export interface RejectedCandidate {
  /** The candidate ID when readable, otherwise its position in the file. */
  readonly ref: string;
  readonly reasons: readonly string[];
}

export interface MarketSelection {
  readonly synthetic: boolean;
  readonly source: string;
  readonly platform: MarketPlatform;
  readonly accepted: readonly AcceptedCandidate[];
  readonly rejected: readonly RejectedCandidate[];
  /** Valid candidates priced on another platform (never mixed in). */
  readonly otherPlatform: number;
  /** Valid candidates dropped as stale ("exclude" policy). */
  readonly excludedStale: number;
  /** Valid candidates whose only quote is a players-list price ("per-card" policy). */
  readonly excludedInexact: number;
  /** Valid candidates left out because their special chemistry type is unresolved. */
  readonly excludedSpecial: number;
  /** Valid candidates whose exact version is already owned (nothing to buy). */
  readonly alreadyOwned: readonly string[];
}

/** Problems with one parsed candidate (empty when it is usable). */
export function candidateProblems(c: MarketCandidate, nowEpochMs: number): string[] {
  const out: string[] = [];
  if (!Number.isFinite(c.price.coins)) out.push("price is not a number");
  else if (!Number.isInteger(c.price.coins)) out.push("price is not a whole number of coins");
  else if (c.price.coins <= 0) out.push("price must be positive (an unknown price is never 0)");
  const observed = Date.parse(c.price.observedAt);
  if (!Number.isFinite(observed)) out.push("price observation time is invalid");
  else if (observed > nowEpochMs + 5 * 60_000) out.push("price observation time is in the future");
  const eligible = c.positions.eligible;
  const unknown = eligible.filter((p) => !isKnownPosition(p));
  if (unknown.length > 0) out.push(`unknown positions: ${unknown.join(", ")}`);
  if (!eligible.includes(c.positions.preferred))
    out.push("the preferred position is not among the eligible positions");
  if (new Set(eligible).size !== eligible.length) out.push("eligible positions repeat");
  const gk = eligible.includes("GK");
  const support = quoteSupport(c.price);
  if (support !== null) out.push(QUOTE_PROBLEM_TEXT[support]);
  if (gk && eligible.length > 1) out.push("a goalkeeper card lists outfield positions");
  if (gk !== (c.face.kind === "goalkeeper"))
    out.push("face attributes do not match the card's positions (goalkeeper vs outfield)");
  if (c.detailed !== null) {
    const check = faceConsistency(c.face, c.detailed);
    if (!check.consistent) out.push(`incompatible detailed attributes: ${check.detail}`);
  }
  return out;
}

/**
 * Identities of the owned club. A real candidate whose exact version is owned
 * is "already owned"; a synthetic (demonstration) candidate that shares any
 * owned resource or asset ID is rejected instead: fictional players must never
 * be mistaken for, or merged with, a card the user owns.
 */
export interface OwnedIdentities {
  readonly resourceIds: ReadonlySet<number>;
  readonly assetIds?: ReadonlySet<number>;
}

/**
 * Validates a market dataset for one platform. Every candidate is accepted or
 * rejected with reasons; nothing is repaired or guessed.
 */
export function selectMarket(
  raw: unknown,
  policy: MarketPolicy,
  owned: OwnedIdentities = { resourceIds: new Set() },
):
  | { readonly ok: true; readonly market: MarketSelection }
  | { readonly ok: false; readonly problems: readonly string[] } {
  const ds = MarketDatasetSchema.safeParse(raw);
  if (!ds.success)
    return {
      ok: false,
      problems: ds.error.issues.map((i) => `${i.path.join(".") || "dataset"}: ${i.message}`),
    };
  if (!(policy.maxPriceAgeHours > 0)) return { ok: false, problems: ["invalid freshness policy"] };
  const accepted: AcceptedCandidate[] = [];
  const rejected: RejectedCandidate[] = [];
  const alreadyOwned: string[] = [];
  const ids = new Set<string>();
  const versions = new Set<number>();
  let otherPlatform = 0;
  let excludedStale = 0;
  let excludedInexact = 0;
  let excludedSpecial = 0;
  ds.data.candidates.forEach((item, index) => {
    const parsed = MarketCandidateSchema.safeParse(item);
    const ref =
      typeof (item as { candidateId?: unknown } | null)?.candidateId === "string"
        ? (item as { candidateId: string }).candidateId
        : `#${String(index + 1)}`;
    if (!parsed.success) {
      rejected.push({
        ref,
        reasons: parsed.error.issues.map((i) => `${i.path.join(".") || "candidate"}: ${i.message}`),
      });
      return;
    }
    const c = parsed.data;
    const reasons = candidateProblems(c, policy.nowEpochMs);
    if (ids.has(c.candidateId)) reasons.push("duplicate candidate ID");
    if (versions.has(c.resourceId) && c.price.platform === policy.platform)
      reasons.push("the same card version is listed twice for this platform");
    if (
      ds.data.synthetic &&
      (owned.resourceIds.has(c.resourceId) || owned.assetIds?.has(c.assetId) === true)
    )
      reasons.push("a synthetic candidate shares an identity with an owned card");
    // One market, one kind: demonstration and real candidates never mix.
    if (ds.data.synthetic && c.classification.basis === "provider")
      reasons.push("a provider (real) candidate in a demonstration market");
    if (!ds.data.synthetic && c.classification.basis === "synthetic")
      reasons.push("a synthetic candidate in a real market");
    if (reasons.length > 0) {
      rejected.push({ ref, reasons });
      return;
    }
    ids.add(c.candidateId);
    if (c.price.platform !== policy.platform) {
      otherPlatform++;
      return;
    }
    versions.add(c.resourceId);
    if (owned.resourceIds.has(c.resourceId)) {
      alreadyOwned.push(c.candidateId);
      return;
    }
    // Per-card policy: a real quote counts only when the provider marks it as
    // a per-card read; one without the flag is not assumed to be one.
    if (policy.quoteQuality === "per-card" && !ds.data.synthetic && c.price.exact !== true) {
      excludedInexact++;
      return;
    }
    if (policy.special === "exclude" && unresolvedSpecial(c)) {
      excludedSpecial++;
      return;
    }
    const ageHours = (policy.nowEpochMs - Date.parse(c.price.observedAt)) / 3_600_000;
    const stale = ageHours > policy.maxPriceAgeHours;
    if (stale && policy.stale === "exclude") {
      excludedStale++;
      return;
    }
    accepted.push({ candidate: c, ageHours: Math.max(0, ageHours), stale });
  });
  return {
    ok: true,
    market: {
      synthetic: ds.data.synthetic,
      source: ds.data.source,
      platform: policy.platform,
      accepted,
      rejected,
      otherPlatform,
      excludedStale,
      excludedInexact,
      excludedSpecial,
      alreadyOwned,
    },
  };
}

export interface CandidateScoringOptions {
  readonly mode: ScoringMode;
  /** code → name of strongly supported inferred PlayStyle mappings (experimental mode). */
  readonly inferredPlayStyles?: ReadonlyMap<number, string>;
  readonly chemistryStyles?: ChemistryStyleTable;
}

/**
 * The scoring view of a candidate, with the same evidence rules as an owned
 * card in the same mode: detailed attributes only in enhanced modes (and only
 * if they reproduce the face attributes, which validation already required),
 * PlayStyle names only from the same mappings, roles never. A market card is
 * an unmodified, tradeable version (Evolved cards cannot be traded), so its
 * reference attributes describe the card that would be bought.
 */
export function candidateScoringCard(c: MarketCandidate, o: CandidateScoringOptions): ScoringCard {
  const enhanced = o.mode !== "baseline";
  const inferred = o.mode === "enhanced-experimental" ? o.inferredPlayStyles : undefined;
  const refs = (codes: readonly number[]): CodeRef[] =>
    codes.map((code) => {
      const name = inferred?.get(code);
      return name === undefined
        ? { code, label: null }
        : { code, label: name, evidence: "inferred" };
    });
  // Provider names (real listings without EA codes): only names the reference
  // maps to exactly one code are scored, as inferred; the rest are dropped.
  const byName = new Map<string, number | null>();
  for (const [code, name] of inferred ?? []) byName.set(name, byName.has(name) ? null : code);
  const named = (names: readonly string[] | undefined): CodeRef[] =>
    (names ?? []).flatMap((name) => {
      const code = byName.get(name);
      return code === undefined || code === null
        ? []
        : [{ code, label: name, evidence: "inferred" as const }];
    });
  const exclusions: Partial<Record<ComponentId, string>> = {};
  if (o.mode === "enhanced-conservative")
    exclusions.playstyles =
      "No verified PlayStyle mappings (inferred mappings: experimental mode only).";
  if (o.mode === "enhanced-experimental")
    exclusions.playstyles = "No verified or strongly supported inferred mapping for these codes.";
  if (enhanced)
    exclusions.roles = "No verified role mappings; inferred role labels are never scored.";
  if (enhanced && c.detailed === null)
    exclusions["detailed-attributes"] = "No detailed attributes for this market card version.";
  const detailed: DetailedAttributes | null = c.detailed;
  const table = o.chemistryStyles;
  return {
    itemId: null,
    rating: c.rating,
    eligiblePositions: c.positions.eligible,
    face: c.face,
    detailed: enhanced ? detailed : null,
    playStyles: {
      base: [...refs(c.playStyles.base), ...named(c.playStyles.names?.base)],
      plus: [...refs(c.playStyles.plus), ...named(c.playStyles.names?.plus)],
    },
    roles: { plus: [], plusPlus: [] },
    skillMoves: null,
    weakFoot: null,
    heightCm: null,
    ...(Object.keys(exclusions).length > 0 ? { exclusions } : {}),
    ...(table
      ? {
          chemistryStyle: {
            tableId: table.id,
            maxAttribute: table.maxAttribute,
            styleId: c.chemistryStyleId,
            style: findStyle(table, c.chemistryStyleId),
            detailed,
            ...(detailed === null
              ? { withheld: "No detailed attributes for this market card version." }
              : {}),
          },
        }
      : {}),
  };
}

/**
 * Chemistry classification used for a candidate. As for owned cards, a
 * provider's claim is never activated on its own: only a declared one (or the
 * one defined by synthetic demonstration data) counts; anything else is
 * "unknown" (provisional chemistry, excluded in strict mode).
 */
export function candidateProfile(c: MarketCandidate): ChemistryProfile {
  const classification: ChemistryClassification = c.classification.value;
  if (classification === "unknown" || c.classification.basis === "provider")
    return { classification: "unknown" };
  return { classification, basis: "declared" };
}

/**
 * A price scaled by `factor` (sensitivity runs), rounded up to whole coins.
 * Rounded to a millionth first so that, e.g., 90,000 × 1.1 is 99,000 and not
 * 99,001 through binary floating point.
 */
export function scaledPrice(price: number, factor: number): number {
  return Math.ceil(Math.round(price * factor * 1e6) / 1e6);
}

/** The solver key of the candidate at `index` (always negative, never an item ID). */
export function marketKey(index: number): number {
  return -(index + 1);
}

/** Optimizer cards for accepted candidates, keyed by marketKey(index). */
/** Safety buffers the planner offers (fractions of the quoted price). */
export const PRICE_BUFFERS = [0, 0.05, 0.1, 0.2] as const;

/**
 * The price a purchase counts against the budget: the quote plus the buffer,
 * rounded up to whole coins. The quote itself is kept alongside (never changed).
 */
export function budgetedPrice(
  quoted: number,
  buffer: number,
): { readonly price: number; readonly quoted?: number } {
  if (!(buffer >= 0) || !Number.isFinite(buffer)) throw new RangeError("invalid price buffer");
  return buffer === 0 ? { price: quoted } : { price: scaledPrice(quoted, 1 + buffer), quoted };
}

export function candidateOptimizerCards(
  accepted: readonly AcceptedCandidate[],
  o: CandidateScoringOptions & {
    /** Price scenario (e.g. 1.1 for "+10%"): replaces the quotes themselves. */
    readonly priceFactor?: number;
    /** Safety buffer (e.g. 0.1): the budget counts quote × (1 + buffer), rounded up; quotes are kept. */
    readonly priceBuffer?: number;
  },
): OptimizerCard[] {
  const factor = o.priceFactor ?? 1;
  const buffer = o.priceBuffer ?? 0;
  return accepted.map(({ candidate: c }, i) => {
    const profile = candidateProfile(c);
    return {
      itemId: marketKey(i),
      assetId: c.assetId,
      rating: c.rating,
      chemistry: {
        origin: "market",
        itemId: null,
        assetId: c.assetId,
        clubId: c.affiliation.clubId,
        leagueId: c.affiliation.leagueId,
        nationId: c.affiliation.nationId,
        genderCode: c.genderCode,
        eligiblePositions: c.positions.eligible,
        profile,
        loan: null,
      },
      scoring: candidateScoringCard(c, o),
      loan: null,
      // Scenario prices and buffers round up to whole coins (conservative).
      purchase: budgetedPrice(scaledPrice(c.price.coins, factor), buffer),
    };
  });
}
