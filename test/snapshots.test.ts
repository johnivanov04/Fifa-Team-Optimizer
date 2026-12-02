import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  computeContentHash,
  createSnapshot,
  generateSnapshotId,
  isCompleteSnapshot,
  SnapshotValidationError,
  validateSnapshot,
  type ClubSnapshot,
} from "../src/snapshots/snapshot.js";
import { SnapshotNotFoundError, SnapshotStore } from "../src/snapshots/store.js";
import { rawGoalkeeper, rawOutfielder } from "./fixtures/builders.js";
import { card, parse, snapshotOf, TEST_PROVIDER, withTempDir } from "./fixtures/sync.js";

const clone = (s: ClubSnapshot): Record<string, unknown> =>
  JSON.parse(JSON.stringify(s)) as Record<string, unknown>;

describe("createSnapshot", () => {
  it("marks a successful import with matching total as complete", () => {
    const s = snapshotOf([card(1), card(2)]);
    expect(s.outcome).toBe("succeeded");
    expect(s.completeness).toMatchObject({ status: "complete", expectedTotal: 2, observed: 2 });
    expect(isCompleteSnapshot(s)).toBe(true);
    expect(s.error).toBeNull();
  });

  it("records partial and unknown completeness", () => {
    expect(snapshotOf([card(1)], { expectedTotal: 5 }).completeness.status).toBe("partial");
    expect(snapshotOf([card(1)], { expectedTotal: null }).completeness.status).toBe("unknown");
    expect(isCompleteSnapshot(snapshotOf([card(1)], { expectedTotal: null }))).toBe(false);
  });

  it("never marks an interrupted import complete, even if counts line up", () => {
    const s = snapshotOf([card(1), card(2)], { expectedTotal: 2, outcome: "interrupted" });
    expect(s.outcome).toBe("interrupted");
    expect(s.completeness.status).toBe("partial");
    expect(isCompleteSnapshot(s)).toBe(false);
  });

  it("records a failure with no data", () => {
    const s = createSnapshot(
      TEST_PROVIDER,
      {
        ok: false,
        error: { code: "SOURCE_UNAVAILABLE", message: "gone", retryable: true },
        partial: null,
        sourceRefs: ["x.json"],
        expectedTotal: 10,
        expectedTotalSource: "user",
      },
      { now: new Date("2026-11-02T00:00:00Z") },
    );
    expect(s).toMatchObject({
      outcome: "failed",
      players: [],
      counts: null,
      completeness: { status: "partial", expectedTotal: 10, observed: 0, missing: 10 },
      error: { code: "SOURCE_UNAVAILABLE" },
    });
  });

  it("keeps the IDs of rejected records", () => {
    const s = snapshotOf([card(1), card(2, { rating: "bad" })], { expectedTotal: 2 });
    expect(s.players).toHaveLength(1);
    expect(s.rejectedItemIds).toEqual([2]);
    expect(s.completeness.observed).toBe(2);
  });

  it("produces sortable, unique IDs", () => {
    const t = new Date("2026-11-03T04:05:06.789Z");
    expect(generateSnapshotId(t, "abcd")).toBe("20261103T040506789Z-abcd");
    expect(generateSnapshotId(t)).not.toBe(generateSnapshotId(t));
  });
});

describe("content hash", () => {
  it("is independent of player order and sensitive to content", () => {
    const players = parse([card(1), card(2)]).players;
    expect(computeContentHash(players)).toBe(computeContentHash([...players].reverse()));
    const changed = parse([card(1), card(2, { rating: 99 })]).players;
    expect(computeContentHash(changed)).not.toBe(computeContentHash(players));
  });
});

describe("validateSnapshot", () => {
  it("round-trips a snapshot through JSON", () => {
    const s = snapshotOf([
      card(1),
      rawGoalkeeper({ id: 2 }),
      rawOutfielder({ id: 3, extra: { a: 1 } }),
    ]);
    expect(validateSnapshot(clone(s))).toEqual(s);
  });

  it("rejects duplicate item IDs", () => {
    const s = clone(snapshotOf([card(1)]));
    const players = s["players"] as unknown[];
    s["players"] = [players[0], players[0]];
    expect(() => validateSnapshot(s)).toThrow(/Duplicate item ID 1/);
  });

  it("rejects edited content via the hash", () => {
    const s = clone(snapshotOf([card(1)]));
    const [first] = s["players"] as Record<string, unknown>[];
    if (first) first["rating"] = 99;
    expect(() => validateSnapshot(s)).toThrow(/hash mismatch/);
  });

  it("rejects a failed snapshot claiming completeness", () => {
    const s = clone(snapshotOf([card(1)], { outcome: "failed" }));
    (s["completeness"] as Record<string, unknown>)["status"] = "complete";
    expect(() => validateSnapshot(s)).toThrow(/cannot be complete/);
  });

  it.each([
    ["wrong schema version", { schemaVersion: 2 }],
    ["bad ID", { id: "../../etc/passwd" }],
    ["missing players", { players: undefined }],
    ["unknown outcome", { outcome: "maybe" }],
  ])("rejects %s", (_label, patch) => {
    const s = { ...clone(snapshotOf([card(1)])), ...patch };
    expect(() => validateSnapshot(s)).toThrow(SnapshotValidationError);
  });
});

describe("SnapshotStore", () => {
  it("saves and loads snapshots, listing them oldest first", async () => {
    await withTempDir(async (dir) => {
      const store = new SnapshotStore(join(dir, "snaps"));
      const first = snapshotOf([card(1)]);
      const second = snapshotOf([card(1), card(2)], { expectedTotal: 5 });
      await store.save(second);
      await store.save(first);

      expect(await store.load(first.id)).toEqual(first);
      const { snapshots, problems } = await store.list();
      expect(snapshots.map((s) => s.id)).toEqual([first.id, second.id]);
      expect(snapshots[1]).toMatchObject({ playerCount: 2, completeness: { status: "partial" } });
      expect(snapshots[1]).not.toHaveProperty("players");
      expect(problems).toEqual([]);
    });
  });

  it("returns an empty listing for a missing directory", async () => {
    await withTempDir(async (dir) => {
      expect(await new SnapshotStore(join(dir, "nope")).list()).toEqual({
        snapshots: [],
        problems: [],
      });
    });
  });

  it("refuses to overwrite an existing snapshot", async () => {
    await withTempDir(async (dir) => {
      const store = new SnapshotStore(dir);
      const s = snapshotOf([card(1)]);
      await store.save(s);
      await expect(store.save(s)).rejects.toThrow(/immutable/);
      expect(await readdir(dir)).toEqual([`${s.id}.json`]);
    });
  });

  it("reports leftover temp files from an interrupted save", async () => {
    await withTempDir(async (dir) => {
      const store = new SnapshotStore(dir);
      const s = snapshotOf([card(1)]);
      await store.save(s);
      await writeFile(join(dir, "20261101T000000000Z-dead.json.tmp"), '{"half":');
      const { snapshots, problems } = await store.list();
      expect(snapshots).toHaveLength(1);
      expect(problems).toEqual([expect.objectContaining({ kind: "incomplete-write" })]);
    });
  });

  it("reports corrupt and mismatched files without failing the listing", async () => {
    await withTempDir(async (dir) => {
      const store = new SnapshotStore(dir);
      const good = snapshotOf([card(1)]);
      await store.save(good);
      await writeFile(join(dir, "20261101T000000000Z-bad1.json"), "not json");
      await writeFile(
        join(dir, "20261101T000000000Z-bad2.json"),
        JSON.stringify(snapshotOf([card(2)])),
      );
      await writeFile(join(dir, "notes.txt"), "ignored");
      const { snapshots, problems } = await store.list();
      expect(snapshots.map((s) => s.id)).toEqual([good.id]);
      expect(problems.map((p) => p.kind)).toEqual(["corrupt", "corrupt"]);
      expect(problems[1]?.message).toMatch(/does not match/);
    });
  });

  it("rejects invalid IDs on load, preventing path traversal", async () => {
    await withTempDir(async (dir) => {
      // A valid snapshot outside the store must not be reachable via "../".
      const outside = snapshotOf([card(1)]);
      await new SnapshotStore(join(dir, "elsewhere")).save(outside);
      const store = new SnapshotStore(join(dir, "store"));
      await expect(store.load(`../elsewhere/${outside.id}`)).rejects.toThrow(/Invalid snapshot ID/);
      await expect(store.load("20261101T000000000Z-ffff")).rejects.toThrow(/not found/);
    });
  });

  it("resolves latest, latest-complete and unique prefixes", async () => {
    await withTempDir(async (dir) => {
      const store = new SnapshotStore(dir);
      const complete = snapshotOf([card(1)]);
      const partial = snapshotOf([card(1)], { expectedTotal: 3 });
      await store.save(complete);
      await store.save(partial);

      expect((await store.resolve("latest")).id).toBe(partial.id);
      expect((await store.resolve("latest-complete")).id).toBe(complete.id);
      expect((await store.resolve(complete.id.slice(0, 18))).id).toBe(complete.id);
      await expect(store.resolve("2026")).rejects.toThrow(/matches 2 snapshots/);
      await expect(store.resolve("1999")).rejects.toThrow(SnapshotNotFoundError);
    });
  });

  it("preserves the last complete snapshot through later partial and failed imports", async () => {
    await withTempDir(async (dir) => {
      const store = new SnapshotStore(dir);
      const complete = snapshotOf([card(1), card(2), card(3)]);
      const path = await store.save(complete);
      const bytes = await readFile(path, "utf8");

      await store.save(snapshotOf([card(1)], { expectedTotal: 3 }));
      await store.save(snapshotOf([card(1)], { expectedTotal: 3, outcome: "interrupted" }));
      await store.save(snapshotOf([], { expectedTotal: 3, outcome: "failed" }));

      expect((await store.resolve("latest-complete")).id).toBe(complete.id);
      expect(await readFile(path, "utf8")).toBe(bytes);
    });
  });

  it.skipIf(process.platform === "win32")("writes owner-only files and directories", async () => {
    await withTempDir(async (dir) => {
      const storeDir = join(dir, "private");
      const path = await new SnapshotStore(storeDir).save(snapshotOf([card(1)]));
      expect((await stat(path)).mode & 0o777).toBe(0o600);
      expect((await stat(storeDir)).mode & 0o777).toBe(0o700);
    });
  });
});
