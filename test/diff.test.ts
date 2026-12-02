import { describe, expect, it } from "vitest";
import { compareSnapshots } from "../src/snapshots/diff.js";
import { rawMatchLoan } from "./fixtures/builders.js";
import { byId, card, snapshotOf } from "./fixtures/sync.js";

describe("compareSnapshots: complete -> complete", () => {
  const base = snapshotOf([card(1), card(2), card(3, { rating: 84 }), card(4)]);
  const target = snapshotOf([card(1), card(3, { rating: 86 }), card(4), card(5)]);
  const diff = compareSnapshots(base, target);

  it("confirms additions and removals", () => {
    expect(diff.removalsConfirmed).toBe(true);
    expect(diff.additionsConfirmed).toBe(true);
    expect(byId(diff.added)).toEqual([5]);
    expect(byId(diff.removed)).toEqual([2]);
    expect(diff.notSeen).toEqual([]);
  });

  it("reports modified cards with field-level changes", () => {
    expect(diff.modified).toHaveLength(1);
    expect(diff.modified[0]).toMatchObject({
      itemId: 3,
      changes: [{ field: "rating", before: 84, after: 86 }],
    });
    expect(diff.unchangedCount).toBe(2);
  });
});

describe("compareSnapshots: what counts as a modification", () => {
  it("ignores volatile market prices and match statistics", () => {
    const base = snapshotOf([
      card(1, { marketAverage: 1000, assists: 0, statsArray: [0, 0, 0, 0, 0] }),
    ]);
    const target = snapshotOf([
      card(1, { marketAverage: 9000, assists: 7, statsArray: [3, 1, 0, 0, 0] }),
    ]);
    const diff = compareSnapshots(base, target);
    expect(diff.modified).toEqual([]);
    expect(diff.unchangedCount).toBe(1);
  });

  it("detects loan countdown, tradeability, positions, PlayStyles and version changes", () => {
    const base = snapshotOf([
      rawMatchLoan(5, { id: 1 }),
      card(2, { untradeable: false }),
      card(3, { possiblePositions: ["CM"] }),
      card(4, { iconTraits: [] }),
      card(5),
    ]);
    const target = snapshotOf([
      rawMatchLoan(4, { id: 1 }),
      card(2, { untradeable: true }),
      card(3, { possiblePositions: ["CM", "CAM"] }),
      card(4, { iconTraits: [9] }),
      card(5, { resourceId: 800_005 + 50_331_648 }),
    ]);
    const fields = compareSnapshots(base, target).modified.map((m) => [
      m.itemId,
      m.changes.map((c) => c.field),
    ]);
    expect(fields).toEqual([
      [1, ["loan"]],
      [2, ["tradeability"]],
      [3, ["positions.eligible"]],
      [4, ["playStyles.plus"]],
      [5, ["resourceId", "versionKind"]],
    ]);
  });

  it("treats base and special versions of one player as different cards", () => {
    const base = snapshotOf([card(1, { assetId: 5, resourceId: 5 })]);
    const target = snapshotOf([
      card(1, { assetId: 5, resourceId: 5 }),
      card(2, { assetId: 5, resourceId: 5 + 50_331_648 }),
    ]);
    const diff = compareSnapshots(base, target);
    expect(byId(diff.added)).toEqual([2]);
    expect(diff.unchangedCount).toBe(1);
  });
});

describe("compareSnapshots: incomplete snapshots never imply removals", () => {
  const base = snapshotOf([card(1), card(2), card(3)]);

  it("lists cards missing from a partial target as not seen", () => {
    const target = snapshotOf([card(1)], { expectedTotal: 3 });
    const diff = compareSnapshots(base, target);
    expect(diff.removalsConfirmed).toBe(false);
    expect(diff.removed).toEqual([]);
    expect(byId(diff.notSeen)).toEqual([2, 3]);
  });

  it("does the same when completeness is unknown", () => {
    const diff = compareSnapshots(base, snapshotOf([card(1)], { expectedTotal: null }));
    expect(diff.removed).toEqual([]);
    expect(byId(diff.notSeen)).toEqual([2, 3]);
  });

  it("does the same for an interrupted import whose counts happen to match", () => {
    const target = snapshotOf([card(1), card(4), card(5)], {
      expectedTotal: 3,
      outcome: "interrupted",
    });
    const diff = compareSnapshots(base, target);
    expect(diff.removed).toEqual([]);
    expect(byId(diff.notSeen)).toEqual([2, 3]);
  });

  it("flags additions as unconfirmed when the base is partial", () => {
    const partialBase = snapshotOf([card(1)], { expectedTotal: 3 });
    const diff = compareSnapshots(partialBase, base);
    expect(diff.additionsConfirmed).toBe(false);
    expect(diff.removalsConfirmed).toBe(true);
    expect(byId(diff.added)).toEqual([2, 3]);
  });

  it("treats cards rejected as invalid in the target as unverifiable, not removed", () => {
    const target = snapshotOf([card(1), card(2), card(3, { attributeArray: [1] })], {
      expectedTotal: 3,
    });
    expect(target.completeness.status).toBe("complete");
    const diff = compareSnapshots(base, target);
    expect(diff.removed).toEqual([]);
    expect(diff.unverifiable).toEqual([3]);
  });

  it("treats cards rejected in the base as unverifiable, not added", () => {
    const badBase = snapshotOf([card(1), card(2), card(3, { rating: "x" })]);
    const diff = compareSnapshots(badBase, base);
    expect(diff.added).toEqual([]);
    expect(diff.unverifiable).toEqual([3]);
  });
});

describe("compareSnapshots: conflicting duplicate records", () => {
  it("compares using the first occurrence the parser kept", () => {
    const base = snapshotOf([card(1, { rating: 80 })]);
    const target = snapshotOf([card(1, { rating: 81 }), card(1, { rating: 99 })], {
      expectedTotal: 1,
    });
    expect(target.diagnostics.map((d) => d.code)).toContain("DUPLICATE_ITEM_CONFLICT");
    const diff = compareSnapshots(base, target);
    expect(diff.modified[0]?.changes).toEqual([{ field: "rating", before: 80, after: 81 }]);
  });
});

describe("compareSnapshots: identical snapshots", () => {
  it("reports no changes", () => {
    const items = [card(1), card(2)];
    const diff = compareSnapshots(snapshotOf(items), snapshotOf(items));
    expect(diff).toMatchObject({
      added: [],
      removed: [],
      notSeen: [],
      modified: [],
      unchangedCount: 2,
    });
  });
});
