/**
 * Saved (route #/squads): saved squads (reopen, compare, export, delete) and
 * saved hypothetical transfer plans (open on the Transfers page, delete).
 * Edited squads are always labelled as such and keep the solver lineup they
 * started from. Transfer plans are hypothetical and never change the club.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { api, errorText } from "../api.js";
import { LineupDiff } from "../components/LineupDiff.js";
import { LineupView } from "../components/LineupView.js";
import { displayName } from "../components/PlayerCard.js";
import { Badge, Banner, Empty, Panel, Spinner } from "../components/ui.js";
import type { CompareSide } from "../lib/compare.js";
import { dateTime, fmt2, fmt3, OBJECTIVE_LABEL, seconds } from "../lib/format.js";
import { useStore, type Page } from "../store.js";
import { coins } from "../lib/transfers.js";
import type { SavedSquadDto, SavedSquadSummaryDto, SavedTransferPlanSummaryDto } from "../types.js";

function sideOf(s: SavedSquadDto): CompareSide {
  return {
    label: s.name,
    lineup: s.lineup,
    profileId: s.profile.id,
    profileVersion: s.profile.version,
    profileName: s.profile.name,
    objective: s.settings.objective,
    chemistryWeight: s.settings.chemistryWeight,
    scoringMode: s.scoringMode,
    scoringReferenceId: s.lineup.scoringReferenceId,
    chemistryStylesId: s.lineup.chemistryStylesId ?? null,
    stylePolicy: s.lineup.stylePolicy ?? "equipped",
  };
}

function OptimalityBadge({ s }: { s: Pick<SavedSquadSummaryDto, "optimality"> }) {
  if (s.optimality === "edited") return <Badge tone="blue">Edited by hand</Badge>;
  return (
    <Badge tone={s.optimality === "optimal" ? "green" : "warn"}>
      {s.optimality === "optimal" ? "Optimal under the model" : "Feasible"}
    </Badge>
  );
}

export function Squads({ go }: { go: (p: Page) => void }) {
  const { notify, status, setPendingPlanId } = useStore();
  const [plans, setPlans] = useState<SavedTransferPlanSummaryDto[] | null>(null);
  const [list, setList] = useState<SavedSquadSummaryDto[] | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [open, setOpen] = useState<SavedSquadDto | null>(null);
  const [compare, setCompare] = useState<string[]>([]);
  const [pair, setPair] = useState<[SavedSquadDto, SavedSquadDto] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api.squads().then(setList, (err: unknown) => {
      setError(errorText(err));
    });
  }, []);
  useEffect(load, [load, status]);
  const loadPlans = useCallback(() => {
    api.transferPlans().then(
      (p) => {
        setPlans([...p]);
      },
      (err: unknown) => {
        setError(errorText(err));
      },
    );
  }, []);
  useEffect(loadPlans, [loadPlans, status]);

  const removePlan = (p: SavedTransferPlanSummaryDto) => {
    if (!window.confirm(`Delete the transfer plan “${p.name}”? This cannot be undone.`)) return;
    api.deleteTransferPlan(p.id).then(
      () => {
        notify("info", `Deleted “${p.name}”.`);
        loadPlans();
      },
      (err: unknown) => {
        notify("bad", errorText(err));
      },
    );
  };

  useEffect(() => {
    if (openId === null) {
      setOpen(null);
      return;
    }
    let live = true;
    api.squad(openId).then(
      (s) => {
        if (live) setOpen(s);
      },
      (err: unknown) => {
        if (live) setError(errorText(err));
      },
    );
    return () => {
      live = false;
    };
  }, [openId]);

  useEffect(() => {
    const [a, b] = compare;
    if (a === undefined || b === undefined) {
      setPair(null);
      return;
    }
    let live = true;
    Promise.all([api.squad(a), api.squad(b)]).then(
      ([x, y]) => {
        if (live) setPair([x, y]);
      },
      (err: unknown) => {
        if (live) setError(errorText(err));
      },
    );
    return () => {
      live = false;
    };
  }, [compare]);

  const remove = (s: SavedSquadSummaryDto) => {
    if (!window.confirm(`Delete “${s.name}”? This cannot be undone.`)) return;
    api.deleteSquad(s.id).then(
      () => {
        notify("info", `Deleted “${s.name}”.`);
        if (openId === s.id) setOpenId(null);
        setCompare((c) => c.filter((x) => x !== s.id));
        load();
      },
      (err: unknown) => {
        notify("bad", errorText(err));
      },
    );
  };

  const toggleCompare = (id: string) => {
    setCompare((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id].slice(-2)));
  };

  return (
    <div className="page">
      <h1 className="page-title">Saved</h1>
      {error !== null && (
        <Banner tone="bad" title="Something went wrong">
          {error}
        </Banner>
      )}
      <h2 className="section-title">Squads</h2>
      {list === null ? (
        <Spinner label="Loading squads…" />
      ) : list.length === 0 ? (
        <Panel>
          <Empty title="No saved squads">
            <p className="muted">Build an XI in the Squad Builder and save it to keep it here.</p>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                go("optimizer");
              }}
            >
              Open Squad Builder
            </button>
          </Empty>
        </Panel>
      ) : (
        <>
          <ul className="squad-list" aria-label="Saved squads">
            {list.map((s) => (
              <li key={s.id} className={`squad${openId === s.id ? " squad-on" : ""}`}>
                <button
                  type="button"
                  className="squad-main"
                  onClick={() => {
                    setOpenId(openId === s.id ? null : s.id);
                  }}
                  aria-expanded={openId === s.id}
                >
                  <span className="squad-name">{s.name}</span>
                  <span className="squad-meta">
                    {s.formationId} · {s.chemistry}/33 · avg {fmt2(s.meanPositionalScore)} ·{" "}
                    {s.profile.name}
                  </span>
                  <span className="squad-meta muted">{dateTime(s.savedAt)}</span>
                </button>
                <div className="squad-actions">
                  <OptimalityBadge s={s} />
                  <label className="check check-sm">
                    <input
                      type="checkbox"
                      checked={compare.includes(s.id)}
                      onChange={() => {
                        toggleCompare(s.id);
                      }}
                    />
                    Compare
                  </label>
                  <a className="btn btn-ghost btn-sm" href={api.exportUrl(s.id)} download>
                    Export
                  </a>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => {
                      remove(s);
                    }}
                  >
                    Delete
                  </button>
                </div>
              </li>
            ))}
          </ul>

          {pair && <ComparePair a={pair[0]} b={pair[1]} />}
          {compare.length === 1 && <p className="muted small">Select one more squad to compare.</p>}

          {openId !== null && !open && <Spinner label="Opening…" />}
          {open && <SquadDetail squad={open} />}
        </>
      )}

      <h2 className="section-title">Transfer plans</h2>
      {plans === null ? (
        <Spinner label="Loading transfer plans…" />
      ) : plans.length === 0 ? (
        <Panel>
          <Empty title="No saved transfer plans">
            <p className="muted">
              Find a purchase plan on the Transfers page and save it to keep it here. Plans are
              hypothetical: nothing is bought, and your club is not changed.
            </p>
            <button
              type="button"
              className="btn"
              onClick={() => {
                go("transfers");
              }}
            >
              Open Transfers
            </button>
          </Empty>
        </Panel>
      ) : (
        <ul className="squad-list" aria-label="Saved transfer plans">
          {plans.map((p) => (
            <li key={p.id} className="squad">
              <button
                type="button"
                className="squad-main"
                onClick={() => {
                  setPendingPlanId(p.id);
                  go("transfers");
                }}
              >
                <span className="squad-name">{p.name}</span>
                <span className="squad-meta">
                  {p.purchases} purchase{p.purchases === 1 ? "" : "s"} · {coins(p.coins)} of{" "}
                  {coins(p.budget)} coins ·{" "}
                  {p.objectiveChange === null
                    ? "no change"
                    : `${p.objectiveChange >= 0 ? "+" : ""}${fmt3(p.objectiveChange)} objective`}
                </span>
                <span className="squad-meta muted">
                  {dateTime(p.savedAt)} · opens on the Transfers page
                </span>
              </button>
              <div className="squad-actions">
                <Badge tone="neutral">Hypothetical</Badge>
                {p.synthetic && <Badge tone="warn">Demo data</Badge>}
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  aria-label={`Delete transfer plan ${p.name}`}
                  onClick={() => {
                    removePlan(p);
                  }}
                >
                  Delete
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function SquadDetail({ squad }: { squad: SavedSquadDto }) {
  const p = squad.presence;
  const st = squad.settings;
  const source = useMemo(
    () => ({
      snapshotId: squad.snapshotId,
      settings: squad.settings,
      profileName: squad.profile.name,
      cards: squad.cards,
      result: null,
      classifications: squad.classifications,
    }),
    [squad],
  );
  const name = (id: number) => {
    const c = squad.cards[String(id)];
    return c ? displayName(c) : String(id);
  };
  const changes = squad.originalLineup
    ? squad.lineup.slots.filter(
        (s) => squad.originalLineup?.slots.find((o) => o.slotId === s.slotId)?.itemId !== s.itemId,
      )
    : [];
  return (
    <Panel title={squad.name}>
      {p.removed.length > 0 ? (
        <Banner tone="bad" title="Cards missing from your latest complete club">
          {p.message} {p.removed.map(name).join(", ")}
        </Banner>
      ) : p.notSeenInLatestPartial.length > 0 ? (
        <Banner tone="info" title="Some cards were not in the latest (partial) import">
          {p.message}
        </Banner>
      ) : (
        <p className="muted small">{p.message}</p>
      )}
      {squad.origin === "edited" && squad.originalLineup && (
        <Banner tone="info" title="Edited by hand">
          Started from the solver's XI (
          {squad.originalLineup.optimality === "optimal" ? "proven optimal" : "feasible"}, objective{" "}
          {fmt3(squad.originalLineup.objective)}, {squad.originalLineup.chemistry}/33).{" "}
          {changes.length} position{changes.length === 1 ? "" : "s"} changed:{" "}
          {changes
            .map((c) => {
              const before = squad.originalLineup?.slots.find((o) => o.slotId === c.slotId)?.itemId;
              return `${c.slotId} ${before === undefined ? "?" : name(before)} → ${name(c.itemId)}`;
            })
            .join("; ")}
          . No optimality is claimed for the edited XI.
        </Banner>
      )}
      <LineupView
        lineup={squad.lineup}
        original={squad.originalLineup}
        source={source}
        title={`${squad.name} lineup`}
      />
      <h3 className="detail-h">Recorded settings</h3>
      <dl className="kv kv-compact">
        <dt>Snapshot</dt>
        <dd>{squad.snapshotId}</dd>
        <dt>Profile</dt>
        <dd>
          {squad.profile.name} v{squad.profile.version}
        </dd>
        <dt>Ruleset</dt>
        <dd>
          {squad.ruleset.id} v{squad.ruleset.version}
        </dd>
        <dt>Objective</dt>
        <dd>
          {OBJECTIVE_LABEL[st.objective]}
          {st.objective === "balanced" && `, chemistry weight ${String(st.chemistryWeight)}`}
        </dd>
        <dt>Constraints</dt>
        <dd>
          min chemistry {st.minChemistry}, loans{" "}
          {st.includeActiveLoans ? "active allowed" : "excluded"}, {st.lockedItems.length} locked,{" "}
          {st.excludedItems.length} excluded, {st.positionLocks.length} slot locks
          {st.strictChemistry ? ", declared classifications only" : ""}
        </dd>
        <dt>Search budget</dt>
        <dd>{seconds(st.timeLimitMs)}</dd>
        <dt>Saved</dt>
        <dd>{dateTime(squad.savedAt)}</dd>
      </dl>
    </Panel>
  );
}

function ComparePair({ a, b }: { a: SavedSquadDto; b: SavedSquadDto }) {
  const cards = useMemo(() => ({ ...a.cards, ...b.cards }), [a, b]);
  const sa = useMemo(() => sideOf(a), [a]);
  const sb = useMemo(() => sideOf(b), [b]);
  return (
    <Panel title={`Comparison: ${a.name} vs ${b.name}`}>
      <LineupDiff a={sa} b={sb} cards={cards} />
    </Panel>
  );
}
