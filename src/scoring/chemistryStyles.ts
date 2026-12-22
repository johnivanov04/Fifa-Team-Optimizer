/**
 * Chemistry styles (experimental): per-attribute boosts at individual
 * chemistry 1-3, applied to a card's detailed attributes.
 *
 * The only table available is PROVIDER-SOURCED (DataFluxor, imported locally
 * and git-ignored). It is not verified in-game. Every number derived from it
 * is labelled as such, and it is used only by the opt-in chemistry-adjusted
 * objective (docs/chemistry-adjusted-scoring.md).
 *
 * Rules:
 *  - Boosts come from the table at the player's actual chemistry level; no
 *    linear scaling is assumed. Chemistry 0 applies nothing.
 *  - A boost is applied once, to an unboosted base value, and capped at the
 *    table's maximum attribute (99): applied = min(max, base + boost) − base.
 *  - Nothing is stored: stored attributes are never mutated or replaced.
 *  - No base value, no boost. A missing attribute is never estimated.
 */
import { z } from "zod";
import {
  DETAILED_ATTRIBUTES,
  type DetailedAttribute,
  type DetailedAttributes,
} from "../metadata/model.js";

export const CHEMISTRY_LEVELS = [0, 1, 2, 3] as const;
export type ChemistryLevel = (typeof CHEMISTRY_LEVELS)[number];

export type StyleBoosts = Readonly<Partial<Record<DetailedAttribute, number>>>;

export interface ChemistryStyle {
  /** EA chemistry-style id (the owned card's `playStyle` field). */
  readonly id: number;
  readonly name: string;
  readonly kind: "outfield" | "goalkeeper";
  /** Boost per detailed attribute at chemistry 1, 2 and 3 (index 0 = chemistry 1). Absent = 0. */
  readonly boosts: readonly [StyleBoosts, StyleBoosts, StyleBoosts];
}

export interface ChemistryStyleTable {
  readonly schemaVersion: 1;
  /** Content id ("cs-" + hash of the styles and maximum); recorded with every adjusted result. */
  readonly id: string;
  readonly source: {
    readonly provider: string;
    readonly endpoint: string;
    readonly providerVersion: number | null;
    readonly providerUpdatedAt: string | null;
    readonly retrievedAt: string;
    readonly game: string | null;
  };
  /** Provider-sourced and not verified in-game. */
  readonly evidence: "provider";
  readonly maxAttribute: number;
  readonly styles: readonly ChemistryStyle[];
}

const ATTRIBUTE = z.enum(DETAILED_ATTRIBUTES);
const BoostsSchema = z.partialRecord(ATTRIBUTE, z.int().min(0).max(99));

export const ChemistryStyleSchema = z.object({
  id: z.int().positive(),
  name: z.string().min(1),
  kind: z.enum(["outfield", "goalkeeper"]),
  boosts: z.tuple([BoostsSchema, BoostsSchema, BoostsSchema]),
});

export const ChemistryStyleTableSchema = z
  .object({
    schemaVersion: z.literal(1),
    id: z.string().regex(/^cs-[0-9a-f]{12}$/),
    source: z.object({
      provider: z.string().min(1),
      endpoint: z.string().min(1),
      providerVersion: z.int().nullable(),
      providerUpdatedAt: z.string().nullable(),
      retrievedAt: z.string().min(1),
      game: z.string().nullable(),
    }),
    evidence: z.literal("provider"),
    maxAttribute: z.int().min(1).max(99),
    styles: z.array(ChemistryStyleSchema).min(1),
  })
  .superRefine((t, ctx) => {
    const seen = new Set<number>();
    for (const s of t.styles) {
      if (seen.has(s.id))
        ctx.addIssue({ code: "custom", message: `Duplicate style id ${String(s.id)}.` });
      seen.add(s.id);
    }
  });

/** Problems that make a style unusable (beyond the schema): none means usable. */
export function styleProblems(style: ChemistryStyle): string[] {
  const problems: string[] = [];
  const [one, two, three] = style.boosts;
  for (const k of DETAILED_ATTRIBUTES) {
    const v = [one[k] ?? 0, two[k] ?? 0, three[k] ?? 0];
    if ((v[0] ?? 0) > (v[1] ?? 0) || (v[1] ?? 0) > (v[2] ?? 0))
      problems.push(`${k} boost decreases with chemistry (${v.join("/")})`);
  }
  if (DETAILED_ATTRIBUTES.every((k) => (three[k] ?? 0) === 0))
    problems.push("no boost at chemistry 3");
  return problems;
}

export function findStyle(table: ChemistryStyleTable, id: number | null): ChemistryStyle | null {
  return id === null ? null : (table.styles.find((s) => s.id === id) ?? null);
}

export function boostsAt(style: ChemistryStyle, level: ChemistryLevel): StyleBoosts {
  return level === 0 ? {} : (style.boosts[level - 1] ?? {});
}

export interface AttributeBoost {
  readonly attribute: DetailedAttribute;
  /** Unboosted value from the card's checked detailed attributes. */
  readonly base: number;
  /** The table's boost at this chemistry level. */
  readonly boost: number;
  /** min(max, base + boost). */
  readonly boosted: number;
  /** boosted − base: what the cap leaves of the boost. */
  readonly applied: number;
}

/**
 * Boosted attributes at one chemistry level. Attributes the style boosts but
 * the card has no base value for are returned in `missing`, never estimated.
 */
export function applyStyle(
  style: ChemistryStyle,
  level: ChemistryLevel,
  detailed: DetailedAttributes,
  maxAttribute: number,
): { readonly boosts: readonly AttributeBoost[]; readonly missing: readonly DetailedAttribute[] } {
  const boosts: AttributeBoost[] = [];
  const missing: DetailedAttribute[] = [];
  for (const [attribute, boost] of Object.entries(boostsAt(style, level)) as [
    DetailedAttribute,
    number,
  ][]) {
    if (boost === 0) continue;
    const base = detailed[attribute];
    if (base === undefined) {
      missing.push(attribute);
      continue;
    }
    const boosted = Math.max(base, Math.min(maxAttribute, base + boost));
    boosts.push({ attribute, base, boost, boosted, applied: boosted - base });
  }
  return { boosts, missing };
}
