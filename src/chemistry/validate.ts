/**
 * Lineup validation, kept separate from chemistry scoring: an invalid or
 * out-of-position lineup can still be scored, and its problems reported.
 */
import { describeCard } from "./engine.js";
import { validateFormation } from "./formations.js";
import type { ChemistryCard, StartingLineup } from "./types.js";

export type LoanPolicy =
  /** Any loan card may be used. */
  | "allow"
  /** Loan cards are not allowed. */
  | "disallow"
  /** Only loans with matches left or an unexpired time limit. */
  | "allow-active";

export type LineupIssueCode =
  | "INVALID_FORMATION"
  | "UNKNOWN_SLOT"
  | "SLOT_ASSIGNED_TWICE"
  | "EMPTY_SLOT"
  | "DUPLICATE_ITEM"
  | "DUPLICATE_PLAYER"
  | "OUT_OF_POSITION"
  | "LOAN_NOT_ALLOWED"
  | "LOAN_EXPIRED"
  | "LOAN_STATUS_UNKNOWN"
  | "PLAYER_NOT_FOUND"
  /** A manually observed record: ownership, duplicates and loans cannot be checked. */
  | "OBSERVED_RECORD"
  | "MARKET_CANDIDATE";

export interface LineupIssue {
  readonly code: LineupIssueCode;
  readonly severity: "error" | "warning";
  readonly message: string;
  readonly slotId?: string;
  readonly itemId?: number;
}

export interface LineupValidation {
  /** No errors. Warnings (e.g. out of position) do not make a lineup invalid. */
  readonly valid: boolean;
  readonly issues: readonly LineupIssue[];
}

export interface ValidationOptions {
  readonly loanPolicy: LoanPolicy;
  /** Current time for time-limited loans (Unix seconds). Required for "allow-active". */
  readonly nowEpochSeconds: number;
  /** Item IDs requested by the lineup but not found among owned cards. */
  readonly missingItemIds?: readonly number[];
}

export function validateLineup(
  lineup: StartingLineup,
  options: ValidationOptions,
): LineupValidation {
  const issues: LineupIssue[] = [];
  const err = (code: LineupIssueCode, message: string, extra: Partial<LineupIssue> = {}) =>
    issues.push({ code, severity: "error", message, ...extra });
  const warn = (code: LineupIssueCode, message: string, extra: Partial<LineupIssue> = {}) =>
    issues.push({ code, severity: "warning", message, ...extra });

  const { formation } = lineup;
  for (const p of validateFormation(formation))
    err("INVALID_FORMATION", `Formation ${formation.id} ${p}.`);

  const slots = new Map(formation.slots.map((s) => [s.id, s]));
  const seenSlots = new Set<string>();
  for (const a of lineup.assignments) {
    const slot = slots.get(a.slotId);
    if (!slot) {
      err("UNKNOWN_SLOT", `Slot "${a.slotId}" does not exist in ${formation.id}.`, {
        slotId: a.slotId,
      });
      continue;
    }
    if (seenSlots.has(a.slotId)) {
      err("SLOT_ASSIGNED_TWICE", `Slot ${a.slotId} is assigned more than once.`, {
        slotId: a.slotId,
      });
    }
    seenSlots.add(a.slotId);
    if (!a.card.eligiblePositions.includes(slot.position)) {
      warn(
        "OUT_OF_POSITION",
        `${cap(describeCard(a.card))} in ${a.slotId} (${slot.position}) is out of position ` +
          `(eligible: ${a.card.eligiblePositions.join("/") || "none"}).`,
        { slotId: a.slotId, ...idOf(a.card) },
      );
    }
  }
  for (const slot of formation.slots) {
    if (!seenSlots.has(slot.id))
      err("EMPTY_SLOT", `Slot ${slot.id} (${slot.position}) has no player.`, { slotId: slot.id });
  }

  // Uniqueness across the whole squad: starters, substitutes, reserves.
  const squad: { card: ChemistryCard; where: string }[] = [
    ...lineup.assignments.map((a) => ({ card: a.card, where: `slot ${a.slotId}` })),
    ...lineup.substitutes.map((card) => ({ card, where: "substitutes" })),
    ...lineup.reserves.map((card) => ({ card, where: "reserves" })),
  ];
  const byItem = new Map<number, string>();
  const byAsset = new Map<number, { itemId: number; where: string }>();
  const marketAssets = new Map<number, string>();
  for (const { card, where } of squad) {
    if (card.origin === "market" && card.assetId !== null) {
      // A hypothetical purchase: no owned item, but its player identity is known.
      warn(
        "MARKET_CANDIDATE",
        `${where}: hypothetical purchase (market candidate), not an owned card; loan status does not apply.`,
      );
      const owned = byAsset.get(card.assetId);
      const bought = marketAssets.get(card.assetId);
      if (owned || bought !== undefined)
        err(
          "DUPLICATE_PLAYER",
          `${owned ? `Item ${String(owned.itemId)} (${owned.where})` : `The candidate in ${bought ?? "?"}`} and the candidate in ${where} are versions of the same player; a squad may contain only one.`,
        );
      else marketAssets.set(card.assetId, where);
      continue;
    }
    if (card.itemId === null || card.assetId === null) {
      warn(
        "OBSERVED_RECORD",
        `${where}: manually observed record, not a snapshot card; ownership, duplicate-player ` +
          "and loan status cannot be checked.",
      );
      continue;
    }
    const prior = byItem.get(card.itemId);
    if (prior !== undefined) {
      err("DUPLICATE_ITEM", `Item ${String(card.itemId)} is used twice (${prior} and ${where}).`, {
        itemId: card.itemId,
      });
      continue;
    }
    byItem.set(card.itemId, where);
    const other = byAsset.get(card.assetId);
    const candidate = marketAssets.get(card.assetId);
    if (candidate !== undefined) {
      err(
        "DUPLICATE_PLAYER",
        `Item ${String(card.itemId)} (${where}) and the candidate in ${candidate} are versions of the same player; a squad may contain only one.`,
        { itemId: card.itemId },
      );
    } else if (other) {
      err(
        "DUPLICATE_PLAYER",
        `Items ${String(other.itemId)} (${other.where}) and ${String(card.itemId)} (${where}) are versions ` +
          "of the same player; a squad may contain only one.",
        { itemId: card.itemId },
      );
    } else {
      byAsset.set(card.assetId, { itemId: card.itemId, where });
    }
    checkLoan(card, where, options, err, warn);
  }

  for (const id of options.missingItemIds ?? []) {
    err("PLAYER_NOT_FOUND", `Item ${String(id)} is not among the owned cards in this snapshot.`, {
      itemId: id,
    });
  }

  return { valid: !issues.some((i) => i.severity === "error"), issues };
}

function idOf(card: ChemistryCard): { itemId?: number } {
  return card.itemId === null ? {} : { itemId: card.itemId };
}

function cap(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function checkLoan(
  card: ChemistryCard,
  where: string,
  options: ValidationOptions,
  err: (c: LineupIssueCode, m: string, e?: Partial<LineupIssue>) => void,
  warn: (c: LineupIssueCode, m: string, e?: Partial<LineupIssue>) => void,
): void {
  const loan = card.loan;
  if (!loan || options.loanPolicy === "allow") return;
  const id = idOf(card);
  if (options.loanPolicy === "disallow") {
    err(
      "LOAN_NOT_ALLOWED",
      `Item ${String(card.itemId)} (${where}) is a loan card; loans are not allowed.`,
      id,
    );
    return;
  }
  if (loan.matchesRemaining !== null) {
    if (loan.matchesRemaining <= 0)
      err("LOAN_EXPIRED", `Loan item ${String(card.itemId)} (${where}) has no matches left.`, id);
    return;
  }
  if (loan.expiresAtEpochSeconds !== null) {
    if (loan.expiresAtEpochSeconds <= options.nowEpochSeconds) {
      err("LOAN_EXPIRED", `Loan item ${String(card.itemId)} (${where}) has expired.`, id);
    }
    return;
  }
  warn(
    "LOAN_STATUS_UNKNOWN",
    `Loan item ${String(card.itemId)} (${where}): remaining loan cannot be determined.`,
    id,
  );
}
