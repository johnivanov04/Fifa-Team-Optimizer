/**
 * Starting and following optimization jobs, and building requests from the
 * optimizer settings (pure helpers are unit tested).
 */
import { api } from "../api.js";
import type { OptimizerSettings } from "./settings.js";
import type { DisplayLineupDto, JobDto, OptimizeRequestDto, PreferencesDto } from "../types.js";

export const TERMINAL: ReadonlySet<JobDto["state"]> = new Set([
  "finished",
  "cancelled",
  "failed",
  "terminated",
]);

export const MAX_BUDGET_MS = 120_000;

export function budgetFor(s: OptimizerSettings, budgets: PreferencesDto["budgets"]): number {
  if (s.mode === "custom")
    return Math.min(MAX_BUDGET_MS, Math.max(1_000, Math.round(s.customSeconds * 1000)));
  return budgets[s.mode];
}

/** The next, longer budget for "Search longer". */
export function longerBudget(current: number, budgets: PreferencesDto["budgets"]): number {
  if (current < budgets.standard) return budgets.standard;
  if (current < budgets.thorough) return budgets.thorough;
  return Math.min(MAX_BUDGET_MS, current * 2);
}

function idOrNull(v: string): number | null {
  const t = v.trim();
  if (t === "") return null;
  const n = Number(t);
  return Number.isInteger(n) && n >= 0 ? n : Number.NaN;
}

export function managerOf(
  s: Pick<OptimizerSettings, "managerNation" | "managerLeague">,
): OptimizeRequestDto["manager"] | "invalid" {
  const nationId = idOrNull(s.managerNation);
  const leagueId = idOrNull(s.managerLeague);
  if (Number.isNaN(nationId) || Number.isNaN(leagueId)) return "invalid";
  if (nationId === null && leagueId === null) return null;
  return { nationId, leagueId };
}

/** Slot locks for the selected formation: saved locks plus any temporary ones (which win). */
export function locksFor(
  s: Pick<OptimizerSettings, "formationIds">,
  prefs: Pick<PreferencesDto, "positionLocks">,
  extra: OptimizeRequestDto["positionLocks"] = [],
): OptimizeRequestDto["positionLocks"] {
  if (s.formationIds.length !== 1) return extra;
  const formationId = s.formationIds[0];
  const extraSlots = new Set(extra.map((l) => l.slotId));
  const extraItems = new Set(extra.map((l) => l.itemId));
  const saved = prefs.positionLocks
    .filter((l) => l.formationId === formationId)
    .filter((l) => !extraSlots.has(l.slotId) && !extraItems.has(l.itemId))
    .map((l) => ({ slotId: l.slotId, itemId: l.itemId }));
  return [...saved, ...extra];
}

export function toRequest(
  s: OptimizerSettings,
  prefs: PreferencesDto,
  snapshotId: string | null,
  options: {
    readonly extraLocks?: OptimizeRequestDto["positionLocks"];
    readonly purpose?: "main" | "comparison";
  } = {},
): OptimizeRequestDto | string {
  const manager = managerOf(s);
  if (manager === "invalid") return "Manager nation and league must be numeric IDs.";
  if (s.formationIds.length === 0) return "Choose a formation.";
  return {
    snapshotId,
    formationIds: s.formationIds,
    allowUnverified: s.allowUnverified,
    profileId: s.profileId,
    objective: s.objective,
    // The chemistry-adjusted objective has no chemistry weight (it would count chemistry twice).
    chemistryWeight: s.objective === "chemistry-adjusted" ? 0 : s.chemistryWeight,
    minChemistry: s.minChemistry,
    includeActiveLoans: s.includeActiveLoans,
    lockedItems: prefs.locked,
    excludedItems: prefs.excluded,
    positionLocks: locksFor(s, prefs, options.extraLocks ?? []),
    manager,
    count: s.count,
    timeLimitMs: budgetFor(s, prefs.budgets),
    strictChemistry: s.strictChemistry,
    purpose: options.purpose ?? "main",
    scoringMode: s.scoringMode,
    // Style policies apply to the chemistry-adjusted objective only.
    stylePolicy: s.objective === "chemistry-adjusted" ? s.stylePolicy : "equipped",
  };
}

/** Polls a job until it reaches a terminal state, reporting every update. */
export async function follow(
  id: string,
  onUpdate: (j: JobDto) => void,
  isCurrent: () => boolean,
  intervalMs = 400,
): Promise<JobDto | null> {
  for (;;) {
    await new Promise((r) => setTimeout(r, intervalMs));
    if (!isCurrent()) return null; // a newer job replaced this one: ignore stale responses
    const j = await api.job(id);
    if (!isCurrent()) return null;
    onUpdate(j);
    if (TERMINAL.has(j.state)) return j;
  }
}

const union = (a: readonly number[], b: readonly number[]): number[] => [...new Set([...a, ...b])];

/**
 * "Re-optimize keeping my changes": every hard constraint of the original run
 * (minimum chemistry, loans, strict mode, manager, formation, locks,
 * exclusions) is kept, locks and exclusions added since are included, and each
 * hand-placed card is locked into its slot.
 */
export function keepChangesRequest(
  settings: OptimizeRequestDto,
  lineup: Pick<DisplayLineupDto, "slots" | "formation">,
  prefs: Pick<PreferencesDto, "locked" | "excluded" | "positionLocks">,
): OptimizeRequestDto {
  const changed = lineup.slots
    .filter((s) => s.edited)
    .map((s) => ({ slotId: s.slotId, itemId: s.itemId }));
  const bySlot = new Map<string, number>();
  for (const l of settings.positionLocks) bySlot.set(l.slotId, l.itemId);
  for (const l of prefs.positionLocks)
    if (l.formationId === lineup.formation.id) bySlot.set(l.slotId, l.itemId);
  // Edits were only possible on unlocked slots, so they never override an existing lock.
  for (const c of changed) bySlot.set(c.slotId, c.itemId);
  // A card can be locked to one slot only: the hand-placed slot wins.
  const placed = new Map(changed.map((c) => [c.itemId, c.slotId]));
  const positionLocks = [...bySlot]
    .filter(([slotId, itemId]) => (placed.get(itemId) ?? slotId) === slotId)
    .map(([slotId, itemId]) => ({ slotId, itemId }));
  return {
    ...settings,
    lockedItems: union(settings.lockedItems, prefs.locked),
    excludedItems: union(settings.excludedItems, prefs.excluded),
    positionLocks,
    count: 1,
    purpose: "main",
  };
}

/** Generate again with the result's settings but the current locks and exclusions. */
export function currentSettingsRequest(
  settings: OptimizeRequestDto,
  prefs: Pick<PreferencesDto, "locked" | "excluded" | "positionLocks">,
): OptimizeRequestDto {
  return {
    ...settings,
    lockedItems: [...prefs.locked],
    excludedItems: [...prefs.excluded],
    positionLocks: locksFor({ formationIds: settings.formationIds }, prefs),
    purpose: "main",
  };
}
