import { describe, expect, it } from "vitest";
import { summarizeClub } from "../src/analysis/summary.js";
import { parseClub } from "../src/parser/parseClub.js";
import { LocalFileProvider } from "../src/providers/localFile.js";
import { MockClubProvider } from "../src/providers/mock.js";
import type {
  ClubDataProvider,
  ProviderImport,
  ProviderImportFailure,
  ProviderImportSuccess,
} from "../src/providers/types.js";
import { createSnapshot } from "../src/snapshots/snapshot.js";
import { runProviderImport } from "../src/sync/sync.js";
import { clubDoc, rawGoalkeeper, rawOutfielder, rawSpecialCard } from "./fixtures/builders.js";

function files(map: Record<string, unknown>) {
  return (path: string): Promise<string> => {
    const v = map[path];
    if (v === undefined) return Promise.reject(new Error("ENOENT: no such file"));
    return Promise.resolve(typeof v === "string" ? v : JSON.stringify(v));
  };
}

function success(r: ProviderImport): ProviderImportSuccess {
  if (!r.ok) throw new Error(`expected success, got ${r.error.code}: ${r.error.message}`);
  return r;
}
function failure(r: ProviderImport): ProviderImportFailure {
  if (r.ok) throw new Error("expected failure");
  return r;
}

const a = rawOutfielder();
const b = rawGoalkeeper();
const c = rawSpecialCard();

describe("provider abstraction (contract shared by all providers)", () => {
  const providers: [string, () => ClubDataProvider][] = [
    [
      "LocalFileProvider",
      () =>
        new LocalFileProvider({
          paths: ["p1.json", "p2.json"],
          readFile: files({ "p1.json": clubDoc(a, b), "p2.json": clubDoc(b, c) }),
        }),
    ],
    [
      "MockClubProvider",
      () =>
        new MockClubProvider({
          pages: [
            [a, b],
            [b, c],
          ],
        }),
    ],
  ];

  it.each(providers)(
    "%s yields normalized players that downstream code consumes",
    async (_n, make) => {
      const provider = make();
      const r = success(await provider.importClub());

      expect(r.result.players.map((p) => p.itemId)).toEqual([a["id"], b["id"], c["id"]]);
      expect(r.result.counts.duplicatesDropped).toBe(1);
      expect(r.sourceRefs).toHaveLength(2);
      // Downstream components only see OwnedPlayer / ClubImportResult.
      expect(summarizeClub(r.result.players).totalCards).toBe(3);
      const snap = createSnapshot(provider.info, r, { now: new Date("2026-11-01T00:00:00Z") });
      expect(snap.outcome).toBe("succeeded");
      expect(snap.source.providerId).toBe(provider.info.id);
    },
  );

  it.each(providers)("%s declares no live sync", (_n, make) => {
    expect(make().info.capabilities.liveSync).toBe(false);
  });

  it("accepts a third-party provider that never touches EA's raw format", async () => {
    // Simulates a future authorized provider that maps its own format to OwnedPlayer.
    const players = parseClub(clubDoc(a)).players;
    const custom: ClubDataProvider = {
      info: {
        id: "future-api",
        kind: "authorized-api",
        displayName: "Hypothetical authorized provider",
        capabilities: {
          liveSync: true,
          requiresUserExport: false,
          reportsClubTotal: true,
          guaranteesFullClub: true,
          supportsCancellation: false,
        },
      },
      importClub: () =>
        Promise.resolve({
          ok: true,
          result: { ...parseClub({ itemData: [] }, { expectedTotal: 1 }), players },
          sourceRefs: ["api"],
          expectedTotal: 1,
          expectedTotalSource: "provider",
        }),
    };
    const r = success(await runProviderImport(custom));
    const snap = createSnapshot(custom.info, r, { now: new Date("2026-11-01T00:00:00Z") });
    expect(snap.source.providerKind).toBe("authorized-api");
    expect(snap.players).toHaveLength(1);
  });
});

describe("LocalFileProvider", () => {
  it("records only file basenames as source refs", async () => {
    const provider = new LocalFileProvider({
      paths: ["/home/someone/private/club-page-1.json"],
      readFile: files({ "/home/someone/private/club-page-1.json": clubDoc(a) }),
    });
    const r = success(await provider.importClub());
    expect(r.sourceRefs).toEqual(["club-page-1.json"]);
    expect(r.result.diagnostics.every((d) => !d.source?.includes("/"))).toBe(true);
  });

  it("uses the user's expected total for completeness", async () => {
    const provider = new LocalFileProvider({
      paths: ["c.json"],
      readFile: files({ "c.json": clubDoc(a, b) }),
    });
    const partial = success(await provider.importClub({ expectedTotal: 5 }));
    expect(partial.expectedTotalSource).toBe("user");
    expect(partial.result.completeness).toMatchObject({ status: "partial", missing: 3 });

    const complete = success(await provider.importClub({ expectedTotal: 2 }));
    expect(complete.result.completeness.status).toBe("complete");

    const unknown = success(await provider.importClub());
    expect(unknown.expectedTotalSource).toBeNull();
    expect(unknown.result.completeness.status).toBe("unknown");
  });

  it("fails with SOURCE_UNAVAILABLE when the first file is unreadable", async () => {
    const provider = new LocalFileProvider({ paths: ["missing.json"], readFile: files({}) });
    const r = failure(await provider.importClub({ expectedTotal: 10 }));
    expect(r.error).toMatchObject({ code: "SOURCE_UNAVAILABLE", retryable: true });
    expect(r.partial).toBeNull();
    expect(r.expectedTotal).toBe(10);
  });

  it("reports INTERRUPTED with the partial data when a later file is unreadable", async () => {
    const provider = new LocalFileProvider({
      paths: ["p1.json", "p2.json"],
      readFile: files({ "p1.json": clubDoc(a, b) }),
    });
    const r = failure(await provider.importClub({ expectedTotal: 3 }));
    expect(r.error.code).toBe("INTERRUPTED");
    expect(r.partial?.players).toHaveLength(2);
    expect(r.partial?.completeness.status).toBe("partial");
  });

  it("fails with INVALID_SOURCE for malformed JSON", async () => {
    const provider = new LocalFileProvider({
      paths: ["c.json"],
      readFile: files({ "c.json": "{ nope" }),
    });
    const r = failure(await provider.importClub());
    expect(r.error).toMatchObject({ code: "INVALID_SOURCE", retryable: false });
  });

  it("fails with INVALID_SOURCE when a file is not a club response, keeping valid pages", async () => {
    const provider = new LocalFileProvider({
      paths: ["p1.json", "p2.json"],
      readFile: files({ "p1.json": clubDoc(a), "p2.json": { something: "else" } }),
    });
    const r = failure(await provider.importClub());
    expect(r.error.code).toBe("INVALID_SOURCE");
    expect(r.partial?.players).toHaveLength(1);
  });

  it("stops with INTERRUPTED when cancelled mid-import", async () => {
    const controller = new AbortController();
    const provider = new LocalFileProvider({
      paths: ["p1.json", "p2.json"],
      readFile: (path) => {
        if (path === "p1.json") controller.abort();
        return files({ "p1.json": clubDoc(a), "p2.json": clubDoc(b) })(path);
      },
    });
    const r = failure(await provider.importClub({ signal: controller.signal }));
    expect(r.error.code).toBe("INTERRUPTED");
    expect(r.partial?.players).toHaveLength(1);
  });

  it("reports INTERRUPTED when cancelled before reading anything", async () => {
    const controller = new AbortController();
    controller.abort();
    const provider = new LocalFileProvider({
      paths: ["p1.json"],
      readFile: files({ "p1.json": clubDoc(a) }),
    });
    const r = failure(await provider.importClub({ signal: controller.signal }));
    expect(r.error.code).toBe("INTERRUPTED");
    expect(r.partial).toBeNull();
  });

  it("requires at least one path", () => {
    expect(() => new LocalFileProvider({ paths: [] })).toThrow(RangeError);
  });
});

describe("MockClubProvider", () => {
  it("uses its reported total, which a user value overrides", async () => {
    const provider = new MockClubProvider({ pages: [[a], [b]], reportedTotal: 2 });
    expect(provider.info.capabilities.reportsClubTotal).toBe(true);

    const r = success(await provider.importClub());
    expect(r.expectedTotalSource).toBe("provider");
    expect(r.result.completeness.status).toBe("complete");

    const overridden = success(await provider.importClub({ expectedTotal: 9 }));
    expect(overridden.expectedTotalSource).toBe("user");
    expect(overridden.result.completeness.status).toBe("partial");
  });

  it("fails without data when the first page fails", async () => {
    const provider = new MockClubProvider({ pages: [[a], [b]], failAtPage: 0 });
    const r = failure(await provider.importClub());
    expect(r.error.code).toBe("SOURCE_UNAVAILABLE");
    expect(r.partial).toBeNull();
  });

  it("reports INTERRUPTED with earlier pages when a later page fails", async () => {
    const provider = new MockClubProvider({
      pages: [[a], [b], [c]],
      failAtPage: 2,
      reportedTotal: 3,
    });
    const r = failure(await provider.importClub());
    expect(r.error.code).toBe("INTERRUPTED");
    expect(r.partial?.players.map((p) => p.itemId)).toEqual([a["id"], b["id"]]);
  });

  it("honours cancellation", async () => {
    const controller = new AbortController();
    controller.abort();
    const r = failure(
      await new MockClubProvider({ pages: [[a]] }).importClub({ signal: controller.signal }),
    );
    expect(r.error.code).toBe("INTERRUPTED");
  });

  it("has exceptions contained by runProviderImport", async () => {
    const provider = new MockClubProvider({ pages: [[a], [b]], throwAtPage: 1 });
    await expect(provider.importClub()).rejects.toThrow("Simulated crash");
    const r = failure(await runProviderImport(provider, { expectedTotal: 2 }));
    expect(r.error.code).toBe("PROVIDER_ERROR");
    expect(r.error.message).toContain("Simulated crash");
    expect(r.expectedTotal).toBe(2);
  });
});
