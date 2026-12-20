/**
 * Differences between a lineup and the *current* settings (pure; unit tested).
 * A lineup's optimality holds only for the settings it was generated with;
 * when locks, exclusions or declarations change afterwards, the UI says so.
 */
import type {
  DeclaredClassification,
  DisplayLineupDto,
  PreferencesDto,
  ScoringMode,
} from "../types.js";
import { SCORING_MODE_LABEL } from "./format.js";

export function settingsConflicts(
  lineup: Pick<DisplayLineupDto, "slots" | "formation"> &
    Partial<Pick<DisplayLineupDto, "scoringMode">>,
  prefs: Pick<PreferencesDto, "locked" | "excluded" | "positionLocks" | "classifications">,
  runClassifications: Readonly<Record<string, DeclaredClassification>> | null,
  name: (itemId: number) => string,
  currentScoringMode?: ScoringMode,
): string[] {
  const out: string[] = [];
  const lineupMode = lineup.scoringMode ?? "baseline";
  if (currentScoringMode !== undefined && currentScoringMode !== lineupMode)
    out.push(
      `This lineup was scored in ${SCORING_MODE_LABEL[lineupMode]} mode; the current scoring mode is ${SCORING_MODE_LABEL[currentScoringMode]}. Its scores and edits keep the mode it was generated with.`,
    );
  const inXi = new Map(lineup.slots.map((s) => [s.itemId, s.slotId]));
  for (const s of lineup.slots)
    if (prefs.excluded.includes(s.itemId))
      out.push(`${name(s.itemId)} (${s.slotId}) is now excluded from optimization.`);
  for (const id of prefs.locked)
    if (!inXi.has(id)) out.push(`${name(id)} is locked into every XI but is not in this lineup.`);
  for (const l of prefs.positionLocks) {
    if (l.formationId !== lineup.formation.id) continue;
    const here = lineup.slots.find((s) => s.slotId === l.slotId)?.itemId;
    if (here !== undefined && here !== l.itemId)
      out.push(
        `${l.slotId} is locked to ${name(l.itemId)}, but this lineup has ${name(here)} there.`,
      );
  }
  if (runClassifications !== null) {
    const changed = lineup.slots.filter(
      (s) =>
        (runClassifications[String(s.itemId)] ?? "unknown") !==
        (prefs.classifications[String(s.itemId)] ?? "unknown"),
    ).length;
    if (changed > 0)
      out.push(
        `The declared classification of ${String(changed)} card${changed === 1 ? "" : "s"} in this XI changed after it was generated; its chemistry and labels use the earlier declarations.`,
      );
  }
  return out;
}
