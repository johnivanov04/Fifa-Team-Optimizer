/**
 * Local formation registry.
 *
 * Existence: every formation below is listed for FC 27 Ultimate Team by
 * FIFPlay's FC 27 formation index (community source). Exact slot layouts
 * could NOT be confirmed from any FC 27 source: FIFPlay shows layouts only as
 * images, and its prose contradicts earlier-edition layouts for several
 * formations. A formation is marked "verified" only after an in-game check
 * (currently 4-3-3). See docs/chemistry-rules.md for each dispute.
 */
import { isKnownPosition } from "../domain/player.js";
import type { Formation, FormationSlot, FormationVerification } from "./types.js";

/** Builds a formation from "SLOTID:POS" or "POS" tokens (slot ID defaults to the position). */
function f(
  id: string,
  layout: string,
  verification: FormationVerification,
  notes?: string,
): Formation {
  const slots: FormationSlot[] = layout.split(/\s+/).map((token) => {
    const [slotId, position] = token.includes(":") ? token.split(":") : [token, token];
    return { id: slotId ?? token, position: position ?? token };
  });
  return { id, name: id, slots, verification, ...(notes === undefined ? {} : { notes }) };
}

const BACK4 = "GK LB LCB:CB RCB:CB RB";
const BACK3 = "GK LCB:CB CB RCB:CB";
const BACK5 = "GK LWB LCB:CB CB RCB:CB RWB";

export const FORMATIONS: readonly Formation[] = [
  f(
    "4-3-3",
    `${BACK4} LCM:CM CM RCM:CM LW ST RW`,
    "verified",
    "Layout observed in the FC 27 Web App squad screen (validation V1, 2026-12-06): GK, LB, 2 CB, RB, 3 CM, LW, ST, RW.",
  ),
  f("4-3-3 (2)", `${BACK4} LCM:CM CDM RCM:CM LW ST RW`, "community"),
  f(
    "4-3-3 (3)",
    `${BACK4} LCDM:CDM RCDM:CDM CM LW ST RW`,
    "disputed",
    "Earlier-edition layout (2 CDM + 1 CM). FIFPlay's FC 27 text describes 2 CM + 1 CAM.",
  ),
  f(
    "4-3-3 (4)",
    `${BACK4} LCM:CM CAM RCM:CM LW ST RW`,
    "disputed",
    "Earlier-edition layout (2 CM + 1 CAM). FIFPlay's FC 27 text describes three CMs.",
  ),
  f(
    "4-2-3-1",
    `${BACK4} LCDM:CDM RCDM:CDM LCAM:CAM CAM RCAM:CAM ST`,
    "disputed",
    "Earlier-edition layout (3 CAM). FIFPlay's FC 27 text describes LM, CAM, RM.",
  ),
  f(
    "4-2-3-1 (2)",
    `${BACK4} LCDM:CDM RCDM:CDM LM CAM RM ST`,
    "disputed",
    "Earlier-edition layout (LM, CAM, RM). FIFPlay's FC 27 text describes three CAMs.",
  ),
  f("4-4-2", `${BACK4} LM LCM:CM RCM:CM RM LST:ST RST:ST`, "community"),
  f("4-4-2 (2)", `${BACK4} LM LCDM:CDM RCDM:CDM RM LST:ST RST:ST`, "community"),
  f("4-2-2-2", `${BACK4} LCDM:CDM RCDM:CDM LCAM:CAM RCAM:CAM LST:ST RST:ST`, "community"),
  f("4-2-4", `${BACK4} LCM:CM RCM:CM LW LST:ST RST:ST RW`, "community"),
  f("4-3-2-1", `${BACK4} LCM:CM CM RCM:CM LCF:CF RCF:CF ST`, "community"),
  f("4-3-1-2", `${BACK4} LCM:CM CM RCM:CM CAM LST:ST RST:ST`, "community"),
  f(
    "3-5-2",
    `${BACK3} LCDM:CDM RCDM:CDM LM CAM RM LST:ST RST:ST`,
    "disputed",
    "Earlier-edition layout (2 CDM, LM, RM, CAM). FIFPlay's FC 27 text describes two wing-backs and three central midfielders.",
  ),
  f(
    "3-4-2-1",
    `${BACK3} LM LCM:CM RCM:CM RM LCF:CF RCF:CF ST`,
    "disputed",
    "Earlier-edition layout (LM/RM). FIFPlay's FC 27 text describes wing-backs.",
  ),
  f("5-3-2", `${BACK5} LCM:CM CM RCM:CM LST:ST RST:ST`, "community"),
];

const BY_ID: ReadonlyMap<string, Formation> = new Map(FORMATIONS.map((x) => [x.id, x]));

export function getFormation(id: string): Formation | undefined {
  return BY_ID.get(id);
}

/** Structural checks: 11 slots, unique slot IDs, exactly one GK, known positions. */
export function validateFormation(formation: Formation): string[] {
  const problems: string[] = [];
  if (formation.slots.length !== 11) {
    problems.push(`has ${String(formation.slots.length)} slots; exactly 11 are required`);
  }
  const ids = new Set<string>();
  for (const slot of formation.slots) {
    if (slot.id.trim() === "") problems.push("has a slot with an empty ID");
    if (ids.has(slot.id)) problems.push(`slot ID "${slot.id}" is used more than once`);
    ids.add(slot.id);
    if (!isKnownPosition(slot.position))
      problems.push(`slot "${slot.id}" has unknown position "${slot.position}"`);
  }
  const gks = formation.slots.filter((s) => s.position === "GK").length;
  if (gks !== 1) problems.push(`has ${String(gks)} goalkeeper slots; exactly 1 is required`);
  return problems;
}
