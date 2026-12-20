/**
 * Persisted optimization results and interactive editing through the API:
 * edit, undo, restore, locks, invalid edits, saving edited squads, restart
 * persistence and older-snapshot warnings.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type {
  InspectDto,
  JobDto,
  LineupMetricsDto,
  OptimizeRequestDto,
  PreferencesDto,
  ResultRecordDto,
  ResultSummaryDto,
  SavedSquadDto,
  StatusDto,
} from "../../src/server/api.js";
import { api, importBody, startServer, tempDir, until, type TestServer } from "./helpers.js";

let s: TestServer;
let dir: { dir: string; cleanup: () => Promise<void> };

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
  count: 2,
  // Two lineups are asserted. Finding both within a short budget depends on
  // CPU speed (reproduced under load); the search ends as soon as both are found.
  timeLimitMs: 30_000,
  strictChemistry: false,
};

async function finished(id: string): Promise<JobDto> {
  return until(
    async () => {
      const r = await api<JobDto>(s.base, `/api/jobs/${id}`);
      return ["finished", "cancelled", "failed", "terminated"].includes(r.body.state)
        ? r.body
        : undefined;
    },
    60_000,
    50,
  );
}

const edit = (id: string, body: unknown) =>
  api<ResultRecordDto & { error?: string }>(s.base, `/api/results/${id}/edit`, { body });

beforeAll(async () => {
  dir = await tempDir();
  s = await startServer({ dataDir: dir.dir });
});
afterAll(async () => {
  await s.close();
  await dir.cleanup();
});

describe("first run", () => {
  it("reports no club and no latest result without errors", async () => {
    const st = await api<StatusDto>(s.base, "/api/status");
    expect(st.body.hasClub).toBe(false);
    const latest = await api<ResultRecordDto | null>(s.base, "/api/results/latest");
    expect(latest.status).toBe(200);
    expect(latest.body).toBeNull();
    expect((await api<ResultSummaryDto[]>(s.base, "/api/results")).body).toEqual([]);
  });
});

describe("persisted results and manual edits", () => {
  let id = "";
  let record: ResultRecordDto;

  beforeAll(async () => {
    await api(s.base, "/api/import", { body: importBody({ size: 60 }, 60) });
    const start = await api<JobDto>(s.base, "/api/optimize", { body: OPT });
    id = (await finished(start.body.id)).id;
  }, 60_000);

  it("persists a completed result with its configuration and versions", async () => {
    expect((await api<StatusDto>(s.base, "/api/status")).body.hasClub).toBe(true);
    const latest = await api<ResultRecordDto>(s.base, "/api/results/latest");
    record = latest.body;
    expect(record.id).toBe(id);
    expect(record.settings.snapshotId).toBe(record.snapshotId);
    expect(record.profile).toMatchObject({ id: "balanced", version: "2026-12-06" });
    expect(record.ruleset.version).toBe("2026-12-06");
    expect(record.result.status).toMatch(/optimal|feasible/);
    expect(record.lineups).toHaveLength(2);
    expect(record.lineups[0]?.edited).toBeNull();
    expect(record.lineups[0]?.original.origin).toBe("solver");
    expect(record.lineups[0]?.original.optimality).toBe(record.result.lineups[0]?.optimality);
    expect(record.snapshot.newerSnapshotAt).toBeNull();
  });

  it("lists replacements with reasons and applies one, recalculating the whole squad", async () => {
    const ins = await api<InspectDto>(s.base, `/api/results/${id}/inspect`, {
      body: { rank: 1, slotId: "ST" },
    });
    expect(ins.status).toBe(200);
    const pick = ins.body.alternatives.find((a) => a.blocked === null);
    if (!pick) throw new Error("no allowed replacement");
    const r = await edit(id, { rank: 1, slotId: "ST", itemId: pick.card.itemId });
    expect(r.status).toBe(200);
    const entry = r.body.lineups[0];
    const e = entry?.edited;
    if (!entry || !e) throw new Error("expected an edited lineup");
    expect(e.origin).toBe("edited");
    expect(e.optimality).toBe("edited");
    expect(e.slots.find((x) => x.slotId === "ST")).toMatchObject({
      itemId: pick.card.itemId,
      edited: true,
    });
    expect(entry.original.optimality).toBe(record.lineups[0]?.original.optimality);
    expect(entry.steps).toHaveLength(1);
    expect(r.body.cards[String(pick.card.itemId)]).toBeDefined();
    // Matches an independent evaluation and the previewed effect.
    const ev = await api<LineupMetricsDto>(s.base, "/api/lineup/evaluate", {
      body: {
        snapshotId: r.body.snapshotId,
        formationId: "4-3-3",
        slots: e.slots.map((x) => ({ slotId: x.slotId, itemId: x.itemId })),
        manager: null,
        profileId: "balanced",
        objective: "balanced",
        chemistryWeight: 5,
      },
    });
    expect(e.chemistry).toBe(ev.body.chemistry);
    expect(e.objective).toBeCloseTo(ev.body.objective, 9);
    expect(e.objective - entry.original.objective).toBeCloseTo(pick.deltaObjective, 9);
    // Other ranks are unaffected.
    expect(r.body.lineups[1]?.edited).toBeNull();
  });

  it("rejects invalid edits and leaves the record unchanged", async () => {
    const cur = (await api<ResultRecordDto>(s.base, `/api/results/${id}`)).body.lineups[0]?.edited;
    if (!cur) throw new Error();
    const at = (slot: string) => cur.slots.find((x) => x.slotId === slot)?.itemId ?? 0;
    const gk = at("GK");
    const cases: [unknown, RegExp][] = [
      [{ rank: 1, slotId: "ST", itemId: gk }, /Not eligible|Already in the XI/],
      [{ rank: 1, slotId: "RCB", itemId: at("LCB") }, /Already in the XI/],
      [{ rank: 1, slotId: "ZZ", itemId: gk }, /Unknown slot|Invalid/],
      [{ rank: 9, slotId: "ST", itemId: gk }, /rank/],
    ];
    for (const [body, msg] of cases) {
      const r = await edit(id, body);
      expect(r.status, JSON.stringify(body)).toBeGreaterThanOrEqual(400);
      expect(JSON.stringify(r.body), JSON.stringify(body)).toMatch(msg);
    }
    const after = (await api<ResultRecordDto>(s.base, `/api/results/${id}`)).body.lineups[0];
    expect(after?.steps).toHaveLength(1);
  });

  it("enforces exclusions and slot locks set from the pitch", async () => {
    const prefs = (await api<PreferencesDto>(s.base, "/api/preferences")).body;
    const ins = await api<InspectDto>(s.base, `/api/results/${id}/inspect`, {
      body: { rank: 1, slotId: "CM" },
    });
    const pick = ins.body.alternatives.find((a) => a.blocked === null);
    if (!pick) throw new Error();
    await api(s.base, "/api/preferences", {
      method: "PUT",
      body: { ...prefs, excluded: [pick.card.itemId] },
    });
    const excluded = await edit(id, { rank: 1, slotId: "CM", itemId: pick.card.itemId });
    expect(excluded.status).toBe(400);
    expect(excluded.body.error).toMatch(/Excluded/);
    const cmNow = (
      await api<ResultRecordDto>(s.base, `/api/results/${id}`)
    ).body.lineups[0]?.edited?.slots.find((x) => x.slotId === "CM")?.itemId;
    await api(s.base, "/api/preferences", {
      method: "PUT",
      body: {
        ...prefs,
        positionLocks: [{ formationId: "4-3-3", slotId: "CM", itemId: cmNow ?? 0 }],
      },
    });
    const locked = await edit(id, { rank: 1, slotId: "CM", itemId: pick.card.itemId });
    expect(locked.status).toBe(400);
    expect(locked.body.error).toMatch(/CM is locked/);
    const blockedList = await api<InspectDto>(s.base, `/api/results/${id}/inspect`, {
      body: { rank: 1, slotId: "CM" },
    });
    expect(blockedList.body.alternatives.every((a) => a.blocked !== null)).toBe(true);
    // Conflicting locks are rejected.
    const conflict = await api(s.base, "/api/preferences", {
      method: "PUT",
      body: {
        ...prefs,
        positionLocks: [
          { formationId: "4-3-3", slotId: "CM", itemId: 1 },
          { formationId: "4-3-3", slotId: "CM", itemId: 2 },
        ],
      },
    });
    expect(conflict.status).toBe(400);
    await api(s.base, "/api/preferences", { method: "PUT", body: prefs });
  });

  it("undoes step by step and restores the original lineup with its claim", async () => {
    const ins = await api<InspectDto>(s.base, `/api/results/${id}/inspect`, {
      body: { rank: 1, slotId: "LCM" },
    });
    const pick = ins.body.alternatives.find((a) => a.blocked === null);
    if (!pick) throw new Error();
    let r = await edit(id, { rank: 1, slotId: "LCM", itemId: pick.card.itemId });
    expect(r.body.lineups[0]?.steps).toHaveLength(2);
    r = await api<ResultRecordDto>(s.base, `/api/results/${id}/undo`, { body: { rank: 1 } });
    expect(r.body.lineups[0]?.steps).toHaveLength(1);
    expect(r.body.lineups[0]?.edited?.slots.find((x) => x.slotId === "LCM")?.edited).toBe(false);
    r = await api<ResultRecordDto>(s.base, `/api/results/${id}/restore`, { body: { rank: 1 } });
    expect(r.body.lineups[0]?.edited).toBeNull();
    expect(r.body.lineups[0]?.steps).toEqual([]);
    expect(r.body.lineups[0]?.original.optimality).toBe(record.lineups[0]?.original.optimality);
    const nothing = await api(s.base, `/api/results/${id}/undo`, { body: { rank: 1 } });
    expect(nothing.status).toBe(409);
  });

  it("treats a lineup edited back to the original as the original", async () => {
    const st = record.lineups[0]?.original.slots.find((x) => x.slotId === "ST")?.itemId ?? 0;
    const ins = await api<InspectDto>(s.base, `/api/results/${id}/inspect`, {
      body: { rank: 1, slotId: "ST" },
    });
    const pick = ins.body.alternatives.find((a) => a.blocked === null);
    if (!pick) throw new Error();
    await edit(id, { rank: 1, slotId: "ST", itemId: pick.card.itemId });
    const back = await edit(id, { rank: 1, slotId: "ST", itemId: st });
    expect(back.body.lineups[0]?.steps).toHaveLength(2);
    expect(back.body.lineups[0]?.edited).toBeNull();
  });

  it("saves an edited squad with its origin, original lineup and changes", async () => {
    const ins = await api<InspectDto>(s.base, `/api/results/${id}/inspect`, {
      body: { rank: 1, slotId: "RW" },
    });
    const pick = ins.body.alternatives.find((a) => a.blocked === null);
    if (!pick) throw new Error();
    await edit(id, { rank: 1, slotId: "RW", itemId: pick.card.itemId });
    const saved = await api<SavedSquadDto>(s.base, "/api/squads", {
      body: { name: "Edited XI", resultId: id, rank: 1 },
    });
    expect(saved.status).toBe(201);
    expect(saved.body.origin).toBe("edited");
    expect(saved.body.optimality).toBe("edited");
    expect(saved.body.lineup.slots.find((x) => x.slotId === "RW")?.itemId).toBe(pick.card.itemId);
    expect(saved.body.originalLineup?.optimality).toBe(record.lineups[0]?.original.optimality);
    expect(saved.body.edits.length).toBe(3);
    expect(saved.body.resultId).toBe(id);
    const reopened = await api<SavedSquadDto>(s.base, `/api/squads/${saved.body.id}`);
    expect(reopened.body.lineup).toEqual(saved.body.lineup);
    const text = await api<string>(s.base, `/api/squads/${saved.body.id}/export`);
    expect(text.body).toMatch(/edited by hand, not re-optimized/);
    const unedited = await api<SavedSquadDto>(s.base, "/api/squads", {
      body: { name: "Solver XI", resultId: id, rank: 2 },
    });
    expect(unedited.body.origin).toBe("solver");
    expect(unedited.body.originalLineup).toBeNull();
    const list = await api<ResultSummaryDto[]>(s.base, "/api/results");
    expect(list.body[0]).toMatchObject({ id, edited: true });
  });

  it("keeps results and edits across a restart and warns about newer snapshots", async () => {
    await s.close();
    s = await startServer({ dataDir: dir.dir });
    const latest = await api<ResultRecordDto>(s.base, "/api/results/latest");
    expect(latest.body.id).toBe(id);
    expect(latest.body.lineups[0]?.edited?.origin).toBe("edited");
    expect(latest.body.lineups[0]?.steps).toHaveLength(3);
    expect(latest.body.result).toEqual(record.result);
    // The in-memory job is gone, but saving from the persisted result still works.
    const saved = await api<SavedSquadDto>(s.base, "/api/squads", {
      body: { name: "After restart", resultId: id, rank: 1 },
    });
    expect(saved.status).toBe(201);
    await api(s.base, "/api/import", { body: importBody({ size: 60, seed: 8 }, 60) });
    const stale = await api<ResultRecordDto>(s.base, `/api/results/${id}`);
    expect(stale.body.snapshot.newerSnapshotAt).not.toBeNull();
  }, 30_000);

  it("rejects malformed result IDs and bodies", async () => {
    expect((await api(s.base, "/api/results/zz")).status).toBe(400);
    expect((await api(s.base, "/api/results/0123456789abcdef")).status).toBe(404);
    expect((await edit(id, { rank: 1, slotId: "ST" })).status).toBe(400);
    expect((await edit(id, { rank: 1, slotId: "ST", itemId: 1, extra: 1 })).status).toBe(400);
  });
});

describe("older saved squads", () => {
  it("loads squads saved before manual editing existed", async () => {
    const latest = (await api<ResultRecordDto>(s.base, "/api/results/latest")).body;
    const solverLineup = latest.result.lineups[0];
    const legacy = {
      id: "00000000000000aa",
      name: "Legacy",
      savedAt: "2026-12-07T00:00:00.000Z",
      snapshotId: latest.snapshotId,
      formationId: "4-3-3",
      profile: latest.profile,
      ruleset: latest.ruleset,
      chemistry: solverLineup?.chemistry,
      meanPositionalScore: solverLineup?.meanPositionalScore,
      objective: solverLineup?.objective,
      optimality: solverLineup?.optimality,
      settings: latest.settings,
      lineup: solverLineup,
      cards: latest.result.cards,
    };
    await mkdir(join(s.dataDir, "app", "squads"), { recursive: true });
    await writeFile(
      join(s.dataDir, "app", "squads", "00000000000000aa.json"),
      JSON.stringify(legacy),
    );
    const r = await api<SavedSquadDto>(s.base, "/api/squads/00000000000000aa");
    expect(r.status).toBe(200);
    expect(r.body.origin).toBe("solver");
    expect(r.body.lineup.origin).toBe("solver");
    expect(r.body.lineup.slots).toHaveLength(11);
    expect(r.body.edits).toEqual([]);
  });
});

describe("comparison runs", () => {
  it("are listed even when read while the result file is still being written", async () => {
    // Regression: the job state flips to "finished" before the result is
    // persisted. Hold the write open and read the list in that window.
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const original = s.app.state.saveResult.bind(s.app.state);
    s.app.state.saveResult = async (r) => {
      await gate;
      return original(r);
    };
    try {
      const start = await api<JobDto>(s.base, "/api/optimize", {
        body: { ...OPT, count: 1, purpose: "comparison" },
      });
      const done = await finished(start.body.id);
      let settled = false;
      const listing = s.app.results().then((l) => {
        settled = true;
        return l;
      });
      for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
      expect(settled).toBe(false); // waits for the pending write instead of answering early
      release();
      expect((await listing).find((x) => x.id === done.id)?.purpose).toBe("comparison");
    } finally {
      release();
      s.app.state.saveResult = original;
    }
  }, 60_000);

  it("are persisted but never become the most recent result", async () => {
    const before = (await api<ResultRecordDto>(s.base, "/api/results/latest")).body.id;
    const start = await api<JobDto>(s.base, "/api/optimize", {
      body: { ...OPT, count: 1, purpose: "comparison" },
    });
    const done = await finished(start.body.id);
    const list = await api<ResultSummaryDto[]>(s.base, "/api/results");
    expect(list.body.find((x) => x.id === done.id)?.purpose).toBe("comparison");
    expect((await api<ResultRecordDto>(s.base, "/api/results/latest")).body.id).toBe(before);
  }, 60_000);
});
