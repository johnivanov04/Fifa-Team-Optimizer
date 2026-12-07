/**
 * Rendering for the scoring commands. Pure.
 */
import type { OwnedPlayer } from "../domain/player.js";
import type { Comparison, Ranking, Sensitivity } from "../scoring/engine.js";
import type { LineupEvaluation } from "../scoring/lineup.js";
import { SCORING_POSITIONS, type PlayerScore, type ScoringProfile } from "../scoring/types.js";

export const SCORING_NOTE =
  "Scores are heuristic suitability estimates from subjective weights, not measured gameplay\n" +
  "performance, and they cover only the cards in this snapshot (see docs/meta-scoring.md).";

const f1 = (n: number | null) => (n === null ? "  –  " : n.toFixed(1).padStart(5));

export function cardLabel(p: OwnedPlayer | undefined, itemId: number | null): string {
  if (!p) return `item ${String(itemId)}`;
  const face = p.attributes.raw.join("/");
  return `${String(p.rating)} ${p.positions.preferred}${p.versionKind === "alternate" ? " special" : ""} ${face}`;
}

export function formatProfiles(profiles: readonly ScoringProfile[]): string {
  const lines = ["Scoring profiles", ""];
  for (const p of profiles)
    lines.push(`${p.id.padEnd(12)} v${p.version}  ${p.name}: ${p.description}`);
  lines.push("", "Face weights (balanced) per position:");
  const base = profiles[0];
  if (base) {
    for (const pos of SCORING_POSITIONS) {
      const w = base.positions[pos];
      const weights = Object.entries(w.faceWeights)
        .filter(([, v]) => v > 0)
        .map(([k, v]) => `${k} ${v.toFixed(2)}`)
        .join(", ");
      lines.push(`  ${pos.padEnd(4)} ${weights}   roles: ${w.roles.map((r) => r.id).join(", ")}`);
    }
  }
  lines.push("", SCORING_NOTE);
  return lines.join("\n") + "\n";
}

export function formatScores(
  scores: readonly PlayerScore[],
  owned: OwnedPlayer | undefined,
): string {
  const first = scores[0];
  const lines = [
    `Card ${String(first?.itemId)}: ${cardLabel(owned, first?.itemId ?? null)}  (eligible: ${owned?.positions.eligible.join("/") ?? "?"})`,
    `Profile ${first?.profileId ?? "?"} v${first?.profileVersion ?? "?"}`,
    "",
  ];
  for (const s of scores) {
    lines.push(
      `${s.position.padEnd(4)} baseline ${f1(s.baselineScore)}  enriched ${f1(s.enrichedScore)}  rating ${String(s.ratingBaseline)}  role ${s.roleId}${s.eligible ? "" : "  (NOT ELIGIBLE)"}  coverage ${(s.coverage.ratio * 100).toFixed(0)}%`,
    );
    lines.push(
      "     " +
        s.explanation.baselineTerms
          .map(
            (t) =>
              `${t.key} ${t.weight.toFixed(2)}×${String(t.value)}=${t.contribution.toFixed(1)}`,
          )
          .join("  "),
    );
    const evaluated = s.components.filter(
      (c) => c.status === "evaluated" || c.status === "partial",
    );
    const bonuses = evaluated.filter((c) => c.points !== 0);
    if (bonuses.length > 0)
      lines.push(
        `     bonuses: ${bonuses.map((c) => `${c.id} ${c.points.toFixed(1)}`).join(", ")}`,
      );
  }
  if (first) {
    lines.push("", "Components (first position)");
    for (const c of first.components)
      lines.push(`  ${c.id.padEnd(20)} ${c.status.padEnd(14)} ${c.detail}`);
    lines.push("", "Limitations", ...first.explanation.limitations.map((l) => `  - ${l}`));
  }
  lines.push("", SCORING_NOTE);
  return lines.join("\n") + "\n";
}

function rankingRows(r: Ranking, owned: ReadonlyMap<number, OwnedPlayer>, limit: number): string[] {
  const rows = [
    `  #  (OVR#) Item ID          Card                                 Baseline Enriched Cov`,
  ];
  for (const e of r.entries.slice(0, limit)) {
    const s = e.score;
    const p = s.itemId === null ? undefined : owned.get(s.itemId);
    rows.push(
      `  ${String(e.rank).padStart(2)} (${String(e.ratingRank).padStart(2)})  ${String(s.itemId).padEnd(16)} ${cardLabel(p, s.itemId).padEnd(36)} ${f1(s.baselineScore)}  ${f1(s.enrichedScore)}  ${(s.coverage.ratio * 100).toFixed(0).padStart(3)}%${s.eligible ? "" : " INELIGIBLE"}`,
    );
  }
  if (r.entries.length > limit) rows.push(`  … ${String(r.entries.length - limit)} more`);
  return rows;
}

export function formatRanking(
  r: Ranking,
  owned: ReadonlyMap<number, OwnedPlayer>,
  limit: number,
  sensitivity: Sensitivity | null,
): string {
  const lines = [
    `Ranking for ${r.position} (profile ${r.profileId}, role ${r.roleId}, by ${r.rankBy})`,
    "OVR# = rank by overall rating among the same cards.",
    "",
    ...rankingRows(r, owned, limit),
  ];
  const upsets = r.entries.filter((e) => e.rank < e.ratingRank).slice(0, 5);
  if (upsets.length > 0) {
    lines.push("", "Ranked above their overall-rating position:");
    for (const e of upsets) {
      lines.push(
        `  ${String(e.score.itemId)}: #${String(e.rank)} here, #${String(e.ratingRank)} by rating`,
      );
    }
  }
  for (const w of r.warnings) lines.push(`Warning: ${w}`);
  if (sensitivity) lines.push("", ...formatSensitivity(sensitivity));
  lines.push("", SCORING_NOTE);
  return lines.join("\n") + "\n";
}

export function formatSensitivity(s: Sensitivity): string[] {
  const lines = [`Sensitivity (top ${String(s.topN)}): base ${s.base.join(", ")}`];
  for (const v of s.variants) {
    lines.push(
      `  ${v.label.padEnd(22)} overlap ${String(v.overlap)}/${String(s.topN)}${v.leaderChanged ? "  LEADER CHANGES" : ""}`,
    );
  }
  return lines;
}

export function formatRankAll(
  rankings: readonly Ranking[],
  owned: ReadonlyMap<number, OwnedPlayer>,
  limit: number,
): string {
  const lines = [
    `Top ${String(limit)} eligible cards per position (profile ${rankings[0]?.profileId ?? "?"})`,
    "",
  ];
  for (const r of rankings) {
    lines.push(`${r.position} (${String(r.entries.length)} eligible)`);
    if (r.entries.length === 0) lines.push("  none in this snapshot");
    else lines.push(...rankingRows(r, owned, limit));
    lines.push("");
  }
  lines.push(SCORING_NOTE);
  return lines.join("\n") + "\n";
}

export function formatComparison(c: Comparison, owned: ReadonlyMap<number, OwnedPlayer>): string {
  const lines = [
    `Comparison for ${c.position} (profile ${c.ranking.profileId})`,
    "",
    ...rankingRows(c.ranking, owned, Infinity),
    "",
  ];
  for (const p of c.pairs) {
    lines.push(p.summary);
    for (const d of p.drivers.filter((x) => x.contribution !== 0)) {
      lines.push(
        `    ${d.attribute.padEnd(10)} weight ${d.weight.toFixed(2)}  ${String(d.higherValue)} vs ${String(d.lowerValue)}  → ${d.contribution >= 0 ? "+" : ""}${d.contribution.toFixed(2)}`,
      );
    }
    lines.push(
      `    total ${p.baselineDiff >= 0 ? "+" : ""}${p.baselineDiff.toFixed(2)} (sum of the rows above)`,
    );
  }
  if (c.notes.length > 0)
    lines.push(
      "",
      "Notes (data that could change the recommendation)",
      ...c.notes.map((n) => `  - ${n}`),
    );
  lines.push("", SCORING_NOTE);
  return lines.join("\n") + "\n";
}

export interface CoverageSummary {
  readonly cards: number;
  readonly components: Readonly<Record<string, Readonly<Record<string, number>>>>;
  readonly meanRatio: number;
}

export function formatScoreCoverage(s: CoverageSummary): string {
  const lines = [
    `Scoring data coverage across ${String(s.cards)} cards (at each card's preferred position)`,
    "",
  ];
  for (const [id, counts] of Object.entries(s.components)) {
    lines.push(
      `  ${id.padEnd(20)} ${Object.entries(counts)
        .map(([k, n]) => `${k} ${String(n)}`)
        .join(", ")}`,
    );
  }
  lines.push(
    "",
    `Mean coverage ${(s.meanRatio * 100).toFixed(0)}%. Unavailable components add nothing and are never treated as weaknesses.`,
  );
  lines.push("", SCORING_NOTE);
  return lines.join("\n") + "\n";
}

export function formatLineupScores(e: LineupEvaluation): string {
  const lines = [
    "",
    `Intrinsic positional scores (profile ${e.profileId} v${e.profileVersion}; chemistry kept separate)`,
  ];
  for (const s of e.slots) {
    lines.push(
      `  ${s.slotId.padEnd(5)} ${s.position.padEnd(4)} baseline ${f1(s.intrinsic?.baselineScore ?? null)}  chemistry ${String(s.chemistry)}${s.notes.length > 0 ? `  (${s.notes.join(" ")})` : ""}`,
    );
  }
  lines.push(
    `  Mean intrinsic ${f1(e.meanIntrinsic)}; chemistry ${String(e.chemistryTotal)}${e.chemistryProvisional ? " (provisional)" : ""}.`,
    `  Chemistry-adjusted score: not computed. ${e.chemistryAdjustment.reason}`,
  );
  return lines.join("\n") + "\n";
}
