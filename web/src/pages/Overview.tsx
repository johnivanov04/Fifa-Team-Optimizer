/**
 * Overview: what matters first (club size and completeness, the latest
 * recommended XI, the best chemistry found, a clear call to action), then
 * club details, with technical metadata and sync details collapsed.
 */
import { ImportPanel } from "../components/ImportPanel.js";
import { Pitch } from "../components/Pitch.js";
import { Badge, Bars, Empty, Panel } from "../components/ui.js";
import { dateTime, fmt2, fmt3, OBJECTIVE_LABEL, pct } from "../lib/format.js";
import { bestChemistry } from "../lib/results.js";
import { applyPreset } from "../lib/settings.js";
import { useStore, type Page } from "../store.js";

export function Overview({ go }: { go: (p: Page) => void }) {
  const { club, clubError, clubLoading, status, record, results, setSettings } = useStore();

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
  const latest = record?.lineups[0];
  const shown = latest ? (latest.edited ?? latest.original) : null;
  // Chemistry claims are scoped to the latest result's snapshot, formation,
  // hard constraints and declarations; other results are never mixed in.
  const scope = record ? bestChemistry(results, record.chemistryScope) : null;
  const scopeText = record ? results.find((r) => r.id === record.id)?.scopeText : undefined;

  return (
    <div className="page">
      <div className="page-head">
        <h1 className="page-title">Overview</h1>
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

      <div className="hero">
        <section className="hero-card" aria-label="Your club">
          <h2 className="hero-label">Your club</h2>
          <div className="hero-big">
            {o.imported}
            <span className="of">
              {o.expectedTotal === null ? " cards" : ` / ${String(o.expectedTotal)}`}
            </span>
          </div>
          <div className="row">
            {o.complete ? (
              <Badge tone="green">Complete</Badge>
            ) : o.expectedTotal === null ? (
              <Badge tone="warn">Completeness unknown</Badge>
            ) : (
              <Badge tone="warn">{pct(o.imported / o.expectedTotal)} imported</Badge>
            )}
            <span className="muted small">
              Last import {o.lastImportAt ? dateTime(o.lastImportAt) : "—"}
            </span>
          </div>
          {!o.complete && (
            <p className="small hero-note">
              {o.expectedTotal === null
                ? "Enter your club's total card count when importing to confirm completeness."
                : "Recommendations use imported cards only; a better XI may exist."}{" "}
              <button
                type="button"
                className="link"
                onClick={() => {
                  go("club");
                }}
              >
                Import more
              </button>
            </p>
          )}
        </section>

        <section className="hero-card hero-xi" aria-label="Most recent recommended XI">
          <h2 className="hero-label">Most recent recommended XI</h2>
          {record && shown ? (
            <div className="hero-xi-body">
              <div className="hero-pitch">
                <Pitch
                  lineup={shown}
                  cards={record.cards}
                  onOpen={() => {
                    go("optimizer");
                  }}
                  label="Most recent recommended XI (opens the optimizer)"
                  compact
                />
              </div>
              <div className="hero-xi-facts">
                <div className="hero-big">
                  {shown.chemistry}
                  <span className="of">/33</span>
                </div>
                <div className="muted small">chemistry</div>
                <div>
                  <strong>{fmt3(shown.objective)}</strong>{" "}
                  <span className="muted small">
                    {OBJECTIVE_LABEL[record.settings.objective].toLowerCase()} objective
                  </span>
                </div>
                <div className="muted small">
                  avg score {fmt2(shown.meanPositionalScore)} · {record.profile.name}
                </div>
                <div>
                  {shown.optimality === "optimal" && (
                    <Badge tone="green">Optimal under the model</Badge>
                  )}
                  {shown.optimality === "feasible" && <Badge tone="warn">Not proven optimal</Badge>}
                  {shown.optimality === "edited" && <Badge tone="blue">Edited by hand</Badge>}
                </div>
                <div className="muted small">{dateTime(record.savedAt)}</div>
                {record.snapshot.newerSnapshotAt !== null && (
                  <div className="small warn-text">Based on an older import</div>
                )}
              </div>
            </div>
          ) : (
            <div>
              <p className="muted">No lineup yet.</p>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  go("optimizer");
                }}
              >
                Generate my first XI
              </button>
            </div>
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
          {scope && record && (
            <p className="small muted">
              {scope.fullInfeasible
                ? "Proven: no XI reaches 33/33 within this scope."
                : scope.proven
                  ? "Proven: a completed search found no higher chemistry within this scope."
                  : `Highest among ${String(scope.runs)} result${scope.runs === 1 ? "" : "s"} in this scope; not a proven maximum.`}{" "}
              Scope: this import{scopeText ? ` · ${scopeText}` : ""}
              {record.classifications === null
                ? " · declarations unknown (older result)"
                : " · declarations as used"}
              .
            </p>
          )}
          {record && scope && !scope.proven && !scope.fullInfeasible && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                const st = record.settings;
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
                    {r.chemistry ?? "—"}/33 ·{" "}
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
