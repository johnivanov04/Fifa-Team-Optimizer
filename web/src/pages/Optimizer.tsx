/**
 * Squad Builder (route #/optimizer): settings (primary controls, Advanced,
 * Experimental), execution with real progress and cancellation, the
 * (persisted) result with interactive editing, saving, and comparisons.
 */
import { useEffect, useId, useMemo, useState } from "react";
import { api, errorText } from "../api.js";
import { Compare } from "../components/Compare.js";
import { LineupView, type EditingApi, type LineupSource } from "../components/LineupView.js";
import { ManagerPicker } from "../components/ManagerPicker.js";
import { displayName, pitchName } from "../components/PlayerCard.js";
import { ScoringModeSelect } from "../components/ScoreBreakdown.js";
import { Badge, Banner, Empty, Panel, Segmented, Spinner } from "../components/ui.js";
import {
  dateTime,
  fmt3,
  jobStateLabel,
  resultLabel,
  SCORING_MODE_LABEL,
  STYLE_POLICY_LABEL,
  seconds,
} from "../lib/format.js";
import {
  budgetFor,
  currentSettingsRequest,
  follow,
  keepChangesRequest,
  locksFor,
  longerBudget,
  TERMINAL,
  toRequest,
} from "../lib/jobs.js";
import { managerChoices } from "../lib/labels.js";
import { DEFAULT_SETTINGS, useStore, type OptimizerSettings, type Page } from "../store.js";
import type { JobDto, OptimizeRequestDto, ResultRecordDto } from "../types.js";

let currentJobToken = 0;

/** The optimizer's own incomplete-club warning, shown once at the top of the page instead. */
const INCOMPLETE_WARNING = /club data is incomplete/i;

/** Phones show the result first; this jumps back to the settings form. */
function editSettings(): void {
  const form = document.getElementById("squad-settings");
  form?.scrollIntoView({ behavior: "smooth", block: "start" });
  form?.querySelector<HTMLElement>("select, input")?.focus({ preventScroll: true });
}

const EDIT_SETTINGS = (
  <button type="button" className="btn btn-sm edit-settings" onClick={editSettings}>
    Edit settings
  </button>
);

const GOAL_HELP: Record<OptimizerSettings["objective"], string> = {
  balanced: "Strong players in their best positions, with chemistry counted too.",
  quality: "The strongest positional fit for every slot; chemistry is ignored.",
  "chemistry-first": "As much team chemistry as possible, then the strongest players.",
  "chemistry-adjusted":
    "Experimental: set in Experimental options below. Switch back to a standard goal there.",
};

/** Playing styles in plain words; profiles without one fall back to their own description. */
const PLAYING_STYLE_HELP: Readonly<Record<string, string>> = {
  balanced: "No emphasis: each position weighs its usual attributes.",
  counter:
    "Favours pace and dribbling for quick attacks; passing and physical count a little less.",
  possession: "Favours passing and dribbling; pace and physical count less.",
  defensive: "Favours defending and physical strength; shooting and dribbling count less.",
};

export function Optimizer({ go }: { go: (p: Page) => void }) {
  const store = useStore();
  const {
    status,
    settings: s,
    setSettings,
    meta,
    prefs,
    club,
    job,
    setJob,
    record,
    setRecord,
    notify,
    snapshotId,
    refreshResults,
  } = store;
  const [error, setError] = useState<string | null>(null);
  const [rank, setRank] = useState(1);
  const [starting, setStarting] = useState(false);
  const ids = {
    formation: useId(),
    goal: useId(),
    profile: useId(),
    count: useId(),
    weight: useId(),
    minChem: useId(),
  };
  const adjusted = s.objective === "chemistry-adjusted";
  const experimental = adjusted || s.scoringMode !== "baseline";
  // Experimental options start collapsed, and open whenever one is in use.
  const [experimentalOpen, setExperimentalOpen] = useState(experimental);
  useEffect(() => {
    if (experimental) setExperimentalOpen(true);
  }, [experimental]);

  const set = <K extends keyof OptimizerSettings>(k: K, v: OptimizerSettings[K]) => {
    setSettings((x) => ({ ...x, [k]: v }));
  };
  const running = job !== null && !TERMINAL.has(job.state);
  const formations = (meta?.formations ?? []).filter(
    (f) => s.allowUnverified || f.verification === "verified",
  );
  const formation = meta?.formations.find((f) => f.id === s.formationIds[0]);
  const budgets = prefs?.budgets ?? { quick: 3000, standard: 10000, thorough: 30000 };
  const choices = useMemo(() => managerChoices(club?.cards ?? []), [club]);
  const settingsSummary = [
    `${String(prefs?.locked.length ?? 0)} locked`,
    `${String(prefs?.excluded.length ?? 0)} excluded`,
    s.includeActiveLoans ? "loans included" : "loans excluded",
  ].join(" · ");
  const savedLocks = prefs ? locksFor(s, prefs) : [];
  const byId = new Map((club?.cards ?? []).map((c) => [c.itemId, c]));

  const start = async (req: OptimizeRequestDto) => {
    setError(null);
    setStarting(true);
    const token = ++currentJobToken;
    try {
      const j = await api.optimize(req);
      setJob(j);
      const final = await follow(j.id, setJob, () => token === currentJobToken);
      if (final?.result) {
        setRecord(await api.result(final.id));
        setRank(1);
        void refreshResults();
      }
      if (final?.state === "finished") notify("good", "Optimization finished.");
      if (final?.state === "terminated") notify("warn", "The solver was stopped and restarted.");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setStarting(false);
    }
  };

  const run = () => {
    if (!prefs) return;
    const req = toRequest(s, prefs, snapshotId);
    if (typeof req === "string") {
      setError(req);
      return;
    }
    void start(req);
  };

  const cancel = () => {
    if (!job) return;
    api.cancel(job.id).then(setJob, (err: unknown) => {
      setError(errorText(err));
    });
  };

  const unlock = (slotId: string) => {
    store
      .updatePrefs((p) => ({
        ...p,
        positionLocks: p.positionLocks.filter(
          (x) => !(x.formationId === s.formationIds[0] && x.slotId === slotId),
        ),
      }))
      .catch((err: unknown) => {
        notify("bad", errorText(err));
      });
  };

  if (!club) {
    return (
      <div className="page">
        <h1 className="page-title">Squad Builder</h1>
        <Panel>
          <Empty title="Import a club first">
            <p className="muted">The Squad Builder works on your imported cards.</p>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                go("club");
              }}
            >
              Go to My Club
            </button>
          </Empty>
        </Panel>
      </div>
    );
  }

  return (
    <div className="page">
      <div className="page-head">
        <h1 className="page-title">Squad Builder</h1>
        <span className="muted small">
          {club.snapshot.playerCount} cards ·{" "}
          {club.snapshot.complete ? (
            "complete club"
          ) : (
            <Badge tone="warn" title="Only imported cards are considered; a better XI may exist.">
              Incomplete inventory
            </Badge>
          )}
        </span>
      </div>
      <div className={record || job ? "opt-layout has-result" : "opt-layout"}>
        <Panel title="Settings" className="opt-config" id="squad-settings">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              run();
            }}
          >
            <label className="field" htmlFor={ids.formation}>
              <span>Formation</span>
              <select
                id={ids.formation}
                value={s.formationIds[0] ?? ""}
                onChange={(e) => {
                  set("formationIds", [e.target.value]);
                }}
              >
                {formations.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.id}
                    {f.verification === "verified" ? "" : " (layout unverified)"}
                  </option>
                ))}
              </select>
            </label>
            {formation && formation.verification !== "verified" && (
              <Banner tone="warn" title={`${formation.id} layout is ${formation.verification}`}>
                {formation.notes ?? "This slot layout has not been verified in-game."}
              </Banner>
            )}
            <label className="field" htmlFor={ids.goal}>
              <span>Goal</span>
              <select
                id={ids.goal}
                value={s.objective}
                disabled={adjusted}
                aria-describedby={`${ids.goal}-help`}
                onChange={(e) => {
                  set("objective", e.target.value as OptimizerSettings["objective"]);
                }}
              >
                <option value="balanced">Balanced: quality and chemistry</option>
                <option value="quality">Best individual quality</option>
                <option value="chemistry-first">Highest chemistry</option>
                {adjusted && (
                  <option value="chemistry-adjusted">Chemistry-adjusted (experimental)</option>
                )}
              </select>
              <span id={`${ids.goal}-help`} className="muted small">
                {GOAL_HELP[s.objective]}
              </span>
            </label>
            <label className="field" htmlFor={ids.profile}>
              <span>Playing style</span>
              <select
                id={ids.profile}
                value={s.profileId}
                aria-describedby={`${ids.profile}-help`}
                onChange={(e) => {
                  set("profileId", e.target.value);
                }}
              >
                {(meta?.profiles ?? []).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              <span id={`${ids.profile}-help`} className="muted small">
                {PLAYING_STYLE_HELP[s.profileId] ??
                  meta?.profiles.find((p) => p.id === s.profileId)?.description}
              </span>
            </label>
            <label className="field" htmlFor={ids.minChem}>
              <span>Minimum team chemistry</span>
              <input
                id={ids.minChem}
                type="number"
                min={0}
                max={33}
                value={s.minChemistry}
                aria-describedby={`${ids.minChem}-help`}
                onChange={(e) => {
                  set("minChemistry", Number(e.target.value));
                }}
              />
              <span id={`${ids.minChem}-help`} className="muted small">
                0 = no minimum, 33 = full chemistry. Never relaxed: if no XI from your cards reaches
                it, the result says so.
              </span>
            </label>
            <fieldset className="fieldset">
              <legend>Manager (optional)</legend>
              <div className="grid-2">
                <ManagerPicker
                  label="Nation"
                  value={s.managerNation}
                  choices={choices.nations}
                  onChange={(v) => {
                    set("managerNation", v);
                  }}
                />
                <ManagerPicker
                  label="League"
                  value={s.managerLeague}
                  choices={choices.leagues}
                  onChange={(v) => {
                    set("managerLeague", v);
                  }}
                />
              </div>
              <p className="muted small">
                Nations and leagues with a known name in your club. Others can be entered by ID
                under Advanced settings.
              </p>
            </fieldset>

            <details className="advanced">
              <summary>Advanced settings</summary>
              <div className="field">
                <span>Search time</span>
                <Segmented
                  label="Search duration"
                  value={s.mode}
                  onChange={(v) => {
                    set("mode", v);
                  }}
                  options={[
                    { value: "quick", label: `Quick ${seconds(budgets.quick)}` },
                    { value: "standard", label: `Standard ${seconds(budgets.standard)}` },
                    { value: "thorough", label: `Thorough ${seconds(budgets.thorough)}` },
                    { value: "custom", label: "Custom" },
                  ]}
                />
                <span className="muted small">
                  Longer searches can prove that no better XI exists; the result says whether they
                  did.
                </span>
              </div>
              {s.mode === "custom" && (
                <label className="field">
                  <span>Duration (seconds, 1–120)</span>
                  <input
                    type="number"
                    min={1}
                    max={120}
                    value={s.customSeconds}
                    onChange={(e) => {
                      set("customSeconds", Number(e.target.value));
                    }}
                  />
                </label>
              )}
              <label className="field" htmlFor={ids.count}>
                <span>Number of lineups</span>
                <input
                  id={ids.count}
                  type="number"
                  min={1}
                  max={5}
                  value={s.count}
                  onChange={(e) => {
                    set("count", Number(e.target.value));
                  }}
                />
              </label>
              <label className="field" htmlFor={ids.weight}>
                <span>Chemistry weight {s.objective !== "balanced" && "(balanced goal only)"}</span>
                <input
                  id={ids.weight}
                  type="number"
                  min={0}
                  max={100}
                  step={0.5}
                  disabled={s.objective !== "balanced"}
                  aria-describedby={`${ids.weight}-help`}
                  value={s.chemistryWeight}
                  onChange={(e) => {
                    set("chemistryWeight", Number(e.target.value));
                  }}
                />
                <span id={`${ids.weight}-help`} className="muted small">
                  How much each chemistry point counts against positional quality (default 5).
                </span>
              </label>
              <label className="check">
                <input
                  type="checkbox"
                  checked={s.includeActiveLoans}
                  onChange={(e) => {
                    set("includeActiveLoans", e.target.checked);
                  }}
                />
                Include active loan cards
              </label>
              <label className="check">
                <input
                  type="checkbox"
                  checked={s.strictChemistry}
                  onChange={(e) => {
                    set("strictChemistry", e.target.checked);
                  }}
                />
                Only cards with a declared classification
              </label>
              <label className="check">
                <input
                  type="checkbox"
                  checked={s.allowUnverified}
                  onChange={(e) => {
                    const on = e.target.checked;
                    setSettings((x) => ({
                      ...x,
                      allowUnverified: on,
                      formationIds: on ? x.formationIds : ["4-3-3"],
                    }));
                  }}
                />
                Allow formations with unverified layouts
              </label>
              <fieldset className="fieldset">
                <legend>Manager by ID</legend>
                <div className="grid-2">
                  <label className="field">
                    <span>Nation ID</span>
                    <input
                      inputMode="numeric"
                      value={s.managerNation}
                      onChange={(e) => {
                        set("managerNation", e.target.value);
                      }}
                    />
                  </label>
                  <label className="field">
                    <span>League ID</span>
                    <input
                      inputMode="numeric"
                      value={s.managerLeague}
                      onChange={(e) => {
                        set("managerLeague", e.target.value);
                      }}
                    />
                  </label>
                </div>
                <p className="muted small">For nations or leagues without a known name.</p>
              </fieldset>
              <fieldset className="fieldset">
                <legend>Locks and exclusions</legend>
                <p className="muted small">
                  {prefs?.locked.length ?? 0} locked into every XI · {prefs?.excluded.length ?? 0}{" "}
                  excluded (set from a player&apos;s details in My Club).
                </p>
                <p className="small">Slot locks for {s.formationIds[0]}:</p>
                {savedLocks.length === 0 ? (
                  <p className="muted small">
                    None. Lock a player from the pitch: click the player, then “Lock to slot”.
                  </p>
                ) : (
                  <ul className="plain-list">
                    {savedLocks.map((l) => {
                      const c = byId.get(l.itemId);
                      return (
                        <li key={l.slotId} className="row">
                          <span>
                            {l.slotId}: {c ? pitchName(c) : l.itemId}
                          </span>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            onClick={() => {
                              unlock(l.slotId);
                            }}
                          >
                            Unlock
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </fieldset>
            </details>

            <details
              className="advanced experimental"
              open={experimentalOpen}
              onToggle={(e) => {
                setExperimentalOpen(e.currentTarget.open);
              }}
            >
              <summary>
                Experimental options {experimental && <Badge tone="warn">on</Badge>}
              </summary>
              <p className="muted small">
                These rely on provider data and inferred mappings that have not been verified
                in-game. The defaults (standard scoring, a standard goal) use none of them.
              </p>
              <ScoringModeSelect
                id="optimizer-scoring-mode"
                value={s.scoringMode}
                modes={meta?.scoringModes ?? []}
                onChange={(m) => {
                  set("scoringMode", m);
                }}
              />
              {status?.chemistryStyles ? (
                <div className="field">
                  <span>Chemistry styles in scores</span>
                  <Segmented
                    label="Objective type"
                    value={adjusted ? "adjusted" : "standard"}
                    onChange={(v) => {
                      set("objective", v === "adjusted" ? "chemistry-adjusted" : "balanced");
                    }}
                    options={[
                      {
                        value: "standard",
                        label: "Standard goal",
                        hint: "Use the goal chosen above (default)",
                      },
                      {
                        value: "adjusted",
                        label: "Chem-adjusted",
                        hint: "Each player's score includes their chemistry style's boosts at their own chemistry",
                      },
                    ]}
                  />
                </div>
              ) : (
                <p className="muted small">
                  Chemistry-adjusted scoring needs a local chemistry-style table (not set up).
                </p>
              )}
              {adjusted && (
                <p className="muted small" role="note">
                  <Badge tone="warn">Experimental</Badge> Scores include chemistry-style boosts from
                  a provider table, not verified in-game. Chemistry counts only through those boosts
                  (no chemistry weight); the minimum chemistry still applies. Its numbers are not
                  comparable with other goals.
                </p>
              )}
              {adjusted && (
                <div className="field">
                  <span>Chemistry styles</span>
                  <Segmented
                    label="Chemistry-style policy"
                    value={s.stylePolicy}
                    onChange={(v) => {
                      set("stylePolicy", v);
                    }}
                    options={[
                      {
                        value: "equipped",
                        label: "Use equipped styles",
                        hint: "Each player keeps the chemistry style on the card (default)",
                      },
                      {
                        value: "optimize",
                        label: "Optimize styles",
                        hint: "Each player is scored with the best compatible style for their slot and chemistry",
                      },
                    ]}
                  />
                  {s.stylePolicy === "optimize" && (
                    <p className="muted small" role="note">
                      <Badge tone="warn">Hypothetical</Badge> Assumes you can apply any compatible
                      chemistry style (no prices or inventory). Your cards are not changed; the
                      result lists the style changes it assumes.
                    </p>
                  )}
                </div>
              )}
            </details>

            {error !== null && (
              <Banner tone="bad" title="Cannot build a squad">
                {error}
              </Banner>
            )}
            <div className="row">
              <button
                type="submit"
                className="btn btn-primary btn-lg"
                disabled={running || starting || !prefs}
              >
                {running ? "Building…" : "Generate XI"}
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => {
                  setSettings((x) => ({ ...DEFAULT_SETTINGS, customSeconds: x.customSeconds }));
                }}
                disabled={running}
              >
                Reset
              </button>
            </div>
            <p className="muted small">
              {settingsSummary} · search up to {seconds(prefs ? budgetFor(s, budgets) : 0)}
            </p>
          </form>
        </Panel>

        <div className="opt-results">
          {job && (running || job.state !== "finished") && (
            <JobStatus job={job} onCancel={cancel} />
          )}
          {record ? (
            <ResultPanel
              record={record}
              rank={Math.min(rank, Math.max(1, record.lineups.length))}
              setRank={setRank}
              disabled={running || starting}
              onRun={(req) => void start(req)}
              fromJob={job?.id === record.id}
            />
          ) : (
            !job && (
              <Panel>
                <Empty title="Ready when you are">
                  <p className="muted">
                    Choose a formation, goal and playing style, then Generate XI. The defaults
                    (4-3-3, balanced goal and playing style, no minimum chemistry, loans excluded)
                    work well for a first squad.
                  </p>
                </Empty>
              </Panel>
            )
          )}
          <Compare disabled={running || starting} record={record} />
        </div>
      </div>
    </div>
  );
}

function JobStatus({ job, onCancel }: { job: JobDto; onCancel: () => void }) {
  const running = !TERMINAL.has(job.state);
  const used = Math.min(1, job.elapsedMs / Math.max(1, job.budgetMs));
  return (
    <Panel className="jobstatus">
      <div className="jobstatus-row" aria-live="polite">
        {running ? (
          <Spinner label={jobStateLabel(job.state)} />
        ) : (
          <strong>{jobStateLabel(job.state)}</strong>
        )}
        <span className="muted small">
          {seconds(job.elapsedMs)} of {seconds(job.budgetMs)} budget
          {job.progress && ` · ${job.progress.nodes.toLocaleString()} nodes`}
          {job.progress?.incumbent != null && ` · best so far ${fmt3(job.progress.incumbent)}`}
        </span>
        {running && (
          <button
            type="button"
            className="btn btn-bad"
            onClick={onCancel}
            disabled={job.cancelRequested}
          >
            {job.cancelRequested ? "Stopping…" : "Cancel"}
          </button>
        )}
      </div>
      {running && (
        <div
          className="timebar"
          role="meter"
          aria-label="Time budget used"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(used * 100)}
        >
          <span style={{ width: `${String(used * 100)}%` }} />
        </div>
      )}
      {running && (
        <p className="muted small">
          Time used, not search progress: the search may finish early or use its full budget.
        </p>
      )}
      {job.error !== null && (
        <Banner tone="bad" title="The optimization did not complete">
          {job.error}
        </Banner>
      )}
      {job.state === "cancelled" && !job.result && (
        <p className="muted small">Stopped before any lineup was found.</p>
      )}
    </Panel>
  );
}

function ResultPanel({
  record,
  rank,
  setRank,
  disabled,
  onRun,
  fromJob,
}: {
  record: ResultRecordDto;
  rank: number;
  setRank: (n: number) => void;
  disabled: boolean;
  onRun: (req: OptimizeRequestDto) => void;
  fromJob: boolean;
}) {
  const { notify, setRecord, prefs } = useStore();
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState(false);
  const nameId = useId();
  const r = record.result;
  const entry = record.lineups[rank - 1];
  const source = useMemo<LineupSource>(
    () => ({
      snapshotId: record.snapshotId,
      settings: record.settings,
      profileName: record.profile.name,
      cards: record.cards,
      result: r,
      classifications: record.classifications,
    }),
    [record, r],
  );
  const editing = useMemo<EditingApi>(
    () => ({
      recordId: record.id,
      rank,
      apply: async (slotId, itemId) => {
        const next = await api.editResult(record.id, { rank, slotId, itemId });
        setRecord(next);
        const card = next.cards[String(itemId)];
        notify(
          "info",
          `${slotId} replaced by ${card ? displayName(card) : "the new card"}. Squad recalculated.`,
        );
      },
    }),
    [record.id, rank, setRecord, notify],
  );
  const budgets = prefs?.budgets ?? { quick: 3000, standard: 10000, thorough: 30000 };

  const label = resultLabel(r);
  const warnings = r.warnings.filter((w) => !INCOMPLETE_WARNING.test(w));
  const stale = record.snapshot.newerSnapshotAt;
  const adjustedRecord = record.settings.objective === "chemistry-adjusted";
  const experimentalRecord = adjustedRecord || record.scoring.mode !== "baseline";
  const header = (
    <>
      <p className="row small result-note" aria-label="Scoring used">
        <Badge tone={record.scoring.mode === "enhanced-experimental" ? "warn" : "neutral"}>
          Scoring: {SCORING_MODE_LABEL[record.scoring.mode]}
        </Badge>
        {adjustedRecord && (
          <>
            <Badge tone="warn">Chemistry-adjusted (experimental)</Badge>
            <Badge tone={record.scoring.stylePolicy === "optimize" ? "warn" : "neutral"}>
              {STYLE_POLICY_LABEL[record.scoring.stylePolicy ?? "equipped"]}
            </Badge>
          </>
        )}
        {!fromJob && <span className="muted">Saved result from {dateTime(record.savedAt)}</span>}
      </p>
      {experimentalRecord && (
        <p className="muted small result-note">
          Experimental:{" "}
          {record.scoring.mode === "enhanced-experimental"
            ? "PlayStyle points rest on inferred mappings. "
            : ""}
          {adjustedRecord
            ? "Chemistry-style boosts come from provider data, not verified in-game. "
            : ""}
          Its numbers are not comparable with standard results.
        </p>
      )}
      {stale !== null && (
        <Banner
          tone="warn"
          title="Based on an older import"
          action={
            <button
              type="button"
              className="btn"
              disabled={disabled}
              onClick={() => {
                onRun({ ...record.settings, snapshotId: null, purpose: "main" });
              }}
            >
              Re-run on latest
            </button>
          }
        >
          This result uses the import from{" "}
          {record.snapshot.createdAt ? dateTime(record.snapshot.createdAt) : "an earlier date"}; a
          newer import exists ({dateTime(stale)}).
        </Banner>
      )}
    </>
  );

  if (!entry) {
    const minChem = record.settings.minChemistry;
    const infeasibleChem = r.status === "infeasible" && minChem > 0;
    return (
      <Panel title="Recommended XI" actions={EDIT_SETTINGS}>
        {header}
        <Banner
          tone="bad"
          title={infeasibleChem ? `No XI reaches ${String(minChem)} chemistry` : label.text}
        >
          {infeasibleChem
            ? `The search completed: no lineup from these cards reaches ${String(minChem)}/33 chemistry under the current settings. The requirement was not relaxed. Try a lower minimum, include loans, or remove locks.`
            : label.detail}
          {r.problems.map((p) => (
            <div key={p}>{p}</div>
          ))}
        </Banner>
      </Panel>
    );
  }

  const lineup = entry.edited ?? entry.original;
  const edited = entry.edited !== null;
  const notOptimal = !edited && r.lineups.some((l) => l.optimality !== "optimal");
  const stoppedEarly =
    r.status !== "optimal" &&
    (r.cancelled || record.lineups.length < record.settings.count) &&
    !notOptimal;

  const act = (fn: () => Promise<ResultRecordDto>, done: string) => {
    setBusy(true);
    fn()
      .then((next) => {
        setRecord(next);
        notify("info", done);
      })
      .catch((err: unknown) => {
        notify("bad", errorText(err));
      })
      .finally(() => {
        setBusy(false);
      });
  };

  const reoptimize = () => {
    if (!prefs) return;
    onRun(keepChangesRequest(record.settings, lineup, prefs));
  };

  const save = () => {
    const n = name.trim();
    if (n === "") return;
    setSaving(true);
    api.saveSquad({ name: n, resultId: record.id, rank }).then(
      () => {
        notify("good", `Saved “${n}”${edited ? " (edited by hand)" : ""}.`);
        setName("");
        setSaving(false);
      },
      (err: unknown) => {
        notify("bad", errorText(err));
        setSaving(false);
      },
    );
  };

  return (
    <Panel title="Recommended XI" actions={EDIT_SETTINGS}>
      {header}
      {warnings.length > 0 && (
        <Banner tone="warn" title="Read before using this result">
          {warnings.map((w) => (
            <div key={w}>{w}</div>
          ))}
        </Banner>
      )}
      {notOptimal && (
        <Banner
          tone="info"
          title="Not proven optimal"
          action={
            <button
              type="button"
              className="btn"
              disabled={disabled}
              onClick={() => {
                onRun({
                  ...record.settings,
                  timeLimitMs: longerBudget(record.settings.timeLimitMs, budgets),
                  purpose: "main",
                });
              }}
            >
              Search longer
            </button>
          }
        >
          {label.detail}
        </Banner>
      )}
      {stoppedEarly && (
        <Banner
          tone="info"
          title="Search stopped early"
          action={
            <button
              type="button"
              className="btn"
              disabled={disabled}
              onClick={() => {
                onRun({
                  ...record.settings,
                  timeLimitMs: longerBudget(record.settings.timeLimitMs, budgets),
                  purpose: "main",
                });
              }}
            >
              Search longer
            </button>
          }
        >
          {record.lineups.length} of {record.settings.count} requested lineup
          {record.settings.count === 1 ? "" : "s"} found before the search stopped. Lineups proven
          before stopping keep their label; the run as a whole is not proven.
        </Banner>
      )}
      {record.lineups.length > 1 && (
        <div className="tabs" role="tablist" aria-label="Recommendations">
          {record.lineups.map((l) => {
            const shown = l.edited ?? l.original;
            return (
              <button
                key={l.rank}
                type="button"
                role="tab"
                aria-selected={l.rank === rank}
                className={l.rank === rank ? "tab tab-on" : "tab"}
                onClick={() => {
                  setRank(l.rank);
                }}
              >
                #{l.rank} · {fmt3(shown.objective)} · {shown.chemistry}/33
                {l.edited && " · edited"}
              </button>
            );
          })}
        </div>
      )}
      {edited && (
        <div className="edit-bar" role="status">
          <div>
            <strong>Edited by hand</strong>
            <span className="muted small">
              {" "}
              · {entry.steps.length} change{entry.steps.length === 1 ? "" : "s"} · the solver's XI
              was {entry.original.optimality === "optimal" ? "proven optimal" : "feasible"} at{" "}
              {fmt3(entry.original.objective)}
            </span>
          </div>
          <div className="row">
            <button
              type="button"
              className="btn btn-sm"
              disabled={busy}
              onClick={() => {
                act(() => api.undoResult(record.id, rank), "Last change undone.");
              }}
            >
              Undo
            </button>
            <button
              type="button"
              className="btn btn-sm"
              disabled={busy}
              onClick={() => {
                act(() => api.restoreResult(record.id, rank), "Solver XI restored.");
              }}
            >
              Restore solver XI
            </button>
            <button
              type="button"
              className="btn btn-sm btn-gold"
              disabled={disabled || busy}
              title="Locks your changed players into their slots and optimizes the rest."
              onClick={reoptimize}
            >
              Re-optimize keeping my changes
            </button>
          </div>
        </div>
      )}
      {!edited && entry.steps.length > 0 && (
        <p className="muted small">
          Your changes lead back to the solver's XI, so its original status applies.{" "}
          <button
            type="button"
            className="link"
            onClick={() => {
              act(() => api.undoResult(record.id, rank), "Last change undone.");
            }}
          >
            Undo last change
          </button>
        </p>
      )}
      <LineupView
        lineup={lineup}
        original={entry.original}
        source={source}
        title={`Recommended XI number ${String(rank)}${edited ? " (edited)" : ""}`}
        editing={editing}
        technical={
          <>
            <dt>Scoring</dt>
            <dd>
              {SCORING_MODE_LABEL[record.scoring.mode]}
              {record.scoring.reference &&
                ` · reference ${record.scoring.reference.id} (frozen ${dateTime(record.scoring.reference.createdAt)})`}
            </dd>
            {adjustedRecord && (
              <>
                <dt>Style table</dt>
                <dd>
                  {record.scoring.chemistryStyles?.id ?? "missing"} (provider data, not verified
                  in-game)
                </dd>
              </>
            )}
            <dt>Model</dt>
            <dd>
              {record.profile.name} v{record.profile.version} · ruleset {record.ruleset.id} v
              {record.ruleset.version}
            </dd>
            <dt>Saved</dt>
            <dd>{dateTime(record.savedAt)}</dd>
          </>
        }
        {...(prefs && !disabled
          ? {
              onRerun: () => {
                onRun(currentSettingsRequest(record.settings, prefs));
              },
            }
          : {})}
      />
      <form
        className="save-row"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <label className="field field-grow" htmlFor={nameId}>
          <span>Save this XI as</span>
          <input
            id={nameId}
            maxLength={60}
            placeholder="e.g. Weekend League XI"
            value={name}
            onChange={(e) => {
              setName(e.target.value);
            }}
          />
        </label>
        <button type="submit" className="btn btn-gold" disabled={saving || name.trim() === ""}>
          Save squad
        </button>
      </form>
    </Panel>
  );
}
