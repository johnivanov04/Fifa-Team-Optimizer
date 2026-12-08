/**
 * Phase 6 correctness audit regressions:
 *  1. manual replacements respect the result's minimum chemistry;
 *  2. "re-optimize keeping my changes" keeps every original hard constraint;
 *  4. chemistry claims are scoped (snapshot, formation, constraints, declarations);
 *  5. reopened results keep their optimality and provisional-chemistry labels,
 *     using the declarations they were generated with.
 * (3, current-settings conflicts, is covered by test/web/audit.test.ts and e2e.)
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type {
  InspectDto,
  JobDto,
  OptimizeRequestDto,
  PreferencesDto,
  ResultRecordDto,
  ResultSummaryDto,
  SavedSquadDto,
} from "../../src/server/api.js";
import { keepChangesRequest } from "../../web/src/lib/jobs.js";
import { api, importBody, startServer, tempDir, until, type TestServer } from "./helpers.js";

let s: TestServer;
let dir: { dir: string; cleanup: () => Promise<void> };
beforeAll(async () => {
  dir = await tempDir();
  s = await startServer({ dataDir: dir.dir });
  await api(s.base, "/api/import", { body: importBody({ size: 60 }, 60) });
});
afterAll(async () => {
  await s.close();
  await dir.cleanup();
});

const BASE: OptimizeRequestDto = {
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
  timeLimitMs: 5_000,
  strictChemistry: false,
};

async function run(body: OptimizeRequestDto): Promise<ResultRecordDto> {
  const start = await api<JobDto>(s.base, "/api/optimize", { body });
  expect(start.status).toBe(202);
  const done = await until(
    async () => {
      const r = await api<JobDto>(s.base, `/api/jobs/${start.body.id}`);
      return ["finished", "cancelled", "failed", "terminated"].includes(r.body.state)
        ? r.body
        : undefined;
    },
    60_000,
    50,
  );
  expect(done.state).toBe("finished");
  return (await api<ResultRecordDto>(s.base, `/api/results/${done.id}`)).body;
}

const prefs = async () => (await api<PreferencesDto>(s.base, "/api/preferences")).body;
const putPrefs = (p: PreferencesDto) => api(s.base, "/api/preferences", { method: "PUT", body: p });
const inspect = (id: string, slotId: string) =>
  api<InspectDto>(s.base, `/api/results/${id}/inspect`, { body: { rank: 1, slotId } });
const edit = (id: string, slotId: string, itemId: number) =>
  api<ResultRecordDto & { error?: string }>(s.base, `/api/results/${id}/edit`, {
    body: { rank: 1, slotId, itemId },
  });

describe("1. minimum chemistry is enforced on manual replacements", () => {
  it("blocks replacements that would take the squad below the result's minimum", async () => {
    const free = await run(BASE);
    const chem = free.lineups[0]?.original.chemistry ?? 0;
    const min = chem - 1;
    const r = await run({ ...BASE, minChemistry: min });
    expect(r.lineups[0]?.original.chemistry).toBeGreaterThanOrEqual(min);
    let sawBlocked = false;
    let sawAllowed = false;
    for (const slot of ["ST", "CM", "LCB", "LW"]) {
      const ins = (await inspect(r.id, slot)).body;
      const now = ins.lineup.chemistry;
      for (const a of ins.alternatives) {
        const after = now + a.deltaChemistry;
        if (after < min) {
          expect(a.blocked, `${slot} ${String(a.card.itemId)}`).toMatch(
            /below this result's minimum/,
          );
          sawBlocked = true;
          const res = await edit(r.id, slot, a.card.itemId);
          expect(res.status).toBe(400);
          expect(res.body.error).toMatch(/below this result's minimum of \d+/);
        } else if (a.blocked === null) {
          sawAllowed = true;
        }
      }
    }
    expect(sawBlocked).toBe(true);
    expect(sawAllowed).toBe(true);
    // Nothing was applied.
    expect(
      (await api<ResultRecordDto>(s.base, `/api/results/${r.id}`)).body.lineups[0]?.steps,
    ).toEqual([]);
  }, 60_000);

  it("allows the same replacement when the result had no minimum", async () => {
    const r = await run(BASE);
    const ins = (await inspect(r.id, "ST")).body;
    const drop = ins.alternatives.find((a) => a.deltaChemistry < 0 && a.blocked === null);
    expect(drop).toBeDefined();
  }, 60_000);
});

describe("2. re-optimizing with manual changes keeps every hard constraint", () => {
  it("keeps minimum chemistry, locks, slot locks, exclusions and loan policy", async () => {
    const free = await run(BASE);
    const orig = free.lineups[0]?.original;
    if (!orig) throw new Error();
    const at = (slot: string) => orig.slots.find((x) => x.slotId === slot)?.itemId ?? 0;
    const club = (await api<{ cards: { itemId: number; loan: unknown }[] }>(s.base, "/api/club"))
      .body.cards;
    const inXi = new Set(orig.slots.map((x) => x.itemId));
    const excludedBench = club
      .filter((c) => !inXi.has(c.itemId) && c.loan === null)
      .slice(0, 3)
      .map((c) => c.itemId);
    const min = orig.chemistry - 4;
    const settings: OptimizeRequestDto = {
      ...BASE,
      minChemistry: min,
      lockedItems: [at("RB")],
      positionLocks: [{ slotId: "GK", itemId: at("GK") }],
      excludedItems: excludedBench,
    };
    const r = await run(settings);
    const base = r.lineups[0]?.original;
    if (!base) throw new Error();
    // Hand edit: a different ST that keeps the minimum.
    const ins = (await inspect(r.id, "ST")).body;
    const pick = ins.alternatives.find((a) => a.blocked === null);
    if (!pick) throw new Error("no allowed ST replacement");
    const edited = (await edit(r.id, "ST", pick.card.itemId)).body.lineups[0]?.edited;
    if (!edited) throw new Error();
    // A new exclusion added afterwards (a bench card) must also be honoured.
    const p = await prefs();
    const lateExcluded =
      club.find(
        (c) =>
          !inXi.has(c.itemId) && !excludedBench.includes(c.itemId) && c.itemId !== pick.card.itemId,
      )?.itemId ?? 0;
    await putPrefs({ ...p, excluded: [lateExcluded] });

    const req = keepChangesRequest(r.settings, edited, { ...(await prefs()) });
    expect(req.minChemistry).toBe(min);
    expect(req.includeActiveLoans).toBe(false);
    expect(req.strictChemistry).toBe(false);
    expect(req.formationIds).toEqual(["4-3-3"]);
    expect(req.lockedItems).toEqual(expect.arrayContaining([at("RB")]));
    expect(req.excludedItems).toEqual(expect.arrayContaining([...excludedBench, lateExcluded]));
    expect(req.positionLocks).toEqual(
      expect.arrayContaining([
        { slotId: "GK", itemId: at("GK") },
        { slotId: "ST", itemId: pick.card.itemId },
      ]),
    );
    expect(req.count).toBe(1);

    const again = await run(req);
    const l = again.lineups[0]?.original;
    if (!l) throw new Error("re-optimization found no lineup");
    expect(again.result.status).not.toBe("invalid-request");
    expect(l.chemistry).toBeGreaterThanOrEqual(min);
    const ids = l.slots.map((x) => x.itemId);
    expect(ids).toContain(at("RB"));
    expect(l.slots.find((x) => x.slotId === "GK")?.itemId).toBe(at("GK"));
    expect(l.slots.find((x) => x.slotId === "ST")?.itemId).toBe(pick.card.itemId);
    for (const x of [...excludedBench, lateExcluded]) expect(ids).not.toContain(x);
    expect(l.slots.every((x) => !x.loan)).toBe(true);
    await putPrefs(p);
  }, 90_000);

  it("blocks edits that would break the result's own locks and exclusions even if preferences changed", async () => {
    const free = await run(BASE);
    const orig = free.lineups[0]?.original;
    if (!orig) throw new Error();
    const st = orig.slots.find((x) => x.slotId === "ST")?.itemId ?? 0;
    const ins0 = (await inspect(free.id, "ST")).body;
    const bench = ins0.alternatives.find((a) => a.blocked === null)?.card.itemId ?? 0;
    // Generated with ST slot-locked and a bench card excluded...
    const r = await run({
      ...BASE,
      positionLocks: [{ slotId: "ST", itemId: st }],
      excludedItems: [bench],
    });
    // ...while current preferences have neither.
    expect((await prefs()).positionLocks).toEqual([]);
    const ins = (await inspect(r.id, "ST")).body;
    expect(ins.alternatives.every((a) => a.blocked?.includes("ST is locked"))).toBe(true);
    const cm = (await inspect(r.id, "CM")).body;
    expect(cm.alternatives.find((a) => a.card.itemId === bench)?.blocked ?? "Excluded").toMatch(
      /Excluded|Not eligible/,
    );
    expect((await edit(r.id, "ST", bench)).status).toBe(400);
  }, 60_000);
});

describe("4. chemistry claims are scoped", () => {
  it("shares a scope only for the same snapshot, formation, constraints and declarations", async () => {
    const a = await run(BASE);
    const b = await run({ ...BASE, profileId: "counter", objective: "chemistry-first" });
    const c = await run({ ...BASE, excludedItems: [a.lineups[0]?.original.slots[0]?.itemId ?? 0] });
    const d = await run({ ...BASE, includeActiveLoans: true });
    const e = await run({ ...BASE, minChemistry: 10 });
    const p = await prefs();
    await putPrefs({
      ...p,
      classifications: { [String(a.lineups[0]?.original.slots[3]?.itemId)]: "icon" },
    });
    const f = await run(BASE);
    await putPrefs(p);
    expect(b.chemistryScope).toBe(a.chemistryScope); // profile/objective do not change chemistry
    expect(e.chemistryScope).toBe(a.chemistryScope); // a minimum does not change what is achievable
    for (const other of [c, d, f]) expect(other.chemistryScope).not.toBe(a.chemistryScope);
    const list = (await api<ResultSummaryDto[]>(s.base, "/api/results")).body;
    const sa = list.find((x) => x.id === a.id);
    expect(sa?.chemistryScope).toBe(a.chemistryScope);
    expect(sa?.scopeText).toMatch(/4-3-3 · loans excluded · no locks or exclusions/);
    expect(list.find((x) => x.id === c.id)?.scopeText).toMatch(/1 excluded/);
  }, 120_000);
});

describe("5. reopened results keep accurate labels", () => {
  it("edits use the run's declarations; changing declarations later does not relabel them", async () => {
    const p = await prefs();
    await putPrefs({ ...p, classifications: {} });
    const r = await run(BASE);
    const orig = r.lineups[0]?.original;
    if (!orig) throw new Error();
    expect(r.classifications).toEqual({});
    expect(orig.chemistryProvisional).toBe(true);
    // Declare every XI card afterwards; one as an Icon (changes chemistry if applied).
    const weak = orig.slots.find((x) => x.chemistry < 3 && x.slotId !== "CM");
    if (!weak) throw new Error("expected a card below 3 chemistry");
    const decl = Object.fromEntries(
      orig.slots.map(
        (x) => [String(x.itemId), x.itemId === weak.itemId ? "icon" : "standard"] as const,
      ),
    );
    await putPrefs({ ...p, classifications: decl });

    const ins = (await inspect(r.id, "CM")).body;
    expect(ins.lineup.chemistry).toBe(orig.chemistry); // still the run's chemistry basis
    expect(ins.lineup.provisional).toBe(true);
    const pick = ins.alternatives.find((a) => a.blocked === null);
    if (!pick) throw new Error();
    const after = (await edit(r.id, "CM", pick.card.itemId)).body;
    const e = after.lineups[0]?.edited;
    expect(e?.chemistryProvisional).toBe(true);
    expect(e?.chemistry).toBe(orig.chemistry + pick.deltaChemistry);
    expect(e?.optimality).toBe("edited");

    // Restart: labels unchanged.
    await s.close();
    s = await startServer({ dataDir: dir.dir });
    const reopened = (await api<ResultRecordDto>(s.base, `/api/results/${r.id}`)).body;
    expect(reopened.lineups[0]?.original.optimality).toBe(orig.optimality);
    expect(reopened.lineups[0]?.original.chemistryProvisional).toBe(true);
    expect(reopened.lineups[0]?.edited?.optimality).toBe("edited");
    expect(reopened.lineups[0]?.edited?.chemistry).toBe(e?.chemistry);
    expect(reopened.classifications).toEqual({});

    // Saved squads keep the run's declarations; their analysis uses them too.
    const squad = (
      await api<SavedSquadDto>(s.base, "/api/squads", {
        body: { name: "Audit XI", resultId: r.id, rank: 1 },
      })
    ).body;
    expect(squad.classifications).toEqual({});
    expect(squad.optimality).toBe("edited");
    expect(squad.lineup.chemistryProvisional).toBe(true);
    const slot = squad.lineup.slots.find((x) => x.itemId === weak.itemId) ?? squad.lineup.slots[0];
    const body = {
      snapshotId: squad.snapshotId,
      formationId: "4-3-3",
      slots: squad.lineup.slots.map((x) => ({ slotId: x.slotId, itemId: x.itemId })),
      manager: null,
      profileId: "balanced",
      objective: "balanced",
      chemistryWeight: 5,
      slotId: slot?.slotId ?? "GK",
      includeActiveLoans: false,
      strictChemistry: false,
      minChemistry: 0,
    };
    const withRun = (
      await api<InspectDto>(s.base, "/api/lineup/inspect", {
        body: { ...body, classifications: squad.classifications ?? {} },
      })
    ).body;
    expect(withRun.lineup.chemistry).toBe(squad.lineup.chemistry);
    const withNow = (await api<InspectDto>(s.base, "/api/lineup/inspect", { body })).body;
    // Current declarations (an Icon) would give different chemistry; the squad keeps its own.
    expect(withNow.lineup.chemistry).toBeGreaterThan(withRun.lineup.chemistry);
    await putPrefs(p);
  }, 90_000);

  it("rejects invalid classification overrides", async () => {
    const r = await api(s.base, "/api/lineup/inspect", {
      body: {
        snapshotId: "20260101T000000000Z-abcd",
        formationId: "4-3-3",
        slots: [],
        manager: null,
        profileId: "balanced",
        objective: "balanced",
        chemistryWeight: 5,
        slotId: "ST",
        includeActiveLoans: false,
        strictChemistry: false,
        classifications: { "12": "legend" },
      },
    });
    expect(r.status).toBe(400);
  });
});
