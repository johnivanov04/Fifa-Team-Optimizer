/**
 * Rendering for `transfers`. Pure.
 */
import type { OwnedPlayer } from "../domain/player.js";
import type { AcceptedCandidate, MarketSelection } from "../transfers/market.js";
import type {
  FrontierRun,
  PhaseStats,
  PurchaseStyle,
  TransferPlan,
  TransferRun,
} from "../transfers/plan.js";
import { cardLabel } from "./scoringReport.js";

const STATUS: Record<TransferPlan["status"], string> = {
  optimal: "PROVEN OPTIMAL within the supplied candidates (not the whole transfer market)",
  feasible: "FEASIBLE, NOT PROVEN OPTIMAL (search stopped at a limit)",
  infeasible: "INFEASIBLE (no XI satisfies the constraints within the budget)",
  "no-solution-before-limit": "NO PLAN FOUND BEFORE THE LIMIT (feasibility unknown)",
  "invalid-request": "INVALID REQUEST",
};

const coins = (n: number) => n.toLocaleString("en-US");

/** How the market was read for this report. */
export interface MarketReportContext {
  readonly maxPriceAgeHours: number;
  readonly stale: "flag" | "exclude";
  readonly quoteQuality: "per-card" | "any";
  readonly special: "assume-standard" | "exclude";
  /** Set for a historical evaluation (quote ages as of this time, not now). */
  readonly asOf: string | null;
}

const QUOTE_POLICY = {
  "per-card": "per-card reads only",
  any: "per-card reads and supported players-list prices (exploratory)",
} as const;
const SPECIAL_POLICY = {
  "assume-standard":
    "Icon, Hero and unsettled promo cards scored for chemistry as standard cards (may over- or underestimate chemistry)",
  exclude: "cards with an unresolved special chemistry type left out",
} as const;

/** Demonstration data, or a preliminary real sample: always said first. */
function marketBanner(market: MarketSelection, ctx: MarketReportContext): string[] {
  if (market.synthetic)
    return [
      "*** DEMONSTRATION DATA: fictional players and generated prices, not real market data. ***",
      "",
    ];
  const age =
    ctx.maxPriceAgeHours < 1
      ? `${String(Math.round(ctx.maxPriceAgeHours * 60))} min`
      : `${String(ctx.maxPriceAgeHours)} h`;
  return [
    "*** PRELIMINARY: real cards from a bounded market sample, not the whole transfer market. ***",
    "*** Your club data is partial: a suggestion may be a player you already own elsewhere. ***",
    ...(ctx.asOf
      ? [`*** HISTORICAL: quote ages are as of ${ctx.asOf}, not now; these are past prices. ***`]
      : []),
    `Quotes: ${QUOTE_POLICY[ctx.quoteQuality]}; older than ${age} ${ctx.stale === "exclude" ? "excluded" : "flagged"}.`,
    `Special cards: ${SPECIAL_POLICY[ctx.special]}.`,
    "",
  ];
}

/** Evidence notes for one real purchase. */
function purchaseEvidence(a: AcceptedCandidate): string {
  const c = a.candidate;
  const parts = [
    `${a.ageHours < 1 ? `${String(Math.round(a.ageHours * 60))} min` : `${a.ageHours.toFixed(1)} h`} old${a.stale ? ", STALE" : ""}`,
  ];
  if (c.price.exact === true) parts.push("per-card read");
  else if (c.price.exact === false) parts.push("players-list price, no listings of its own");
  if (c.positionsEvidence === "primary-only") parts.push("main position only (others unknown)");
  else if (c.positionsEvidence === "primary-and-filter")
    parts.push("extra position from a documented position filter");
  if (c.classification.basis === "provider" && c.classification.value !== "standard")
    parts.push(
      `special type unresolved (provider: ${c.classification.value === "unknown" ? "promo" : c.classification.value}), chemistry as a standard card`,
    );
  return parts.join(", ");
}
const sec = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

const PROOF_OBJECTIVE = {
  proven: "proven best within the budget",
  "not-proven": "NOT proven best (search stopped at its limit)",
} as const;
const PROOF_CHEAPEST = {
  proven: "proven cheapest way to reach it",
  "not-proven": "NOT proven cheapest",
  "nothing-bought": "nothing bought (cheapest by definition)",
} as const;

function styleText(s: PurchaseStyle): string {
  switch (s.basis) {
    case "not-used":
      return "";
    case "listing":
      return `  style: listing's ${s.styleName ?? `#${String(s.styleId)}`}`;
    case "unknown":
      return "  style: none recorded on the listing (no boosts)";
    case "hypothetical":
      return `  style: HYPOTHETICAL ${s.styleName ?? `#${String(s.styleId)}`} (consumable not in the budget)`;
  }
}

/** One line per stage: limit, wall time, compile, model build, status. */
export function stageLines(p: TransferPlan): string[] {
  const row = (name: string, x: PhaseStats | null) =>
    x === null
      ? []
      : [
          `  ${name.padEnd(10)} ${x.status.padEnd(24)} wall ${sec(x.wallMs)} of ${sec(x.limitMs)}` +
            ` (compile ${sec(x.compileMs)}, model build ${sec(x.buildMs)}, solver ${x.solver ?? "–"})`,
        ];
  return [
    ...row("owned-only", p.phases.ownedOnly),
    ...row("maximize", p.phases.maximize),
    ...row("cheapest", p.phases.cheapest),
    `  validation ${sec(p.timing.validationMs)}; total ${sec(p.timing.totalMs)} of a shared ${sec(p.timing.limitMs)} limit`,
  ];
}
const signed = (n: number | null, d = 3) =>
  n === null ? "–" : `${n >= 0 ? "+" : ""}${n.toFixed(d)}`;

export function formatTransfers(
  run: TransferRun,
  market: MarketSelection,
  owned: ReadonlyMap<number, OwnedPlayer>,
  ctx: MarketReportContext,
): string {
  const maxPriceAgeHours = ctx.maxPriceAgeHours;
  const label = (key: number): string => {
    if (key > 0) return `#${String(key)} ${cardLabel(owned.get(key), key)}`;
    const a: AcceptedCandidate | undefined = market.accepted[-key - 1];
    if (!a) return `candidate ${String(key)}`;
    const c = a.candidate;
    return `${c.name} (${c.versionName} ${String(c.rating)} ${c.positions.preferred})`;
  };
  const p = run.plan;
  const lines: string[] = [];
  lines.push(...marketBanner(market, ctx));
  const stale = market.accepted.filter((a) => a.stale).length;
  lines.push(
    `Market: ${market.source} (${market.platform}). ${String(market.accepted.length)} candidates` +
      ` (${String(stale)} with quotes older than ${String(maxPriceAgeHours)} h, flagged);` +
      ` ${String(market.rejected.length)} rejected, ${String(market.otherPlatform)} on another platform,` +
      ` ${String(market.excludedStale)} excluded as stale,` +
      (market.excludedInexact > 0
        ? ` ${String(market.excludedInexact)} left out (players-list price only),`
        : "") +
      (market.excludedSpecial > 0
        ? ` ${String(market.excludedSpecial)} left out (special type unresolved),`
        : "") +
      ` ${String(market.alreadyOwned.length)} already owned.`,
    `Budget ${coins(p.budget.coins)} coins, at most ${String(p.budget.maxPurchases)} purchase(s)` +
      (p.budget.priceBuffer > 0
        ? `; safety buffer ${String(Math.round(p.budget.priceBuffer * 100))}% (the budget counts quotes plus the buffer, rounded up).`
        : "."),
    `Status: ${STATUS[p.status]}.`,
    `  Objective: ${PROOF_OBJECTIVE[p.proof.objective]}; spend: ${PROOF_CHEAPEST[p.proof.cheapest]}.`,
    ...(p.source === "search"
      ? []
      : [`  Recommended lineup: ${p.source} (the search found nothing better in time).`]),
    ...(p.originalNote ? [`  ${p.originalNote}`] : []),
    "",
  );
  for (const w of p.warnings) lines.push(`Note: ${w}`);
  for (const x of p.problems) lines.push(`Problem: ${x}`);
  if (!p.proposed) return lines.join("\n") + "\n";
  if (p.purchases.length === 0)
    lines.push("Recommendation: buy nothing (no purchase improves the XI).");
  else {
    lines.push("Purchases (quoted prices, not guaranteed):");
    for (const b of p.purchases) {
      const a = market.accepted[-b.key - 1];
      const age = a
        ? market.synthetic
          ? `${a.ageHours < 1 ? `${String(Math.round(a.ageHours * 60))} min` : `${a.ageHours.toFixed(0)} h`} old${a.stale ? ", STALE" : ""}`
          : purchaseEvidence(a)
        : "";
      lines.push(
        `  ${b.slotId.padEnd(5)} ${label(b.key)}  ${coins(b.price)} coins` +
          (b.budgeted !== b.price ? ` (budgeted ${coins(b.budgeted)})` : "") +
          ` (${age})  score ${b.positionalScore.toFixed(2)}  chem ${String(b.chemistry)}${styleText(b.style)}`,
      );
    }
  }
  lines.push(
    p.spend.budgeted !== p.spend.coins
      ? `Quoted cost ${coins(p.spend.coins)} coins; budgeted (with buffer) ${coins(p.spend.budgeted)}; ${coins(p.spend.remaining)} of the budget remaining.`
      : `Spent ${coins(p.spend.coins)} coins (quoted); ${coins(p.spend.remaining)} remaining.`,
    `Objective ${signed(p.change.objective)} (mean positional score ${signed(p.change.meanPositionalScore)},` +
      ` chemistry ${p.original ? String(p.original.chemistry) : "–"} → ${String(p.proposed.chemistry)});` +
      ` average gain per 10,000 coins spent ${signed(p.change.averagePer10k, 4)}.`,
  );
  if (p.displaced.length > 0)
    lines.push(
      `Displaced from the XI (they stay in the club; nothing is sold): ${p.displaced.map(label).join("; ")}`,
    );
  if (p.promoted.length > 0)
    lines.push(`Owned cards entering the XI from the bench: ${p.promoted.map(label).join("; ")}`);
  for (const m of p.moved) lines.push(`Moved: ${label(m.itemId)} ${m.from} → ${m.to}`);
  lines.push("", "XI (original → proposed, positional score change):");
  for (const sl of p.slots) {
    const before = sl.before ? label(sl.before.itemId) : "–";
    const change = sl.before?.itemId === sl.after.itemId ? "unchanged" : signed(sl.scoreChange, 2);
    lines.push(
      `  ${sl.slotId.padEnd(5)} ${before} → ${sl.after.purchased ? "BUY " : ""}${label(sl.after.itemId)} (${change})`,
    );
  }
  lines.push("", "Price sensitivity (every purchase dearer by):");
  for (const r of run.sensitivity)
    lines.push(
      `  +${String(Math.round(r.increase * 100))}%  ${coins(r.coins)} coins  ${r.affordable ? "affordable" : "OVER BUDGET"}`,
    );
  const checks = p.checks.filter((c) => !c.ok);
  lines.push(
    "",
    checks.length === 0
      ? `Independent checks passed (${String(p.checks.length)}): budget, purchases, players, eligibility, locks, chemistry, scores, objective.`
      : `CHECKS FAILED: ${checks.map((c) => c.name).join(", ")}`,
    "Search stages:",
    ...stageLines(p),
    "Hypothetical: nothing is bought or sold and the club snapshot is not changed.",
  );
  return lines.join("\n") + "\n";
}

/** The budget frontier (its own run). */
export function formatFrontier(
  run: FrontierRun,
  market: MarketSelection,
  ctx: MarketReportContext,
): string {
  const lines: string[] = [];
  lines.push(...marketBanner(market, ctx));
  lines.push(
    `Budget frontier: at most ${String(run.maxPurchases)} purchase(s)` +
      (run.priceBuffer > 0 ? `, safety buffer ${String(Math.round(run.priceBuffer * 100))}%` : "") +
      `. Owned-only XI: ${run.originalStatus}.`,
    "Average = objective change per 10,000 coins spent; marginal = change over the previous",
    "budget per 10,000 coins of extra budget (it need not fall as the budget grows).",
    "",
    "     budget      spent  buys  objective   change  average/10k  marginal/10k  chem  time    status",
  );
  for (const f of run.rows) {
    const q = f.plan;
    lines.push(
      `  ${coins(f.budget).padStart(9)} ${coins(q.spend.coins).padStart(10)} ${String(q.spend.purchases).padStart(5)}` +
        `  ${(q.proposed?.objective ?? NaN).toFixed(3).padStart(9)}  ${signed(q.change.objective).padStart(7)}` +
        `  ${signed(f.averagePer10k, 4).padStart(11)}  ${signed(f.marginalPer10k, 4).padStart(12)}` +
        `  ${String(q.proposed?.chemistry ?? "–").padStart(4)}  ${sec(q.timing.totalMs).padStart(6)}  ${q.status}` +
        (q.status === "feasible"
          ? ` (objective ${q.proof.objective}, cheapest ${q.proof.cheapest})`
          : "") +
        (f.noGain ? " · no gain over a smaller budget" : "") +
        (f.dominated ? " · DOMINATED" : ""),
    );
  }
  for (const b of run.notComputed)
    lines.push(`  ${coins(b).padStart(9)}  not computed (cancelled)`);
  lines.push(
    "",
    `Total ${sec(run.totalMs)} of a shared ${sec(run.timeLimitMs)} limit.`,
    "Hypothetical: nothing is bought or sold and the club snapshot is not changed.",
  );
  return lines.join("\n") + "\n";
}
