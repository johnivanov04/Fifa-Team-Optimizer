import { describe, expect, it } from "vitest";
import { MockClubProvider } from "../src/providers/mock.js";
import { SnapshotStore } from "../src/snapshots/store.js";
import { computeSyncStatus, syncToStore } from "../src/sync/sync.js";
import { card, nextTime, withTempDir } from "./fixtures/sync.js";

const clubPages = () => [
  [card(1), card(2)],
  [card(2), card(3)], // overlapping page
];

describe("syncToStore", () => {
  it("imports, merges overlapping pages and saves a complete snapshot", async () => {
    await withTempDir(async (dir) => {
      const store = new SnapshotStore(dir);
      const run = await syncToStore(
        new MockClubProvider({ pages: clubPages(), reportedTotal: 3 }),
        store,
        {},
        { now: nextTime },
      );
      expect(run.snapshot.outcome).toBe("succeeded");
      expect(run.snapshot.completeness.status).toBe("complete");
      expect(run.snapshot.players.map((p) => p.itemId)).toEqual([1, 2, 3]);
      expect(run.snapshot.counts?.duplicatesDropped).toBe(1);
      expect(run.identicalTo).toBeNull();
      expect(run.previousComplete).toBeNull();
      expect((await store.load(run.snapshot.id)).contentHash).toBe(run.snapshot.contentHash);
    });
  });

  it("detects a re-import with identical card data", async () => {
    await withTempDir(async (dir) => {
      const store = new SnapshotStore(dir);
      const provider = new MockClubProvider({ pages: clubPages(), reportedTotal: 3 });
      const first = await syncToStore(provider, store, {}, { now: nextTime });
      const second = await syncToStore(provider, store, {}, { now: nextTime });
      expect(second.identicalTo?.id).toBe(first.snapshot.id);
      expect(second.previousComplete?.id).toBe(first.snapshot.id);
      expect((await store.list()).snapshots).toHaveLength(2);
    });
  });

  it("records a failed import without touching the last complete snapshot", async () => {
    await withTempDir(async (dir) => {
      const store = new SnapshotStore(dir);
      const good = await syncToStore(
        new MockClubProvider({ pages: clubPages(), reportedTotal: 3 }),
        store,
        {},
        { now: nextTime },
      );
      const bad = await syncToStore(
        new MockClubProvider({ pages: clubPages(), reportedTotal: 3, failAtPage: 0 }),
        store,
        {},
        { now: nextTime },
      );
      expect(bad.snapshot.outcome).toBe("failed");
      expect(bad.snapshot.players).toEqual([]);
      expect(bad.previousComplete?.id).toBe(good.snapshot.id);
      expect((await store.resolve("latest-complete")).id).toBe(good.snapshot.id);
    });
  });

  it("records an interrupted import as incomplete with its partial data", async () => {
    await withTempDir(async (dir) => {
      const store = new SnapshotStore(dir);
      const run = await syncToStore(
        new MockClubProvider({ pages: clubPages(), reportedTotal: 3, failAtPage: 1 }),
        store,
        {},
        { now: nextTime },
      );
      expect(run.snapshot.outcome).toBe("interrupted");
      expect(run.snapshot.players.map((p) => p.itemId)).toEqual([1, 2]);
      expect(run.snapshot.completeness.status).toBe("partial");
      expect(run.identicalTo).toBeNull();
    });
  });

  it("records a crashing provider as PROVIDER_ERROR", async () => {
    await withTempDir(async (dir) => {
      const run = await syncToStore(
        new MockClubProvider({ pages: clubPages(), throwAtPage: 0 }),
        new SnapshotStore(dir),
        {},
        { now: nextTime },
      );
      expect(run.snapshot.outcome).toBe("failed");
      expect(run.snapshot.error?.code).toBe("PROVIDER_ERROR");
    });
  });
});

describe("computeSyncStatus", () => {
  it("walks through never-synced, complete, partial and failed states", async () => {
    await withTempDir(async (dir) => {
      const store = new SnapshotStore(dir);
      const status = async () => computeSyncStatus(await store.list());
      const sync = (opts: ConstructorParameters<typeof MockClubProvider>[0]) =>
        syncToStore(new MockClubProvider(opts), store, {}, { now: nextTime });

      expect((await status()).state).toBe("never-synced");

      const complete = await sync({ pages: clubPages(), reportedTotal: 3 });
      expect(await status()).toMatchObject({ state: "complete", attemptsSinceLatestComplete: 0 });

      await sync({ pages: clubPages(), reportedTotal: 10 });
      expect(await status()).toMatchObject({ state: "partial", attemptsSinceLatestComplete: 1 });

      const failed = await sync({ pages: clubPages(), failAtPage: 0 });
      const s = await status();
      expect(s.state).toBe("last-attempt-failed");
      expect(s.latestAttempt?.id).toBe(failed.snapshot.id);
      expect(s.latestComplete?.id).toBe(complete.snapshot.id);
      expect(s.latestSuccessful?.completeness.status).toBe("partial");
      expect(s.attemptsSinceLatestComplete).toBe(2);
      expect(s.totalSnapshots).toBe(3);
    });
  });
});
