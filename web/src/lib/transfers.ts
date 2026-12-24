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
import { DEFAULT_SETTINGS, type OptimizerSettings } from "./settings.js";

export const PLATFORMS = ["console", "pc"] as const;
export const PLATFORM_LABEL = { console: "Console", pc: "PC" } as const;
/** Where a real quote came from (the provider's dedicated price read is preferred). */
export const PRICE_SOURCE_LABEL: Readonly<Record<string, string>> = {
  "prices-endpoint": "from the price endpoint",
  "list-quote": "from catalogue quotes",
  "list-summary": "from catalogue summary prices",
};
/** The two local markets. They are never mixed in one search. */
export const MARKETS = ["demo", "real"] as const;
export const MARKET_LABEL = {
  demo: "Demonstration market (fictional)",
  real: "Imported real market (preliminary)",
} as const;

export const QUOTE_QUALITIES = ["per-card", "any"] as const;
export const QUOTE_QUALITY_LABEL = {
  "per-card": "Per-card reads only (recommended)",
  any: "Also players-list prices (exploratory)",
} as const;
export const SPECIAL_POLICIES = ["assume-standard", "exclude"] as const;
export const SPECIAL_POLICY_LABEL = {
  "assume-standard": "Include, scored as standard cards",
  exclude: "Leave out",
} as const;
/** Freshness choices in hours: 15 minutes (the provider's threshold) up to one year. */
export const FRESHNESS_HOURS = [0.25, 1, 6, 24, 168, 8760] as const;
export const FRESHNESS_LABEL: Readonly<Record<number, string>> = {
  0.25: "15 minutes (provider's threshold)",
  1: "1 hour",
  6: "6 hours",
  24: "24 hours",
  168: "7 days",
  8760: "1 year (offline research)",
};

export interface TransferSettings {
  /** Which local market to plan against. */
  readonly market: (typeof MARKETS)[number];
  /** Real market: which provider observations to use. */
  readonly quoteQuality: (typeof QUOTE_QUALITIES)[number];
  /** Real market: Icon, Hero and promo cards whose chemistry type is unresolved. */
  readonly specialPolicy: (typeof SPECIAL_POLICIES)[number];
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
  market: "demo",
  quoteQuality: "per-card",
  specialPolicy: "assume-standard",
  budget: 150_000,
  maxPurchases: 3,
  platform: "console",
  maxPriceAgeHours: 24,
  stalePolicy: "flag",
  priceBufferPct: 0,
  searchMs: 60_000,
};

/** Whole coins from user text ("150000", "150,000", "150k", "1.5m"); null when invalid. */
/**
 * Each market's freshness defaults: the demonstration market keeps 24 hours
 * (flagged); a real market uses the provider's 15 minutes, excludes stale
 * quotes and uses per-card reads. Applied when the market is switched; the
 * user can then change each one (offline research).
 */
export function withMarket(
  t: TransferSettings,
  market: (typeof MARKETS)[number],
): TransferSettings {
  return market === "real"
    ? { ...t, market, maxPriceAgeHours: 0.25, stalePolicy: "exclude", quoteQuality: "per-card" }
    : { ...t, market, maxPriceAgeHours: 24, stalePolicy: "flag" };
}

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
 * The lineup settings a transfer plan uses. Transfers keeps its own copy
 * (starting from the application defaults), so a Squad Builder search never
 * silently changes a transfer search; "Use my Squad Builder settings" copies
 * them on request.
 */
export type TransferLineup = Pick<
  OptimizerSettings,
  | "formationIds"
  | "allowUnverified"
  | "profileId"
  | "objective"
  | "chemistryWeight"
  | "scoringMode"
  | "stylePolicy"
  | "minChemistry"
  | "includeActiveLoans"
  | "managerNation"
  | "managerLeague"
  | "strictChemistry"
>;

export function lineupFrom(s: OptimizerSettings): TransferLineup {
  return {
    formationIds: s.formationIds,
    allowUnverified: s.allowUnverified,
    profileId: s.profileId,
    objective: s.objective,
    chemistryWeight: s.chemistryWeight,
    scoringMode: s.scoringMode,
    stylePolicy: s.stylePolicy,
    minChemistry: s.minChemistry,
    includeActiveLoans: s.includeActiveLoans,
    managerNation: s.managerNation,
    managerLeague: s.managerLeague,
    strictChemistry: s.strictChemistry,
  };
}

export const DEFAULT_TRANSFER_LINEUP: TransferLineup = lineupFrom(DEFAULT_SETTINGS);

/** Search-time choices for one transfer plan (milliseconds). */
export const SEARCH_TIMES = [10_000, 30_000, 60_000, 120_000] as const;
const OBJECTIVES = ["balanced", "quality", "chemistry-first", "chemistry-adjusted"] as const;
const SCORING = ["baseline", "enhanced-conservative", "enhanced-experimental"] as const;

function oneOf<T>(v: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(v as T) ? (v as T) : fallback;
}
function intIn(v: unknown, lo: number, hi: number, fallback: number): number {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= lo && v <= hi ? v : fallback;
}
function bool(v: unknown, fallback: boolean): boolean {
  return typeof v === "boolean" ? v : fallback;
}
/** Stored JSON as an object whose known fields are still unchecked. */
function loose<K extends string>(v: unknown): Partial<Record<K, unknown>> {
  return typeof v === "object" && v !== null ? v : {};
}
function idText(v: unknown): string {
  return typeof v === "string" && /^\d{0,10}$/.test(v) ? v : "";
}

/**
 * Reads stored Transfers settings. Every field is checked on its own: a
 * missing or invalid value falls back to its default, so old or damaged
 * saved settings can never produce an invalid request. They are kept in the
 * local preferences file, never in browser storage.
 */
export function readTransferSettings(raw: string | null): {
  readonly transfer: TransferSettings;
  readonly lineup: TransferLineup;
} {
  let data: unknown;
  try {
    data = raw === null ? null : JSON.parse(raw);
  } catch {
    data = null;
  }
  const root = loose<"transfer" | "lineup">(data);
  const t = loose<keyof TransferSettings>(root.transfer);
  const l = loose<keyof TransferLineup>(root.lineup);
  const T = DEFAULT_TRANSFER_SETTINGS;
  const L = DEFAULT_TRANSFER_LINEUP;
  const formation =
    Array.isArray(l.formationIds) &&
    l.formationIds.length === 1 &&
    typeof l.formationIds[0] === "string" &&
    l.formationIds[0] !== ""
      ? [l.formationIds[0]]
      : L.formationIds;
  const transfer: TransferSettings = {
    market: oneOf(t.market, MARKETS, T.market),
    quoteQuality: oneOf(t.quoteQuality, QUOTE_QUALITIES, T.quoteQuality),
    specialPolicy: oneOf(t.specialPolicy, SPECIAL_POLICIES, T.specialPolicy),
    budget: intIn(t.budget, 0, 100_000_000, T.budget),
    maxPurchases: intIn(t.maxPurchases, 0, 11, T.maxPurchases),
    platform: oneOf(t.platform, PLATFORMS, T.platform),
    maxPriceAgeHours: oneOf(t.maxPriceAgeHours, FRESHNESS_HOURS, T.maxPriceAgeHours),
    stalePolicy: oneOf(t.stalePolicy, ["flag", "exclude"] as const, T.stalePolicy),
    priceBufferPct: oneOf(t.priceBufferPct, PRICE_BUFFERS, T.priceBufferPct),
    searchMs: oneOf(t.searchMs, SEARCH_TIMES, 60_000),
  };
  return {
    // Real-market settings saved before the quote policy existed (Phase 7B-A2)
    // carried the demonstration defaults: they get the real market's own.
    transfer:
      transfer.market === "real" && t.quoteQuality === undefined
        ? withMarket(transfer, "real")
        : transfer,
    lineup: {
      formationIds: formation,
      allowUnverified: bool(l.allowUnverified, L.allowUnverified),
      profileId:
        typeof l.profileId === "string" && /^[a-z0-9-]{1,40}$/.test(l.profileId)
          ? l.profileId
          : L.profileId,
      objective: oneOf(l.objective, OBJECTIVES, L.objective),
      chemistryWeight:
        typeof l.chemistryWeight === "number" &&
        Number.isFinite(l.chemistryWeight) &&
        l.chemistryWeight >= 0 &&
        l.chemistryWeight <= 100
          ? l.chemistryWeight
          : L.chemistryWeight,
      scoringMode: oneOf(l.scoringMode, SCORING, L.scoringMode),
      stylePolicy: oneOf(l.stylePolicy, ["equipped", "optimize"] as const, L.stylePolicy),
      minChemistry: intIn(l.minChemistry, 0, 33, L.minChemistry),
      includeActiveLoans: bool(l.includeActiveLoans, L.includeActiveLoans),
      managerNation: idText(l.managerNation),
      managerLeague: idText(l.managerLeague),
      strictChemistry: bool(l.strictChemistry, L.strictChemistry),
    },
  };
}

export function writeTransferSettings(transfer: TransferSettings, lineup: TransferLineup): string {
  return JSON.stringify({ version: 1, transfer, lineup });
}

/** Why the budget text cannot be used, in words; null when it is a valid amount. */
export function budgetProblem(text: string): string | null {
  if (text.trim() === "") return "Enter how many coins you can spend, for example 150000 or 150k.";
  if (parseCoins(text) !== null) return null;
  if (/^\s*-/.test(text)) return "The budget cannot be negative.";
  return "Use whole coins, for example 150000, 150,000, 150k or 1.5m (at most 100m).";
}

/** Why "Find purchase plan" cannot run right now; null when it can. */
export function planBlockedReason(x: {
  readonly running: boolean;
  readonly frontierRunning: boolean;
  readonly marketAvailable: boolean;
  readonly budgetValid: boolean;
  readonly ready: boolean;
  /** Which market is chosen (the message differs). */
  readonly market?: (typeof MARKETS)[number];
  /** The market exists but nothing is usable under the settings (see the summary). */
  readonly emptyReason?: string | null;
}): string | null {
  if (!x.ready) return "Loading your settings…";
  if (x.running) return "A plan search is already running.";
  if (x.frontierRunning)
    return "The budget alternatives are being computed; one search runs at a time.";
  if (!x.marketAvailable)
    return x.market === "real"
      ? "No imported real market yet: import one with the command-line tool first."
      : "No market data yet: generate the demonstration market first.";
  if (x.emptyReason) return "No usable real-market prices under these settings (see Market data).";
  if (!x.budgetValid) return "Fix the budget above first.";
  return null;
}

/**
 * The request: the Transfers page's own formation, profile, scoring and
 * chemistry settings, the saved locks and exclusions, and the transfer
 * settings. Returns why it cannot be sent instead when something is invalid.
 */
export function transferRequest(
  o: TransferLineup,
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
    market: t.market,
    quoteQuality: t.quoteQuality,
    specialPolicy: t.specialPolicy,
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
      // The consumable-cost assumption is stated once, above the plan.
      return `${name} (hypothetical)`;
  }
}

export const STATUS_TEXT: Readonly<Record<string, string>> = {
  optimal: "Proven optimal within the supplied candidates",
  feasible: "Feasible, not proven optimal (search stopped at its limit)",
  infeasible: "No XI satisfies the constraints within this budget",
  "no-solution-before-limit": "No plan found before the search limit",
  "invalid-request": "Invalid request",
};
