/**
 * An XI on the pitch with its summary and honest labels, plus the player
 * panel: analysis, replacements with recalculated effects, apply (when
 * editing), and lock/exclude controls.
 */
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { api, errorText } from "../api.js";
import {
  capitalize,
  fmt1,
  fmt2,
  fmt3,
  OBJECTIVE_LABEL,
  resultLabel,
  seconds,
  signed,
} from "../lib/format.js";
import { useStore } from "../store.js";
import { ScoreBreakdown } from "./ScoreBreakdown.js";
import { settingsConflicts } from "../lib/conflicts.js";
import { attributeName } from "../lib/labels.js";
import type {
  AlternativeDto,
  ClubCardDto,
  DeclaredClassification,
  DisplayLineupDto,
  InspectDto,
  OptimizationResult,
  OptimizeRequestDto,
} from "../types.js";
import { StyleOptions, StyleSummaryPanel } from "./ChemistryStyles.js";
import { Pitch } from "./Pitch.js";
import { displayName } from "./PlayerCard.js";
import { Badge, Banner, ChemPips, Drawer, Segmented, Spinner, Stat } from "./ui.js";

export interface LineupSource {
  readonly snapshotId: string;
  readonly settings: OptimizeRequestDto;
  readonly profileName: string;
  readonly cards: Readonly<Record<string, ClubCardDto>>;
  /** Result-level facts; null for saved squads. */
  readonly result: Pick<
    OptimizationResult,
    "status" | "cancelled" | "gap" | "solver" | "runtimeMs" | "club"
  > | null;
  /** Declarations the lineup was generated with (null when unknown, e.g. older squads). */
  readonly classifications: Readonly<Record<string, DeclaredClassification>> | null;
}

/** Present when the lineup belongs to a persisted result and may be edited. */
export interface EditingApi {
  readonly recordId: string;
  readonly rank: number;
  readonly apply: (slotId: string, itemId: number) => Promise<void>;
}

export function QualityLabels({
  lineup,
  source,
  outdated = false,
}: {
  lineup: DisplayLineupDto;
  source: LineupSource;
  /** Current locks, exclusions or declarations differ from those it was generated with. */
  outdated?: boolean;
}) {
  const incomplete = source.result ? !source.result.club.complete : false;
  return (
    <div className="labels" aria-label="What this lineup is">
      {lineup.optimality === "optimal" && (
        <Badge
          tone="green"
          title="Search completed: best possible under this app's scores and chemistry rules for these cards and the settings it was generated with."
        >
          {outdated ? "Optimal for the settings it was generated with" : "Optimal under the model"}
        </Badge>
      )}
      {outdated && (
        <Badge tone="warn" title="Your locks, exclusions or declarations have changed since.">
          Differs from current settings
        </Badge>
      )}
      {lineup.optimality === "feasible" && (
        <Badge
          tone="warn"
          title="A valid lineup, but the search stopped before proving nothing better exists."
        >
          Feasible, not proven optimal
        </Badge>
      )}
      {lineup.optimality === "edited" && (
        <Badge
          tone="blue"
          title="Changed by hand. Scores and chemistry are recalculated; optimality is not claimed."
        >
          Edited by hand · not re-optimized
        </Badge>
      )}
      {lineup.chemistryProvisional && (
        <Badge
          tone="warn"
          title="Some cards have no declared classification and were counted as standard."
        >
          Provisional chemistry
        </Badge>
      )}
      {incomplete && (
        <Badge tone="warn" title="Not every card in the club was imported; a better XI may exist.">
          Incomplete inventory
        </Badge>
      )}
      {lineup.formation.verification !== "verified" && (
        <Badge tone="warn" title={lineup.formation.notes ?? "Layout not verified in-game."}>
          Unverified formation layout
        </Badge>
      )}
    </div>
  );
}

function delta(now: number, before: number | undefined, digits: number): string | undefined {
  if (before === undefined) return undefined;
  return `${signed(now - before, digits)} vs solver XI`;
}

/** A nation or league name from the cards' code mappings; the id when none is known. */
function affiliationName(
  cards: Readonly<Record<string, ClubCardDto>>,
  kind: "nation" | "league",
  id: number | null,
): string {
  if (id === null) return "any";
  for (const c of Object.values(cards)) {
    const a = c.metadata[kind];
    if (a.id === id && a.name !== null) return a.name;
  }
  return `ID ${String(id)}`;
}

const SOLVER_NAME: Readonly<Record<string, string>> = {
  highs: "HiGHS (MIP)",
  "branch-and-bound": "Branch and bound",
};

export function LineupSummary({
  lineup,
  original,
  source,
  technical,
}: {
  lineup: DisplayLineupDto;
  original: DisplayLineupDto | null;
  source: LineupSource;
  /** Extra rows for the collapsed technical details (references, ruleset…). */
  technical?: ReactNode;
}) {
  const r = source.result;
  const label = r && lineup.optimality === "feasible" ? resultLabel(r) : null;
  const base = original && lineup.origin === "edited" ? original : null;
  // With the quality goal the objective is the average positional score: show it once.
  const sameAsAverage = Math.abs(lineup.objective - lineup.meanPositionalScore) < 0.0005;
  return (
    <div className="summary">
      <div className="summary-stats">
        <Stat
          label="Chemistry"
          tone="green"
          value={
            <>
              {lineup.chemistry}
              <span className="of">/33</span>
            </>
          }
          hint={
            delta(lineup.chemistry, base?.chemistry, 0) ??
            (lineup.chemistryProvisional ? "Provisional" : "Declared")
          }
        />
        <Stat
          label="Avg score"
          tone="blue"
          value={fmt2(lineup.meanPositionalScore)}
          hint={
            delta(lineup.meanPositionalScore, base?.meanPositionalScore, 2) ?? source.profileName
          }
        />
        {!sameAsAverage && (
          <Stat
            label="Objective"
            tone="gold"
            value={fmt3(lineup.objective)}
            hint={
              delta(lineup.objective, base?.objective, 3) ??
              OBJECTIVE_LABEL[source.settings.objective]
            }
          />
        )}
      </div>
      <p className="small summary-status">
        {lineup.optimality === "optimal"
          ? "Proven optimal under this app's scoring model"
          : lineup.optimality === "edited"
            ? "Edited by hand; not re-optimized, so no optimality is claimed"
            : "A valid XI, not proven optimal"}
        {r && lineup.origin === "solver" && (
          <span className="muted"> · searched in {seconds(r.runtimeMs)}</span>
        )}
      </p>
      {label && <p className="muted small">{label.detail}</p>}
      {!lineup.valid && (
        <Banner tone="bad" title="This lineup breaks a rule">
          {lineup.issues.join(" ")}
        </Banner>
      )}
      {lineup.notes
        .filter((n) => lineup.origin === "solver" || !n.startsWith("Edited by hand"))
        .map((n) => (
          <p key={n} className="muted small">
            {n}
          </p>
        ))}
      <details className="tech-details">
        <summary>Technical details</summary>
        <dl className="kv kv-compact">
          {r && lineup.origin === "solver" && (
            <>
              <dt>Gap</dt>
              <dd>
                {r.gap === null
                  ? lineup.optimality === "optimal"
                    ? "0 (proven)"
                    : "Unknown"
                  : `≤ ${fmt3(r.gap)}`}
              </dd>
              <dt>Solver</dt>
              <dd>
                {(r.solver === null ? undefined : SOLVER_NAME[r.solver]) ?? r.solver ?? "—"} ·{" "}
                {seconds(r.runtimeMs)}
              </dd>
            </>
          )}
          <dt>Formation</dt>
          <dd>
            {lineup.formation.id}
            {lineup.manager
              ? ` · manager: ${affiliationName(source.cards, "nation", lineup.manager.nationId)}, ${affiliationName(source.cards, "league", lineup.manager.leagueId)}`
              : ""}
          </dd>
          <dt>Objective</dt>
          <dd>
            {fmt3(lineup.objective)}: {lineup.objectiveDescription}
          </dd>
          {r && (
            <>
              <dt>Club data</dt>
              <dd>
                {r.club.observed}
                {r.club.expectedTotal === null
                  ? " cards (total unknown)"
                  : ` of ${String(r.club.expectedTotal)} cards`}
              </dd>
            </>
          )}
          {technical}
        </dl>
        <p className="muted small">
          Positional scores are this app&apos;s estimates of how well a card suits a position, not
          in-game ratings. &ldquo;Optimal&rdquo; means best under this model for these cards and
          settings; it does not prove the XI performs best in actual matches.
        </p>
      </details>
    </div>
  );
}

export function LineupView({
  lineup,
  original = null,
  source,
  title,
  editing = null,
  onRerun,
  technical,
}: {
  lineup: DisplayLineupDto;
  original?: DisplayLineupDto | null;
  source: LineupSource;
  title: string;
  editing?: EditingApi | null;
  /** Offered when the lineup no longer matches the current settings. */
  onRerun?: () => void;
  /** Extra rows for the summary's collapsed technical details. */
  technical?: ReactNode;
}) {
  const { prefs, settings } = useStore();
  const [slotId, setSlotId] = useState<string | null>(null);
  const conflicts = useMemo(
    () =>
      prefs
        ? settingsConflicts(
            lineup,
            prefs,
            source.classifications,
            (id) => {
              const c = source.cards[String(id)];
              return c ? displayName(c) : `Card ${String(id)}`;
            },
            settings.scoringMode,
          )
        : [],
    [prefs, lineup, source, settings.scoringMode],
  );
  const lockedSlots = useMemo(
    () =>
      new Set(
        (prefs?.positionLocks ?? [])
          .filter((l) => l.formationId === lineup.formation.id)
          .filter((l) => lineup.slots.some((s) => s.slotId === l.slotId && s.itemId === l.itemId))
          .map((l) => l.slotId),
      ),
    [prefs, lineup],
  );
  return (
    <>
      {conflicts.length > 0 && (
        <Banner
          tone="warn"
          title="This lineup no longer matches your current settings"
          {...(onRerun
            ? {
                action: (
                  <button type="button" className="btn" onClick={onRerun}>
                    Generate with current settings
                  </button>
                ),
              }
            : {})}
        >
          <ul className="plain-list">
            {conflicts.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
          Its labels describe the settings it was generated with.
        </Banner>
      )}
      <div className="lineup">
        <div className="lineup-pitch">
          <Pitch
            lineup={lineup}
            cards={source.cards}
            onOpen={setSlotId}
            label={title}
            lockedSlots={lockedSlots}
            selectedSlot={slotId}
            interactive={editing !== null}
          />
          <p className="muted small pitch-help">
            {editing
              ? "Click a player to see details, browse replacements, or lock the slot."
              : "Click a player for details."}
          </p>
        </div>
        <div className="lineup-side">
          <QualityLabels lineup={lineup} source={source} outdated={conflicts.length > 0} />
          <LineupSummary
            lineup={lineup}
            original={original}
            source={source}
            technical={technical}
          />
          <SlotTable
            lineup={lineup}
            cards={source.cards}
            onOpen={setSlotId}
            lockedSlots={lockedSlots}
          />
        </div>
        {/* Full width: the style table has many columns and stays readable here. */}
        <div className="lineup-wide">
          <StyleSummaryPanel lineup={lineup} cards={source.cards} />
        </div>
        {slotId !== null && (
          <SlotPanel
            key={slotId}
            lineup={lineup}
            source={source}
            slotId={slotId}
            editing={editing}
            locked={lockedSlots.has(slotId)}
            onClose={() => {
              setSlotId(null);
            }}
          />
        )}
      </div>
    </>
  );
}

function SlotTable({
  lineup,
  cards,
  onOpen,
  lockedSlots,
}: {
  lineup: DisplayLineupDto;
  cards: Readonly<Record<string, ClubCardDto>>;
  onOpen: (slotId: string) => void;
  lockedSlots: ReadonlySet<string>;
}) {
  return (
    <details className="slot-table">
      <summary>Position by position</summary>
      <div className="table-wrap">
        <table className="table table-compact">
          <caption className="sr-only">Starting XI</caption>
          <thead>
            <tr>
              <th scope="col">Slot</th>
              <th scope="col">Card</th>
              <th scope="col" className="num">
                OVR
              </th>
              <th scope="col" className="num">
                Score
              </th>
              <th scope="col">Chem</th>
            </tr>
          </thead>
          <tbody>
            {lineup.slots.map((s) => {
              const c = cards[String(s.itemId)];
              return (
                <tr key={s.slotId} className={s.edited ? "row-edited" : undefined}>
                  <td>{s.slotId}</td>
                  <td>
                    <button
                      type="button"
                      className="link"
                      onClick={() => {
                        onOpen(s.slotId);
                      }}
                    >
                      {c ? displayName(c) : `Card ${String(s.itemId)}`}
                    </button>{" "}
                    {s.edited && <Badge tone="blue">Edited</Badge>}
                    {lockedSlots.has(s.slotId) && <Badge tone="gold">Locked</Badge>}
                    {s.loan && <Badge tone="warn">Loan</Badge>}
                  </td>
                  <td className="num">{s.rating}</td>
                  <td className="num">{fmt1(s.positionalScore)}</td>
                  <td>
                    <ChemPips value={s.chemistry} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </details>
  );
}

function SlotPanel({
  lineup,
  source,
  slotId,
  editing,
  locked,
  onClose,
}: {
  lineup: DisplayLineupDto;
  source: LineupSource;
  slotId: string;
  editing: EditingApi | null;
  locked: boolean;
  onClose: () => void;
}) {
  const { prefs, updatePrefs, notify } = useStore();
  const [tab, setTab] = useState<"player" | "replace">("player");
  const [data, setData] = useState<InspectDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const slot = lineup.slots.find((s) => s.slotId === slotId);
  const itemId = slot?.itemId ?? 0;

  useEffect(() => {
    let live = true;
    setError(null);
    const req = editing
      ? api.inspectResult(editing.recordId, { rank: editing.rank, slotId })
      : api.inspect({
          snapshotId: source.snapshotId,
          formationId: lineup.formation.id,
          slots: lineup.slots.map((s) => ({ slotId: s.slotId, itemId: s.itemId })),
          manager: lineup.manager,
          profileId: lineup.profileId,
          scoringMode: lineup.scoringMode,
          ...(lineup.chemistryStylesId
            ? {
                chemistryStylesId: lineup.chemistryStylesId,
                stylePolicy: lineup.stylePolicy ?? "equipped",
              }
            : {}),
          objective: source.settings.objective,
          chemistryWeight: source.settings.chemistryWeight,
          slotId,
          includeActiveLoans: source.settings.includeActiveLoans,
          strictChemistry: source.settings.strictChemistry,
          minChemistry: source.settings.minChemistry,
          ...(source.classifications ? { classifications: source.classifications } : {}),
        });
    req.then(
      (d) => {
        if (live) setData(d);
      },
      (err: unknown) => {
        if (live) setError(errorText(err));
      },
    );
    return () => {
      live = false;
    };
    // prefs: locks and exclusions change which replacements are allowed.
  }, [lineup, source, slotId, editing, prefs]);

  const card = source.cards[String(itemId)] ?? data?.card;
  const excluded = prefs?.excluded.includes(itemId) ?? false;
  const formationId = lineup.formation.id;

  const run = (fn: () => Promise<void>, done: string) => {
    setBusy(true);
    fn()
      .then(() => {
        notify("good", done);
      })
      .catch((err: unknown) => {
        notify("bad", errorText(err));
      })
      .finally(() => {
        setBusy(false);
      });
  };
  const toggleLock = () => {
    run(
      () =>
        updatePrefs((p) => ({
          ...p,
          excluded: p.excluded.filter((x) => x !== itemId),
          positionLocks: locked
            ? p.positionLocks.filter((l) => !(l.formationId === formationId && l.slotId === slotId))
            : [
                ...p.positionLocks.filter(
                  (l) =>
                    l.formationId !== formationId || (l.slotId !== slotId && l.itemId !== itemId),
                ),
                { formationId, slotId, itemId },
              ],
        })),
      locked
        ? `Unlocked ${slotId}.`
        : `Locked ${card ? displayName(card) : "this card"} to ${slotId} for future ${formationId} optimizations.`,
    );
  };
  const toggleExclude = () => {
    run(
      () =>
        updatePrefs((p) => ({
          ...p,
          excluded: excluded ? p.excluded.filter((x) => x !== itemId) : [...p.excluded, itemId],
          locked: p.locked.filter((x) => x !== itemId),
          positionLocks: p.positionLocks.filter((l) => l.itemId !== itemId),
        })),
      excluded
        ? "The card can be selected again."
        : "Excluded from future optimizations. This lineup is unchanged until you replace the player or re-optimize.",
    );
  };

  const title = `${slotId} · ${card ? displayName(card) : `Card ${String(itemId)}`}`;
  return (
    <Drawer open title={title} onClose={onClose} wide>
      <div className="panel-actions-row">
        <Segmented
          label="Player panel"
          value={tab}
          onChange={setTab}
          options={[
            { value: "player", label: "Player" },
            { value: "replace", label: editing ? "Replace" : "Alternatives" },
          ]}
        />
        <div className="row">
          <button
            type="button"
            className={locked ? "btn btn-gold btn-sm" : "btn btn-sm"}
            onClick={toggleLock}
            disabled={busy}
            aria-pressed={locked}
          >
            {locked ? `Unlock ${slotId}` : `Lock to ${slotId}`}
          </button>
          <button
            type="button"
            className={excluded ? "btn btn-bad btn-sm" : "btn btn-sm"}
            onClick={toggleExclude}
            disabled={busy}
            aria-pressed={excluded}
          >
            {excluded ? "Include again" : "Exclude from optimization"}
          </button>
        </div>
      </div>
      {locked && (
        <p className="muted small">
          Locked: future {formationId} optimizations keep this card in {slotId}, and it cannot be
          replaced here until unlocked.
        </p>
      )}
      {error !== null && (
        <Banner tone="bad" title="Could not analyse this slot">
          {error}
        </Banner>
      )}
      {!data && error === null && <Spinner label="Analysing…" />}
      {data && slot && tab === "player" && <PlayerTab data={data} slot={slot} lineup={lineup} />}
      {data && slot && tab === "replace" && (
        <ReplaceTab
          data={data}
          lineup={lineup}
          slotId={slotId}
          editing={editing}
          onApplied={onClose}
        />
      )}
    </Drawer>
  );
}

function PlayerTab({
  data,
  slot,
  lineup,
}: {
  data: InspectDto;
  slot: DisplayLineupDto["slots"][number];
  lineup: DisplayLineupDto;
}) {
  return (
    <>
      <div className="detail-hero">
        <div className="detail-rating">{data.card.rating}</div>
        <div>
          <div className="detail-positions">
            <strong>{data.position}</strong>
            <span className="muted"> · eligible {data.card.eligible.join(", ")}</span>
          </div>
          <div className="badges">
            {data.card.name === null && <Badge>Name not verified</Badge>}
            {data.card.loan && <Badge tone="warn">Loan</Badge>}
            {data.card.specialVersion && <Badge tone="blue">Special</Badge>}
            <Badge tone="blue">
              Score {fmt1(slot.positionalScore)}
              {slot.positionalRank !== null &&
                ` (#${String(slot.positionalRank)} for ${slot.position})`}
            </Badge>
            <Badge tone="green">Chemistry {data.chemistry.points}/3</Badge>
            {slot.edited && <Badge tone="blue">Placed by hand</Badge>}
          </div>
        </div>
      </div>
      <div className="face-grid">
        {data.card.face.map((f) => (
          <div
            key={f.label}
            className={
              data.card.keyAttributes.includes(f.label) ? "face-cell face-cell-key" : "face-cell"
            }
          >
            <span className="face-cell-v">{f.value}</span>
            <span className="face-cell-l">{f.label}</span>
          </div>
        ))}
      </div>

      <h3 className="detail-h">Why this player</h3>
      <p>
        {slot.why ??
          (lineup.origin === "edited"
            ? "This lineup was edited by hand, so the solver's reasoning does not apply. The score and chemistry below are recalculated."
            : "No explanation available.")}
      </p>

      <h3 className="detail-h">Positional score explanation</h3>
      {data.breakdown && <ScoreBreakdown b={data.breakdown} />}
      {data.styles && <StyleOptions rec={data.styles} />}
      <p className="muted small">{data.score.explanation.summary}</p>
      <table className="table table-compact">
        <caption className="sr-only">Baseline score terms (face attributes)</caption>
        <thead>
          <tr>
            <th scope="col">Term</th>
            <th scope="col" className="num">
              Value
            </th>
            <th scope="col" className="num">
              Weight
            </th>
            <th scope="col" className="num">
              Points
            </th>
          </tr>
        </thead>
        <tbody>
          {data.score.explanation.baselineTerms.map((t) => (
            <tr key={t.key}>
              <td>{attributeName(t.key)}</td>
              <td className="num">{fmt1(t.value)}</td>
              <td className="num">{t.weight.toFixed(3)}</td>
              <td className="num">{fmt2(t.contribution)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <h3 className="detail-h">Chemistry contributions</h3>
      {data.chemistry.special !== null ? (
        <p>{data.chemistry.special}</p>
      ) : (
        <table className="table table-compact">
          <caption className="sr-only">Chemistry links</caption>
          <thead>
            <tr>
              <th scope="col">Link</th>
              <th scope="col">ID</th>
              <th scope="col" className="num">
                Count in XI
              </th>
              <th scope="col" className="num">
                Points
              </th>
            </tr>
          </thead>
          <tbody>
            {(["club", "league", "nation"] as const).map((k) => (
              <tr key={k}>
                <td>{capitalize(k)}</td>
                <td>{data.chemistry[k].id ?? "Unknown"}</td>
                <td className="num">{data.chemistry[k].count}</td>
                <td className="num">{data.chemistry[k].points}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="muted small">
        {data.chemistry.inPosition ? "In position." : "Out of position: no chemistry."}{" "}
        {data.chemistry.managerCounted ? "The manager adds to this player's links." : ""}
        {data.chemistry.uncappedPoints > data.chemistry.points
          ? ` ${String(data.chemistry.uncappedPoints)} points before the cap of 3.`
          : ""}
      </p>
    </>
  );
}

function ReplaceTab({
  data,
  lineup,
  slotId,
  editing,
  onApplied,
}: {
  data: InspectDto;
  lineup: DisplayLineupDto;
  slotId: string;
  editing: EditingApi | null;
  onApplied: () => void;
}) {
  const [onlyAllowed, setOnlyAllowed] = useState(true);
  const [selected, setSelected] = useState<number | null>(null);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const shown = data.alternatives.filter((a) => !onlyAllowed || a.blocked === null);
  const pick: AlternativeDto | undefined = data.alternatives.find(
    (a) => a.card.itemId === selected,
  );
  const currentRating = lineup.slots.find((s) => s.slotId === slotId)?.rating;

  const apply = () => {
    if (!editing || pick?.blocked !== null) return;
    setApplying(true);
    setError(null);
    editing.apply(slotId, pick.card.itemId).then(onApplied, (err: unknown) => {
      setError(errorText(err));
      setApplying(false);
    });
  };

  return (
    <div className="replace">
      <p className="muted small">
        {data.eligibleCount} card{data.eligibleCount === 1 ? "" : "s"} outside the XI can play{" "}
        {data.position}
        {data.alternatives.length < data.eligibleCount
          ? `; the ${String(data.alternatives.length)} strongest are listed`
          : ""}
        . Effects are recalculated for the whole squad, including every teammate's chemistry.
      </p>
      <label className="check check-sm">
        <input
          type="checkbox"
          checked={onlyAllowed}
          onChange={(e) => {
            setOnlyAllowed(e.target.checked);
          }}
        />
        Only cards allowed by the current settings
      </label>
      {shown.length === 0 ? (
        <p className="muted">
          No allowed replacements. Untick the box to see why other cards are blocked.
        </p>
      ) : (
        <div className="table-wrap replace-list">
          <table className="table table-compact">
            <caption className="sr-only">Replacements for {slotId}</caption>
            <thead>
              <tr>
                <th scope="col">Card</th>
                <th scope="col" className="num">
                  Score
                </th>
                <th scope="col" className="num">
                  Avg
                </th>
                <th scope="col" className="num">
                  Chem
                </th>
                <th scope="col" className="num">
                  Objective
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.map((a) => (
                <tr
                  key={a.card.itemId}
                  className={[
                    selected === a.card.itemId ? "row-selected" : "",
                    a.blocked !== null ? "row-muted" : "",
                  ].join(" ")}
                >
                  <td>
                    <button
                      type="button"
                      className="link"
                      aria-pressed={selected === a.card.itemId}
                      onClick={() => {
                        setSelected(a.card.itemId);
                      }}
                    >
                      {displayName(a.card)}
                    </button>{" "}
                    <span className="muted small">
                      {a.card.rating} {a.card.preferred}
                    </span>
                    {a.blocked !== null && <div className="small blocked">{a.blocked}</div>}
                  </td>
                  <td className="num">{fmt1(a.score)}</td>
                  <td className={`num ${tone(a.deltaMean)}`}>{signed(a.deltaMean)}</td>
                  <td className={`num ${tone(a.deltaChemistry)}`}>{signed(a.deltaChemistry, 0)}</td>
                  <td className={`num ${tone(a.deltaObjective)}`}>{signed(a.deltaObjective, 3)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {pick && (
        <div className="preview" aria-live="polite">
          <h3 className="detail-h">Preview</h3>
          <p>
            Replace {displayName(data.card)} ({currentRating}) with {displayName(pick.card)} (
            {pick.card.rating}) at {slotId}:
          </p>
          <div className="preview-grid">
            <Stat
              label="Chemistry"
              tone="green"
              value={`${String(data.lineup.chemistry + pick.deltaChemistry)}/33`}
              hint={`${signed(pick.deltaChemistry, 0)} (now ${String(data.lineup.chemistry)})`}
            />
            <Stat
              label="Avg score"
              tone="blue"
              value={fmt2(data.lineup.meanPositionalScore + pick.deltaMean)}
              hint={signed(pick.deltaMean)}
            />
            <Stat
              label="Objective"
              tone="gold"
              value={fmt3(data.lineup.objective + pick.deltaObjective)}
              hint={signed(pick.deltaObjective, 3)}
            />
          </div>
          {pick.blocked !== null ? (
            <Banner tone="warn" title="Not allowed">
              {pick.blocked}
            </Banner>
          ) : editing ? (
            <>
              <p className="muted small">
                Applying makes this a hand-edited lineup, so it will no longer be labelled optimal.
                You can undo, or restore the solver's XI, at any time.
              </p>
              <button type="button" className="btn btn-primary" onClick={apply} disabled={applying}>
                {applying ? "Applying…" : "Apply replacement"}
              </button>
            </>
          ) : (
            <p className="muted small">
              This view is read-only. Open the result in the optimizer to edit it.
            </p>
          )}
          {error !== null && (
            <Banner tone="bad" title="Not applied">
              {error}
            </Banner>
          )}
        </div>
      )}
    </div>
  );
}

function tone(n: number): string {
  return n > 1e-9 ? "up" : n < -1e-9 ? "down" : "";
}
