import { describe, expect, it } from "vitest";
import { MetadataCatalog } from "../src/metadata/catalog.js";
import { BUILTIN_CODE_MAPPINGS, CodeTables } from "../src/metadata/codes.js";
import { CODE_DOMAINS, type DatasetRef } from "../src/metadata/model.js";
import {
  LocalMetadataProvider,
  MockMetadataProvider,
  type MetadataLoadResult,
} from "../src/metadata/providers.js";
import { validateMetadataDataset } from "../src/metadata/schema.js";
import {
  cardMeta,
  catalogOf,
  datasetDoc,
  EVIDENCE,
  playerMeta,
  provenance,
} from "./fixtures/metadata.js";

const REF = (sourceId: string): DatasetRef => ({
  sourceId,
  datasetVersion: "1",
  sourceRef: `${sourceId}.json`,
  contentHash: "sha256:x",
});

function files(map: Record<string, unknown>) {
  return (path: string): Promise<string> => {
    const v = map[path];
    if (v === undefined) return Promise.reject(new Error("ENOENT: no such file"));
    return Promise.resolve(typeof v === "string" ? v : JSON.stringify(v));
  };
}

function loaded(r: MetadataLoadResult) {
  if (!r.ok) throw new Error(`expected success: ${r.message}`);
  return r.datasets;
}

describe("validateMetadataDataset", () => {
  it("accepts a complete synthetic dataset and hashes it", () => {
    const doc = datasetDoc({
      players: [playerMeta(1)],
      cards: [cardMeta(1)],
      codes: { skillMoves: [{ code: 2, label: "3 stars", value: 3, evidence: EVIDENCE }] },
      formations: [
        {
          id: "f1",
          name: "Synthetic",
          positions: ["GK", "CB", "CB", "CB", "LM", "CM", "CM", "RM", "CAM", "ST", "ST"],
        },
      ],
    });
    const v = validateMetadataDataset(doc);
    expect(v.ok).toBe(true);
    if (v.ok) {
      expect(v.contentHash).toMatch(/^sha256:[0-9a-f]{64}$/);
      expect(validateMetadataDataset(structuredClone(doc))).toMatchObject({
        contentHash: v.contentHash,
      });
    }
  });

  it.each([
    ["wrong schema version", { schemaVersion: 2 }, "schemaVersion"],
    ["missing license", { provenance: provenance({ license: undefined }) }, "provenance.license"],
    ["blank source", { provenance: provenance({ sourceId: " " }) }, "provenance.sourceId"],
    ["typo'd field", { cards: [cardMeta(1, { skilMoves: 4 })] }, "cards.0"],
    ["out-of-range stars", { cards: [cardMeta(1, { skillMoves: 6 })] }, "cards.0.skillMoves"],
    ["out-of-range rating", { cards: [cardMeta(1, { rating: 120 })] }, "cards.0.rating"],
    [
      "unknown attribute",
      { cards: [cardMeta(1, { detailedAttributes: { flair: 80 } })] },
      "cards.0.detailedAttributes",
    ],
    [
      "mapping without evidence",
      { codes: { nation: [{ code: 1, label: "X" }] } },
      "codes.nation.0.evidence",
    ],
    [
      "mapping with incomplete evidence",
      {
        codes: {
          nation: [{ code: 1, label: "X", evidence: { source: "s", verifiedAt: "2026-01-01" } }],
        },
      },
      "codes.nation.0.evidence.method",
    ],
    ["unknown code domain", { codes: { stadium: [] } }, "codes"],
    [
      "formation with 10 positions",
      { formations: [{ id: "f", name: "f", positions: Array(10).fill("CB") }] },
      "formations.0.positions",
    ],
    [
      "formation not starting with GK",
      { formations: [{ id: "f", name: "f", positions: ["ST", ...Array<string>(10).fill("CB")] }] },
      "formations.0.positions.0",
    ],
  ])("rejects %s", (_label, patch, path) => {
    const v = validateMetadataDataset(datasetDoc(patch));
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.issues.map((i) => i.path).join("|")).toContain(path);
  });
});

describe("code tables", () => {
  it("ships no built-in mappings, because none has been verified", () => {
    for (const domain of CODE_DOMAINS) expect(BUILTIN_CODE_MAPPINGS[domain]).toEqual([]);
    expect(Object.values(new CodeTables().sizes()).every((n) => n === 0)).toBe(true);
  });

  it("leaves unknown codes explicitly unresolved", () => {
    expect(new CodeTables().resolve("nation", 7001)).toEqual({
      status: "unresolved",
      domain: "nation",
      code: 7001,
      reason: "no-mapping",
    });
  });

  it("resolves verified mappings with their evidence and source", () => {
    const tables = new CodeTables([
      {
        mappings: { league: [{ code: 6001, label: "Synthetic League", evidence: EVIDENCE }] },
        source: REF("a"),
      },
    ]);
    expect(tables.resolve("league", 6001)).toMatchObject({
      status: "resolved",
      label: "Synthetic League",
      value: null,
      evidence: EVIDENCE,
      source: { sourceId: "a" },
    });
    // Same code in another domain is unrelated.
    expect(tables.resolve("club", 6001).status).toBe("unresolved");
  });

  it("accepts agreeing sources but refuses to pick between disagreeing ones", () => {
    const m = (label: string) => ({ nation: [{ code: 1, label, evidence: EVIDENCE }] });
    const agree = new CodeTables([
      { mappings: m("Synthland"), source: REF("a") },
      { mappings: m("Synthland"), source: REF("b") },
    ]);
    expect(agree.resolve("nation", 1).status).toBe("resolved");
    expect(agree.conflicts()).toEqual([]);

    const disagree = new CodeTables([
      { mappings: m("Synthland"), source: REF("a") },
      { mappings: m("Otherland"), source: REF("b") },
      { mappings: m("Synthland"), source: REF("c") },
    ]);
    expect(disagree.resolve("nation", 1)).toMatchObject({
      status: "unresolved",
      reason: "conflicting-mappings",
    });
    expect(disagree.conflicts()[0]?.candidates.map((c) => c.sourceId)).toEqual(["a", "b", "c"]);
  });
});

describe("MetadataCatalog", () => {
  it("looks up players by assetId and cards by resourceId", () => {
    const catalog = catalogOf(datasetDoc({ players: [playerMeta(1)], cards: [cardMeta(1)] }));
    expect(catalog.player(800_001)).toMatchObject({
      status: "found",
      record: { assetId: 800_001 },
    });
    expect(catalog.card(800_001)).toMatchObject({
      status: "found",
      source: { sourceRef: "dataset-0.json" },
    });
    expect(catalog.player(800_002).status).toBe("missing");
    expect(catalog.counts()).toEqual({ players: 1, cards: 1, formations: 0 });
  });

  it("merges identical records and marks conflicting ones ambiguous", () => {
    const a = datasetDoc({ players: [playerMeta(1), playerMeta(2)] });
    const b = datasetDoc({
      provenance: provenance({ sourceId: "other" }),
      players: [playerMeta(1), playerMeta(2, { heightCm: 190 })],
    });
    const catalog = catalogOf(a, b);
    expect(catalog.player(800_001).status).toBe("found");
    expect(catalog.player(800_002)).toMatchObject({ status: "ambiguous" });
    expect(catalog.recordConflicts()).toEqual([
      { kind: "player", key: "800002", sourceIds: ["synthetic", "other"] },
    ]);
  });

  it("is empty by default", () => {
    expect(MetadataCatalog.empty().counts()).toEqual({ players: 0, cards: 0, formations: 0 });
    expect(MetadataCatalog.empty().datasets).toEqual([]);
  });
});

describe("metadata providers", () => {
  const doc = datasetDoc({ players: [playerMeta(1)], cards: [cardMeta(1)] });

  it("LocalMetadataProvider loads files with basename-only provenance", async () => {
    const provider = new LocalMetadataProvider({
      paths: ["/home/someone/private/meta.json"],
      readFile: files({ "/home/someone/private/meta.json": doc }),
    });
    expect(provider.info.capabilities.remote).toBe(false);
    const [ds] = loaded(await provider.loadMetadata());
    expect(ds?.ref).toMatchObject({
      sourceId: "synthetic",
      datasetVersion: "1",
      sourceRef: "meta.json",
    });
  });

  it("fails with SOURCE_UNAVAILABLE, INVALID_SOURCE and validation issues", async () => {
    const read = files({
      "bad.json": "{ nope",
      "wrong.json": datasetDoc({ cards: [cardMeta(1, { weakFoot: 0 })] }),
      "ok.json": doc,
    });
    const r1 = await new LocalMetadataProvider({
      paths: ["missing.json"],
      readFile: read,
    }).loadMetadata();
    expect(r1).toMatchObject({ ok: false, code: "SOURCE_UNAVAILABLE", sourceRef: "missing.json" });
    const r2 = await new LocalMetadataProvider({
      paths: ["bad.json"],
      readFile: read,
    }).loadMetadata();
    expect(r2).toMatchObject({ ok: false, code: "INVALID_SOURCE" });
    // All-or-nothing: a bad second file fails the whole load.
    const r3 = await new LocalMetadataProvider({
      paths: ["ok.json", "wrong.json"],
      readFile: read,
    }).loadMetadata();
    expect(r3).toMatchObject({ ok: false, code: "INVALID_SOURCE", sourceRef: "wrong.json" });
    if (!r3.ok) expect(r3.issues[0]?.path).toBe("cards.0.weakFoot");
  });

  it("requires at least one path", () => {
    expect(() => new LocalMetadataProvider({ paths: [], readFile: files({}) })).toThrow(RangeError);
  });

  it("MockMetadataProvider validates like a file source", async () => {
    expect(
      loaded(await new MockMetadataProvider({ documents: [doc] }).loadMetadata()),
    ).toHaveLength(1);
    const bad = await new MockMetadataProvider({ documents: [{ nope: true }] }).loadMetadata();
    expect(bad).toMatchObject({ ok: false, code: "INVALID_SOURCE", sourceRef: "mock-0" });
  });

  it("produces the same catalog content regardless of provider", async () => {
    const local = loaded(
      await new LocalMetadataProvider({
        paths: ["m.json"],
        readFile: files({ "m.json": doc }),
      }).loadMetadata(),
    );
    const mock = loaded(await new MockMetadataProvider({ documents: [doc] }).loadMetadata());
    expect(local[0]?.dataset).toEqual(mock[0]?.dataset);
    expect(local[0]?.ref.contentHash).toBe(mock[0]?.ref.contentHash);
  });
});
