/**
 * Rendering for `formations` and `chemistry`. Pure.
 */
import type { LineupValidation } from "../chemistry/validate.js";
import type {
  ChemistryRuleset,
  Formation,
  GroupBreakdown,
  LinkDetail,
  SquadChemistryResult,
} from "../chemistry/types.js";
import type { ObservedRecord } from "../chemistry/lineupFile.js";
import type { OwnedPlayer } from "../domain/player.js";

export const CHEMISTRY_NOTE =
  "Chemistry results are calculated from community-documented FC 27 rules and unverified formation\n" +
  "layouts. They have not been validated in-game (see docs/chemistry-rules.md).";

export function formatFormations(formations: readonly Formation[]): string {
  const lines = ["Formations", ""];
  for (const f of formations) {
    lines.push(
      `${f.id.padEnd(12)} [${f.verification}]  ${f.slots.map((s) => (s.id === s.position ? s.id : `${s.id}=${s.position}`)).join(" ")}`,
    );
  }
  const unverified = formations.filter((f) => f.verification !== "verified");
  if (unverified.length > 0) {
    lines.push(
      "",
      `Unverified slot layouts (${String(unverified.length)} of ${String(formations.length)}):`,
    );
    for (const f of unverified) {
      lines.push(`  ${f.id}: ${f.verification}${f.notes ? ` — ${f.notes}` : ""}`);
    }
  }
  lines.push("", 'Slot IDs are stable; use them in lineup files (e.g. "LCB", "RCDM").');
  return lines.join("\n") + "\n";
}

function link(l: LinkDetail): string {
  if (l.id === null) return "–".padEnd(16);
  return `${String(l.id)} ×${String(l.count)} +${String(l.points)}`.padEnd(16);
}

function groups(title: string, list: readonly GroupBreakdown[]): string[] {
  const shared = list.filter((g) => g.count >= 2 || g.managerContributes);
  if (shared.length === 0) return [`  ${title}: no shared IDs`];
  return [
    `  ${title}:`,
    ...shared.map(
      (g) =>
        `    ${String(g.id).padEnd(8)} count ${String(g.count).padStart(2)} → +${String(g.points)}  ` +
        `[${g.contributors.join(", ")}${g.managerContributes ? ", manager" : ""}]`,
    ),
  ];
}

export function formatChemistry(
  result: SquadChemistryResult,
  validation: LineupValidation,
  formation: Formation,
  ruleset: ChemistryRuleset,
  owned: ReadonlyMap<number, OwnedPlayer>,
  snapshotId: string,
  observed: readonly ObservedRecord[] = [],
): string {
  const observedBySlot = new Map(observed.map((o) => [o.slotId, o]));
  const m = result.manager;
  const lines = [
    `Chemistry: ${formation.id} (layout ${formation.verification})   Ruleset ${ruleset.id} v${ruleset.version}`,
    `Snapshot:  ${snapshotId}`,
    `Manager:   ${m ? `nation ${String(m.nationId ?? "–")}, league ${String(m.leagueId ?? "–")} (rule: ${result.managerMode})` : "none"}`,
    "",
    `Squad chemistry: ${String(result.total)} / ${String(result.maxTotal)}${result.provisional ? "   PROVISIONAL" : ""}`,
    `Lineup: ${validation.valid ? "valid" : "INVALID"}`,
    "",
    "Slot   Pos  Item ID          OVR Class        Club            League          Nation          Mgr Chem",
  ];
  for (const p of result.players) {
    const card = p.itemId === null ? undefined : owned.get(p.itemId);
    const rating = card?.rating ?? observedBySlot.get(p.slotId)?.rating ?? "";
    const mgr = p.managerPoints > 0 ? "+1" : p.managerCounted ? "cnt" : "";
    lines.push(
      [
        p.slotId.padEnd(6),
        p.position.padEnd(4),
        (p.origin === "observed" ? "(observed)" : String(p.itemId ?? "(empty)")).padEnd(16),
        String(rating).padStart(3),
        (p.inPosition ? p.classification : "OUT OF POS").padEnd(12),
        link(p.club),
        link(p.league),
        link(p.nation),
        mgr.padEnd(3),
        `${String(p.points)}${p.special ? "*" : ""}`,
      ].join(" "),
    );
  }
  lines.push("Links show: raw ID ×count +points.  * = special-card rule applied.", "");

  lines.push("Shared clubs / leagues / nations", ...groups("Clubs", result.breakdown.clubs));
  lines.push(
    ...groups("Leagues", result.breakdown.leagues),
    ...groups("Nations", result.breakdown.nations),
    "",
  );

  if (observed.length > 0) {
    lines.push("Manually observed records (not from the snapshot)");
    for (const o of observed) {
      const src = (v: number | null) =>
        v === null ? "unknown (not counted)" : `same as item ${String(v)}`;
      lines.push(
        `  ${o.slotId}: ${o.label}${o.rating === null ? "" : ` ${String(o.rating)}`} ${o.positions.join("/")}; ` +
          `club ${src(o.sources.club)}, league ${src(o.sources.league)}, nation ${src(o.sources.nation)}`,
        `    evidence: ${o.evidence}`,
      );
    }
    lines.push("");
  }
  const issues = validation.issues;
  if (issues.length > 0) {
    lines.push("Lineup issues");
    for (const i of issues)
      lines.push(`  ${i.severity === "error" ? "ERROR" : "warn "} ${i.code}: ${i.message}`);
    lines.push("");
  }
  if (result.warnings.length > 0) {
    lines.push("Warnings", ...result.warnings.map((w) => `  - ${w}`), "");
  }
  if (result.assumptions.length > 0) {
    lines.push(
      "Assumptions (result is provisional)",
      ...result.assumptions.map((a) => `  - ${a}`),
      "",
    );
  }
  const perPlayer = result.players.filter((p) => p.assumptions.length > 0);
  if (perPlayer.length > 0) {
    lines.push("Per-player notes");
    for (const p of perPlayer) lines.push(`  ${p.slotId}: ${p.assumptions.join(" ")}`);
    lines.push("");
  }
  if (formation.verification !== "verified") {
    lines.push(
      `Formation layout ${formation.id} is ${formation.verification}${formation.notes ? `: ${formation.notes}` : "."}`,
    );
  }
  lines.push(CHEMISTRY_NOTE);
  return lines.join("\n") + "\n";
}
