/**
 * Phase 6C-A regressions through the API, with a synthetic club, synthetic
 * metadata and a synthetic chemistry-style table:
 *
 * - player style recommendations work before any chemistry-adjusted search
 *   has frozen the table (they use the current validated table), while a
 *   result keeps refusing to run on anything but its own frozen table;
 * - results and squads stored without names (saved before metadata existed)
 *   show verified names of the same card version, without being changed.
 */
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type {
  ClubDto,
  JobDto,
  OptimizeRequestDto,
  PlayerStylesDto,
  ResultRecordDto,
  SavedSquadDto,
  StatusDto,
} from "../../src/server/api.js";
import {
  ALL_ROUND,
  GLOVE,
  STRIKER,
  syntheticStyleTable,
  WALL,
} from "../fixtures/chemistryStyles.js";
import { enhancedMetadata, enhancedRawClub } from "../fixtures/enhancedClub.js";
import { api, startServer, tempDir, until, type TestServer } from "./helpers.js";

let s: TestServer;
let dir: { dir: string; cleanup: () => Promise<void> };
const TABLE = syntheticStyleTable();

const OPT: OptimizeRequestDto = {
  snapshotId: null,
  formationIds: ["4-3-3"],
  allowUnverified: false,
  profileId: "balanced",
  objective: "balanced",
  chemistryWeight: 5,
  minChemistry: 0,
  includeActiveLoans: false,
  lockedItems: [],
  excludedItems: [],
  positionLocks: [],
  manager: null,
  count: 1,
  timeLimitMs: 30_000,
  strictChemistry: false,
  scoringMode: "baseline",
};

async function optimize(over: Partial<OptimizeRequestDto> = {}): Promise<ResultRecordDto> {
  const start = await api<JobDto>(s.base, "/api/optimize", { body: { ...OPT, ...over } });
  expect(start.status).toBe(202);
  const job = await until(
    async () => {
      const r = await api<JobDto>(s.base, `/api/jobs/${start.body.id}`);
      return ["finished", "cancelled", "failed", "terminated"].includes(r.body.state)
        ? r.body
        : undefined;
    },
    90_000,
    50,
  );
  expect(job.state).toBe("finished");
  return (await api<ResultRecordDto>(s.base, `/api/results/${job.id}`)).body;
}

const styles = (itemId: number, chemistryStylesId?: string) =>
  api<PlayerStylesDto & { error?: string }>(s.base, "/api/styles/recommend", {
    body: {
      snapshotId: null,
      itemId,
      profileId: "balanced",
      scoringMode: "baseline",
      ...(chemistryStylesId ? { chemistryStylesId } : {}),
    },
  });

const frozen = (id: string) => join(dir.dir, "app", "chemistry-styles", `${id}.json`);
const exists = (p: string) =>
  readFile(p).then(
    () => true,
    () => false,
  );

const raw = enhancedRawClub({ size: 60, seed: 31 });
raw.itemData = raw.itemData.map((item, i) => ({
  ...item,
  playStyle: item["preferredPosition"] === "GK" ? GLOVE : [STRIKER, WALL, ALL_ROUND][i % 3],
}));

beforeAll(async () => {
  dir = await tempDir();
  await mkdir(join(dir.dir, "metadata"), { recursive: true });
  await writeFile(
    join(dir.dir, "metadata", "synthetic.json"),
    JSON.stringify(enhancedMetadata(raw)),
  );
  await writeFile(join(dir.dir, "chemistry-styles.json"), JSON.stringify(TABLE));
  s = await startServer({ dataDir: dir.dir });
  await api(s.base, "/api/import", {
    body: { fileName: "club.json", content: JSON.stringify(raw), expectedTotal: 60 },
  });
});
afterAll(async () => {
  await s.close();
  await dir.cleanup();
});

describe("player style recommendations before any chemistry-adjusted search", () => {
  it("use the current validated table, not a false missing-table error", async () => {
    const status = (await api<StatusDto>(s.base, "/api/status")).body;
    expect(status.chemistryStyles?.id).toBe(TABLE.id);
    // Nothing has frozen the table yet (no chemistry-adjusted search ran).
    expect(await exists(frozen(TABLE.id))).toBe(false);
    const club = (await api<ClubDto>(s.base, "/api/club")).body;
    const card = club.cards.find((c) => !c.isGoalkeeper);
    if (!card) throw new Error("no outfield card");
    // Exactly what the player drawer sends: the current table's id.
    const r = await styles(card.itemId, TABLE.id);
    expect(r.status).toBe(200);
    expect(r.body.tableId).toBe(TABLE.id);
    expect(r.body.positions.length).toBeGreaterThan(0);
    // Without an id it uses the same current table.
    const plain = await styles(card.itemId);
    expect(plain.status).toBe(200);
    expect(plain.body).toEqual(r.body);
  });

  it("explain when a requested table is not the current one (never substituted)", async () => {
    const club = (await api<ClubDto>(s.base, "/api/club")).body;
    const card = club.cards[0];
    if (!card) throw new Error("no card");
    const r = await styles(card.itemId, "cs-000000000000");
    expect(r.status).toBe(409);
    expect(r.body.error).toContain("is no longer the local table");
    expect(r.body.error).toContain(TABLE.id);
    expect(r.body.error).not.toContain("this lineup was generated with");
  });

  it("a result still refuses to run without its own frozen table", async () => {
    const adjusted = await optimize({ objective: "chemistry-adjusted", chemistryWeight: 0 });
    expect(adjusted.scoring.chemistryStyles?.id).toBe(TABLE.id);
    await rm(frozen(TABLE.id));
    // Even though the local table has the same content id, a result never runs
    // on anything but the copy frozen with it.
    const inspect = await api<{ error: string }>(s.base, `/api/results/${adjusted.id}/inspect`, {
      body: { rank: 1, slotId: "ST" },
    });
    expect(inspect.status).toBe(409);
    expect(inspect.body.error).toContain("this lineup was generated with is missing");
    // Standalone player inspection keeps working and re-freezes the identical table...
    const club = (await api<ClubDto>(s.base, "/api/club")).body;
    const card = club.cards.find((c) => !c.isGoalkeeper);
    if (!card) throw new Error("no outfield card");
    expect((await styles(card.itemId, TABLE.id)).status).toBe(200);
    expect(await exists(frozen(TABLE.id))).toBe(true);
    // ...after which the result loads on its own (identical) table again.
    const again = await api(s.base, `/api/results/${adjusted.id}/inspect`, {
      body: { rank: 1, slotId: "ST" },
    });
    expect(again.status).toBe(200);
  }, 120_000);
});

describe("names on results and squads stored without them", () => {
  const resultFile = (id: string) => join(dir.dir, "app", "results", `${id}.json`);
  const squadFile = (id: string) => join(dir.dir, "app", "squads", `${id}.json`);

  /** Turns a stored record into one saved before metadata existed. */
  async function stripNames(file: string, bump?: number) {
    const record = JSON.parse(await readFile(file, "utf8")) as {
      result?: { cards: Record<string, { name: unknown; shortName?: unknown; rating: number }> };
      cards?: Record<string, { name: unknown; shortName?: unknown; rating: number }>;
    };
    const cards = record.result?.cards ?? record.cards ?? {};
    for (const [key, c] of Object.entries(cards)) {
      c.name = null;
      // Records saved before metadata have no shortName field at all.
      delete c.shortName;
      if (bump !== undefined && Number(key) === bump) c.rating += 1;
    }
    const text = JSON.stringify(record, null, 2);
    await writeFile(file, text);
    return text;
  }

  it("show the verified name of the same card version; the stored result is unchanged", async () => {
    const fresh = await optimize();
    const slots = fresh.lineups[0]?.original.slots ?? [];
    expect(slots).toHaveLength(11);
    const named = slots.map((x) => fresh.cards[String(x.itemId)]);
    expect(named.every((c) => c?.name !== null)).toBe(true);
    // A different item's rating no longer matches: that card must not be named.
    const mismatch = slots[0]?.itemId ?? 0;
    const stored = await stripNames(resultFile(fresh.id), mismatch);

    const restored = (await api<ResultRecordDto>(s.base, `/api/results/${fresh.id}`)).body;
    for (const slot of slots) {
      const c = restored.cards[String(slot.itemId)];
      const before = fresh.cards[String(slot.itemId)];
      if (slot.itemId === mismatch) {
        expect(c?.name).toBeNull();
        expect(c?.nameSource).toBeUndefined();
        continue;
      }
      expect(c?.name).toBe(before?.name);
      expect(c?.shortName).toBe(before?.shortName);
      expect(c?.nameSource).toBe("metadata");
    }
    // Scores, identities and scoring context are exactly the stored ones.
    expect(restored.lineups).toEqual(fresh.lineups);
    expect(restored.scoring).toEqual(fresh.scoring);
    expect(restored.result).toEqual({ ...fresh.result, cards: restored.result.cards });
    // The record on disk was not rewritten.
    expect(await readFile(resultFile(fresh.id), "utf8")).toBe(stored);
  }, 120_000);

  it("saved squads get the same names, and the stored squad is unchanged", async () => {
    const fresh = await optimize();
    const saved = await api<SavedSquadDto>(s.base, "/api/squads", {
      body: { resultId: fresh.id, rank: 1, name: "Old squad" },
    });
    expect(saved.status).toBe(201);
    const stored = await stripNames(squadFile(saved.body.id));
    const squad = (await api<SavedSquadDto>(s.base, `/api/squads/${saved.body.id}`)).body;
    for (const x of squad.lineup.slots) {
      const c = squad.cards[String(x.itemId)];
      expect(c?.name).toBe(fresh.cards[String(x.itemId)]?.name);
      expect(c?.nameSource).toBe("metadata");
    }
    expect(squad.lineup).toEqual(saved.body.lineup);
    expect(await readFile(squadFile(saved.body.id), "utf8")).toBe(stored);
  }, 120_000);

  it("keep the card reference when no verified metadata exists", async () => {
    const fresh = await optimize();
    await stripNames(resultFile(fresh.id));
    await s.close();
    await rm(join(dir.dir, "metadata"), { recursive: true, force: true });
    s = await startServer({ dataDir: dir.dir });
    const restored = (await api<ResultRecordDto>(s.base, `/api/results/${fresh.id}`)).body;
    for (const x of restored.lineups[0]?.original.slots ?? []) {
      const c = restored.cards[String(x.itemId)];
      expect(c?.name).toBeNull();
      expect(c?.shortName ?? null).toBeNull();
      expect(c?.ref).toMatch(/^#\d+$/);
      expect(c?.nameSource).toBeUndefined();
    }
  }, 120_000);
});
