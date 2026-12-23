/**
 * HTTP API end to end against a real server on an ephemeral loopback port,
 * with a temporary data directory and synthetic clubs only.
 */
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type {
  ClubDto,
  ImportResultDto,
  InspectDto,
  JobDto,
  LineupMetricsDto,
  MetaDto,
  OptimizeRequestDto,
  PreferencesDto,
  RecentOptimizationDto,
  SavedSquadDto,
  SavedSquadSummaryDto,
  SnapshotsDto,
  StatusDto,
} from "../../src/server/api.js";
import { api, importBody, startServer, until, type TestServer } from "./helpers.js";

let s: TestServer;
beforeAll(async () => {
  s = await startServer();
});
afterAll(async () => {
  await s.close();
});

function optimizeBody(over: Partial<OptimizeRequestDto> = {}): OptimizeRequestDto {
  return {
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
    timeLimitMs: 3_000,
    strictChemistry: false,
    ...over,
  };
}

async function runJob(body: OptimizeRequestDto): Promise<JobDto> {
  const start = await api<JobDto>(s.base, "/api/optimize", { body });
  expect(start.status).toBe(202);
  return until(
    async () => {
      const r = await api<JobDto>(s.base, `/api/jobs/${start.body.id}`);
      return ["finished", "cancelled", "failed", "terminated"].includes(r.body.state)
        ? r.body
        : undefined;
    },
    60_000,
    50,
  );
}

describe("status, meta and empty state", () => {
  it("reports honest sync status before any import", async () => {
    const r = await api<StatusDto>(s.base, "/api/status");
    expect(r.status).toBe(200);
    expect(r.body.liveSync.available).toBe(false);
    expect(r.body.liveSync.message).toMatch(/local imports/i);
    expect(r.body.latest).toBeNull();
    expect(r.body.solver.worker).toBe("not-started");
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(r.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("returns 404 for the club before an import", async () => {
    const r = await api<{ error: string }>(s.base, "/api/club");
    expect(r.status).toBe(404);
    expect(r.body.error).toMatch(/No club/);
  });

  it("lists formations with verification status and only 4-3-3 verified", async () => {
    const r = await api<MetaDto>(s.base, "/api/meta");
    const verified = r.body.formations.filter((f) => f.verification === "verified");
    expect(verified.map((f) => f.id)).toEqual(["4-3-3"]);
    expect(r.body.profiles.map((p) => p.id)).toEqual([
      "balanced",
      "counter",
      "possession",
      "defensive",
    ]);
  });
});

describe("imports and snapshots", () => {
  it("imports a club through the provider and validation layers", async () => {
    const r = await api<ImportResultDto>(s.base, "/api/import", {
      body: importBody({ size: 60 }, 60),
    });
    expect(r.status).toBe(201);
    expect(r.body.outcome).toBe("succeeded");
    expect(r.body.imported).toBe(60);
    expect(r.body.snapshot.complete).toBe(true);
    const st = await stat(join(s.dataDir, "snapshots", `${r.body.snapshot.id}.json`));
    expect(st.mode & 0o777).toBe(0o600);
  });

  it("records an invalid file as a failed attempt without replacing the club", async () => {
    const r = await api<ImportResultDto>(s.base, "/api/import", {
      body: { fileName: "broken.json", content: "{not json", expectedTotal: null },
    });
    expect(r.status).toBe(201);
    expect(r.body.outcome).toBe("failed");
    expect(r.body.errors.join(" ")).toMatch(/Invalid JSON/);
    const club = await api<ClubDto>(s.base, "/api/club");
    expect(club.body.cards.length).toBe(60);
  });

  it("rejects path-like file names and oversized bodies", async () => {
    for (const fileName of [
      "../evil.json",
      "/etc/passwd.json",
      "a/b.json",
      "x.txt",
      "..\\x.json",
    ]) {
      const r = await api(s.base, "/api/import", {
        body: { fileName, content: "{}", expectedTotal: null },
      });
      expect(r.status, fileName).toBe(400);
    }
    const big = "x".repeat(26 * 1024 * 1024);
    const r = await fetch(`${s.base}/api/import`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-FC27-Client": "web" },
      body: JSON.stringify({ fileName: "big.json", content: big, expectedTotal: null }),
    });
    expect(r.status).toBe(413);
  });

  it("lists snapshots newest first", async () => {
    const r = await api<SnapshotsDto>(s.base, "/api/snapshots");
    expect(r.body.snapshots.length).toBe(2);
    expect(r.body.snapshots[0]?.outcome).toBe("failed");
  });
});

describe("club view", () => {
  it("returns cards with verified-only names, positional scores and an overview", async () => {
    const r = await api<ClubDto>(s.base, "/api/club?profile=balanced");
    expect(r.status).toBe(200);
    const { cards, overview } = r.body;
    expect(cards.every((c) => c.name === null)).toBe(true); // no metadata datasets
    expect(cards.every((c) => /^#\d{6}$/.test(c.ref))).toBe(true);
    expect(cards.every((c) => c.classification === "unknown")).toBe(true);
    const gk = cards.find((c) => c.isGoalkeeper);
    expect(gk?.face.map((f) => f.label)).toEqual(["DIV", "HAN", "KIC", "REF", "SPD", "POS"]);
    expect(cards.every((c) => c.bestScore !== null)).toBe(true);
    expect(overview.imported).toBe(60);
    expect(overview.complete).toBe(true);
    expect(overview.loans).toBe(2);
    expect(overview.tradeable + overview.untradeable + overview.tradeabilityUnknown).toBe(60);
    expect(overview.positions.reduce((n, p) => n + p.count, 0)).toBe(60);
    expect(overview.positions[0]?.position).toBe("GK");
  });

  it("scores differ by tactical profile and unknown profiles are rejected", async () => {
    const a = await api<ClubDto>(s.base, "/api/club?profile=balanced");
    const b = await api<ClubDto>(s.base, "/api/club?profile=counter");
    expect(a.body.cards[5]?.bestScore?.score).not.toBe(b.body.cards[5]?.bestScore?.score);
    expect((await api(s.base, "/api/club?profile=nope")).status).toBe(400);
    expect((await api(s.base, "/api/club?snapshot=../../etc")).status).toBe(400);
  });
});

describe("preferences", () => {
  it("validates and stores locks, exclusions, classifications and budgets", async () => {
    const prefs = (await api<PreferencesDto>(s.base, "/api/preferences")).body;
    expect(prefs.budgets).toEqual({ quick: 3000, standard: 10000, thorough: 30000 });
    const club = (await api<ClubDto>(s.base, "/api/club")).body;
    const id = club.cards[3]?.itemId ?? 0;
    const bad = await api(s.base, "/api/preferences", {
      method: "PUT",
      body: { ...prefs, locked: [id], excluded: [id] },
    });
    expect(bad.status).toBe(400);
    const unknownKey = await api(s.base, "/api/preferences", {
      method: "PUT",
      body: { ...prefs, extra: 1 },
    });
    expect(unknownKey.status).toBe(400);
    const ok = await api<PreferencesDto>(s.base, "/api/preferences", {
      method: "PUT",
      body: { ...prefs, excluded: [id], classifications: { [String(id)]: "icon" } },
    });
    expect(ok.status).toBe(200);
    const after = (await api<ClubDto>(s.base, "/api/club")).body.cards.find((c) => c.itemId === id);
    expect(after?.excluded).toBe(true);
    expect(after?.classification).toBe("icon");
    await api(s.base, "/api/preferences", { method: "PUT", body: prefs });
  });

  it("keeps interface preferences, defaulting them for older preference files", async () => {
    const prefs = (await api<PreferencesDto>(s.base, "/api/preferences")).body;
    expect(prefs.checklistHidden).toBe(false);
    expect(prefs.transferSettings).toBeNull();
    // A file written before these fields existed still loads, with the defaults.
    const older = Object.fromEntries(
      Object.entries(prefs).filter(([k]) => k !== "checklistHidden" && k !== "transferSettings"),
    );
    const legacy = await api<PreferencesDto>(s.base, "/api/preferences", {
      method: "PUT",
      body: older,
    });
    expect(legacy.status).toBe(200);
    expect(legacy.body.checklistHidden).toBe(false);
    expect(legacy.body.transferSettings).toBeNull();
    const saved = await api<PreferencesDto>(s.base, "/api/preferences", {
      method: "PUT",
      body: { ...prefs, checklistHidden: true, transferSettings: '{"version":1}' },
    });
    expect(saved.body.checklistHidden).toBe(true);
    expect((await api<PreferencesDto>(s.base, "/api/preferences")).body.transferSettings).toBe(
      '{"version":1}',
    );
    const tooLong = await api(s.base, "/api/preferences", {
      method: "PUT",
      body: { ...prefs, transferSettings: "x".repeat(8_001) },
    });
    expect(tooLong.status).toBe(400);
    await api(s.base, "/api/preferences", { method: "PUT", body: prefs });
  });
});

describe("optimization through the API", () => {
  let job: JobDto;
  beforeAll(async () => {
    // Two lineups are asserted below. Whether both are found within the
    // default 3 s budget depends on CPU speed (reproduced under load), so this
    // run gets a budget the search will not reach; it ends as soon as both are found.
    job = await runJob(optimizeBody({ timeLimitMs: 30_000 }));
  }, 60_000);

  it("runs in the worker and returns a typed result view", () => {
    expect(job.state).toBe("finished");
    const r = job.result;
    expect(r?.lineups.length).toBe(2);
    expect(r?.solver).toBe("highs");
    expect(r?.profile.id).toBe("balanced");
    expect(r?.settings.snapshotId).toBe(r?.snapshotId);
    for (const slot of r?.lineups[0]?.slots ?? []) {
      expect(r?.cards[String(slot.itemId)]?.ref).toMatch(/^#/);
    }
    // No declared classifications: chemistry must be marked provisional.
    expect(r?.lineups[0]?.chemistryProvisional).toBe(true);
  });

  it("records recent optimizations", async () => {
    const r = await until(async () => {
      const x = await api<RecentOptimizationDto[]>(s.base, "/api/optimizations/recent");
      return x.body.length > 0 ? x.body : undefined;
    });
    expect(r[0]?.jobId).toBe(job.id);
    expect(r[0]?.chemistry).toBe(job.result?.lineups[0]?.chemistry);
  });

  it("evaluates and inspects a lineup with recalculated alternatives", async () => {
    const l = job.result?.lineups[0];
    if (!l || !job.result) throw new Error("no lineup");
    const base = {
      snapshotId: job.result.snapshotId,
      formationId: l.formation.id,
      slots: l.slots.map((x) => ({ slotId: x.slotId, itemId: x.itemId })),
      manager: null,
      profileId: "balanced",
      objective: "balanced",
      chemistryWeight: 5,
    };
    const ev = await api<LineupMetricsDto>(s.base, "/api/lineup/evaluate", { body: base });
    expect(ev.status).toBe(200);
    expect(ev.body.chemistry).toBe(l.chemistry);
    expect(ev.body.objective).toBeCloseTo(l.objective, 9);
    const ins = await api<InspectDto>(s.base, "/api/lineup/inspect", {
      body: { ...base, slotId: "ST", includeActiveLoans: false, strictChemistry: false },
    });
    expect(ins.status).toBe(200);
    expect(ins.body.position).toBe("ST");
    expect(ins.body.score.baselineScore).toBeCloseTo(
      l.slots.find((x) => x.slotId === "ST")?.positionalScore ?? -1,
      9,
    );
    expect(ins.body.alternatives.length).toBeGreaterThan(0);
    for (const a of ins.body.alternatives) {
      expect(l.slots.some((x) => x.itemId === a.card.itemId)).toBe(false);
      // The optimum cannot be improved by a single allowed swap (loans were excluded).
      if (a.blocked === null) expect(a.deltaObjective).toBeLessThanOrEqual(1e-9);
      else expect(a.card.loan).not.toBeNull();
    }
    const bad = await api(s.base, "/api/lineup/inspect", {
      body: {
        ...base,
        slots: base.slots.slice(0, 10),
        slotId: "ST",
        includeActiveLoans: false,
        strictChemistry: false,
      },
    });
    expect(bad.status).toBe(400);
  });

  it("rejects unverified formations unless explicitly allowed", async () => {
    const no = await api<{ error: string }>(s.base, "/api/optimize", {
      body: optimizeBody({ formationIds: ["4-4-2"] }),
    });
    expect(no.status).toBe(400);
    expect(no.body.error).toMatch(/unverified/);
    const yes = await runJob(optimizeBody({ formationIds: ["4-4-2"], allowUnverified: true }));
    expect(yes.state).toBe("finished");
    expect(yes.result?.lineups[0]?.notes.join(" ")).toMatch(/not verified/);
  }, 60_000);

  it("returns 409 while a job is running and supports cancellation", async () => {
    const start = await api<JobDto>(s.base, "/api/optimize", {
      body: optimizeBody({ timeLimitMs: 30_000, count: 5, minChemistry: 33 }),
    });
    const busy = await api(s.base, "/api/optimize", { body: optimizeBody() });
    expect(busy.status).toBe(409);
    const c = await api<JobDto>(s.base, `/api/jobs/${start.body.id}/cancel`, { body: {} });
    expect(c.status).toBe(200);
    expect(c.body.cancelRequested).toBe(true);
    const done = await until(async () => {
      const r = await api<JobDto>(s.base, `/api/jobs/${start.body.id}`);
      return ["cancelled", "finished", "terminated"].includes(r.body.state) ? r.body : undefined;
    });
    expect(["cancelled", "finished"]).toContain(done.state);
    if (done.result && done.state === "cancelled") expect(done.result.cancelled).toBe(true);
  }, 60_000);

  it("validates optimize requests strictly", async () => {
    const cases: unknown[] = [
      {},
      { ...optimizeBody(), extra: true },
      optimizeBody({ timeLimitMs: 500 }),
      optimizeBody({ minChemistry: 34 }),
      optimizeBody({ count: 0 }),
      optimizeBody({ profileId: "unknown" }),
      optimizeBody({ formationIds: ["9-9-9"] }),
      optimizeBody({ snapshotId: "../../x" }),
    ];
    for (const body of cases) {
      const r = await api(s.base, "/api/optimize", { body });
      expect(r.status, JSON.stringify(body).slice(0, 80)).toBe(400);
    }
    expect((await api(s.base, "/api/jobs/zzzz")).status).toBe(400);
    expect((await api(s.base, "/api/jobs/0123456789abcdef")).status).toBe(404);
  });
});

describe("partial clubs, warnings and saved squads", () => {
  let jobId = "";
  let squad: SavedSquadDto;

  it("warns about incomplete inventories", async () => {
    await api(s.base, "/api/import", { body: importBody({ size: 60 }, 80) });
    const club = await api<ClubDto>(s.base, "/api/club");
    // The default view prefers the latest complete snapshot.
    expect(club.body.snapshot.complete).toBe(true);
    const snaps = (await api<SnapshotsDto>(s.base, "/api/snapshots")).body.snapshots;
    const partial = snaps.find((x) => x.completeness.status === "partial");
    expect(partial).toBeDefined();
    const job = await runJob(optimizeBody({ snapshotId: partial?.id ?? null, count: 1 }));
    expect(job.result?.club.complete).toBe(false);
    expect(job.result?.warnings.join(" ")).toMatch(/incomplete/);
  }, 60_000);

  it("saves, lists, reopens, exports and deletes squads", async () => {
    const job = await runJob(optimizeBody({ count: 1 }));
    jobId = job.id;
    const saved = await api<SavedSquadDto>(s.base, "/api/squads", {
      body: { name: "Weekend League XI", resultId: jobId, rank: 1 },
    });
    expect(saved.status).toBe(201);
    squad = saved.body;
    expect(squad.settings.formationIds).toEqual(["4-3-3"]);
    expect(squad.ruleset.version).toBeTruthy();
    expect(squad.presence.removed).toEqual([]);
    const list = await api<SavedSquadSummaryDto[]>(s.base, "/api/squads");
    expect(list.body.map((x) => x.id)).toContain(squad.id);
    const reopened = await api<SavedSquadDto>(s.base, `/api/squads/${squad.id}`);
    expect(reopened.body.lineup.slots).toEqual(squad.lineup.slots);
    const text = await api<string>(s.base, `/api/squads/${squad.id}/export`);
    expect(text.headers.get("content-type")).toMatch(/text\/plain/);
    expect(text.body).toMatch(/Squad: Weekend League XI/);
    expect(text.body).toMatch(/Chemistry \d+\/33/);
    for (const bad of [
      { name: "", resultId: jobId, rank: 1 },
      { name: "<script>", resultId: jobId, rank: 1 },
    ]) {
      expect((await api(s.base, "/api/squads", { body: bad })).status).toBe(400);
    }
    expect(
      (await api(s.base, "/api/squads", { body: { name: "x", resultId: jobId, rank: 4 } })).status,
    ).toBe(404);
  }, 60_000);

  it("distinguishes cards missing from a complete snapshot from a partial one", async () => {
    const xi = new Set(squad.lineup.slots.map((x) => x.itemId));
    const doc = JSON.parse(importBody({ size: 60 }).content) as { itemData: { id: number }[] };
    const dropped = squad.lineup.slots[0]?.itemId;
    const without = { itemData: doc.itemData.filter((i) => i.id !== dropped) };
    // A partial import missing the card: informational only.
    await api(s.base, "/api/import", {
      body: { fileName: "partial.json", content: JSON.stringify(without), expectedTotal: 80 },
    });
    let r = (await api<SavedSquadDto>(s.base, `/api/squads/${squad.id}`)).body;
    expect(r.presence.removed).toEqual([]);
    expect(r.presence.notSeenInLatestPartial).toEqual([dropped]);
    expect(r.presence.message).toMatch(/does not mean they were removed/);
    // A complete import missing the card: reported as removed.
    await api(s.base, "/api/import", {
      body: { fileName: "complete.json", content: JSON.stringify(without), expectedTotal: 59 },
    });
    r = (await api<SavedSquadDto>(s.base, `/api/squads/${squad.id}`)).body;
    expect(r.presence.removed).toEqual([dropped]);
    expect(xi.has(dropped ?? 0)).toBe(true);
  });

  it("deletes squads and rejects malformed IDs", async () => {
    expect((await api(s.base, `/api/squads/${squad.id}`, { method: "DELETE" })).status).toBe(204);
    expect((await api(s.base, `/api/squads/${squad.id}`)).status).toBe(404);
    expect((await api(s.base, "/api/squads/..%2f..%2fx")).status).toBe(404);
  });
});

describe("logging", () => {
  it("logs route patterns only, never IDs or bodies", () => {
    const all = s.logs.join("\n");
    expect(all).toMatch(/POST \/api\/optimize 202/);
    expect(all).not.toMatch(/3100000\d{3}/); // synthetic item IDs
    expect(all).not.toMatch(/itemData|Weekend League/);
    expect(all).not.toMatch(/\/api\/jobs\/[0-9a-f]{16}/);
  });
});
