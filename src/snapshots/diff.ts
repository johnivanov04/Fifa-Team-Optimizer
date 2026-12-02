/**
 * Snapshot comparison, keyed by owned-item ID.
 *
 * Core safety rule: a card missing from the target is reported as *removed*
 * only when the target is a complete snapshot. Otherwise it is reported as
 * "not seen", because a partial or unknown-completeness import cannot tell a
 * sold card from one that simply wasn't included.
 *
 * Symmetrically, a card absent from an incomplete *base* may have been owned
 * all along, so additions are flagged as unconfirmed in that case.
 */
import type { OwnedPlayer } from "../domain/player.js";
import { canonicalJson } from "../parser/util.js";
import { isCompleteSnapshot, type ClubSnapshot } from "./snapshot.js";

export interface FieldChange {
  readonly field: string;
  readonly before: unknown;
  readonly after: unknown;
}

export interface CardChange {
  readonly itemId: number;
  readonly before: OwnedPlayer;
  readonly after: OwnedPlayer;
  readonly changes: readonly FieldChange[];
}

export interface SnapshotRef {
  readonly id: string;
  readonly createdAt: string;
  readonly complete: boolean;
}

export interface SnapshotDiff {
  readonly base: SnapshotRef;
  readonly target: SnapshotRef;
  /** True only if the target snapshot is complete. */
  readonly removalsConfirmed: boolean;
  /** True only if the base snapshot is complete. */
  readonly additionsConfirmed: boolean;
  /** In target, not in base. Newly acquired if `additionsConfirmed`. */
  readonly added: readonly OwnedPlayer[];
  /** In base, not in target, and the target is complete. */
  readonly removed: readonly OwnedPlayer[];
  /** In base, not in target, but the target is incomplete: status unknown. */
  readonly notSeen: readonly OwnedPlayer[];
  readonly modified: readonly CardChange[];
  /** Item IDs present in one snapshot but rejected as unreadable in the other. */
  readonly unverifiable: readonly number[];
  readonly unchangedCount: number;
}

/**
 * Fields compared for "modified". Market prices and match statistics
 * (in `undocumented`) are deliberately excluded: they change constantly and
 * would bury real card changes.
 */
const TRACKED_FIELDS: readonly (readonly [string, (p: OwnedPlayer) => unknown])[] = [
  ["assetId", (p) => p.assetId],
  ["resourceId", (p) => p.resourceId],
  ["versionKind", (p) => p.versionKind],
  ["rating", (p) => p.rating],
  ["positions.preferred", (p) => p.positions.preferred],
  ["positions.eligible", (p) => p.positions.eligible],
  ["attributes", (p) => p.attributes.raw],
  ["playStyles.base", (p) => p.playStyles.base],
  ["playStyles.plus", (p) => p.playStyles.plus],
  ["roles.plus", (p) => p.roles.plus],
  ["roles.plusPlus", (p) => p.roles.plusPlus],
  ["chemistryStyleId", (p) => p.chemistryStyleId],
  ["skillMovesCode", (p) => p.skillMovesCode],
  ["weakFootCode", (p) => p.weakFootCode],
  ["preferredFootCode", (p) => p.preferredFootCode],
  ["affiliation", (p) => p.affiliation],
  ["rarity", (p) => p.rarity],
  ["tradeability", (p) => p.tradeability],
  ["loan", (p) => p.loan],
];

export function compareCards(before: OwnedPlayer, after: OwnedPlayer): FieldChange[] {
  const changes: FieldChange[] = [];
  for (const [field, get] of TRACKED_FIELDS) {
    const a = get(before);
    const b = get(after);
    if (canonicalJson(a) !== canonicalJson(b)) changes.push({ field, before: a, after: b });
  }
  return changes;
}

export function compareSnapshots(base: ClubSnapshot, target: ClubSnapshot): SnapshotDiff {
  const removalsConfirmed = isCompleteSnapshot(target);
  const additionsConfirmed = isCompleteSnapshot(base);
  const baseById = new Map(base.players.map((p) => [p.itemId, p]));
  const targetById = new Map(target.players.map((p) => [p.itemId, p]));
  const baseRejected = new Set(base.rejectedItemIds);
  const targetRejected = new Set(target.rejectedItemIds);

  const added: OwnedPlayer[] = [];
  const removed: OwnedPlayer[] = [];
  const notSeen: OwnedPlayer[] = [];
  const modified: CardChange[] = [];
  const unverifiable = new Set<number>();
  let unchangedCount = 0;

  for (const [itemId, before] of baseById) {
    const after = targetById.get(itemId);
    if (after) {
      const changes = compareCards(before, after);
      if (changes.length > 0) modified.push({ itemId, before, after, changes });
      else unchangedCount++;
    } else if (targetRejected.has(itemId)) {
      unverifiable.add(itemId);
    } else if (removalsConfirmed) {
      removed.push(before);
    } else {
      notSeen.push(before);
    }
  }
  for (const [itemId, after] of targetById) {
    if (baseById.has(itemId)) continue;
    if (baseRejected.has(itemId)) unverifiable.add(itemId);
    else added.push(after);
  }

  const byItemId = (a: { itemId: number }, b: { itemId: number }) => a.itemId - b.itemId;
  return {
    base: { id: base.id, createdAt: base.createdAt, complete: additionsConfirmed },
    target: { id: target.id, createdAt: target.createdAt, complete: removalsConfirmed },
    removalsConfirmed,
    additionsConfirmed,
    added: added.sort(byItemId),
    removed: removed.sort(byItemId),
    notSeen: notSeen.sort(byItemId),
    modified: modified.sort(byItemId),
    unverifiable: [...unverifiable].sort((a, b) => a - b),
    unchangedCount,
  };
}
