/**
 * Lineup files: a local JSON description of a starting XI (by owned item ID),
 * resolved against a club snapshot into a StartingLineup.
 *
 * Chemistry classifications come only from what the file declares. They are
 * never derived from rarity or other undocumented codes.
 */
import { z } from "zod";
import type { OwnedPlayer } from "../domain/player.js";
import { getFormation, validateFormation } from "./formations.js";
import type {
  AssignedPlayer,
  ChemistryCard,
  ChemistryProfile,
  ClassificationBasis,
  ClubAffiliations,
  Formation,
  Manager,
  StartingLineup,
} from "./types.js";
import type { LoanPolicy } from "./validate.js";

const itemId = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const code = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const increment = z.number().int().min(0).max(5);
const declared = z.enum(["standard", "icon", "hero", "hall-of-fut"]);

const StarterSchema = z.union([
  z.strictObject({
    slot: z.string().min(1),
    itemId,
    classification: declared.exactOptional(),
  }),
  z.strictObject({
    slot: z.string().min(1),
    itemId,
    classification: z.literal("custom-boost"),
    contributions: z.strictObject({
      club: increment,
      league: increment,
      nation: increment,
      fullChemistryInPosition: z.boolean(),
    }),
    note: z.string().trim().min(1),
  }),
]);

const InlineFormationSchema = z.strictObject({
  id: z.string().trim().min(1),
  slots: z.array(
    z.strictObject({ id: z.string().trim().min(1), position: z.string().trim().min(1) }),
  ),
});

export const LineupFileSchema = z.strictObject({
  formation: z.union([z.string().min(1), InlineFormationSchema]),
  starters: z.array(StarterSchema),
  substitutes: z.array(itemId).default([]),
  reserves: z.array(itemId).default([]),
  manager: z
    .strictObject({ nationId: code.nullable(), leagueId: code.nullable() })
    .nullable()
    .default(null),
  /** A user assertion applied to starters without their own classification. */
  defaultClassification: declared.exactOptional(),
  affiliatedClubs: z
    .array(z.strictObject({ clubIds: z.array(code).min(2), evidence: z.string().trim().min(1) }))
    .default([]),
  loanPolicy: z.enum(["allow", "disallow", "allow-active"]).default("allow-active"),
});
export type LineupFile = z.infer<typeof LineupFileSchema>;

export interface ResolvedLineup {
  readonly lineup: StartingLineup;
  readonly manager: Manager | null;
  readonly affiliations: ClubAffiliations;
  readonly loanPolicy: LoanPolicy;
  readonly missingItemIds: readonly number[];
}

export class LineupFileError extends Error {
  override readonly name = "LineupFileError";
}

export function parseLineupFile(data: unknown): LineupFile {
  const parsed = LineupFileSchema.safeParse(data);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .slice(0, 10)
      .map((i) => `  ${i.path.length > 0 ? i.path.map(String).join(".") : "(root)"}: ${i.message}`);
    throw new LineupFileError(`Invalid lineup file:\n${issues.join("\n")}`);
  }
  return parsed.data;
}

export function resolveFormation(spec: LineupFile["formation"]): Formation {
  if (typeof spec === "string") {
    const f = getFormation(spec);
    if (!f)
      throw new LineupFileError(`Unknown formation "${spec}". Run "formations" to list them.`);
    return f;
  }
  const formation: Formation = {
    id: spec.id,
    name: spec.id,
    slots: spec.slots,
    verification: "user-supplied",
  };
  const problems = validateFormation(formation);
  if (problems.length > 0) {
    throw new LineupFileError(`Invalid inline formation ${spec.id}: ${problems.join("; ")}.`);
  }
  return formation;
}

/** The engine's view of an owned card. */
export function toChemistryCard(p: OwnedPlayer, profile: ChemistryProfile): ChemistryCard {
  return {
    itemId: p.itemId,
    assetId: p.assetId,
    clubId: p.affiliation.clubId,
    leagueId: p.affiliation.leagueId,
    nationId: p.affiliation.nationId,
    genderCode: p.genderCode,
    eligiblePositions: p.positions.eligible,
    profile,
    loan: p.loan
      ? {
          type: p.loan.type,
          matchesRemaining: p.loan.matchesRemaining,
          expiresAtEpochSeconds: p.loan.expiresAtEpochSeconds,
        }
      : null,
  };
}

function profileOf(
  starter: LineupFile["starters"][number],
  fallback: LineupFile["defaultClassification"],
): ChemistryProfile {
  if (starter.classification === "custom-boost") {
    return {
      classification: "custom-boost",
      basis: "declared",
      contributions: starter.contributions,
      note: starter.note,
    };
  }
  const basis: ClassificationBasis = starter.classification ? "declared" : "lineup-default";
  const classification = starter.classification ?? fallback;
  return classification ? { classification, basis } : { classification: "unknown" };
}

/** Resolves item IDs against owned players. Missing items are reported, not fatal. */
export function resolveLineup(file: LineupFile, players: readonly OwnedPlayer[]): ResolvedLineup {
  const formation = resolveFormation(file.formation);
  const byId = new Map(players.map((p) => [p.itemId, p]));
  const missing: number[] = [];
  const lookup = (id: number): OwnedPlayer | null => {
    const p = byId.get(id);
    if (!p && !missing.includes(id)) missing.push(id);
    return p ?? null;
  };

  const assignments: AssignedPlayer[] = [];
  for (const starter of file.starters) {
    const p = lookup(starter.itemId);
    if (p)
      assignments.push({
        slotId: starter.slot,
        card: toChemistryCard(p, profileOf(starter, file.defaultClassification)),
      });
  }
  const bench = (ids: readonly number[]): ChemistryCard[] =>
    ids.flatMap((id) => {
      const p = lookup(id);
      return p ? [toChemistryCard(p, { classification: "unknown" })] : [];
    });

  return {
    lineup: {
      formation,
      assignments,
      substitutes: bench(file.substitutes),
      reserves: bench(file.reserves),
    },
    manager: file.manager,
    affiliations: file.affiliatedClubs.map((a) => a.clubIds),
    loanPolicy: file.loanPolicy,
    missingItemIds: missing,
  };
}
