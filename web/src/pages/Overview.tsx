/**
 * Overview: inventory coverage first (with a prominent warning while it is
 * incomplete), the latest XI built with the default (non-experimental)
 * settings, the best chemistry known for that XI's scope, clear next
 * actions and a first-run checklist. Scope descriptions and technical
 * details are collapsed. No new metrics are computed here: every number is
 * one the import or a saved result already holds.
 */
import { useEffect, useState } from "react";
import { api, errorText } from "../api.js";
import { ImportPanel } from "../components/ImportPanel.js";
import { Pitch } from "../components/Pitch.js";
import { Badge, Bars, Empty, Panel } from "../components/ui.js";
import { dateTime, fmt2, OBJECTIVE_LABEL, pct, SCORING_MODE_LABEL } from "../lib/format.js";
import { checklist, checklistDone, pickOverviewResult } from "../lib/overview.js";
import { bestChemistry } from "../lib/results.js";
import { applyPreset } from "../lib/settings.js";
import { useStore, type Page } from "../store.js";
import type { ResultRecordDto } from "../types.js";

export function Overview({ go }: { go: (p: Page) => void }) {
  const {
    club,
    clubError,
    clubLoading,
    status,
    record,
    results,
    setSettings,
    prefs,
    updateUiPrefs,
    notify,
  } = useStore();
  const [standardRecord, setStandardRecord] = useState<ResultRecordDto | null>(null);
  const [counts, setCounts] = useState<{ squads: number; plans: number } | null>(null);
  const hideChecklist = prefs?.checklistHidden ?? false;

  const pick = pickOverviewResult(results, club?.snapshot.id ?? null);
  const pickId = pick.standard?.id ?? null;

  // The shown XI is loaded by id; the optimizer's current record is reused when it is the same.
  useEffect(() => {
    if (pickId === null) {
      setStandardRecord(null);
      return;
    }
    if (record?.id === pickId) {
      setStandardRecord(record);
      return;
    }
    let live = true;
    api.result(pickId).then(
      (r) => {
        if (live) setStandardRecord(r);
      },
      () => {
        if (live) setStandardRecord(null);
      },
    );
    return () => {
      live = false;
    };
  }, [pickId, record]);

  useEffect(() => {
    let live = true;
    Promise.all([api.squads(), api.transferPlans()]).then(
      ([sq, tp]) => {
        if (live) setCounts({ squads: sq.length, plans: tp.length });
      },
      () => {
        if (live) setCounts({ squads: 0, plans: 0 });
      },
    );
    return () => {
      live = false;
    };
  }, [results]);

  if (!club) {
    return (
      <div className="page">
        <h1 className="page-title">Overview</h1>
        {clubLoading ? null : (
          <Panel title="Import your club">
            <Empty title="No club imported yet">
              <p className="muted">
                Import a club export file from this computer to get started. {clubError ?? ""}
              </p>
            </Empty>
            <ImportPanel />
          </Panel>
        )}
      </div>
    );
  }

  const o = club.overview;
  const coverage = o.expectedTotal === null ? null : Math.min(1, o.imported / o.expectedTotal);
  const shownEntry = standardRecord?.lineups[0];
  const shown = shownEntry ? (shownEntry.edited ?? shownEntry.original) : null;
  const scope = pick.standard ? bestChemistry(results, pick.standard.chemistryScope) : null;
  const steps = checklist({
    hasClub: status?.hasClub ?? true,
    complete: o.complete,
    imported: o.imported,
    expectedTotal: o.expectedTotal,
    results: results.filter((r) => r.purpose === "main").length,
    squads: counts?.squads ?? 0,
    transferPlans: counts?.plans ?? 0,
  });
  const showChecklist = counts !== null && !hideChecklist && !checklistDone(steps);

  return (
    <div className="page">
      <div className="page-head">
        <h1 className="page-title">Overview</h1>
        <div className="row">
          <button
            type="button"
            className="btn"
            onClick={() => {
              go("transfers");
            }}
          >
            Explore transfers
          </button>
          <button
            type="button"
            className="btn btn-primary btn-lg"
            onClick={() => {
              go("optimizer");
            }}
          >
            Build my best XI
          </button>
        </div>
      </div>

      {!o.complete && (
        <div className="coverage-warning" role="note" aria-label="Incomplete inventory">
          <strong>
            {o.expectedTotal === null
              ? `${String(o.imported)} cards imported; your club's total is unknown.`
              : `Only ${String(o.imported)} of your ${String(o.expectedTotal)} cards are imported.`}
          </strong>{" "}
          Squads and transfer plans use imported cards only, so a better XI may exist.{" "}
          <button
            type="button"
            className="link"
            onClick={() => {
              go("club");
            }}
          >
            Import more cards
          </button>
        </div>
      )}

      <div className="hero">
        <section className="hero-card" aria-label="Your club">
          <h2 className="hero-label">Your club</h2>
          <div className="hero-big">
            {o.imported}
            <span className="of">
              {o.expectedTotal === null ? " cards" : ` / ${String(o.expectedTotal)} cards`}
            </span>
          </div>
          {coverage !== null && (
            <div
              className="progress"
              role="progressbar"
              aria-label="Club cards imported"
              aria-valuemin={0}
              aria-valuemax={o.expectedTotal ?? 0}
              aria-valuenow={o.imported}
              aria-valuetext={`${String(o.imported)} of ${String(o.expectedTotal)} cards (${pct(coverage)})`}
            >
              <span
                className={o.complete ? "progress-done" : undefined}
                style={{ width: `${String(coverage * 100)}%` }}
              />
            </div>
          )}
          <div className="row">
            {o.complete ? (
              <Badge tone="green">Complete</Badge>
            ) : coverage === null ? (
              <Badge tone="warn">Completeness unknown</Badge>
            ) : (
              <Badge tone="warn">{pct(coverage)} imported</Badge>
            )}
            <span className="muted small">
              Last import {o.lastImportAt ? dateTime(o.lastImportAt) : "—"}
            </span>
          </div>
          <div className="row">
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                go("club");
              }}
            >
              {o.complete ? "View my club" : "Import cards"}
            </button>
          </div>
        </section>

        <section className="hero-card hero-xi" aria-label="Latest standard XI">
          <h2 className="hero-label">Latest standard XI</h2>
          {standardRecord && shown ? (
            <div className="hero-xi-body">
              <div className="hero-pitch">
                <Pitch
                  lineup={shown}
                  cards={standardRecord.cards}
                  onOpen={() => {
                    go("optimizer");
                  }}
                  label="Latest standard XI (opens the Squad Builder)"
                  compact
                />
              </div>
              <div className="hero-xi-facts">
                <div className="hero-big">
                  {shown.chemistry}
                  <span className="of">/33</span>
                </div>
                <div className="muted small">team chemistry</div>
                <div>
                  <strong>{fmt2(shown.meanPositionalScore)}</strong>{" "}
                  <span className="muted small">average positional score</span>
                </div>
                <div className="muted small">
                  {standardRecord.settings.formationIds[0]} ·{" "}
                  {OBJECTIVE_LABEL[standardRecord.settings.objective]} goal ·{" "}
                  {standardRecord.profile.name}
                </div>
                <div>
                  {shown.optimality === "optimal" && (
                    <Badge tone="green">Optimal under the model</Badge>
                  )}
                  {shown.optimality === "feasible" && <Badge tone="warn">Not proven optimal</Badge>}
                  {shown.optimality === "edited" && <Badge tone="blue">Edited by hand</Badge>}
                </div>
                <div className="muted small">{dateTime(standardRecord.savedAt)}</div>
                {standardRecord.snapshot.newerSnapshotAt !== null && (
                  <div className="small warn-text">Based on an older import</div>
                )}
              </div>
            </div>
          ) : pick.standard && !standardRecord ? (
            <p className="muted">Loading…</p>
          ) : (
            <div>
              <p className="muted">
                No XI with the standard settings yet.
                {pick.newerExperimental
                  ? " Your saved results all use experimental settings; they are not shown here."
                  : ""}
              </p>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  go("optimizer");
                }}
              >
                Build my first XI
              </button>
            </div>
          )}
          {pick.standard && pick.newerExperimental && (
            <p className="muted small">
              A newer experimental search ({SCORING_MODE_LABEL[pick.newerExperimental.scoringMode]}
              {pick.newerExperimental.objective === "chemistry-adjusted"
                ? ", chemistry-adjusted"
                : ""}
              ) is in the Squad Builder; the Overview keeps showing the standard XI.
            </p>
          )}
        </section>

        <section className="hero-card" aria-label="Best chemistry">
          <h2 className="hero-label">Best chemistry found</h2>
          {scope?.best == null ? (
            <p className="muted">Not known yet.</p>
          ) : (
            <div className="hero-big">
              {scope.best}
              <span className="of">/33</span>
            </div>
          )}
          {scope && pick.standard && (
            <>
              <p className="small muted">
                {scope.fullInfeasible
                  ? "Proven: no XI reaches 33/33 with these cards and settings."
                  : scope.proven
                    ? "Proven: no higher chemistry exists with these cards and settings."
                    : `Highest of ${String(scope.runs)} search${scope.runs === 1 ? "" : "es"}; not a proven maximum.`}
              </p>
              <details className="tech-details">
                <summary>What this covers</summary>
                <p className="small muted">
                  Only searches with the same import, formation, locks, exclusions, loan and
                  classification settings and manager as the XI shown are combined:{" "}
                  {pick.standard.scopeText}.
                </p>
              </details>
            </>
          )}
          {standardRecord && scope && !scope.proven && !scope.fullInfeasible && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                const st = standardRecord.settings;
                setSettings((s) => ({
                  ...applyPreset(s, "full-chemistry"),
                  formationIds: st.formationIds,
                  allowUnverified: st.allowUnverified,
                  includeActiveLoans: st.includeActiveLoans,
                  strictChemistry: st.strictChemistry,
                }));
                go("optimizer");
              }}
            >
              Find the best full-chemistry XI
            </button>
          )}
        </section>
      </div>

      {showChecklist && (
        <Panel
          title="Getting started"
          actions={
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => {
                updateUiPrefs((p) => ({ ...p, checklistHidden: true })).catch((err: unknown) => {
                  notify("bad", errorText(err));
                });
              }}
            >
              Hide
            </button>
          }
        >
          <ol className="checklist" aria-label="Getting started checklist">
            {steps.map((st) => (
              <li key={st.id} className={st.done ? "check-done" : undefined}>
                <span className="check-mark" aria-hidden="true">
                  {st.done ? "✓" : ""}
                </span>
                <span>
                  {st.label}
                  {st.optional && <span className="muted"> (optional)</span>}
                  <span className="sr-only">{st.done ? " (done)" : " (to do)"}</span>
                </span>
                {!st.done && st.id !== "import" && (
                  <button
                    type="button"
                    className="link small"
                    onClick={() => {
                      go(
                        st.id === "complete"
                          ? "club"
                          : st.id === "transfers"
                            ? "transfers"
                            : "optimizer",
                      );
                    }}
                  >
                    {st.id === "complete"
                      ? "Import"
                      : st.id === "transfers"
                        ? "Open Transfers"
                        : "Open Squad Builder"}
                  </button>
                )}
              </li>
            ))}
          </ol>
        </Panel>
      )}

      <div className="grid-2">
        <Panel title="Positions" className="panel-tight">
          <Bars
            label="Cards by preferred position"
            tone="green"
            rows={o.positions.map((p) => ({ key: p.position, label: p.position, value: p.count }))}
          />
        </Panel>
        <Panel title="Ratings" className="panel-tight">
          <Bars
            label="Cards by overall rating"
            tone="gold"
            rows={o.ratings
              .slice(0, 12)
              .map((r) => ({ key: String(r.rating), label: r.rating, value: r.count }))}
          />
          {o.ratings.length > 12 && <p className="muted small">The 12 highest ratings.</p>}
          <p className="small muted">
            {o.tradeable} tradeable · {o.untradeable} untradeable
            {o.tradeabilityUnknown > 0 && ` · ${String(o.tradeabilityUnknown)} unknown`} · {o.loans}{" "}
            loan
            {o.loans === 1 ? "" : "s"} (excluded by default) · {o.specialVersions} special versions
          </p>
        </Panel>
      </div>

      <details className="tech">
        <summary>Technical details: metadata, sync and run history</summary>
        <div className="grid-3">
          <Panel title="Metadata coverage" className="panel-tight">
            <dl className="kv">
              <dt>Scoring data</dt>
              <dd>{pct(o.metadata.meanCoverage)} average</dd>
              <dt>Verified names</dt>
              <dd>
                {o.metadata.verifiedNames} of {o.imported}
              </dd>
              <dt>Resolved codes</dt>
              <dd>
                {o.metadata.resolvedCodes} of {o.metadata.totalCodes}
              </dd>
              <dt>Declared classes</dt>
              <dd>
                {o.declaredClassifications} of {o.imported}
              </dd>
            </dl>
            {o.metadata.verifiedNames === 0 && (
              <p className="muted small">
                Without a verified metadata dataset, cards are shown by local reference.
              </p>
            )}
          </Panel>
          <Panel title="Sync" className="panel-tight">
            <p className="small">{status?.liveSync.message}</p>
            <p className="muted small">{status?.snapshotCount ?? 0} import attempts recorded.</p>
          </Panel>
          <Panel title="Recent results" className="panel-tight">
            {results.length === 0 ? (
              <p className="muted small">None yet.</p>
            ) : (
              <ul className="plain-list small">
                {results.slice(0, 6).map((r) => (
                  <li key={r.id}>
                    {dateTime(r.savedAt)} · {r.formationId ?? "—"} · {r.profileName} ·{" "}
                    {SCORING_MODE_LABEL[r.scoringMode]} · {r.chemistry ?? "—"}/33 ·{" "}
                    <span className="muted">
                      {r.status}
                      {r.edited ? ", edited" : ""}
                      {r.purpose === "comparison" ? ", comparison" : ""}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
      </details>
    </div>
  );
}
