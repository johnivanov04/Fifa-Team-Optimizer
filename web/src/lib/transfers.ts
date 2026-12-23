/**
 * Transfers page helpers (pure, unit tested): request building and display
 * rows for a transfer plan view.
 */
import type {
  ClubCardDto,
  MarketCandidateDto,
  PreferencesDto,
  TransferRequestDto,
  TransferViewDto,
} from "../types.js";
import type { OptimizerSettings } from "./settings.js";

export const PLATFORMS = ["console", "pc"] as const;
export const PLATFORM_LABEL = { console: "Console", pc: "PC" } as const;

export interface TransferSettings {
  readonly budget: number;
  readonly maxPurchases: number;
  readonly platform: (typeof PLATFORMS)[number];
  readonly maxPriceAgeHours: number;
  readonly stalePolicy: "flag" | "exclude";
  /** Safety buffer on quoted prices, in percent. */
  readonly priceBufferPct: TransferRequestDto["priceBufferPct"];
  /** The whole job's search limit, shared by its stages. */
  readonly searchMs: number;
}

export const DEFAULT_TRANSFER_SETTINGS: TransferSettings = {
  budget: 150_000,
  maxPurchases: 3,
  platform: "console",
  maxPriceAgeHours: 24,
  stalePolicy: "flag",
  priceBufferPct: 0,
  searchMs: 60_000,
};

/** Whole coins from user text ("150000", "150,000", "150k", "1.5m"); null when invalid. */
export function parseCoins(text: string): number | null {
  const t = text
    .trim()
    .toLowerCase()
    .replace(/[,_\s]/g, "");
  const m = /^(\d+(?:\.\d+)?)([km]?)$/.exec(t);
  if (!m) return null;
  const n = Number(m[1]) * (m[2] === "k" ? 1_000 : m[2] === "m" ? 1_000_000 : 1);
  return Number.isSafeInteger(n) && n <= 100_000_000 ? n : null;
}

export const coins = (n: number): string => n.toLocaleString("en-US");

/**
 * The request: the optimizer's formation, profile, scoring and chemistry
 * settings, the saved locks and exclusions, and the transfer settings.
 * Returns why it cannot be sent instead when something is invalid.
 */
export function transferRequest(
  o: OptimizerSettings,
  t: TransferSettings,
  prefs: Pick<PreferencesDto, "locked" | "excluded">,
  snapshotId: string | null,
  manager: TransferRequestDto["manager"],
  task: TransferRequestDto["task"] = "plan",
): TransferRequestDto | { readonly problem: string } {
  const formationId = o.formationIds[0];
  if (formationId === undefined || o.formationIds.length !== 1)
    return { problem: "Choose exactly one formation for a transfer plan." };
  if (!Number.isSafeInteger(t.budget) || t.budget < 0)
    return { problem: "The budget must be a whole number of coins." };
  const adjusted = o.objective === "chemistry-adjusted";
  return {
    snapshotId,
    formationId,
    allowUnverified: o.allowUnverified,
    profileId: o.profileId,
    objective: o.objective,
    chemistryWeight: adjusted ? 0 : o.chemistryWeight,
    scoringMode: o.scoringMode,
    stylePolicy: adjusted ? o.stylePolicy : "equipped",
    minChemistry: o.minChemistry,
    includeActiveLoans: o.includeActiveLoans,
    manager,
    strictChemistry: o.strictChemistry,
    lockedItems: prefs.locked,
    excludedItems: prefs.excluded,
    budget: t.budget,
    maxPurchases: t.maxPurchases,
    platform: t.platform,
    maxPriceAgeHours: t.maxPriceAgeHours,
    stalePolicy: t.stalePolicy,
    task,
    priceBufferPct: t.priceBufferPct,
    timeLimitMs: t.searchMs,
  };
}

export interface PlayerRef {
  readonly name: string;
  readonly detail: string;
  readonly purchase: MarketCandidateDto | null;
  readonly owned: ClubCardDto | null;
}

/** Display name of an owned card (verified name, else its reference) or a candidate. */
export function playerRef(view: TransferViewDto, key: number): PlayerRef {
  if (key < 0) {
    const c = view.candidates[String(key)];
    return c
      ? {
          name: c.shortName ?? c.name,
          detail: `${String(c.rating)} ${c.preferred} · ${c.versionName ?? "card"}`,
          purchase: c,
          owned: null,
        }
      : { name: `Candidate ${String(-key)}`, detail: "", purchase: null, owned: null };
  }
  const c = view.cards[String(key)];
  return c
    ? {
        name: c.shortName ?? c.name ?? `Card ${c.ref}`,
        detail: `${String(c.rating)} ${c.preferred}`,
        purchase: null,
        owned: c,
      }
    : { name: `Card ${String(key)}`, detail: "", purchase: null, owned: null };
}

/** Quote age in words. */
export function quoteAge(hours: number): string {
  if (hours < 1) return "under 1 h old";
  if (hours < 48) return `${String(Math.round(hours))} h old`;
  return `${String(Math.round(hours / 24))} days old`;
}

export const PRICE_BUFFERS = [0, 5, 10, 20] as const;

export const PROOF_OBJECTIVE_TEXT = {
  proven: "Objective proven best within the budget",
  "not-proven": "Objective not proven best (the search stopped at its limit)",
} as const;

export const PROOF_CHEAPEST_TEXT = {
  proven: "proven cheapest way to reach it",
  "not-proven": "not proven cheapest",
  "nothing-bought": "nothing bought",
} as const;

/** How a purchase's chemistry style was chosen, in words (null: styles not used). */
export function styleBasisText(s: {
  readonly basis: "not-used" | "listing" | "unknown" | "hypothetical";
  readonly styleId: number | null;
  readonly styleName: string | null;
}): string | null {
  const name = s.styleName ?? (s.styleId === null ? "none" : `#${String(s.styleId)}`);
  switch (s.basis) {
    case "not-used":
      return null;
    case "listing":
      return `${name} (from the listing)`;
    case "unknown":
      return "Unknown: none listed (scored without boosts)";
    case "hypothetical":
      return `${name} (hypothetical; consumable not in the budget)`;
  }
}

export const STATUS_TEXT: Readonly<Record<string, string>> = {
  optimal: "Proven optimal within the supplied candidates",
  feasible: "Feasible, not proven optimal (search stopped at its limit)",
  infeasible: "No XI satisfies the constraints within this budget",
  "no-solution-before-limit": "No plan found before the search limit",
  "invalid-request": "Invalid request",
};
