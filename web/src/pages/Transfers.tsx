/**
 * Transfers (Phase 7A): the best XI from owned cards plus affordable
 * purchases from the local market file. Hypothetical: nothing is bought or
 * sold, and the owned club is never changed. Demonstration market data is
 * labelled as such everywhere it appears.
 */
import { useCallback, useEffect, useId, useState } from "react";
import { api, errorText } from "../api.js";
import { Badge, Banner, Empty, Panel, Spinner, Stat } from "../components/ui.js";
import {
  fmt2,
  fmt3,
  OBJECTIVE_LABEL,
  SCORING_MODE_LABEL,
  seconds,
  signed,
  STYLE_POLICY_LABEL,
  dateTime,
} from "../lib/format.js";
import { managerOf, TERMINAL } from "../lib/jobs.js";
import {
  coins,
  DEFAULT_TRANSFER_SETTINGS,
  parseCoins,
  PLATFORM_LABEL,
  PLATFORMS,
  playerRef,
  PRICE_BUFFERS,
  PROOF_CHEAPEST_TEXT,
  PROOF_OBJECTIVE_TEXT,
  quoteAge,
  STATUS_TEXT,
  styleBasisText,
  transferRequest,
  type TransferSettings,
} from "../lib/transfers.js";
import { useStore } from "../store.js";
import type {
  FrontierRun,
  JobDto,
  MarketSummaryDto,
  SavedTransferPlanSummaryDto,
  TransferRun,
  TransferViewDto,
} from "../types.js";

type PlanViewDto = TransferViewDto<TransferRun>;
type FrontierViewDto = TransferViewDto<FrontierRun>;

const isPlan = (v: TransferViewDto): v is PlanViewDto => v.run.kind === "plan";
const isFrontier = (v: TransferViewDto): v is FrontierViewDto => v.run.kind === "frontier";

/** Polls a running job until it ends, then hands over its transfer view (or an error). */
function useFollowJob(
  job: JobDto | null,
  setJob: (j: JobDto | null) => void,
  done: (view: TransferViewDto | null, error: string | null) => void,
): void {
  useEffect(() => {
    if (!job || TERMINAL.has(job.state)) return;
    const timer = setTimeout(() => {
      api.job(job.id).then(
        (j) => {
          setJob(j);
          if (TERMINAL.has(j.state))
            done(
              j.transfer ?? null,
              j.transfer ? null : (j.error ?? "The search ended without a result."),
            );
        },
        (err: unknown) => {
          setJob(null);
          done(null, errorText(err));
        },
      );
    }, 400);
    return () => {
      clearTimeout(timer);
    };
  }, [job, setJob, done]);
}

/** Search progress: stage, time used of the shared limit, best objective so far, cancel. */
function JobProgress({ job, onCancel }: { job: JobDto; onCancel: () => void }) {
  const st = job.progress?.stage;
  return (
    <div className="job-progress" role="group" aria-label="Search progress">
      <Spinner
        label={`${st ? (st.step > 0 ? `Step ${String(st.step)} of ${String(st.steps)}: ` : "") + st.label : "Starting"}… ${seconds(job.elapsedMs)} of ${seconds(job.budgetMs)}`}
      />
      <span className="muted small">
        {job.progress?.incumbent != null
          ? `Best objective found in this step so far: ${fmt3(job.progress.incumbent)}. `
          : ""}
        Cancelling keeps the best validated plan found so far.
      </span>
      <button
        type="button"
        className="btn btn-ghost btn-sm"
        onClick={onCancel}
        disabled={job.cancelRequested}
      >
        {job.cancelRequested ? "Cancelling…" : "Cancel"}
      </button>
    </div>
  );
}

export function Transfers() {
  const { meta, prefs, club, snapshotId, settings: s, setSettings, notify } = useStore();
  const ids = {
    budget: useId(),
    max: useId(),
    platform: useId(),
    age: useId(),
    stale: useId(),
    formation: useId(),
    profile: useId(),
    mode: useId(),
    objective: useId(),
    policy: useId(),
    minChem: useId(),
    search: useId(),
    buffer: useId(),
    frontierTime: useId(),
    name: useId(),
  };
  const [t, setT] = useState<TransferSettings>(DEFAULT_TRANSFER_SETTINGS);
  const [budgetText, setBudgetText] = useState(coins(DEFAULT_TRANSFER_SETTINGS.budget));
  const [market, setMarket] = useState<MarketSummaryDto | null>(null);
  const [marketError, setMarketError] = useState<string | null>(null);
  const [job, setJob] = useState<JobDto | null>(null);
  const [view, setView] = useState<PlanViewDto | null>(null);
  const [fjob, setFjob] = useState<JobDto | null>(null);
  const [fview, setFview] = useState<FrontierViewDto | null>(null);
  const [fError, setFError] = useState<string | null>(null);
  const [frontierMs, setFrontierMs] = useState(180_000);
  const [error, setError] = useState<string | null>(null);
  const [plans, setPlans] = useState<readonly SavedTransferPlanSummaryDto[]>([]);
  const [planName, setPlanName] = useState("");
  const [busy, setBusy] = useState(false);

  const loadMarket = useCallback(() => {
    api
      .market({
        snapshotId,
        platform: t.platform,
        maxPriceAgeHours: t.maxPriceAgeHours,
        stalePolicy: t.stalePolicy,
      })
      .then(
        (m) => {
          setMarket(m);
          setMarketError(null);
        },
        (err: unknown) => {
          setMarketError(errorText(err));
        },
      );
  }, [t.platform, t.maxPriceAgeHours, t.stalePolicy, snapshotId]);

  const loadPlans = useCallback(() => {
    api.transferPlans().then(setPlans, () => {
      setPlans([]);
    });
  }, []);

  useEffect(loadMarket, [loadMarket]);
  useEffect(loadPlans, [loadPlans]);

  // Follow the running jobs (a plan and a frontier are separate jobs).
  const planDone = useCallback((v: TransferViewDto | null, err: string | null) => {
    if (v && isPlan(v)) setView(v);
    else setError(err ?? "The search ended without a plan.");
  }, []);
  const frontierDone = useCallback((v: TransferViewDto | null, err: string | null) => {
    if (v && isFrontier(v)) setFview(v);
    else setFError(err ?? "The frontier ended without a result.");
  }, []);
  useFollowJob(job, setJob, planDone);
  useFollowJob(fjob, setFjob, frontierDone);

  const running = job !== null && !TERMINAL.has(job.state);
  const frontierRunning = fjob !== null && !TERMINAL.has(fjob.state);
  const busyJob = running || frontierRunning;

  const generateDemo = () => {
    setBusy(true);
    api
      .demoMarket({ snapshotId, platform: t.platform, size: 500 })
      .then((m) => {
        setMarket(m);
        notify("info", "Demonstration market written: fictional players and generated prices.");
      })
      .catch((err: unknown) => {
        setMarketError(errorText(err));
      })
      .finally(() => {
        setBusy(false);
      });
  };

  const run = () => {
    if (!prefs) return;
    const manager = managerOf(s);
    if (manager === "invalid") {
      setError("Manager IDs must be whole numbers.");
      return;
    }
    const req = transferRequest(s, t, prefs, snapshotId, manager);
    if ("problem" in req) {
      setError(req.problem);
      return;
    }
    setError(null);
    setView(null);
    api.transfers(req).then(setJob, (err: unknown) => {
      setError(errorText(err));
    });
  };

  const runFrontier = () => {
    if (!prefs) return;
    const manager = managerOf(s);
    if (manager === "invalid") {
      setFError("Manager IDs must be whole numbers.");
      return;
    }
    const req = transferRequest(
      s,
      { ...t, searchMs: frontierMs },
      prefs,
      snapshotId,
      manager,
      "frontier",
    );
    if ("problem" in req) {
      setFError(req.problem);
      return;
    }
    setFError(null);
    setFview(null);
    api.transfers(req).then(setFjob, (err: unknown) => {
      setFError(errorText(err));
    });
  };

  const save = () => {
    if (!view) return;
    api
      .saveTransferPlan({ name: planName.trim() || "Transfer plan", jobId: view.jobId })
      .then(() => {
        notify("info", "Plan saved (hypothetical: your club is unchanged).");
        setPlanName("");
        loadPlans();
      })
      .catch((err: unknown) => {
        setError(errorText(err));
      });
  };

  const openPlan = (id: string) => {
    api.transferPlan(id).then(
      (p) => {
        setJob(null);
        setError(null);
        setView(p.view);
      },
      (err: unknown) => {
        setError(errorText(err));
      },
    );
  };

  const removePlan = (id: string) => {
    api.deleteTransferPlan(id).then(loadPlans, loadPlans);
  };

  if (!club)
    return (
      <div className="page">
        <h1 className="page-title">Transfers</h1>
        <Panel>
          <Empty title="No club yet">Import your club first.</Empty>
        </Panel>
      </div>
    );

  const formations = (meta?.formations ?? []).filter(
    (f) => s.allowUnverified || f.verification === "verified",
  );
  const synthetic = market?.synthetic === true || view?.market.synthetic === true;

  return (
    <div className="page">
      <div className="page-head">
        <h1 className="page-title">Transfers</h1>
        <span className="muted small">
          Hypothetical plans: nothing is bought or sold, and your club is never changed.
        </span>
      </div>

      {synthetic && (
        <div className="demo-banner" role="note" aria-label="Demonstration data">
          <strong>DEMONSTRATION DATA</strong>
          <span>
            The market candidates are fictional players with generated prices. They are not real
            players, cards or market prices.
          </span>
        </div>
      )}

      <div className="opt-layout">
        <Panel title="Settings" className="opt-config">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              run();
            }}
          >
            <fieldset className="fieldset">
              <legend>Budget</legend>
              <label className="field" htmlFor={ids.budget}>
                <span>Coins available</span>
                <input
                  id={ids.budget}
                  inputMode="numeric"
                  value={budgetText}
                  onChange={(e) => {
                    setBudgetText(e.target.value);
                    const n = parseCoins(e.target.value);
                    if (n !== null) setT((x) => ({ ...x, budget: n }));
                  }}
                  aria-invalid={parseCoins(budgetText) === null}
                />
              </label>
              <label className="field" htmlFor={ids.max}>
                <span>Maximum purchases</span>
                <select
                  id={ids.max}
                  value={t.maxPurchases}
                  onChange={(e) => {
                    setT((x) => ({ ...x, maxPurchases: Number(e.target.value) }));
                  }}
                >
                  {Array.from({ length: 12 }, (_, i) => (
                    <option key={i} value={i}>
                      {i}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field" htmlFor={ids.buffer}>
                <span>Price safety buffer</span>
                <select
                  id={ids.buffer}
                  value={t.priceBufferPct}
                  onChange={(e) => {
                    const n = Number(e.target.value);
                    const pct = PRICE_BUFFERS.find((b) => b === n) ?? 0;
                    setT((x) => ({ ...x, priceBufferPct: pct }));
                  }}
                >
                  {PRICE_BUFFERS.map((b) => (
                    <option key={b} value={b}>
                      {b === 0 ? "None (0%)" : `+${String(b)}%`}
                    </option>
                  ))}
                </select>
              </label>
              <p className="muted small">
                With a buffer, the budget counts each quote plus the buffer (rounded up). Quoted
                prices are shown unchanged.
              </p>
            </fieldset>

            <fieldset className="fieldset">
              <legend>Market</legend>
              <label className="field" htmlFor={ids.platform}>
                <span>Market platform</span>
                <select
                  id={ids.platform}
                  value={t.platform}
                  onChange={(e) => {
                    setT((x) => ({
                      ...x,
                      platform: e.target.value as TransferSettings["platform"],
                    }));
                  }}
                >
                  {PLATFORMS.map((p) => (
                    <option key={p} value={p}>
                      {PLATFORM_LABEL[p]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field" htmlFor={ids.age}>
                <span>Prices are stale after (hours)</span>
                <input
                  id={ids.age}
                  type="number"
                  min={1}
                  max={8760}
                  value={t.maxPriceAgeHours}
                  onChange={(e) => {
                    const n = Number(e.target.value);
                    if (n >= 1) setT((x) => ({ ...x, maxPriceAgeHours: n }));
                  }}
                />
              </label>
              <label className="field" htmlFor={ids.stale}>
                <span>Stale prices</span>
                <select
                  id={ids.stale}
                  value={t.stalePolicy}
                  onChange={(e) => {
                    setT((x) => ({ ...x, stalePolicy: e.target.value as "flag" | "exclude" }));
                  }}
                >
                  <option value="flag">Use, but flag them</option>
                  <option value="exclude">Exclude them</option>
                </select>
              </label>
            </fieldset>

            <fieldset className="fieldset">
              <legend>Lineup</legend>
              <label className="field" htmlFor={ids.formation}>
                <span>Formation</span>
                <select
                  id={ids.formation}
                  value={s.formationIds[0] ?? ""}
                  onChange={(e) => {
                    setSettings((x) => ({ ...x, formationIds: [e.target.value] }));
                  }}
                >
                  {formations.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.id}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field" htmlFor={ids.profile}>
                <span>Tactical profile</span>
                <select
                  id={ids.profile}
                  value={s.profileId}
                  onChange={(e) => {
                    setSettings((x) => ({ ...x, profileId: e.target.value }));
                  }}
                >
                  {(meta?.profiles ?? []).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field" htmlFor={ids.mode}>
                <span>Scoring mode</span>
                <select
                  id={ids.mode}
                  value={s.scoringMode}
                  onChange={(e) => {
                    setSettings((x) => ({
                      ...x,
                      scoringMode: e.target.value as typeof s.scoringMode,
                    }));
                  }}
                >
                  {(meta?.scoringModes ?? []).map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field" htmlFor={ids.objective}>
                <span>Objective</span>
                <select
                  id={ids.objective}
                  value={s.objective}
                  onChange={(e) => {
                    setSettings((x) => ({ ...x, objective: e.target.value as typeof s.objective }));
                  }}
                >
                  {Object.entries(OBJECTIVE_LABEL).map(([k, label]) => (
                    <option key={k} value={k}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              {s.objective === "chemistry-adjusted" && (
                <label className="field" htmlFor={ids.policy}>
                  <span>Chemistry styles</span>
                  <select
                    id={ids.policy}
                    value={s.stylePolicy}
                    onChange={(e) => {
                      setSettings((x) => ({
                        ...x,
                        stylePolicy: e.target.value as typeof s.stylePolicy,
                      }));
                    }}
                  >
                    <option value="equipped">{STYLE_POLICY_LABEL.equipped}</option>
                    <option value="optimize">{STYLE_POLICY_LABEL.optimize}</option>
                  </select>
                </label>
              )}
              <label className="field" htmlFor={ids.minChem}>
                <span>Minimum team chemistry</span>
                <input
                  id={ids.minChem}
                  type="number"
                  min={0}
                  max={33}
                  value={s.minChemistry}
                  onChange={(e) => {
                    const n = Number(e.target.value);
                    if (Number.isInteger(n) && n >= 0 && n <= 33)
                      setSettings((x) => ({ ...x, minChemistry: n }));
                  }}
                />
              </label>
              <label className="field" htmlFor={ids.search}>
                <span>Search time (whole plan)</span>
                <select
                  id={ids.search}
                  value={t.searchMs}
                  onChange={(e) => {
                    setT((x) => ({ ...x, searchMs: Number(e.target.value) }));
                  }}
                >
                  <option value={10_000}>10 s</option>
                  <option value={30_000}>30 s</option>
                  <option value={60_000}>60 s</option>
                  <option value={120_000}>120 s</option>
                </select>
              </label>
              <p className="muted small">
                Your saved locks ({prefs?.locked.length ?? 0}) and exclusions (
                {prefs?.excluded.length ?? 0}) apply to owned cards. Displaced players stay in your
                club.
              </p>
            </fieldset>
            <div className="row">
              <button
                type="submit"
                className="btn btn-primary btn-lg"
                disabled={busyJob || market?.available !== true || parseCoins(budgetText) === null}
              >
                Find purchase plan
              </button>
            </div>
          </form>
        </Panel>

        <div className="opt-results">
          <Panel
            title="Market data"
            actions={
              (market === null || !market.available || market.synthetic) && (
                <button type="button" className="btn btn-sm" disabled={busy} onClick={generateDemo}>
                  {market?.available === true
                    ? "Regenerate demonstration market"
                    : "Generate demonstration market"}
                </button>
              )
            }
          >
            {marketError && (
              <Banner tone="bad" title="Market data unavailable">
                {marketError}
              </Banner>
            )}
            {market && !market.available && <p className="muted">{market.problem}</p>}
            {market?.available && (
              <ul className="plain-list small">
                <li>
                  Source: {market.source}{" "}
                  {market.synthetic ? (
                    <Badge tone="warn">demonstration data</Badge>
                  ) : (
                    <Badge tone="neutral">quoted prices</Badge>
                  )}
                </li>
                <li>
                  {market.accepted} candidates on {PLATFORM_LABEL[market.platform]}
                  {market.staleAccepted > 0 &&
                    ` (${String(market.staleAccepted)} with prices older than ${String(market.maxPriceAgeHours)} h, flagged)`}
                  {market.generatedAt && ` · generated ${dateTime(market.generatedAt)}`}
                </li>
                <li className="muted">
                  Not used: {market.otherPlatform} priced for another platform,{" "}
                  {market.excludedStale} excluded as stale, {market.alreadyOwned} already owned,{" "}
                  {market.rejected} rejected as invalid.
                </li>
              </ul>
            )}
          </Panel>

          {error && (
            <Banner tone="bad" title="No plan">
              {error}
            </Banner>
          )}
          {running && (
            <Panel>
              <JobProgress
                job={job}
                onCancel={() => {
                  void api.cancel(job.id).then(setJob);
                }}
              />
            </Panel>
          )}
          {view && <PlanView view={view} />}

          {market?.available === true && (
            <Panel title="Budget frontier">
              <p className="muted small">
                Plans at 0 to 1,000,000 coins (and your budget) with the settings on the left: a
                separate, longer search. Each budget also considers the previous budget&apos;s plan,
                so a larger budget never recommends a worse XI.
              </p>
              <div className="row">
                <label className="field" htmlFor={ids.frontierTime}>
                  <span>Frontier search time (all budgets)</span>
                  <select
                    id={ids.frontierTime}
                    value={frontierMs}
                    onChange={(e) => {
                      setFrontierMs(Number(e.target.value));
                    }}
                  >
                    <option value={60_000}>1 min</option>
                    <option value={180_000}>3 min</option>
                    <option value={300_000}>5 min</option>
                  </select>
                </label>
                <button
                  type="button"
                  className="btn"
                  disabled={busyJob || parseCoins(budgetText) === null}
                  onClick={runFrontier}
                >
                  Compute budget frontier
                </button>
              </div>
              {fError && (
                <Banner tone="bad" title="No frontier">
                  {fError}
                </Banner>
              )}
              {frontierRunning && (
                <JobProgress
                  job={fjob}
                  onCancel={() => {
                    void api.cancel(fjob.id).then(setFjob);
                  }}
                />
              )}
              {fview && <FrontierView view={fview} />}
            </Panel>
          )}

          {view && (
            <Panel title="Save this plan">
              <div className="save-row">
                <label className="field field-grow" htmlFor={ids.name}>
                  <span>Name</span>
                  <input
                    id={ids.name}
                    value={planName}
                    maxLength={60}
                    onChange={(e) => {
                      setPlanName(e.target.value);
                    }}
                  />
                </label>
                <button type="button" className="btn" onClick={save} disabled={!view.jobId}>
                  Save plan
                </button>
              </div>
              <p className="muted small">
                A saved plan is hypothetical: it is kept apart from your club and squads.
              </p>
            </Panel>
          )}

          <Panel title="Saved transfer plans">
            {plans.length === 0 ? (
              <p className="muted small">None yet.</p>
            ) : (
              <ul className="plain-list">
                {plans.map((p) => (
                  <li key={p.id} className="row small">
                    <button
                      type="button"
                      className="link"
                      onClick={() => {
                        openPlan(p.id);
                      }}
                    >
                      {p.name}
                    </button>
                    <span className="muted">
                      {coins(p.coins)} of {coins(p.budget)} coins · {p.purchases} purchase(s) ·{" "}
                      {p.objectiveChange === null ? "—" : signed(p.objectiveChange, 3)} ·{" "}
                      {dateTime(p.savedAt)}
                    </span>
                    {p.synthetic && <Badge tone="warn">demo data</Badge>}
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      aria-label={`Delete ${p.name}`}
                      onClick={() => {
                        removePlan(p.id);
                      }}
                    >
                      Delete
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
      </div>
    </div>
  );
}

function StageTable({ plan }: { plan: TransferRun["plan"] }) {
  const rows = [
    ["Owned-only XI", plan.phases.ownedOnly],
    ["Best plan within the budget", plan.phases.maximize],
    ["Cheapest way to reach it", plan.phases.cheapest],
  ] as const;
  return (
    <details className="small">
      <summary>
        Search stages and timing: {seconds(plan.timing.totalMs)} of a shared{" "}
        {seconds(plan.timing.limitMs)} limit
      </summary>
      <div className="table-wrap">
        <table className="table table-compact">
          <caption>Each stage gets a share of the one limit; unused time rolls forward</caption>
          <thead>
            <tr>
              <th scope="col">Stage</th>
              <th scope="col">Status</th>
              <th scope="col" className="num">
                Allowed
              </th>
              <th scope="col" className="num">
                Wall time
              </th>
              <th scope="col" className="num">
                Compile
              </th>
              <th scope="col" className="num">
                Model build
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map(([name, x]) => (
              <tr key={name}>
                <th scope="row">{name}</th>
                <td>{x ? x.status : "not run"}</td>
                <td className="num">{x ? seconds(x.limitMs) : "—"}</td>
                <td className="num">{x ? seconds(x.wallMs) : "—"}</td>
                <td className="num">{x ? seconds(x.compileMs) : "—"}</td>
                <td className="num">{x ? seconds(x.buildMs) : "—"}</td>
              </tr>
            ))}
            <tr>
              <th scope="row">Independent validation</th>
              <td>—</td>
              <td className="num">—</td>
              <td className="num">{seconds(plan.timing.validationMs)}</td>
              <td className="num">—</td>
              <td className="num">—</td>
            </tr>
          </tbody>
        </table>
      </div>
    </details>
  );
}

function PlanView({ view }: { view: PlanViewDto }) {
  const p = view.run.plan;
  const tone = p.status === "optimal" ? "green" : p.status === "feasible" ? "warn" : "bad";
  const ref = (key: number) => playerRef(view, key);
  const settings = view.settings;
  const buffered = p.budget.priceBuffer > 0;
  const styled = p.purchases.some((b) => b.style.basis !== "not-used");
  return (
    <>
      <Panel
        title="Purchase plan"
        actions={<Badge tone={tone}>{STATUS_TEXT[p.status] ?? p.status}</Badge>}
      >
        <p className="muted small">
          {settings.formationId} · {view.profile.name} · {SCORING_MODE_LABEL[view.scoring.mode]} ·{" "}
          {OBJECTIVE_LABEL[settings.objective]}
          {view.scoring.stylePolicy && ` · ${STYLE_POLICY_LABEL[view.scoring.stylePolicy]}`} ·
          minimum chemistry {settings.minChemistry} · at most {settings.maxPurchases} purchase(s)
          {buffered && ` · ${String(Math.round(p.budget.priceBuffer * 100))}% price buffer`}
        </p>
        {p.proposed && (
          <p className="small" aria-label="Proof status">
            {PROOF_OBJECTIVE_TEXT[p.proof.objective]}; spend:{" "}
            {PROOF_CHEAPEST_TEXT[p.proof.cheapest]}.
            {p.source !== "search" &&
              ` The recommended XI is the ${p.source}: the search found nothing better in time.`}
            {p.cancelled && " The search was cancelled; this is the best validated plan found."}
          </p>
        )}
        {view.scoring.stylePolicy === "optimize" && (
          <Banner tone="warn" title="Hypothetical chemistry styles">
            Scores assume every player, including each purchase, uses their best compatible
            chemistry style. That assumes the consumables are available: their cost is not in the
            budget or in any price shown.
          </Banner>
        )}
        {p.problems.length > 0 && (
          <Banner tone="bad" title="Problems">
            {p.problems.join(" ")}
          </Banner>
        )}
        {(p.warnings.length > 0 || p.originalNote) && (
          <ul className="plain-list small">
            {p.originalNote && <li>{p.originalNote}</li>}
            {p.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        )}
        {p.proposed && (
          <div className="stats-row transfer-stats" aria-label="Plan summary">
            <Stat
              label="Total cost"
              value={coins(p.spend.coins)}
              hint={buffered ? `quoted · ${coins(p.spend.budgeted)} budgeted` : "coins (quoted)"}
            />
            <Stat
              label="Remaining"
              value={coins(p.spend.remaining)}
              hint={`of ${coins(p.budget.coins)}${buffered ? " after buffer" : ""}`}
            />
            <Stat
              label="Objective"
              value={p.change.objective === null ? "—" : signed(p.change.objective, 3)}
              hint={`${fmt3(p.original?.objective ?? NaN)} → ${fmt3(p.proposed.objective)}`}
              tone="gold"
            />
            <Stat
              label="Chemistry"
              value={`${String(p.original?.chemistry ?? "—")} → ${String(p.proposed.chemistry)}`}
              hint="of 33"
              tone="blue"
            />
            <Stat
              label="Average gain"
              value={p.change.averagePer10k === null ? "—" : signed(p.change.averagePer10k, 4)}
              hint="per 10,000 coins spent"
            />
          </div>
        )}
        {p.proposed && p.purchases.length === 0 && (
          <p>
            <strong>Buy nothing:</strong> no affordable candidate improves your XI under these
            settings.
          </p>
        )}
        {p.purchases.length > 0 && (
          <div className="table-wrap">
            <table className="table table-compact">
              <caption>Suggested purchases (quoted prices, not guaranteed)</caption>
              <thead>
                <tr>
                  <th scope="col">Slot</th>
                  <th scope="col">Player</th>
                  <th scope="col" className="num">
                    Price
                  </th>
                  {buffered && (
                    <th scope="col" className="num">
                      Budgeted
                    </th>
                  )}
                  <th scope="col">Quote</th>
                  {styled && <th scope="col">Chemistry style</th>}
                  <th scope="col" className="num">
                    Score
                  </th>
                  <th scope="col" className="num">
                    Chem
                  </th>
                </tr>
              </thead>
              <tbody>
                {p.purchases.map((b) => {
                  const r = ref(b.key);
                  const c = r.purchase;
                  return (
                    <tr key={b.key}>
                      <th scope="row">{b.slotId}</th>
                      <td>
                        {r.name} <span className="muted small">{r.detail}</span>{" "}
                        {c?.classification.basis === "synthetic" && <Badge tone="warn">demo</Badge>}
                      </td>
                      <td className="num">{coins(b.price)}</td>
                      {buffered && <td className="num">{coins(b.budgeted)}</td>}
                      <td>
                        {c ? quoteAge(c.price.ageHours) : "—"}{" "}
                        {c?.price.stale && <Badge tone="warn">stale</Badge>}
                      </td>
                      {styled && (
                        <td>
                          {styleBasisText(b.style)}{" "}
                          {b.style.basis === "hypothetical" && (
                            <Badge tone="warn">hypothetical</Badge>
                          )}
                        </td>
                      )}
                      <td className="num">{fmt2(b.positionalScore)}</td>
                      <td className="num">{b.chemistry}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {p.proposed && (
          <div className="table-wrap">
            <table className="table table-compact">
              <caption>Current XI → upgraded XI</caption>
              <thead>
                <tr>
                  <th scope="col">Slot</th>
                  <th scope="col">Current</th>
                  <th scope="col">Upgraded</th>
                  <th scope="col" className="num">
                    Score change
                  </th>
                </tr>
              </thead>
              <tbody>
                {p.slots.map((sl) => {
                  const same = sl.before?.itemId === sl.after.itemId;
                  const after = ref(sl.after.itemId);
                  return (
                    <tr key={sl.slotId} className={same ? "" : "row-changed"}>
                      <th scope="row">{sl.slotId}</th>
                      <td>{sl.before ? ref(sl.before.itemId).name : "—"}</td>
                      <td>
                        {after.name} {sl.after.purchased && <Badge tone="gold">buy</Badge>}
                      </td>
                      <td className="num">
                        {same ? "—" : sl.scoreChange === null ? "—" : signed(sl.scoreChange)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {(p.displaced.length > 0 || p.moved.length > 0 || p.promoted.length > 0) && (
          <ul className="plain-list small">
            {p.displaced.length > 0 && (
              <li>
                Displaced (they stay in your club; nothing is sold):{" "}
                {p.displaced.map((id) => ref(id).name).join(", ")}
              </li>
            )}
            {p.promoted.length > 0 && (
              <li>From your bench: {p.promoted.map((id) => ref(id).name).join(", ")}</li>
            )}
            {p.moved.map((m) => (
              <li key={m.itemId}>
                Moved: {ref(m.itemId).name} {m.from} → {m.to}
              </li>
            ))}
          </ul>
        )}
        <StageTable plan={p} />
      </Panel>

      {p.proposed && (
        <Panel title="Price sensitivity">
          <div className="table-wrap">
            <table className="table table-compact">
              <caption>If every suggested purchase costs more than quoted</caption>
              <thead>
                <tr>
                  <th scope="col">Prices</th>
                  <th scope="col" className="num">
                    Total
                  </th>
                  <th scope="col">Within budget</th>
                </tr>
              </thead>
              <tbody>
                {view.run.sensitivity.map((r) => (
                  <tr key={r.increase}>
                    <th scope="row">+{Math.round(r.increase * 100)}%</th>
                    <td className="num">{coins(r.coins)}</td>
                    <td>
                      {r.affordable ? (
                        <Badge tone="green">affordable</Badge>
                      ) : (
                        <Badge tone="bad">over budget</Badge>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      )}

      <Panel title="Uncertainty and assumptions">
        <ul className="plain-list small">
          {view.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
          <li>
            Independent checks:{" "}
            {p.checks.every((c) => c.ok)
              ? `all ${String(p.checks.length)} passed (budget, purchases, players, eligibility, locks, chemistry, scores, objective).`
              : `FAILED: ${p.checks
                  .filter((c) => !c.ok)
                  .map((c) => c.name)
                  .join(", ")}`}
          </li>
        </ul>
      </Panel>
    </>
  );
}

function FrontierView({ view }: { view: FrontierViewDto }) {
  const f = view.run;
  return (
    <>
      <p className="muted small">
        <strong>Average gain</strong> = objective change per 10,000 coins spent.{" "}
        <strong>Marginal gain</strong> = change over the previous budget per 10,000 coins of extra
        budget; it can rise or fall from row to row. {seconds(f.totalMs)} of a shared{" "}
        {seconds(f.timeLimitMs)} limit.
        {f.cancelled && " Cancelled: the budgets solved so far are shown."}
      </p>
      <div className="table-wrap">
        <table className="table table-compact">
          <caption>Best plan at each budget (same settings)</caption>
          <thead>
            <tr>
              <th scope="col">Budget</th>
              <th scope="col" className="num">
                Spent
              </th>
              <th scope="col" className="num">
                Buys
              </th>
              <th scope="col" className="num">
                Objective change
              </th>
              <th scope="col" className="num">
                Average gain / 10k spent
              </th>
              <th scope="col" className="num">
                Marginal gain / 10k extra budget
              </th>
              <th scope="col" className="num">
                Chem
              </th>
              <th scope="col" className="num">
                Time
              </th>
              <th scope="col">Status</th>
            </tr>
          </thead>
          <tbody>
            {f.rows.map((r) => (
              <tr key={r.budget}>
                <th scope="row">{coins(r.budget)}</th>
                <td className="num">{coins(r.plan.spend.coins)}</td>
                <td className="num">{r.plan.spend.purchases}</td>
                <td className="num">
                  {r.plan.change.objective === null ? "—" : signed(r.plan.change.objective, 3)}
                </td>
                <td className="num">
                  {r.averagePer10k === null ? "—" : signed(r.averagePer10k, 4)}
                </td>
                <td className="num">
                  {r.marginalPer10k === null ? "—" : signed(r.marginalPer10k, 4)}
                </td>
                <td className="num">{r.plan.proposed?.chemistry ?? "—"}</td>
                <td className="num">{seconds(r.plan.timing.totalMs)}</td>
                <td>
                  <Badge tone={r.plan.status === "optimal" ? "green" : "warn"}>
                    {r.plan.status}
                  </Badge>{" "}
                  {r.plan.status === "feasible" && (
                    <span className="muted">
                      {r.plan.proof.objective === "proven"
                        ? "objective proven"
                        : "objective unproven"}
                      {r.plan.proof.cheapest === "not-proven" ? ", cheapest unproven" : ""}
                    </span>
                  )}{" "}
                  {r.noGain && <Badge tone="neutral">no gain over a smaller budget</Badge>}
                  {r.dominated && <Badge tone="bad">dominated</Badge>}
                </td>
              </tr>
            ))}
            {f.notComputed.map((b) => (
              <tr key={b}>
                <th scope="row">{coins(b)}</th>
                <td colSpan={8} className="muted">
                  not computed (cancelled)
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
