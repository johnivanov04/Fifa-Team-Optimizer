/**
 * Optimizer settings as edited in the UI, and presets (pure data, no React).
 * Presets only change these settings; they add no optimization logic.
 */
import type { OptimizeRequestDto, ScoringMode, StylePolicy } from "../types.js";

export type SearchMode = "quick" | "standard" | "thorough" | "custom";

export interface OptimizerSettings {
  readonly formationIds: readonly string[];
  readonly allowUnverified: boolean;
  readonly profileId: string;
  readonly objective: OptimizeRequestDto["objective"];
  readonly chemistryWeight: number;
  readonly minChemistry: number;
  readonly includeActiveLoans: boolean;
  readonly managerNation: string;
  readonly managerLeague: string;
  readonly count: number;
  readonly mode: SearchMode;
  readonly customSeconds: number;
  readonly strictChemistry: boolean;
  /** Scoring mode for club scores, optimization and lineup evaluation (default baseline). */
  readonly scoringMode: ScoringMode;
  /** Chemistry-adjusted objective only: equipped styles (default) or optimized styles. */
  readonly stylePolicy: StylePolicy;
}

export const DEFAULT_SETTINGS: OptimizerSettings = {
  formationIds: ["4-3-3"],
  allowUnverified: false,
  profileId: "balanced",
  objective: "balanced",
  chemistryWeight: 5,
  minChemistry: 0,
  includeActiveLoans: false,
  managerNation: "",
  managerLeague: "",
  count: 1,
  mode: "quick",
  customSeconds: 20,
  strictChemistry: false,
  scoringMode: "baseline",
  stylePolicy: "equipped",
};

export type PresetId =
  "balanced" | "full-chemistry" | "max-quality" | "counter" | "possession" | "defensive";

export interface Preset {
  readonly id: PresetId;
  readonly label: string;
  readonly description: string;
  readonly patch: Partial<
    Pick<OptimizerSettings, "profileId" | "objective" | "chemistryWeight" | "minChemistry">
  >;
}

export const PRESETS: readonly Preset[] = [
  {
    id: "balanced",
    label: "Best balanced XI",
    description: "Positional quality plus chemistry (weight 5), balanced profile.",
    patch: { profileId: "balanced", objective: "balanced", chemistryWeight: 5, minChemistry: 0 },
  },
  {
    id: "full-chemistry",
    label: "Best full-chemistry XI",
    description:
      "The best balanced XI that reaches 33/33. If no XI can, the result says so; the limit is never relaxed.",
    patch: { profileId: "balanced", objective: "balanced", chemistryWeight: 5, minChemistry: 33 },
  },
  {
    id: "max-quality",
    label: "Maximum individual quality",
    description: "Highest positional scores, ignoring chemistry.",
    patch: { profileId: "balanced", objective: "quality", minChemistry: 0 },
  },
  {
    id: "counter",
    label: "Counterattacking XI",
    description: "Counterattacking profile with the balanced objective.",
    patch: { profileId: "counter", objective: "balanced", chemistryWeight: 5, minChemistry: 0 },
  },
  {
    id: "possession",
    label: "Possession XI",
    description: "Possession profile with the balanced objective.",
    patch: { profileId: "possession", objective: "balanced", chemistryWeight: 5, minChemistry: 0 },
  },
  {
    id: "defensive",
    label: "Defensive XI",
    description: "Defensive profile with the balanced objective.",
    patch: { profileId: "defensive", objective: "balanced", chemistryWeight: 5, minChemistry: 0 },
  },
];

/** Applies a preset on top of the current settings (formation, search time, locks etc. kept). */
export function applyPreset(s: OptimizerSettings, id: PresetId): OptimizerSettings {
  const p = PRESETS.find((x) => x.id === id);
  return p ? { ...s, ...p.patch } : s;
}

/** The preset the settings currently match, if any. */
export function activePreset(s: OptimizerSettings): PresetId | null {
  for (const p of PRESETS) {
    const matches = (Object.keys(p.patch) as (keyof Preset["patch"])[]).every(
      (k) => s[k] === p.patch[k],
    );
    if (matches) return p.id;
  }
  return null;
}
