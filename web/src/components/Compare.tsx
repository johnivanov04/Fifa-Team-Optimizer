/**
 * Comparisons: run objective, tactical-profile or scoring-mode variants (one
 * at a time; the server allows one job), then compare any two lineups in detail.
 *
 * Objectives share one scoring model, so their scores are comparable.
 * Tactical profiles and scoring modes use different scoring models, so their
 * positional scores and objectives are never compared directly; scoring modes
 * add a cross-evaluation matrix that scores every XI under every mode.
 */
import { useMemo, useRef, useState } from "react";
import { api, errorText } from "../api.js";
import {
  comparisonContext,
  objectiveVariants,
  patchComparison,
  type CompareSide,
  type ComparisonKind,
} from "../lib/compare.js";
import { dateTime, fmt1, fmt2, fmt3, OBJECTIVE_LABEL } from "../lib/format.js";
import { follow, toRequest } from "../lib/jobs.js";
import { useStore } from "../store.js";
import type { ClubCardDto, OptimizeRequestDto, ResultRecordDto } from "../types.js";
import { CrossEvaluation } from "./CrossEvaluation.js";
import { ChemistryFrontier } from "./ChemistryFrontier.js";
import { frontierVariants } from "../lib/frontier.js";
import { STYLE_POLICY_LABEL } from "../lib/format.js";
import { LineupDiff } from "./LineupDiff.js";
import { Badge, Banner, Panel, Segmented, Spinner } from "./ui.js";

type Kind = ComparisonKind;

const KIND_LABEL: Record<Kind, string> = {
  objectives: "Objectives",
  profiles: "Tactical profiles",
  modes: "Scoring modes",
  frontier: "Chemistry vs quality",
};

interface Run {
  readonly key: string;
  readonly label: string;
  readonly state: "waiting" | "running" | "done" | "error";
  readonly record: ResultRecordDto | null;
  readonly error: string | null;
}

/**
 * One comparison run. Each kind keeps its own (kind, inputs, scoring context,
 * job and results), so a tab only ever shows the comparison of that kind.
 */
interface Comparison {
  /** Unique per run: late updates from an earlier run are ignored. */
  readonly id: number;
  readonly kind: Kind;
  readonly startedAt: string;
  /** The fixed inputs and scoring context it ran with. */
  readonly context: string;
  readonly runs: readonly Run[];
  readonly running: boolean;
  readonly aKey: string;
  readonly bKey: string;
}

export interface Candidate {
  readonly key: string;
  readonly side: CompareSide;
}

export function candidatesOf(record: ResultRecordDto, prefix: string): Candidate[] {
  const out: Candidate[] = [];
  const base = {
    profileId: record.profile.id,
    profileVersion: record.profile.version,
    profileName: record.profile.name,
    objective: record.settings.objective,
    chemistryWeight: record.settings.chemistryWeight,
    scoringMode: record.scoring.mode,
    scoringReferenceId: record.scoring.reference?.id ?? null,
    chemistryStylesId: record.scoring.chemistryStyles?.id ?? null,
    stylePolicy: record.scoring.stylePolicy ?? "equipped",
  };
  for (const l of record.lineups) {
    const tag = record.lineups.length > 1 ? ` #${String(l.rank)}` : "";
    out.push({
      key: `${record.id}:${String(l.rank)}:o`,
      side: { ...base, label: `${prefix}${tag}`, lineup: l.original },
    });
    if (l.edited)
      out.push({
        key: `${record.id}:${String(l.rank)}:e`,
        side: { ...base, label: `${prefix}${tag} (edited)`, lineup: l.edited },
      });
  }
  return out;
}

export function Compare({
  disabled,
  record,
}: {
  disabled: boolean;
  record: ResultRecordDto | null;
}) {
  const { settings, prefs, snapshotId, meta, refreshResults, status } = useStore();
  const [kind, setKind] = useState<Kind>("objectives");
  const [byKind, setByKind] = useState<Partial<Record<Kind, Comparison>>>({});
  /** The kind whose comparison is running (the server runs one job at a time). */
  const [activeKind, setActiveKind] = useState<Kind | null>(null);
  const [errors, setErrors] = useState<Partial<Record<Kind, string>>>({});
  const stop = useRef(false);
  const stopped = () => stop.current;
  const currentJob = useRef<string | null>(null);
  const nextId = useRef(1);

  const profileName =
    meta?.profiles.find((p) => p.id === settings.profileId)?.name ?? settings.profileId;
  const contextOf = (k: Kind) => comparisonContext(k, { ...settings, profileName });
  const shown = byKind[kind] ?? null;
  const runs = shown?.runs ?? [];
  const running = shown?.running ?? false;
  const error = errors[kind] ?? null;
  const aKey = shown?.aKey ?? "";
  const bKey = shown?.bKey ?? "";
  const setPair = (key: "aKey" | "bKey", value: string) => {
    if (!shown) return;
    setByKind((all) => patchComparison(all, kind, shown.id, (c) => ({ ...c, [key]: value })));
  };

  const variants = useMemo((): {
    key: string;
    label: string;
    patch: Partial<OptimizeRequestDto>;
  }[] => {
    if (kind === "objectives")
      return objectiveVariants(status?.chemistryStyles != null, settings.chemistryWeight).map(
        (patch) => ({ key: patch.objective, label: OBJECTIVE_LABEL[patch.objective], patch }),
      );
    if (kind === "frontier")
      return frontierVariants().map((v) => ({
        key: v.key,
        label: `${STYLE_POLICY_LABEL[v.policy]} · min ${v.minChemistry === 0 ? "none" : String(v.minChemistry)}`,
        patch: v.patch,
      }));
    if (kind === "modes")
      return (meta?.scoringModes ?? []).map((m) => ({
        key: m.id,
        label: m.name,
        patch: { scoringMode: m.id },
      }));
    return (meta?.profiles ?? []).map((p) => ({
      key: p.id,
      label: p.name,
      patch: { profileId: p.id },
    }));
  }, [kind, meta, status, settings.chemistryWeight]);

  const run = async () => {
    if (!prefs || activeKind !== null) return;
    // Everything below belongs to this run: its kind, variants and id.
    const runKind = kind;
    const runVariants = variants;
    const base = toRequest({ ...settings, count: 1 }, prefs, snapshotId, {
      purpose: "comparison",
    });
    if (typeof base === "string") {
      setErrors((e) => ({ ...e, [runKind]: base }));
      return;
    }
    setErrors((e) => ({ ...e, [runKind]: undefined }));
    stop.current = false;
    const id = nextId.current++;
    const out: Run[] = runVariants.map((v) => ({
      key: v.key,
      label: v.label,
      state: "waiting",
      record: null,
      error: null,
    }));
    const update = (patch: (c: Comparison) => Comparison) => {
      setByKind((all) => patchComparison(all, runKind, id, patch));
    };
    const setRuns = (r: Run[]) => {
      update((c) => ({ ...c, runs: r }));
    };
    setActiveKind(runKind);
    setByKind((all) => ({
      ...all,
      [runKind]: {
        id,
        kind: runKind,
        startedAt: new Date().toISOString(),
        context: contextOf(runKind),
        runs: [...out],
        running: true,
        aKey: "",
        bKey: "",
      },
    }));
    for (const [i, v] of runVariants.entries()) {
      if (stopped()) break;
      out[i] = { key: v.key, label: v.label, state: "running", record: null, error: null };
      setRuns([...out]);
      try {
        const j = await api.optimize({ ...base, ...v.patch });
        currentJob.current = j.id;
        const final = await follow(
          j.id,
          () => undefined,
          () => currentJob.current === j.id,
        );
        const rec = final?.result ? await api.result(final.id) : null;
        out[i] = {
          key: v.key,
          label: v.label,
          state: rec ? "done" : "error",
          record: rec,
          error: rec ? null : (final?.error ?? "Stopped before any lineup was found."),
        };
      } catch (err) {
        out[i] = {
          key: v.key,
          label: v.label,
          state: "error",
          record: null,
          error: errorText(err),
        };
      }
      setRuns([...out]);
    }
    currentJob.current = null;
    const done = out.filter((r) => r.record?.lineups[0]);
    const [first, second] = done;
    update((c) => ({
      ...c,
      running: false,
      ...(first?.record && second?.record
        ? { aKey: `${first.record.id}:1:o`, bKey: `${second.record.id}:1:o` }
        : {}),
    }));
    setActiveKind(null);
    void refreshResults();
  };

  const cancel = () => {
    stop.current = true;
    const id = currentJob.current;
    if (id !== null) void api.cancel(id).catch(() => undefined);
  };

  const candidates = useMemo(() => {
    const list: Candidate[] = record ? candidatesOf(record, "Current result") : [];
    for (const r of runs) if (r.record) list.push(...candidatesOf(r.record, r.label));
    return list;
  }, [record, runs]);
  const cards = useMemo(() => {
    const all: Record<string, ClubCardDto> = { ...(record?.cards ?? {}) };
    for (const r of runs) Object.assign(all, r.record?.cards ?? {});
    return all;
  }, [record, runs]);
  const a = candidates.find((c) => c.key === aKey);
  const b = candidates.find((c) => c.key === bKey);
  const shownKind: Kind = kind;
  const ownScale = shownKind !== "objectives";
  const settingsChanged = shown !== null && !running && shown.context !== contextOf(kind);
  const firstIds = new Set(
    runs.find((r) => r.record)?.record?.lineups[0]?.original.slots.map((s) => s.itemId) ?? [],
  );

  return (
    <Panel
      title="Compare"
      actions={
        <Segmented
          label="What to run"
          value={kind}
          onChange={setKind}
          options={[
            { value: "objectives", label: "Objectives" },
            { value: "profiles", label: "Tactical profiles" },
            { value: "modes", label: "Scoring modes" },
            ...(status?.chemistryStyles
              ? [{ value: "frontier" as const, label: "Chemistry vs quality" }]
              : []),
          ]}
        />
      }
    >
      <p className="muted small">
        {kind === "objectives"
          ? `Runs balanced, maximum-quality and maximum-chemistry${status?.chemistryStyles ? " and experimental chemistry-adjusted" : ""} searches with your other settings (one lineup each).`
          : kind === "modes"
            ? "Runs one search per scoring mode with your other settings, then scores every recommended XI under every mode."
            : kind === "frontier"
              ? "Experimental: runs the chemistry-adjusted objective at minimum chemistry none, 26, 28, 30, 31, 32 and 33, with equipped and with optimized styles, using your other settings."
              : "Runs one balanced search per tactical profile. Each profile scores players with its own weights."}{" "}
        Comparison runs are kept but do not replace your main result.
      </p>
      {shown && (
        <p className="muted small" aria-label="Comparison inputs">
          {running ? "Running" : "Ran"} {dateTime(shown.startedAt)} with {shown.context}.
          {settingsChanged && " Your settings have changed since; run again to compare with them."}
        </p>
      )}
      <div className="row">
        {activeKind !== null && activeKind !== kind ? (
          <>
            <button type="button" className="btn" disabled>
              Run comparison ({variants.length} searches)
            </button>
            <span className="muted small" role="status">
              The {KIND_LABEL[activeKind]} comparison is running; one search runs at a time.
            </span>
          </>
        ) : running ? (
          <>
            <Spinner label="Comparing…" />
            <button type="button" className="btn btn-bad" onClick={cancel}>
              Stop
            </button>
          </>
        ) : (
          <button
            type="button"
            className="btn"
            onClick={() => void run()}
            disabled={disabled || !prefs}
          >
            Run comparison ({variants.length} searches)
          </button>
        )}
      </div>
      {error !== null && (
        <Banner tone="bad" title="Cannot compare">
          {error}
        </Banner>
      )}
      {shownKind === "frontier" && runs.length > 0 && (
        <ChemistryFrontier
          runs={runs.map((r) => ({ key: r.key, record: r.record, state: r.state }))}
        />
      )}
      {shownKind !== "frontier" && runs.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <caption className="sr-only">Comparison runs</caption>
            <thead>
              <tr>
                <th scope="col">
                  {shownKind === "profiles"
                    ? "Profile"
                    : shownKind === "modes"
                      ? "Scoring mode"
                      : "Objective"}
                </th>
                <th scope="col" className="num">
                  Chemistry
                </th>
                <th scope="col" className="num">
                  Avg OVR
                </th>
                <th scope="col" className="num">
                  {ownScale ? "Avg score (own scale)" : "Avg score"}
                </th>
                {shownKind === "objectives" && (
                  <th scope="col" className="num">
                    Balanced value (w=5)
                  </th>
                )}
                <th scope="col" className="num">
                  Shared with first
                </th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {runs.map((r) => {
                const l = r.record?.lineups[0]?.original;
                const avgOvr = l
                  ? l.slots.reduce((n, x) => n + x.rating, 0) / l.slots.length
                  : null;
                const status = r.record?.result.status;
                return (
                  <tr key={r.key}>
                    <th scope="row">{r.label}</th>
                    <td className="num">{l ? `${String(l.chemistry)}/33` : "—"}</td>
                    <td className="num">{avgOvr === null ? "—" : fmt1(avgOvr)}</td>
                    <td className={`num${ownScale ? " muted" : ""}`}>
                      {l ? fmt2(l.meanPositionalScore) : "—"}
                    </td>
                    {shownKind === "objectives" && (
                      <td className="num">
                        {l ? fmt3(l.meanPositionalScore + (5 * l.chemistry) / 33) : "—"}
                      </td>
                    )}
                    <td className="num">
                      {l
                        ? `${String(l.slots.filter((x) => firstIds.has(x.itemId)).length)}/11`
                        : "—"}
                    </td>
                    <td>
                      {r.state === "waiting" && <span className="muted">Waiting</span>}
                      {r.state === "running" && <span className="muted">Searching…</span>}
                      {r.state === "error" && (
                        <Badge tone="bad" title={r.error ?? "No lineup"}>
                          No lineup
                        </Badge>
                      )}
                      {r.state === "done" && status && (
                        <Badge
                          tone={
                            status === "optimal" ? "green" : status === "feasible" ? "warn" : "bad"
                          }
                        >
                          {status === "infeasible" ? "no lineup possible" : status}
                        </Badge>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {shownKind === "profiles" && runs.length > 0 && (
        <p className="muted small">
          Profiles use different scoring models, so scores are shown on each profile's own scale and
          are not compared.
        </p>
      )}
      {shownKind === "modes" && !running && runs.some((r) => r.record) && (
        <CrossEvaluation
          runs={runs.flatMap((r) =>
            r.record ? [{ mode: r.record.scoring.mode, label: r.label, record: r.record }] : [],
          )}
          modes={meta?.scoringModes ?? []}
          cards={cards}
        />
      )}

      {candidates.length >= 2 && (
        <section className="pair" aria-label="Compare two lineups">
          <h3 className="detail-h">Compare two lineups</h3>
          <div className="grid-2">
            <label className="field">
              <span>Lineup A</span>
              <select
                value={aKey}
                onChange={(e) => {
                  setPair("aKey", e.target.value);
                }}
              >
                <option value="">Choose…</option>
                {candidates.map((c) => (
                  <option key={c.key} value={c.key}>
                    {c.side.label} · {c.side.lineup.chemistry}/33
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Lineup B</span>
              <select
                value={bKey}
                onChange={(e) => {
                  setPair("bKey", e.target.value);
                }}
              >
                <option value="">Choose…</option>
                {candidates.map((c) => (
                  <option key={c.key} value={c.key}>
                    {c.side.label} · {c.side.lineup.chemistry}/33
                  </option>
                ))}
              </select>
            </label>
          </div>
          {a && b && a.key !== b.key ? (
            <LineupDiff a={a.side} b={b.side} cards={cards} />
          ) : (
            <p className="muted small">Choose two different lineups.</p>
          )}
        </section>
      )}
    </Panel>
  );
}
