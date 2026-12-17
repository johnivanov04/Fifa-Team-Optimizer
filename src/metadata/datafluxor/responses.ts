/**
 * Runtime schemas for the subset of DataFluxor FUT Data API responses the
 * adapter reads (FUT Data API, OpenAPI document version 1.4.0, reviewed
 * 2026-12-14). Only documented fields are modelled. Unknown keys are
 * stripped, not trusted: the provider may add fields at any time.
 *
 * Price, quote, sales, history, image and asset fields are deliberately not
 * modelled: they are out of scope, and artwork is not licensed for use.
 */
import { z } from "zod";

const int = z.number().int();
const nonNegInt = int.nonnegative();

/** `{ id, name }` entries used for PlayStyles and Roles. `name` may be absent. */
export const DfNamedSchema = z.object({
  id: nonNegInt,
  name: z.string().optional(),
});
export type DfNamed = z.infer<typeof DfNamedSchema>;

/** `details` object: present only when the card has verified details. */
export const DfDetailViewSchema = z.object({
  accelerate_type: z.string().optional(),
  age: int.optional(),
  detailed_stats: z.record(z.string(), int).optional(),
  play_styles: z.array(DfNamedSchema).optional(),
  play_styles_plus: z.array(DfNamedSchema).optional(),
  roles_plus: z.array(DfNamedSchema).optional(),
  roles_plus_plus: z.array(DfNamedSchema).optional(),
});
export type DfDetailView = z.infer<typeof DfDetailViewSchema>;

/**
 * One card record, common to /cards (browse), /cards/search and
 * /cards/{card_id}. `alt_positions` exists only on the single-card endpoint.
 */
export const DfCardSchema = z.object({
  card_id: nonNegInt,
  /** EA item id (card version); 0 when the provider has no exact EA id. */
  ea_id: nonNegInt,
  /** Base player id. */
  player_id: nonNegInt,
  game: z.string().optional(),
  year: int.optional(),
  name: z.string(),
  short_name: z.string().optional(),
  rating: int,
  position: z.string(),
  alt_positions: z.array(z.string()).optional(),
  rarity_id: nonNegInt.optional(),
  rarity: z.string().optional(),
  rarity_name: z.string().optional(),
  rarity_group: z.string().optional(),
  nation: z.string().optional(),
  league: z.string().optional(),
  club: z.string().optional(),
  nation_id: nonNegInt.optional(),
  league_id: nonNegInt.optional(),
  club_id: nonNegInt.optional(),
  stats: z.record(z.string(), int).nullable().optional(),
  skills: int.optional(),
  weak_foot: int.optional(),
  foot: z.string().optional(),
  height_cm: int.optional(),
  in_game: z.boolean().nullable().optional(),
  replaced: z.boolean().optional(),
  replaced_by: nonNegInt.optional(),
  details: DfDetailViewSchema.optional(),
});
export type DfCard = z.infer<typeof DfCardSchema>;

const envelope = <T extends z.ZodType>(data: T) =>
  z.object({
    success: z.boolean().optional(),
    credit_cost: z.number().optional(),
    data,
  });

/** GET /api/v1/fut/cards and /cards/search. Cards are validated one by one. */
export const DfCardPageEnvelopeSchema = envelope(
  z.object({
    cards: z.array(z.unknown()),
    total: nonNegInt,
    offset: nonNegInt,
    limit: nonNegInt,
  }),
);

/** GET /api/v1/fut/cards/{card_id}. */
export const DfCardDetailEnvelopeSchema = envelope(z.unknown());

/** GET /api/v1/fut/prices: only the id resolution is read. */
export const DfPricesEnvelopeSchema = envelope(
  z.object({
    items: z.array(z.object({ ea_id: nonNegInt, card_id: nonNegInt })),
    unresolved: z.array(z.unknown()).optional(),
  }),
);
