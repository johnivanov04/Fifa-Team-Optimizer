/**
 * Human-readable labels (pure, unit tested): attribute keys and manager
 * nation/league choices. Names come only from the loaded code mappings; an
 * id without a known name is never given one.
 */
import type { ClubCardDto } from "../types.js";
import { idOptions } from "./filters.js";

const UPPER = new Set(["gk", "ovr", "pac", "sho", "pas", "dri", "def", "phy"]);

/** "gkPositioning" → "GK Positioning", "sprint_speed" → "Sprint Speed". */
export function attributeName(key: string): string {
  return key
    .replace(/_/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/\s+/)
    .filter((w) => w !== "")
    .map((w) =>
      UPPER.has(w.toLowerCase()) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1),
    )
    .join(" ");
}

export interface NamedId {
  readonly id: number;
  readonly name: string;
  /** Cards in the club with this id. */
  readonly count: number;
}

/**
 * Nations and leagues for the manager picker: only ids present in the club
 * that have a known name, sorted by name. Unnamed ids stay available through
 * the raw ID fields in Advanced.
 */
export function managerChoices(cards: readonly ClubCardDto[]): {
  readonly nations: readonly NamedId[];
  readonly leagues: readonly NamedId[];
} {
  const named = (opts: ReturnType<typeof idOptions>): NamedId[] =>
    opts
      .flatMap((o) => (o.label === null ? [] : [{ id: o.value, name: o.label, count: o.count }]))
      .sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
  return {
    nations: named(
      idOptions(
        cards,
        (c) => c.nationId,
        (c) => c.metadata.nation.name,
      ),
    ),
    leagues: named(
      idOptions(
        cards,
        (c) => c.leagueId,
        (c) => c.metadata.league.name,
      ),
    ),
  };
}

/** The choice whose name matches typed text (case and accents ignored); null when none or ambiguous. */
export function matchChoice(choices: readonly NamedId[], text: string): NamedId | null {
  const fold = (s: string) =>
    s
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .trim()
      .toLowerCase();
  const t = fold(text);
  if (t === "") return null;
  const hits = choices.filter((c) => fold(c.name) === t);
  return hits.length === 1 ? (hits[0] ?? null) : null;
}

/** How a stored manager id reads in the picker: its name, or a pointer to Advanced. */
export function choiceText(choices: readonly NamedId[], idText: string): string {
  if (idText.trim() === "") return "";
  const c = choices.find((x) => String(x.id) === idText.trim());
  return c ? c.name : "";
}
