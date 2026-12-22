/**
 * Converts a DataFluxor chemistry-styles response
 * (GET /api/v1/fut/chemistry-styles) into the app's chemistry-style table.
 *
 * Fail-closed: any unknown attribute name, malformed value, unknown style
 * type, duplicate id or non-monotone boost rejects the whole table, so a
 * partly understood table is never used. The table is provider-sourced and
 * not verified in-game (`evidence: "provider"`); it stays local (data/ is
 * git-ignored) like every other provider response.
 */
import { createHash } from "node:crypto";
import type { DetailedAttribute } from "../model.js";
import {
  ChemistryStyleTableSchema,
  styleProblems,
  type ChemistryStyle,
  type ChemistryStyleTable,
  type StyleBoosts,
} from "../../scoring/chemistryStyles.js";
import { GOALKEEPER_DETAILED_KEYS, OUTFIELD_DETAILED_KEYS } from "./normalize.js";

export const CHEMISTRY_STYLES_ENDPOINT = "/api/v1/fut/chemistry-styles";

const KEYS: Readonly<Record<string, DetailedAttribute>> = {
  ...OUTFIELD_DETAILED_KEYS,
  ...GOALKEEPER_DETAILED_KEYS,
};

export type ChemistryStylesConversion =
  | { readonly ok: true; readonly table: ChemistryStyleTable; readonly notes: readonly string[] }
  | { readonly ok: false; readonly problems: readonly string[] };

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Stable content id: the same styles and maximum always give the same id. */
export function chemistryStyleTableId(
  styles: readonly ChemistryStyle[],
  maxAttribute: number,
): string {
  const canonical = [...styles]
    .sort((a, b) => a.id - b.id)
    .map((s) => [
      s.id,
      s.name,
      s.kind,
      s.boosts.map((b) =>
        Object.entries(b)
          .filter(([, v]) => v !== 0)
          .sort(([x], [y]) => x.localeCompare(y)),
      ),
    ]);
  const hash = createHash("sha256")
    .update(JSON.stringify([maxAttribute, canonical]))
    .digest("hex");
  return `cs-${hash.slice(0, 12)}`;
}

/**
 * `body` is the provider JSON (`{ success, data: { chemistry_styles, ... } }`)
 * or its `data` object; `retrievedAt` is when the response was received.
 */
export function convertChemistryStyles(
  body: unknown,
  retrievedAt: string,
): ChemistryStylesConversion {
  const problems: string[] = [];
  const data = isRecord(body) && isRecord(body["data"]) ? body["data"] : body;
  if (!isRecord(data) || !Array.isArray(data["chemistry_styles"]))
    return { ok: false, problems: ["No chemistry_styles array in the response."] };
  const maxAttribute = data["max_attribute"];
  if (typeof maxAttribute !== "number" || !Number.isInteger(maxAttribute))
    problems.push("max_attribute is missing or not an integer.");

  const styles: ChemistryStyle[] = [];
  data["chemistry_styles"].forEach((raw: unknown, i) => {
    const where = `style #${String(i + 1)}`;
    if (!isRecord(raw)) {
      problems.push(`${where} is not an object.`);
      return;
    }
    const id = raw["ea_id"];
    const name = raw["name"];
    const kind = raw["type"];
    if (typeof id !== "number" || !Number.isInteger(id) || id <= 0)
      problems.push(`${where}: ea_id is missing or invalid.`);
    if (typeof name !== "string" || name.length === 0) problems.push(`${where}: name is missing.`);
    if (kind !== "outfield" && kind !== "goalkeeper")
      problems.push(`${where}: unknown type ${JSON.stringify(kind)}.`);
    const levels: StyleBoosts[] = [];
    for (const level of ["1", "2", "3"]) {
      const b = isRecord(raw["boosts"]) ? raw["boosts"][level] : undefined;
      if (!isRecord(b)) {
        problems.push(`${where}: no boosts for chemistry ${level}.`);
        continue;
      }
      const out: Partial<Record<DetailedAttribute, number>> = {};
      for (const [key, value] of Object.entries(b)) {
        const attr = KEYS[key];
        if (!attr) problems.push(`${where}: unknown attribute "${key}".`);
        else if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 99)
          problems.push(`${where}: ${key} at chemistry ${level} is not a valid boost.`);
        else out[attr] = value;
      }
      levels.push(out);
    }
    const [one, two, three] = levels;
    if (
      typeof id === "number" &&
      typeof name === "string" &&
      (kind === "outfield" || kind === "goalkeeper") &&
      one &&
      two &&
      three
    ) {
      const style: ChemistryStyle = { id, name, kind, boosts: [one, two, three] };
      for (const p of styleProblems(style)) problems.push(`${where} (${name}): ${p}.`);
      styles.push(style);
    }
  });
  if (problems.length > 0 || typeof maxAttribute !== "number") return { ok: false, problems };

  const table: ChemistryStyleTable = {
    schemaVersion: 1,
    id: chemistryStyleTableId(styles, maxAttribute),
    source: {
      provider: "DataFluxor FUT Data API",
      endpoint: CHEMISTRY_STYLES_ENDPOINT,
      providerVersion: typeof data["version"] === "number" ? data["version"] : null,
      providerUpdatedAt: typeof data["updated_at"] === "string" ? data["updated_at"] : null,
      retrievedAt,
      game: typeof data["game"] === "string" ? data["game"] : null,
    },
    evidence: "provider",
    maxAttribute,
    styles,
  };
  const parsed = ChemistryStyleTableSchema.safeParse(table);
  if (!parsed.success) return { ok: false, problems: parsed.error.issues.map((i) => i.message) };

  const notes: string[] = [];
  const linear = styles.every((s) =>
    Object.entries(s.boosts[0]).every(
      ([k, v]) =>
        s.boosts[1][k as DetailedAttribute] === 2 * v &&
        s.boosts[2][k as DetailedAttribute] === 3 * v,
    ),
  );
  notes.push(
    linear
      ? "Every boost in this table is exactly 1×, 2× and 3× its chemistry-1 value; the app still reads each level from the table."
      : "Boosts are not proportional to chemistry for every style; each level is read from the table.",
  );
  return { ok: true, table, notes };
}
