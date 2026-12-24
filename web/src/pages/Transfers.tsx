/**
 * Transfers (Phase 7A): the best XI from owned cards plus affordable
 * purchases from the local market file. Hypothetical: nothing is bought or
 * sold, and the owned club is never changed. Demonstration market data is
 * labelled as such everywhere it appears.
 */
import { useCallback, useEffect, useId, useMemo, useState, type ReactNode } from "react";
import { api, errorText } from "../api.js";
import { ManagerPicker } from "../components/ManagerPicker.js";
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
import { managerChoices } from "../lib/labels.js";
import {
  budgetProblem,
  coins,
  lineupFrom,
  parseCoins,
  planBlockedReason,
  readTransferSettings,
  SEARCH_TIMES,
  writeTransferSettings,
  type TransferLineup,
  FRESHNESS_HOURS,
  FRESHNESS_LABEL,
  MARKET_LABEL,
  MARKETS,
  QUOTE_QUALITIES,
  QUOTE_QUALITY_LABEL,
  SPECIAL_POLICIES,
  SPECIAL_POLICY_LABEL,
  withMarket,
  PLATFORM_LABEL,
  PLATFORMS,
  PRICE_SOURCE_LABEL,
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

/** A freshness threshold in words ("15 min", "24 h"). */
function ageLimit(hours: number): string {
  return hours < 1 ? `${String(Math.round(hours * 60))} min` : `${String(hours)} h`;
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
        {job.progress?.spend
          ? `Cheapest plan found in this step so far: ${coins(job.progress.spend.coins)} coins (budgeted), ${String(job.progress.spend.purchases)} purchase${job.progress.spend.purchases === 1 ? "" : "s"}. `
          : job.progress?.incumbent != null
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
  const {
    meta,
    prefs,
    club,
    snapshotId,
    settings: squadSettings,
    notify,
    pendingPlanId,
    setPendingPlanId,
    transferSettings,
    setTransferSettings,
  } = useStore();
  const ids = {
    market: useId(),
    budget: useId(),
    max: useId(),
    platform: useId(),
    age: useId(),
    stale: useId(),
    quotes: useId(),
    special: useId(),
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
    blocked: useId(),
  };
  // Defaults until the saved settings arrive with the preferences.
  const [initial] = useState(() => readTransferSettings(transferSettings ?? null));
  const [settingsLoaded, setSettingsLoaded] = useState(transferSettings !== undefined);
  const [t, setT] = useState<TransferSettings>(initial.transfer);
  const [lineup, setLineup] = useState<TransferLineup>(initial.lineup);
  const [budgetText, setBudgetText] = useState(coins(initial.transfer.budget));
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

  // The page's own settings (never the Squad Builder's): the store keeps them for the visit
  // and saves them to the local preferences file.
  useEffect(() => {
    if (settingsLoaded || transferSettings === undefined) return;
    const saved = readTransferSettings(transferSettings);
    setT(saved.transfer);
    setLineup(saved.lineup);
    setBudgetText(coins(saved.transfer.budget));
    setSettingsLoaded(true);
  }, [transferSettings, settingsLoaded]);
  const serialised = writeTransferSettings(t, lineup);
  useEffect(() => {
    if (settingsLoaded && serialised !== transferSettings) setTransferSettings(serialised);
  }, [serialised, transferSettings, settingsLoaded, setTransferSettings]);

  const setL = <K extends keyof TransferLineup>(k: K, v: TransferLineup[K]) => {
    setLineup((x) => ({ ...x, [k]: v }));
  };
  const choices = useMemo(() => managerChoices(club?.cards ?? []), [club]);

  const loadMarket = useCallback(() => {
    api
      .market({
        snapshotId,
        market: t.market,
        platform: t.platform,
        maxPriceAgeHours: t.maxPriceAgeHours,
        stalePolicy: t.stalePolicy,
        quoteQuality: t.quoteQuality,
        specialPolicy: t.specialPolicy,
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
  }, [
    t.market,
    t.platform,
    t.maxPriceAgeHours,
    t.stalePolicy,
    t.quoteQuality,
    t.specialPolicy,
    snapshotId,
  ]);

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
  const budgetError = budgetProblem(budgetText);
  const blocked = planBlockedReason({
    ready: settingsLoaded,
    running,
    frontierRunning,
    marketAvailable: market?.available === true,
    budgetValid: budgetError === null,
    market: t.market,
    emptyReason: market?.emptyReason ?? null,
  });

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

  const useSquadBuilder = () => {
    setLineup(lineupFrom(squadSettings));
    notify("info", "Copied your Squad Builder settings (formation, goal, style and chemistry).");
  };

  const run = () => {
    if (!prefs) return;
    const manager = managerOf(lineup);
    if (manager === "invalid") {
      setError("Manager IDs must be whole numbers.");
      return;
    }
    const req = transferRequest(lineup, t, prefs, snapshotId, manager);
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
    const manager = managerOf(lineup);
    if (manager === "invalid") {
      setFError("Manager IDs must be whole numbers.");
      return;
    }
    const req = transferRequest(
      lineup,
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
        notify("info", "Plan saved (hypothetical: your club is unchanged). It is listed on Saved.");
        setPlanName("");
        loadPlans();
      })
      .catch((err: unknown) => {
        setError(errorText(err));
      });
  };

  const openPlan = useCallback((id: string) => {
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
  }, []);

  // A plan opened from the Saved page.
  useEffect(() => {
    if (pendingPlanId === null) return;
    openPlan(pendingPlanId);
    setPendingPlanId(null);
  }, [pendingPlanId, openPlan, setPendingPlanId]);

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
    (f) => lineup.allowUnverified || f.verification === "verified",
  );
  // The shown plan's own market decides the banner once there is one.
  const synthetic = view ? view.market.synthetic : market?.synthetic === true;
  const realShown = view
    ? view.market.kind === "real"
    : t.market === "real" && market?.available === true;
  const adjusted = lineup.objective === "chemistry-adjusted";
  const profileName =
    meta?.profiles.find((p) => p.id === lineup.profileId)?.name ?? lineup.profileId;

  const marketPanel = (
    <Panel
      title="Market data"
      actions={
        t.market === "demo" &&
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
      {market?.emptyReason && (
        <Banner tone="warn" title="No usable real-market prices">
          {market.emptyReason}
        </Banner>
      )}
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
              ` (${String(market.staleAccepted)} with prices older than ${ageLimit(market.maxPriceAgeHours)}, flagged)`}
            {market.realImport
              ? ` · imported ${dateTime(market.realImport.importedAt)}`
              : market.generatedAt && ` · generated ${dateTime(market.generatedAt)}`}
          </li>
          {market.realImport && market.accepted > 0 && (
            <>
              <li>
                Quotes observed{" "}
                {market.realImport.oldestQuoteAt
                  ? `${dateTime(market.realImport.oldestQuoteAt)} to ${dateTime(market.realImport.newestQuoteAt ?? market.realImport.oldestQuoteAt)}`
                  : "—"}{" "}
                (
                {Object.entries(market.realImport.priceSources)
                  .map(([k, n]) => `${String(n)} ${PRICE_SOURCE_LABEL[k] ?? k}`)
                  .join(", ")}
                ). Quote ages are measured now
                {market.evaluatedAt ? ` (${dateTime(market.evaluatedAt)})` : ""}, not at the import.
              </li>
              <li className="muted">
                Coverage: a bounded sample, not the whole market.{" "}
                {market.realImport.primaryOnlyPositions} offered at their main position only
                (alternative positions unknown); {market.realImport.withoutDetail} without detailed
                attributes; {market.realImport.providerSpecial} special card types claimed by the
                provider (scored for chemistry as standard cards).
              </li>
            </>
          )}
          <li className="muted">
            Not used: {market.otherPlatform} priced for another platform, {market.excludedStale}{" "}
            older than {ageLimit(market.maxPriceAgeHours)}
            {(market.excludedInexact ?? 0) > 0 &&
              `, ${String(market.excludedInexact)} priced only by a players-list price`}
            {(market.excludedSpecial ?? 0) > 0 &&
              `, ${String(market.excludedSpecial)} with an unresolved special card type`}
            , {market.alreadyOwned} already owned, {market.rejected} rejected.
          </li>
          {Object.keys(market.rejectedReasons ?? {}).length > 0 && (
            <li className="muted">
              Rejected:{" "}
              {Object.entries(market.rejectedReasons ?? {})
                .sort((a, b) => b[1] - a[1])
                .slice(0, 4)
                .map(([why, n]) => `${String(n)} × ${why}`)
                .join("; ")}
              .
            </li>
          )}
        </ul>
      )}
    </Panel>
  );

  return (
    <div className="page">
      <div className="page-head">
        <h1 className="page-title">Transfers</h1>
        <span className="muted small">
          Hypothetical plans: nothing is bought or sold, and your club is never changed.
        </span>
      </div>

      {realShown && !synthetic && (
        <div
          className="demo-banner real-banner"
          role="note"
          aria-label="Preliminary real market data"
        >
          <strong>PRELIMINARY · REAL MARKET SAMPLE</strong>
          <span>
            Real cards with quoted prices from a small imported sample, not the whole market. Your
            club data covers only part of your cards, so a suggestion may be a player you already
            own. Prices are past observations, not guaranteed purchase prices.
          </span>
        </div>
      )}

      {synthetic && (
        <div className="demo-banner" role="note" aria-label="Demonstration data">
          <strong>DEMONSTRATION DATA</strong>
          <span>
            The market candidates are fictional players with generated prices. They are not real
            players, cards or market prices.
          </span>
        </div>
      )}

      <div className={view || job ? "opt-layout has-result" : "opt-layout"}>
        <Panel title="Settings" className="opt-config" id="transfer-settings">
          {!settingsLoaded && <Spinner label="Loading your Transfers settings…" />}
          <form
            hidden={!settingsLoaded}
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              if (blocked === null) run();
            }}
          >
            <label className="field" htmlFor={ids.market}>
              <span>Market data</span>
              <select
                id={ids.market}
                value={t.market}
                onChange={(e) => {
                  const v = e.target.value === "real" ? "real" : "demo";
                  // Each market brings its own freshness defaults (15 minutes and
                  // per-card reads for a real one); they can be changed below.
                  setT((x) => withMarket(x, v));
                }}
              >
                {MARKETS.map((m) => (
                  <option key={m} value={m}>
                    {MARKET_LABEL[m]}
                  </option>
                ))}
              </select>
              <span className="muted small">
                {t.market === "real"
                  ? "Real cards and quoted prices imported earlier with the command-line tool. This page never contacts the provider."
                  : "Fictional players with generated prices, for trying the planner."}
              </span>
            </label>
            {t.market === "real" && (
              <>
                <label className="field" htmlFor={ids.quotes}>
                  <span>Quotes</span>
                  <select
                    id={ids.quotes}
                    value={t.quoteQuality}
                    onChange={(e) => {
                      const v = QUOTE_QUALITIES.find((q) => q === e.target.value);
                      if (v) setT((x) => ({ ...x, quoteQuality: v }));
                    }}
                  >
                    {QUOTE_QUALITIES.map((q) => (
                      <option key={q} value={q}>
                        {QUOTE_QUALITY_LABEL[q]}
                      </option>
                    ))}
                  </select>
                  <span className="muted small">
                    {t.quoteQuality === "per-card"
                      ? "Only prices the provider read from the card's own listings. Fewer cards qualify."
                      : "Adds the provider's players-list prices that the card's own listings support. More cards, but these prices have no listings of their own."}{" "}
                    Neither guarantees you can buy at that price.
                  </span>
                </label>
                <label className="field" htmlFor={ids.special}>
                  <span>Icon, Hero and promo cards</span>
                  <select
                    id={ids.special}
                    value={t.specialPolicy}
                    onChange={(e) => {
                      const v = SPECIAL_POLICIES.find((q) => q === e.target.value);
                      if (v) setT((x) => ({ ...x, specialPolicy: v }));
                    }}
                  >
                    {SPECIAL_POLICIES.map((q) => (
                      <option key={q} value={q}>
                        {SPECIAL_POLICY_LABEL[q]}
                      </option>
                    ))}
                  </select>
                  <span className="muted small">
                    Their chemistry type is not confirmed. Scored as standard cards, their chemistry
                    may be over- or underestimated.
                  </span>
                </label>
              </>
            )}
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
                aria-invalid={budgetError !== null}
                aria-describedby={`${ids.budget}-msg`}
              />
              <span
                id={`${ids.budget}-msg`}
                className={budgetError === null ? "muted small" : "field-error"}
              >
                {budgetError ?? "Whole coins: 150000, 150,000, 150k or 1.5m."}
              </span>
            </label>
            <div className="grid-2">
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
              <label className="field" htmlFor={ids.minChem}>
                <span>Minimum team chemistry</span>
                <input
                  id={ids.minChem}
                  type="number"
                  min={0}
                  max={33}
                  value={lineup.minChemistry}
                  onChange={(e) => {
                    const n = Number(e.target.value);
                    if (Number.isInteger(n) && n >= 0 && n <= 33) setL("minChemistry", n);
                  }}
                />
              </label>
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
            </div>
            <p className="muted small">
              A buffer budgets each quote plus that margin (rounded up), in case prices rise. Quoted
              prices are shown unchanged.
            </p>

            <p className="small settings-line" aria-label="Lineup settings">
              {lineup.formationIds[0]} · {OBJECTIVE_LABEL[lineup.objective]} goal · {profileName}{" "}
              style · {SCORING_MODE_LABEL[lineup.scoringMode]} scoring · minimum chemistry{" "}
              {lineup.minChemistry}
              {adjusted ? ` · ${STYLE_POLICY_LABEL[lineup.stylePolicy]}` : ""}
            </p>
            <button type="button" className="btn btn-sm" onClick={useSquadBuilder}>
              Use my Squad Builder settings
            </button>

            <details className="advanced">
              <summary>Lineup and search settings</summary>
              <p className="muted small">
                Transfers keeps its own settings, starting from the defaults. A Squad Builder search
                never changes them.
              </p>
              <label className="field" htmlFor={ids.formation}>
                <span>Formation</span>
                <select
                  id={ids.formation}
                  value={lineup.formationIds[0] ?? ""}
                  onChange={(e) => {
                    setL("formationIds", [e.target.value]);
                  }}
                >
                  {formations.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.id}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field" htmlFor={ids.objective}>
                <span>Goal</span>
                <select
                  id={ids.objective}
                  value={lineup.objective}
                  onChange={(e) => {
                    setL("objective", e.target.value as TransferLineup["objective"]);
                  }}
                >
                  {Object.entries(OBJECTIVE_LABEL).map(([k, label]) => (
                    <option key={k} value={k}>
                      {k === "chemistry-adjusted" ? `${label} (experimental)` : label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field" htmlFor={ids.profile}>
                <span>Playing style</span>
                <select
                  id={ids.profile}
                  value={lineup.profileId}
                  onChange={(e) => {
                    setL("profileId", e.target.value);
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
                  value={lineup.scoringMode}
                  onChange={(e) => {
                    setL("scoringMode", e.target.value as TransferLineup["scoringMode"]);
                  }}
                >
                  {(meta?.scoringModes ?? []).map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                      {m.id === "baseline" ? " (default)" : " (experimental)"}
                    </option>
                  ))}
                </select>
              </label>
              {adjusted && (
                <label className="field" htmlFor={ids.policy}>
                  <span>Chemistry styles</span>
                  <select
                    id={ids.policy}
                    value={lineup.stylePolicy}
                    onChange={(e) => {
                      setL("stylePolicy", e.target.value as TransferLineup["stylePolicy"]);
                    }}
                  >
                    <option value="equipped">{STYLE_POLICY_LABEL.equipped}</option>
                    <option value="optimize">{STYLE_POLICY_LABEL.optimize}</option>
                  </select>
                </label>
              )}
              <fieldset className="fieldset">
                <legend>Manager (optional)</legend>
                <div className="grid-2">
                  <ManagerPicker
                    label="Nation"
                    value={lineup.managerNation}
                    choices={choices.nations}
                    onChange={(v) => {
                      setL("managerNation", v);
                    }}
                  />
                  <ManagerPicker
                    label="League"
                    value={lineup.managerLeague}
                    choices={choices.leagues}
                    onChange={(v) => {
                      setL("managerLeague", v);
                    }}
                  />
                </div>
              </fieldset>
              <label className="check">
                <input
                  type="checkbox"
                  checked={lineup.includeActiveLoans}
                  onChange={(e) => {
                    setL("includeActiveLoans", e.target.checked);
                  }}
                />
                Include active loan cards
              </label>
              <label className="field" htmlFor={ids.age}>
                <span>Prices are stale after</span>
                <select
                  id={ids.age}
                  value={t.maxPriceAgeHours}
                  onChange={(e) => {
                    const n = Number(e.target.value);
                    if ((FRESHNESS_HOURS as readonly number[]).includes(n))
                      setT((x) => ({ ...x, maxPriceAgeHours: n }));
                  }}
                >
                  {FRESHNESS_HOURS.map((h) => (
                    <option key={h} value={h}>
                      {FRESHNESS_LABEL[h] ?? `${String(h)} h`}
                    </option>
                  ))}
                </select>
                {t.market === "real" && (
                  <span className="muted small">
                    The provider treats a quote as stale after 15 minutes. Longer thresholds are for
                    offline research: the quotes are past prices.
                  </span>
                )}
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
              <label className="field" htmlFor={ids.search}>
                <span>Search time (whole plan)</span>
                <select
                  id={ids.search}
                  value={t.searchMs}
                  onChange={(e) => {
                    setT((x) => ({ ...x, searchMs: Number(e.target.value) }));
                  }}
                >
                  {SEARCH_TIMES.map((ms) => (
                    <option key={ms} value={ms}>
                      {seconds(ms)}
                    </option>
                  ))}
                </select>
              </label>
              <p className="muted small">
                Your saved locks ({prefs?.locked.length ?? 0}) and exclusions (
                {prefs?.excluded.length ?? 0}) apply to owned cards. Displaced players stay in your
                club.
              </p>
            </details>

            <div className="row">
              <button
                type="submit"
                className="btn btn-primary btn-lg"
                aria-disabled={blocked !== null}
                disabled={busyJob}
                {...(blocked !== null ? { "aria-describedby": ids.blocked } : {})}
              >
                Find purchase plan
              </button>
            </div>
            {blocked !== null && (
              <p id={ids.blocked} className="muted small" role="status">
                {blocked}
              </p>
            )}
          </form>
        </Panel>

        <div className="opt-results">
          {!view && marketPanel}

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
                A saved plan is hypothetical: it is kept apart from your club and squads, and is
                listed on the Saved page.
              </p>
            </Panel>
          )}

          {market?.available === true && (
            <Panel title="Budget alternatives">
              <p className="muted small">
                The best plan at budgets from 0 to 1,000,000 coins (and yours), with the same
                settings: a separate, longer search. Each budget also considers the previous
                budget&apos;s plan, so a larger budget never recommends a worse XI.
              </p>
              <div className="row">
                <label className="field" htmlFor={ids.frontierTime}>
                  <span>Search time (all budgets)</span>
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
                  disabled={busyJob || budgetError !== null}
                  onClick={runFrontier}
                >
                  Compute budget frontier
                </button>
              </div>
              {(busyJob || budgetError !== null) && !frontierRunning && (
                <p className="muted small">
                  {budgetError !== null
                    ? "Fix the budget first."
                    : "Available when the current search finishes."}
                </p>
              )}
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

          {view && marketPanel}

          <details className="panel panel-details">
            <summary>
              <h2 className="panel-title">Saved transfer plans ({plans.length})</h2>
            </summary>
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
                    {p.synthetic ? (
                      <Badge tone="warn">demo data</Badge>
                    ) : (
                      <Badge tone="neutral">real sample</Badge>
                    )}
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
          </details>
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

/** A collapsible secondary section, styled as a panel. */
function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details className="panel panel-details">
      <summary>
        <h2 className="panel-title">{title}</h2>
      </summary>
      {children}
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
  const hypothetical = view.scoring.stylePolicy === "optimize";
  const movedTo = new Map(p.moved.map((m) => [m.itemId, m.to]));
  /** Who the purchase takes the place of: the slot's previous player (who may move instead). */
  const replaces = (slotId: string) => {
    const before = p.slots.find((x) => x.slotId === slotId)?.before;
    if (!before) return { name: "—", note: "" };
    const to = movedTo.get(before.itemId);
    return {
      name: ref(before.itemId).name,
      note: to === undefined ? "leaves the XI (stays in your club)" : `moves to ${to}`,
    };
  };
  return (
    <>
      <Panel
        title="Purchase plan"
        actions={<Badge tone={tone}>{STATUS_TEXT[p.status] ?? p.status}</Badge>}
      >
        {hypothetical && (
          <Banner tone="warn" title="Assumes chemistry styles you may not own">
            Every player, including each purchase, is scored with their best compatible chemistry
            style. Consumable costs are not in the budget or in any price shown.
            <details className="tech-details">
              <summary>More about this assumption</summary>
              <p className="small">
                The optimized-styles policy treats every compatible chemistry style as available.
                The plan lists the style each purchase is scored with; your cards and the quotes are
                unchanged. Choose “Use equipped styles” to score purchases without assumed styles.
              </p>
            </details>
          </Banner>
        )}
        {p.problems.length > 0 && (
          <Banner tone="bad" title="Problems">
            {p.problems.join(" ")}
          </Banner>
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
              label="Team improvement"
              value={p.change.objective === null ? "—" : signed(p.change.objective, 3)}
              hint={`objective ${fmt3(p.original?.objective ?? NaN)} → ${fmt3(p.proposed.objective)}`}
              tone="gold"
            />
            <Stat
              label="Chemistry"
              value={`${String(p.original?.chemistry ?? "—")} → ${String(p.proposed.chemistry)}`}
              hint="of 33"
              tone="blue"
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
                  <th scope="col">Buy</th>
                  <th scope="col">Replaces</th>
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
                  const out = replaces(b.slotId);
                  return (
                    <tr key={b.key}>
                      <th scope="row">{b.slotId}</th>
                      <td>
                        {r.name} <span className="muted small">{r.detail}</span>{" "}
                        {c?.classification.basis === "synthetic" && <Badge tone="warn">demo</Badge>}
                        {c?.positionsEvidence === "primary-only" && (
                          <span className="muted small">
                            {" "}
                            · main position only (other positions unknown)
                          </span>
                        )}
                        {c?.positionsEvidence === "primary-and-filter" && (
                          <span className="muted small">
                            {" "}
                            · extra position from a position filter
                          </span>
                        )}
                        {c?.classification.basis === "provider" &&
                          c.classification.value !== "standard" && (
                            <>
                              {" "}
                              <Badge tone="warn">special type unresolved</Badge>
                              <span className="muted small">
                                {" "}
                                provider says{" "}
                                {c.classification.value === "unknown"
                                  ? "promo"
                                  : c.classification.value}
                                ; chemistry counted as a standard card
                              </span>
                            </>
                          )}
                      </td>
                      <td>
                        {out.name}
                        {out.note !== "" && <span className="muted small"> ({out.note})</span>}
                      </td>
                      <td className="num">{coins(b.price)}</td>
                      {buffered && <td className="num">{coins(b.budgeted)}</td>}
                      <td>
                        {c ? quoteAge(c.price.ageHours) : "—"}{" "}
                        {c?.price.stale && <Badge tone="warn">stale</Badge>}
                        {c?.price.exact === true && (
                          <span className="muted small"> per-card read</span>
                        )}
                        {c?.price.exact === false && (
                          <>
                            {" "}
                            <Badge tone="warn">players-list price</Badge>
                            <span className="muted small"> no listings of its own</span>
                          </>
                        )}
                        {c?.classification.basis === "provider" && (
                          <span className="muted small">
                            {" "}
                            · observed {dateTime(c.price.observedAt)}
                            {c.price.source
                              ? `, ${PRICE_SOURCE_LABEL[c.price.source] ?? c.price.source}`
                              : ""}
                          </span>
                        )}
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
        {p.purchases.some(
          (b) => view.candidates[String(b.key)]?.classification.basis === "provider",
        ) && (
          <p className="muted small" role="note">
            Your imported club holds only part of your cards: you may already own one of these
            players outside the imported cards. Quote ages are measured when the plan was made.
          </p>
        )}
        {p.proposed && (
          <p className="small" aria-label="Proof status">
            {PROOF_OBJECTIVE_TEXT[p.proof.objective]}; spend:{" "}
            {PROOF_CHEAPEST_TEXT[p.proof.cheapest]}.
            {p.source !== "search" &&
              ` The recommended XI is the ${p.source}: the search found nothing better in time.`}
            {p.cancelled && " The search was cancelled; this is the best validated plan found."}
          </p>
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
                  const movedHere = !sl.after.purchased && !same && movedTo.has(sl.after.itemId);
                  return (
                    <tr key={sl.slotId} className={same ? "" : "row-changed"}>
                      <th scope="row">{sl.slotId}</th>
                      <td>{sl.before ? ref(sl.before.itemId).name : "—"}</td>
                      <td>
                        {after.name} {sl.after.purchased && <Badge tone="gold">buy</Badge>}
                        {movedHere && <Badge tone="blue">moved</Badge>}
                        {!same && p.promoted.includes(sl.after.itemId) && (
                          <Badge tone="neutral">from bench</Badge>
                        )}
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
                Leave the XI (they stay in your club; nothing is sold):{" "}
                {p.displaced.map((id) => ref(id).name).join(", ")}
              </li>
            )}
            {p.promoted.length > 0 && (
              <li>From your bench: {p.promoted.map((id) => ref(id).name).join(", ")}</li>
            )}
            {p.moved.map((m) => (
              <li key={m.itemId}>
                Changes position: {ref(m.itemId).name} {m.from} → {m.to}
              </li>
            ))}
          </ul>
        )}
      </Panel>

      {p.proposed && (
        <Section title="Price sensitivity">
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
        </Section>
      )}

      <Section title="Assumptions and data quality">
        <ul className="plain-list small">
          {p.originalNote && <li>{p.originalNote}</li>}
          {p.warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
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
      </Section>

      <Section title="Search details">
        <p className="muted small">
          {settings.formationId} · {view.profile.name} · {SCORING_MODE_LABEL[view.scoring.mode]} ·{" "}
          {OBJECTIVE_LABEL[settings.objective]}
          {view.scoring.stylePolicy && ` · ${STYLE_POLICY_LABEL[view.scoring.stylePolicy]}`} ·
          minimum chemistry {settings.minChemistry} · at most {settings.maxPurchases} purchase(s)
          {buffered && ` · ${String(Math.round(p.budget.priceBuffer * 100))}% price buffer`}
          {p.change.averagePer10k !== null &&
            ` · average gain ${signed(p.change.averagePer10k, 4)} per 10,000 coins spent`}
        </p>
        <StageTable plan={p} />
      </Section>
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
