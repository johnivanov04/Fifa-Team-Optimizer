/**
 * Display formatting and honest status labels (pure).
 */
import type { JobState, OptimizationResult } from "../types.js";

export const fmt1 = (n: number): string => n.toFixed(1);
export const fmt2 = (n: number): string => n.toFixed(2);
export const fmt3 = (n: number): string => n.toFixed(3);
export const pct = (n: number): string => `${String(Math.round(n * 100))}%`;

export function signed(n: number, digits = 2): string {
  const v = Number(n.toFixed(digits));
  if (v === 0) return (0).toFixed(digits);
  return `${v > 0 ? "+" : ""}${v.toFixed(digits)}`;
}

export function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function seconds(ms: number): string {
  return ms < 10_000 ? `${(ms / 1000).toFixed(1)} s` : `${String(Math.round(ms / 1000))} s`;
}

export function dateTime(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export function cardLabel(
  c: { name: string | null; ref: string } | undefined,
  itemId: number,
): string {
  if (!c) return `Card ${String(itemId)}`;
  return c.name ?? `Card ${c.ref}`;
}

export interface StatusLabel {
  readonly text: string;
  readonly tone: "good" | "info" | "warn" | "bad";
  readonly detail: string;
}

export function resultLabel(
  r: Pick<OptimizationResult, "status" | "cancelled" | "gap">,
): StatusLabel {
  switch (r.status) {
    case "optimal":
      return {
        text: "Optimal under the model",
        tone: "good",
        detail:
          "The search completed: no better lineup exists for these cards, scores and chemistry rules.",
      };
    case "feasible":
      return {
        text: r.cancelled ? "Feasible — stopped early" : "Feasible — not proven optimal",
        tone: "warn",
        detail:
          r.gap === null
            ? "A valid lineup was found, but the search stopped before proving it is the best."
            : `A valid lineup was found; a better one could be at most ${r.gap.toFixed(3)} objective points higher.`,
      };
    case "infeasible":
      return {
        text: "No lineup possible",
        tone: "bad",
        detail: "The search completed and no lineup satisfies these constraints.",
      };
    case "no-solution-before-limit":
      return {
        text: "No lineup found in time",
        tone: "bad",
        detail:
          "The search stopped before finding any lineup; feasibility is unknown. Try a longer search.",
      };
    case "invalid-request":
      return { text: "Invalid settings", tone: "bad", detail: "See the problems listed below." };
  }
}

export function jobStateLabel(s: JobState): string {
  switch (s) {
    case "queued":
      return "Queued";
    case "initializing":
      return "Starting the solver";
    case "running":
      return "Searching";
    case "finished":
      return "Finished";
    case "cancelled":
      return "Stopped";
    case "failed":
      return "Failed";
    case "terminated":
      return "Stopped (solver terminated)";
  }
}

/** Chemistry-style policies (chemistry-adjusted objective). */
export const STYLE_POLICY_LABEL: Record<"equipped" | "optimize", string> = {
  equipped: "Equipped styles",
  optimize: "Optimized styles (hypothetical)",
};

export const OBJECTIVE_LABEL = {
  balanced: "Balanced",
  quality: "Maximum quality",
  "chemistry-first": "Maximum chemistry",
  "chemistry-adjusted": "Chemistry-adjusted (experimental)",
} as const;

export const SCORING_MODE_LABEL = {
  baseline: "Baseline",
  "enhanced-conservative": "Enhanced conservative",
  "enhanced-experimental": "Enhanced experimental",
} as const;

export const TRADEABILITY_LABEL = {
  tradeable: "Tradeable",
  untradeable: "Untradeable",
  unknown: "Unknown",
} as const;

export const CLASSIFICATION_LABEL: Readonly<Record<string, string>> = {
  standard: "Standard",
  icon: "Icon",
  hero: "Hero",
  "hall-of-fut": "Hall of FUT",
  "custom-boost": "Custom boost",
  unknown: "Not declared",
};

/** Calendar days (local time) since an ISO time: 0 = today, 1 = yesterday; null if unknown. */
export function ageDays(iso: string | null, now: Date = new Date()): number | null {
  if (iso === null) return null;
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return null;
  const day = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  return Math.max(0, Math.round((day(now) - day(t)) / 86_400_000));
}
