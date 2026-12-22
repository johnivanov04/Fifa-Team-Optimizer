/**
 * The chemistry-adjusted objective through the API, with a synthetic club,
 * synthetic metadata and a synthetic chemistry-style table: the table is
 * optional and frozen on first use; solver, club, evaluation, replacement,
 * edit and saved-squad scores agree; earlier results are never reinterpreted.
 */
import { access, rm, writeFile } from "node:fs/promises";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type {
  ClubCardDto,
  ClubDto,
  InspectDto,
  JobDto,
  LineupMetricsDto,
  OptimizeRequestDto,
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
  objective: "chemistry-adjusted",
  chemistryWeight: 0,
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

async function optimize(over: Partial<OptimizeRequestDto> = {}) {
  const start = await api<JobDto>(s.base, "/api/optimize", { body: { ...OPT, ...over } });
  if (start.status !== 202) return { status: start.status, error: start.body as unknown };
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
  return {
    status: 200,
    record: (await api<ResultRecordDto>(s.base, `/api/results/${job.id}`)).body,
  };
}

const club = async (mode = "baseline") =>
  (await api<ClubDto>(s.base, `/api/club?mode=${mode}`)).body;

/** The club's score for a card at a position and individual chemistry. */
const levelAt = (c: ClubCardDto | undefined, pos: string, chem: number) =>
  c?.scores.find((x) => x.position === pos)?.chemistryLevels?.[chem];

const lineupReq = (r: ResultRecordDto) => {
  const l = r.lineups[0]?.original;
  if (!l) throw new Error("no lineup");
  return {
    snapshotId: r.snapshotId,
    formationId: l.formation.id,
    slots: l.slots.map((x) => ({ slotId: x.slotId, itemId: x.itemId })),
    manager: l.manager,
    profileId: r.profile.id,
    objective: r.settings.objective,
    chemistryWeight: r.settings.chemistryWeight,
    scoringMode: r.scoring.mode,
    ...(r.scoring.chemistryStyles ? { chemistryStylesId: r.scoring.chemistryStyles.id } : {}),
  };
};

// Synthetic club with an equipped style on every card (EA's `playStyle` field).
const raw = enhancedRawClub({ size: 60, seed: 11 });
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
  s = await startServer({ dataDir: dir.dir });
  await api(s.base, "/api/import", {
    body: { fileName: "club.json", content: JSON.stringify(raw), expectedTotal: 60 },
  });
});
afterAll(async () => {
  await s.close();
  await dir.cleanup();
});

describe("chemistry-adjusted objective through the API", () => {
  let before: ResultRecordDto;
  let adjusted: ResultRecordDto;

  it("is optional: without a table it is refused and nothing else changes", async () => {
    const status = (await api<StatusDto>(s.base, "/api/status")).body;
    expect(status.chemistryStyles).toBeNull();
    const refused = await optimize();
    expect(refused.status).toBe(409);
    expect(JSON.stringify(refused.error)).toMatch(/needs the local chemistry-style table/);
    const balanced = await optimize({ objective: "balanced", chemistryWeight: 5 });
    if (!balanced.record) throw new Error("no result");
    before = balanced.record;
    expect(before.scoring.chemistryStyles).toBeNull();
    expect((await club()).cards.every((c) => c.chemistryStyle === undefined)).toBe(true);
  }, 120_000);

  it("a table changes nothing for the other objectives", async () => {
    await writeFile(join(dir.dir, "chemistry-styles.json"), JSON.stringify(TABLE));
    const status = (await api<StatusDto>(s.base, "/api/status")).body;
    expect(status.chemistryStyles).toMatchObject({ id: TABLE.id, styles: 4, evidence: "provider" });
    const again = await optimize({ objective: "balanced", chemistryWeight: 5 });
    expect(again.record?.lineups[0]?.original.objective).toBe(
      before.lineups[0]?.original.objective,
    );
    expect(again.record?.scoring.chemistryStyles).toBeNull();
    // Re-evaluating the earlier result gives the same value.
    const ev = await api<LineupMetricsDto>(s.base, "/api/lineup/evaluate", {
      body: lineupReq(before),
    });
    expect(ev.body.objective).toBeCloseTo(before.lineups[0]?.original.objective ?? NaN, 12);
  }, 120_000);

  it("optimizes and freezes the table; solver, club and evaluation scores agree", async () => {
    const r = await optimize();
    if (!r.record) throw new Error("no result");
    adjusted = r.record;
    expect(adjusted.scoring.chemistryStyles?.id).toBe(TABLE.id);
    await access(join(dir.dir, "app", "chemistry-styles", `${TABLE.id}.json`));
    const l = adjusted.lineups[0]?.original;
    if (!l) throw new Error("no lineup");
    expect(l.chemistryStylesId).toBe(TABLE.id);
    const byId = new Map((await club()).cards.map((c) => [c.itemId, c]));
    let boosted = 0;
    for (const slot of l.slots) {
      const card = byId.get(slot.itemId);
      expect(card?.chemistryStyle?.id).toBeDefined();
      expect(slot.positionalScore).toBeCloseTo(
        levelAt(card, slot.position, slot.chemistry) ?? NaN,
        9,
      );
      expect(slot.chemistryAdjustment?.unadjusted).toBeCloseTo(
        levelAt(card, slot.position, 0) ?? NaN,
        9,
      );
      if ((slot.chemistryAdjustment?.delta ?? 0) > 0) boosted++;
    }
    expect(boosted).toBeGreaterThan(0);
    const mean = l.slots.reduce((n, x) => n + x.positionalScore, 0) / l.slots.length;
    expect(l.objective).toBeCloseTo(mean, 9); // no chemistry bonus on top
    const ev = await api<LineupMetricsDto>(s.base, "/api/lineup/evaluate", {
      body: lineupReq(adjusted),
    });
    expect(ev.body.objective).toBeCloseTo(l.objective, 9);
  }, 120_000);

  it("refuses a chemistry weight (chemistry would count twice)", async () => {
    const r = await optimize({ chemistryWeight: 5 });
    expect(r.status).toBe(400);
    expect(JSON.stringify(r.error)).toMatch(/no chemistry weight/);
  });

  it("replacements, explanations and edits use the same chemistry-adjusted scores", async () => {
    const l = adjusted.lineups[0]?.original;
    const st = l?.slots.find((x) => x.slotId === "ST");
    if (!l || !st) throw new Error("no ST");
    const ins = await api<InspectDto>(s.base, `/api/results/${adjusted.id}/inspect`, {
      body: { rank: 1, slotId: "ST" },
    });
    expect(ins.status, JSON.stringify(ins.body).slice(0, 300)).toBe(200);
    expect(ins.body.breakdown?.chemistry?.adjusted).toBeCloseTo(st.positionalScore, 9);
    expect(ins.body.breakdown?.chemistry?.level).toBe(st.chemistry);
    expect(ins.body.breakdown?.chemistry?.evidence).toBe("provider");
    const alt = ins.body.alternatives.find((a) => a.blocked === null);
    if (!alt) throw new Error("no allowed alternative");
    const edited = await api<ResultRecordDto>(s.base, `/api/results/${adjusted.id}/edit`, {
      body: { rank: 1, slotId: "ST", itemId: alt.card.itemId },
    });
    const e = edited.body.lineups[0]?.edited;
    expect(e?.chemistryStylesId).toBe(TABLE.id);
    expect(e?.objective).toBeCloseTo(l.objective + alt.deltaObjective, 9);
    const byId = new Map((await club()).cards.map((c) => [c.itemId, c]));
    for (const slot of e?.slots ?? [])
      expect(slot.positionalScore).toBeCloseTo(
        levelAt(byId.get(slot.itemId), slot.position, slot.chemistry) ?? NaN,
        9,
      );
    // Unsaved-lineup inspection with the table id agrees with the saved-result one.
    const direct = await api<InspectDto>(s.base, "/api/lineup/inspect", {
      body: {
        ...lineupReq(adjusted),
        slotId: "ST",
        includeActiveLoans: false,
        strictChemistry: false,
      },
    });
    expect(direct.status, JSON.stringify(direct.body).slice(0, 200)).toBe(200);
    expect(direct.body.breakdown?.chemistry?.adjusted).toBeCloseTo(st.positionalScore, 9);
  }, 120_000);

  it("locks work with the adjusted objective", async () => {
    const cards = (await club()).cards;
    const cb = cards.find((c) => c.eligible.includes("CB") && !c.loan);
    if (!cb) throw new Error("no CB");
    const r = await optimize({ positionLocks: [{ slotId: "LCB", itemId: cb.itemId }] });
    const slot = r.record?.lineups[0]?.original.slots.find((x) => x.slotId === "LCB");
    expect(slot?.itemId).toBe(cb.itemId);
    expect(slot?.positionalScore).toBeCloseTo(levelAt(cb, "CB", slot?.chemistry ?? 0) ?? NaN, 9);
  }, 120_000);

  it("saved squads and results keep their frozen table when the local one changes", async () => {
    const saved = await api<SavedSquadDto>(s.base, "/api/squads", {
      body: { resultId: adjusted.id, rank: 1, name: "Adjusted squad" },
    });
    expect(saved.body.lineup.chemistryStylesId).toBe(TABLE.id);
    // A different local table (one boost changed) gets a different id...
    const changed = structuredClone(TABLE) as unknown as {
      styles: { boosts: Record<string, number>[] }[];
      id: string;
    };
    const first = changed.styles[0]?.boosts[2];
    if (first) first["finishing"] = (first["finishing"] ?? 0) + 1;
    changed.id = "cs-0123456789ab";
    await writeFile(join(dir.dir, "chemistry-styles.json"), JSON.stringify(changed));
    const newer = await optimize();
    expect(newer.record?.scoring.chemistryStyles?.id).toBe("cs-0123456789ab");
    // ...and the earlier result still loads and re-evaluates on its own frozen table.
    const old = (await api<ResultRecordDto>(s.base, `/api/results/${adjusted.id}`)).body;
    expect(old.scoring.chemistryStyles?.id).toBe(TABLE.id);
    expect(old.lineups[0]?.original).toEqual(adjusted.lineups[0]?.original);
    const ev = await api<LineupMetricsDto>(s.base, "/api/lineup/evaluate", {
      body: lineupReq(adjusted),
    });
    expect(ev.body.objective).toBeCloseTo(adjusted.lineups[0]?.original.objective ?? NaN, 9);
    // The pre-table baseline result is untouched.
    const b = (await api<ResultRecordDto>(s.base, `/api/results/${before.id}`)).body;
    expect(b.scoring.chemistryStyles).toBeNull();
    expect(b.lineups[0]?.original).toEqual(before.lineups[0]?.original);
  }, 120_000);

  it("refuses to reinterpret a result whose frozen table is missing", async () => {
    await rm(join(dir.dir, "app", "chemistry-styles", `${TABLE.id}.json`));
    const r = await api<{ error: string }>(s.base, `/api/results/${adjusted.id}/inspect`, {
      body: { rank: 1, slotId: "ST" },
    });
    expect(r.status).toBe(409);
    const ev = await api<{ error: string }>(s.base, "/api/lineup/evaluate", {
      body: lineupReq(adjusted),
    });
    expect(ev.status).toBe(409);
  });

  it("rejects an invalid local table (fail-closed)", async () => {
    await writeFile(join(dir.dir, "chemistry-styles.json"), JSON.stringify({ styles: [] }));
    const status = (await api<StatusDto>(s.base, "/api/status")).body;
    expect(status.chemistryStyles).toBeNull();
    expect((await optimize()).status).toBe(409);
  });
});
