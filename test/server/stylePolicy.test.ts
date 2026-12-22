/**
 * Chemistry-style recommendations and the "optimize" style policy through the
 * API (Phase 4D), with a synthetic club, metadata and style table: results
 * keep their policy; solver, evaluation, inspection, edits, saved squads and
 * the recommendation endpoint agree; Phase 4C results stay on equipped styles.
 */
import { readFile, writeFile } from "node:fs/promises";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type {
  ClubDto,
  InspectDto,
  JobDto,
  LineupMetricsDto,
  OptimizeRequestDto,
  PlayerStylesDto,
  ResultRecordDto,
  SavedSquadDto,
} from "../../src/server/api.js";
import {
  ALL_ROUND,
  GLOVE,
  REACH,
  richStyleTable,
  STRIKER,
  WALL,
} from "../fixtures/chemistryStyles.js";
import { enhancedMetadata, enhancedRawClub } from "../fixtures/enhancedClub.js";
import { api, startServer, tempDir, until, type TestServer } from "./helpers.js";

let s: TestServer;
let dir: { dir: string; cleanup: () => Promise<void> };
const TABLE = richStyleTable();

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

const lineupReq = (r: ResultRecordDto, policy?: "equipped" | "optimize") => {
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
    ...(policy ? { stylePolicy: policy } : {}),
  };
};

const styles = async (itemId: number, snapshotId: string) =>
  api<PlayerStylesDto>(s.base, "/api/styles/recommend", {
    body: { snapshotId, itemId, profileId: "balanced", scoringMode: "baseline" },
  });

const raw = enhancedRawClub({ size: 60, seed: 23 });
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

describe("chemistry-style policies through the API", () => {
  let equipped: ResultRecordDto;
  let optimized: ResultRecordDto;

  it("needs the table for recommendations, and refuses optimized styles with another objective", async () => {
    const snap = (await api<ClubDto>(s.base, "/api/club")).body.snapshot.id;
    const card = (await api<ClubDto>(s.base, "/api/club")).body.cards[0];
    expect((await styles(card?.itemId ?? 0, snap)).status).toBe(409);
    await writeFile(join(dir.dir, "chemistry-styles.json"), JSON.stringify(TABLE));
    const r = await optimize({
      objective: "balanced",
      chemistryWeight: 5,
      stylePolicy: "optimize",
    });
    expect(r.status).toBe(400);
    expect(JSON.stringify(r.error)).toMatch(/only to the chemistry-adjusted objective/);
  });

  it("equipped is the default and records its policy; optimized styles score at least as well", async () => {
    const e = await optimize();
    const o = await optimize({ stylePolicy: "optimize" });
    if (!e.record || !o.record) throw new Error("no result");
    equipped = e.record;
    optimized = o.record;
    expect(equipped.settings.stylePolicy).toBe("equipped");
    expect(equipped.scoring.stylePolicy).toBe("equipped");
    expect(optimized.scoring.stylePolicy).toBe("optimize");
    const le = equipped.lineups[0]?.original;
    const lo = optimized.lineups[0]?.original;
    if (!le || !lo) throw new Error("no lineup");
    expect(le.stylePolicy).toBe("equipped");
    expect(lo.stylePolicy).toBe("optimize");
    expect(lo.objective).toBeGreaterThanOrEqual(le.objective - 1e-9);
    // The equipped XI with its recommended styles can never beat the joint optimum.
    expect(le.styleSummary?.recommendedMean ?? Infinity).toBeLessThanOrEqual(lo.objective + 1e-9);
    expect(lo.styleSummary?.recommendedMean).toBeCloseTo(lo.objective, 9);
    for (const slot of lo.slots) {
      const a = slot.chemistryAdjustment;
      expect(slot.positionalScore).toBe(
        a?.recommended?.change ? a.recommended.score : a?.equipped?.score,
      );
    }
    expect(lo.styleSummary?.changes.length ?? 0).toBeGreaterThan(0);
  }, 180_000);

  it("evaluation reproduces both policies, and the equipped mean of the optimized XI", async () => {
    const lo = optimized.lineups[0]?.original;
    if (!lo) throw new Error("no lineup");
    const asOptimized = await api<LineupMetricsDto>(s.base, "/api/lineup/evaluate", {
      body: lineupReq(optimized, "optimize"),
    });
    expect(asOptimized.body.objective).toBeCloseTo(lo.objective, 9);
    const asEquipped = await api<LineupMetricsDto>(s.base, "/api/lineup/evaluate", {
      body: lineupReq(optimized, "equipped"),
    });
    expect(asEquipped.body.objective).toBeCloseTo(lo.styleSummary?.equippedMean ?? NaN, 9);
    expect(asEquipped.body.styleSummary?.recommendedMean).toBeCloseTo(lo.objective, 9);
  });

  it("inspection explains the recommended style and lists compatible styles", async () => {
    const lo = optimized.lineups[0]?.original;
    const changed = lo?.slots.find((x) => x.chemistryAdjustment?.recommended?.change);
    if (!lo || !changed) throw new Error("no changed slot");
    const ins = await api<InspectDto>(s.base, `/api/results/${optimized.id}/inspect`, {
      body: { rank: 1, slotId: changed.slotId },
    });
    expect(ins.status).toBe(200);
    expect(ins.body.breakdown?.chemistry?.adjusted).toBeCloseTo(changed.positionalScore, 9);
    expect(ins.body.breakdown?.chemistry?.style.id).toBe(
      changed.chemistryAdjustment?.recommended?.styleId,
    );
    expect(ins.body.breakdown?.chemistry?.hypothetical).toBe(true);
    const st = ins.body.styles;
    expect(st?.best.styleId).toBe(changed.chemistryAdjustment?.recommended?.styleId);
    expect(st?.best.score).toBeCloseTo(changed.positionalScore, 9);
    expect(st?.top.length ?? 0).toBeLessThanOrEqual(5);
    expect(st?.top[0]?.styleId).toBe(st?.best.styleId);
    expect(st?.evidence).toBe("provider");
    expect(st?.level).toBe(changed.chemistry);
  });

  it("edits re-pick each starter's style for its new slot and chemistry", async () => {
    const lo = optimized.lineups[0]?.original;
    if (!lo) throw new Error("no lineup");
    const ins = await api<InspectDto>(s.base, `/api/results/${optimized.id}/inspect`, {
      body: { rank: 1, slotId: "ST" },
    });
    const alt = ins.body.alternatives.find((a) => a.blocked === null);
    if (!alt) throw new Error("no alternative");
    const edited = await api<ResultRecordDto>(s.base, `/api/results/${optimized.id}/edit`, {
      body: { rank: 1, slotId: "ST", itemId: alt.card.itemId },
    });
    const e = edited.body.lineups[0]?.edited;
    if (!e) throw new Error("no edit");
    expect(e.stylePolicy).toBe("optimize");
    expect(e.objective).toBeCloseTo(lo.objective + alt.deltaObjective, 9);
    for (const slot of e.slots) {
      const rec = (await styles(slot.itemId, optimized.snapshotId)).body.positions
        .find((p) => p.position === slot.position)
        ?.levels.find((l) => l.level === slot.chemistry);
      expect(slot.positionalScore).toBeCloseTo(rec?.best.score ?? NaN, 9);
      expect(slot.chemistryAdjustment?.recommended?.styleId).toBe(rec?.best.styleId);
    }
    expect(e.styleSummary?.recommendedMean).toBeCloseTo(e.objective, 9);
    await api(s.base, `/api/results/${optimized.id}/restore`, { body: { rank: 1 } });
  });

  it("the recommendation endpoint: compatible styles only, no change at chemistry 0, top five", async () => {
    const cards = (await api<ClubDto>(s.base, "/api/club")).body.cards;
    // The synthetic metadata has no goalkeeper detail: goalkeepers get no recommendation
    // here (goalkeeper-only styles are covered with detail in the unit tests).
    const gk = cards.find((c) => c.isGoalkeeper);
    const out = cards.find((c) => !c.isGoalkeeper && c.chemistryStyle?.scorable);
    if (!gk || !out) throw new Error("no goalkeeper or scorable outfield card");
    const g = (await styles(gk.itemId, optimized.snapshotId)).body;
    expect(g.positions.map((p) => p.position)).toEqual(["GK"]);
    for (const l of g.positions[0]?.levels ?? []) {
      expect(l.top.every((o) => [GLOVE, REACH].includes(o.styleId))).toBe(true);
      if (l.available) expect(l.compatible).toBe(2);
      else expect(l.top).toEqual([]);
    }
    const o = (await styles(out.itemId, optimized.snapshotId)).body;
    for (const p of o.positions) {
      expect(p.levels.map((l) => l.level)).toEqual([0, 1, 2, 3]);
      const zero = p.levels[0];
      expect(zero?.best.change).toBe(false);
      expect(zero?.top.every((x) => Math.abs(x.score - zero.unadjusted) < 1e-12)).toBe(true);
      for (const l of p.levels) {
        expect(l.top.length).toBeLessThanOrEqual(5);
        expect(l.compatible).toBe(TABLE.styles.filter((x) => x.kind === "outfield").length);
        for (const x of l.top) for (const b of x.boosts) expect(b.boosted).toBeLessThanOrEqual(99);
      }
    }
    // A card without checked detail gets no recommendation (when the club has one).
    const blocked = cards.find((c) => c.chemistryStyle && !c.chemistryStyle.scorable);
    if (blocked) {
      const b = (await styles(blocked.itemId, optimized.snapshotId)).body;
      for (const p of b.positions)
        for (const l of p.levels) {
          expect(l.available).toBe(false);
          expect(l.best.change).toBe(false);
          expect(l.top).toEqual([]);
        }
    }
  });

  it("saved squads keep the policy and the style recommendations", async () => {
    const saved = await api<SavedSquadDto>(s.base, "/api/squads", {
      body: { resultId: optimized.id, rank: 1, name: "Optimized styles" },
    });
    expect(saved.body.lineup.stylePolicy).toBe("optimize");
    expect(saved.body.lineup.styleSummary).toEqual(optimized.lineups[0]?.original.styleSummary);
    expect(saved.body.settings.stylePolicy).toBe("optimize");
  });

  it("a Phase 4C result (no policy recorded) stays on equipped styles and is not reinterpreted", async () => {
    const path = join(dir.dir, "app", "results", `${equipped.id}.json`);
    const stored = JSON.parse(await readFile(path, "utf8")) as {
      settings: Record<string, unknown>;
      scoring: Record<string, unknown>;
      result: { lineups: Record<string, unknown>[] };
    };
    // Strip everything Phase 4D added, as a Phase 4C record has it.
    delete stored.settings["stylePolicy"];
    delete stored.scoring["stylePolicy"];
    for (const l of stored.result.lineups) {
      delete l["stylePolicy"];
      delete l["styleSummary"];
      for (const slot of l["slots"] as { chemistryAdjustment: Record<string, unknown> | null }[]) {
        if (!slot.chemistryAdjustment) continue;
        delete slot.chemistryAdjustment["styleSource"];
        delete slot.chemistryAdjustment["equipped"];
        delete slot.chemistryAdjustment["recommended"];
      }
    }
    await writeFile(path, JSON.stringify(stored));
    const old = (await api<ResultRecordDto>(s.base, `/api/results/${equipped.id}`)).body;
    expect(old.scoring.stylePolicy).toBe("equipped");
    const lo = old.lineups[0]?.original;
    expect(lo?.styleSummary).toBeUndefined();
    expect(lo?.objective).toBe(equipped.lineups[0]?.original.objective);
    // An edit is recalculated with equipped styles.
    const ins = await api<InspectDto>(s.base, `/api/results/${equipped.id}/inspect`, {
      body: { rank: 1, slotId: "ST" },
    });
    expect(ins.body.breakdown?.chemistry?.style.id).toBe(
      equipped.lineups[0]?.original.slots.find((x) => x.slotId === "ST")?.chemistryAdjustment
        ?.equipped?.styleId,
    );
    const alt = ins.body.alternatives.find((a) => a.blocked === null);
    if (!alt) throw new Error("no alternative");
    const edited = await api<ResultRecordDto>(s.base, `/api/results/${equipped.id}/edit`, {
      body: { rank: 1, slotId: "ST", itemId: alt.card.itemId },
    });
    const e = edited.body.lineups[0]?.edited;
    expect(e?.stylePolicy).toBe("equipped");
    expect(e?.objective).toBeCloseTo((lo?.objective ?? NaN) + alt.deltaObjective, 9);
    for (const slot of e?.slots ?? [])
      expect(slot.chemistryAdjustment?.styleSource).toBe("equipped");
  });
});
