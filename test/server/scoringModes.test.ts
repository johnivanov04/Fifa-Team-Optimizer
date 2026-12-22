/**
 * Scoring modes through the API, with a synthetic club and synthetic metadata:
 * one mode drives club scores, explanations, optimization, lineup evaluation,
 * replacements, edits, saved squads and restored results; the enhanced
 * reference is frozen; historical results keep their original scoring.
 */
import { mkdir, rm, writeFile } from "node:fs/promises";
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
  ResultSummaryDto,
  SavedSquadDto,
  ScoringMode,
} from "../../src/server/api.js";
import { enhancedMetadata, enhancedRawClub } from "../fixtures/enhancedClub.js";
import { api, startServer, tempDir, until, type TestServer } from "./helpers.js";

let s: TestServer;
let dir: { dir: string; cleanup: () => Promise<void> };

const OPT = (scoringMode: ScoringMode): OptimizeRequestDto => ({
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
  scoringMode,
});

async function optimize(mode: ScoringMode, over: Partial<OptimizeRequestDto> = {}) {
  const start = await api<JobDto>(s.base, "/api/optimize", { body: { ...OPT(mode), ...over } });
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

const club = async (mode: ScoringMode | null) =>
  (await api<ClubDto>(s.base, `/api/club${mode ? `?mode=${mode}` : ""}`)).body;

const scoreAt = (c: ClubCardDto | undefined, pos: string) =>
  c?.scores.find((x) => x.position === pos)?.score;

const lineupReq = (r: ResultRecordDto, mode: ScoringMode) => {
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
    scoringMode: mode,
  };
};

const raw = enhancedRawClub({ size: 60, seed: 7 });

beforeAll(async () => {
  dir = await tempDir();
  s = await startServer({ dataDir: dir.dir });
  await api(s.base, "/api/import", {
    body: { fileName: "club.json", content: JSON.stringify(raw), expectedTotal: 60 },
  });
});
afterAll(async () => {
  await s.close();
  await dir.cleanup();
});

describe("scoring modes", () => {
  let baselineResult: ResultRecordDto;
  let enhanced: ResultRecordDto;

  it("baseline stays the default and needs no metadata", async () => {
    // Before any metadata exists, enhanced modes are refused, baseline works.
    const refused = await api<{ error: string }>(s.base, "/api/club?mode=enhanced-conservative");
    expect(refused.status).toBe(409);
    expect(refused.body.error).toMatch(/needs local card metadata/);
    const c = await club(null);
    expect(c.scoringMode).toBe("baseline");
    expect(c.scoringReference).toBeNull();
    baselineResult = await optimize("baseline");
    expect(baselineResult.scoring).toEqual({
      mode: "baseline",
      reference: null,
      chemistryStyles: null,
      stylePolicy: null,
    });
    expect(baselineResult.lineups[0]?.original.scoringMode).toBe("baseline");
  }, 120_000);

  it("rejects an unknown mode", async () => {
    expect((await api(s.base, "/api/club?mode=turbo")).status).toBe(400);
    expect(
      (await api(s.base, "/api/optimize", { body: { ...OPT("baseline"), scoringMode: "turbo" } }))
        .status,
    ).toBe(400);
  });

  it("freezes one reference on first enhanced use and explains every score", async () => {
    await mkdir(join(s.dataDir, "metadata"), { recursive: true });
    await writeFile(
      join(s.dataDir, "metadata", "synthetic.json"),
      JSON.stringify(enhancedMetadata(raw)),
    );
    // Metadata is read at startup (lazily, once): restart on the same data.
    await s.close();
    s = await startServer({ dataDir: dir.dir });
    const base = await club(null);
    const cons = await club("enhanced-conservative");
    const exp = await club("enhanced-experimental");
    expect(cons.scoringReference?.id).toMatch(/^ref-/);
    expect(exp.scoringReference?.id).toBe(cons.scoringReference?.id);
    expect(cons.scoringReference?.consistencyCheckedCards).toBe(48);
    expect(cons.scoringReference?.inferredPlayStyleMappings).toBe(9);

    let changed = 0;
    for (const card of cons.cards) {
      for (const sc of card.scores) {
        const b = sc.breakdown;
        if (!b) throw new Error("missing breakdown");
        // The displayed score is the breakdown's final value, built from its parts.
        expect(sc.score).toBe(b.final);
        expect(b.mode).toBe("enhanced-conservative");
        expect(b.final).toBeCloseTo(
          b.baseline + b.detailed.points + b.playStyles.points + b.clampAdjustment,
          9,
        );
        expect(b.playStyles.points).toBe(0); // conservative: no inferred PlayStyles
        expect(b.evidence).not.toBe("includes-inferred");
        if (b.detailed.status === "not-applied") expect(b.detailed.points).toBe(0);
        expect(b.baseline).toBe(
          scoreAt(
            base.cards.find((x) => x.itemId === card.itemId),
            sc.position,
          ),
        );
        if (Math.abs(b.detailed.points) > 1e-9) changed++;
      }
    }
    expect(changed).toBeGreaterThan(20);
    // Experimental adds inferred PlayStyle points, always labelled inferred.
    const items = exp.cards.flatMap((c) =>
      c.scores.flatMap((x) => x.breakdown?.playStyles.items ?? []),
    );
    expect(items.length).toBeGreaterThan(0);
    expect(items.every((i) => i.evidence === "inferred")).toBe(true);
    // Labels are bare names; the "+" tier is a flag (shown once by the UI).
    expect(items.some((i) => i.plus)).toBe(true);
    expect(items.every((i) => !i.label.endsWith("+"))).toBe(true);
    // No role bonuses in any mode.
    for (const c of exp.cards)
      for (const x of c.scores)
        expect(x.breakdown?.notScored.some((n) => n.component === "Roles")).toBe(true);
    // Baseline scores are untouched by metadata.
    expect(base.cards.every((c) => c.scores.every((x) => x.breakdown?.mode === "baseline"))).toBe(
      true,
    );
  });

  it("optimizes, evaluates, inspects and edits with the same enhanced scores", async () => {
    enhanced = await optimize("enhanced-conservative");
    const cons = await club("enhanced-conservative");
    const byId = new Map(cons.cards.map((c) => [c.itemId, c]));
    const l = enhanced.lineups[0]?.original;
    if (!l) throw new Error("no lineup");
    expect(enhanced.scoring.mode).toBe("enhanced-conservative");
    expect(enhanced.scoring.reference?.id).toBe(cons.scoringReference?.id);
    expect(l.scoringMode).toBe("enhanced-conservative");
    expect(enhanced.result.status).toBe("optimal");
    // Solver slot scores = club scores in that mode.
    for (const slot of l.slots)
      expect(slot.positionalScore).toBeCloseTo(
        scoreAt(byId.get(slot.itemId), slot.position) ?? NaN,
        9,
      );
    // Server evaluation reproduces the solver's objective.
    const ev = await api<LineupMetricsDto>(s.base, "/api/lineup/evaluate", {
      body: lineupReq(enhanced, "enhanced-conservative"),
    });
    expect(ev.body.objective).toBeCloseTo(l.objective, 9);
    expect(ev.body.meanPositionalScore).toBeCloseTo(l.meanPositionalScore, 9);
    // Replacement candidates are ranked by the mode's scores.
    const ins = await api<InspectDto>(s.base, `/api/results/${enhanced.id}/inspect`, {
      body: { rank: 1, slotId: "ST" },
    });
    expect(ins.body.scoringMode).toBe("enhanced-conservative");
    expect(ins.body.breakdown?.final).toBeCloseTo(
      l.slots.find((x) => x.slotId === "ST")?.positionalScore ?? NaN,
      9,
    );
    for (const a of ins.body.alternatives)
      expect(a.score).toBeCloseTo(scoreAt(byId.get(a.card.itemId), "ST") ?? NaN, 9);
    // A manual edit is recalculated in the result's own mode.
    const alt = ins.body.alternatives.find((a) => a.blocked === null);
    if (!alt) throw new Error("no allowed alternative");
    const edited = await api<ResultRecordDto>(s.base, `/api/results/${enhanced.id}/edit`, {
      body: { rank: 1, slotId: "ST", itemId: alt.card.itemId },
    });
    const e = edited.body.lineups[0]?.edited;
    expect(e?.scoringMode).toBe("enhanced-conservative");
    expect(e?.slots.find((x) => x.slotId === "ST")?.positionalScore).toBeCloseTo(alt.score, 9);
    expect(e?.objective).toBeCloseTo(l.objective + alt.deltaObjective, 9);
  }, 120_000);

  it("locks and the mode work together", async () => {
    const cons = await club("enhanced-conservative");
    const someone = cons.cards.find((c) => c.eligible.includes("CB") && !c.loan);
    if (!someone) throw new Error("no CB");
    const r = await optimize("enhanced-conservative", {
      positionLocks: [{ slotId: "LCB", itemId: someone.itemId }],
    });
    const l = r.lineups[0]?.original;
    expect(l?.slots.find((x) => x.slotId === "LCB")?.itemId).toBe(someone.itemId);
    expect(l?.slots.find((x) => x.slotId === "LCB")?.positionalScore).toBeCloseTo(
      scoreAt(someone, "CB") ?? NaN,
      9,
    );
    expect(r.scoring.mode).toBe("enhanced-conservative");
  }, 120_000);

  it("saves squads with their mode and keeps historical results on their own scoring", async () => {
    const saved = await api<SavedSquadDto>(s.base, "/api/squads", {
      body: { resultId: enhanced.id, rank: 1, name: "Enhanced squad" },
    });
    expect(saved.body.scoringMode).toBe("enhanced-conservative");
    expect(saved.body.lineup.scoringMode).toBe("enhanced-conservative");
    // The earlier baseline result is unchanged by later enhanced activity.
    const again = (await api<ResultRecordDto>(s.base, `/api/results/${baselineResult.id}`)).body;
    expect(again.scoring).toEqual({
      mode: "baseline",
      reference: null,
      chemistryStyles: null,
      stylePolicy: null,
    });
    expect(again.lineups[0]?.original).toEqual(baselineResult.lineups[0]?.original);
    const list = (await api<ResultSummaryDto[]>(s.base, "/api/results")).body;
    expect(list.find((x) => x.id === baselineResult.id)?.scoringMode).toBe("baseline");
    expect(list.find((x) => x.id === enhanced.id)?.scoringMode).toBe("enhanced-conservative");
  });

  it("keeps the frozen reference when the club changes", async () => {
    const before = await club("enhanced-conservative");
    // Import a larger club containing the same first 60 cards plus newcomers.
    const bigger = enhancedRawClub({ size: 80, seed: 7 });
    await api(s.base, "/api/import", {
      body: { fileName: "club2.json", content: JSON.stringify(bigger), expectedTotal: 80 },
    });
    const after = await club("enhanced-conservative");
    expect(after.snapshot.id).not.toBe(before.snapshot.id);
    expect(after.scoringReference?.id).toBe(before.scoringReference?.id);
    let compared = 0;
    for (const c of before.cards) {
      const same = after.cards.find((x) => x.itemId === c.itemId && x.rating === c.rating);
      if (!same) continue;
      // The same card in the same frozen reference keeps the same scores.
      expect(same.scores.map((x) => x.score)).toEqual(c.scores.map((x) => x.score));
      compared++;
    }
    expect(compared).toBe(60);
  });

  it("refuses to re-evaluate an edited result whose reference is missing", async () => {
    const id = enhanced.scoring.reference?.id ?? "";
    const file = join(s.dataDir, "app", "scoring-references", `${id}.json`);
    await rm(file);
    const r = await api<{ error: string }>(s.base, `/api/results/${enhanced.id}`);
    expect(r.status).toBe(409);
    expect(r.body.error).toMatch(/reference .* is missing/);
  });
});
