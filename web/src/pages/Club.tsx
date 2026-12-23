/**
 * My Club: grid and table views, search, filters, sorting, card details.
 */
import { useDeferredValue, useId, useMemo, useState } from "react";
import { ImportPanel, SnapshotPicker } from "../components/ImportPanel.js";
import { ClubCard, displayName, versionLabel } from "../components/PlayerCard.js";
import { PlayerDrawer } from "../components/PlayerDrawer.js";
import { Badge, Empty, Panel, Segmented } from "../components/ui.js";
import {
  activeFilterCount,
  EMPTY_FILTERS,
  filterCards,
  idOptions,
  scoreAt,
  sortCards,
  type CardFilters,
  type SortKey,
} from "../lib/filters.js";
import { CLASSIFICATION_LABEL, fmt1, TRADEABILITY_LABEL } from "../lib/format.js";
import { ScoringModeSelect } from "../components/ScoreBreakdown.js";
import { useStore } from "../store.js";

const POSITIONS = [
  "GK",
  "RB",
  "RWB",
  "CB",
  "LB",
  "LWB",
  "CDM",
  "CM",
  "CAM",
  "RM",
  "LM",
  "RW",
  "LW",
  "CF",
  "ST",
];

export function Club() {
  const { club, clubError, meta, clubProfileId, setClubProfileId, settings, setSettings } =
    useStore();
  const [view, setView] = useState<"grid" | "table">("grid");
  const [filters, setFilters] = useState<CardFilters>(EMPTY_FILTERS);
  const [sortKey, setSortKey] = useState<SortKey>("rating");
  const [selected, setSelected] = useState<number | null>(null);
  const [showImport, setShowImport] = useState(false);
  // Filters sit open in a compact grid on wide screens and start collapsed on phones.
  const [filtersOpen, setFiltersOpen] = useState(
    () =>
      typeof window.matchMedia !== "function" || window.matchMedia("(min-width: 761px)").matches,
  );
  const search = useDeferredValue(filters.search);
  const ids = { search: useId(), sort: useId(), profile: useId() };

  const cards = useMemo(() => club?.cards ?? [], [club]);
  const shown = useMemo(
    () =>
      sortCards(filterCards(cards, { ...filters, search }), {
        key: filters.position !== "" && sortKey === "score" ? "position-score" : sortKey,
        position: filters.position,
        descending: sortKey !== "ref",
      }),
    [cards, filters, search, sortKey],
  );
  const leagues = useMemo(
    () =>
      idOptions(
        cards,
        (c) => c.leagueId,
        (c) => c.metadata.league.name,
      ),
    [cards],
  );
  const nations = useMemo(
    () =>
      idOptions(
        cards,
        (c) => c.nationId,
        (c) => c.metadata.nation.name,
      ),
    [cards],
  );
  const clubs = useMemo(
    () =>
      idOptions(
        cards,
        (c) => c.clubId,
        (c) => c.metadata.club.name,
      ),
    [cards],
  );
  const affiliationNote = useMemo(() => {
    const opts = [...leagues, ...nations, ...clubs];
    const unnamed = opts.filter((o) => o.label === null).length;
    if (unnamed === 0) return null;
    return unnamed === opts.length
      ? "League, nation and club appear as IDs because no verified names are loaded."
      : "League, nation and club appear as IDs where no verified name is loaded.";
  }, [leagues, nations, clubs]);
  const selectedCard = cards.find((c) => c.itemId === selected) ?? null;
  const set = <K extends keyof CardFilters>(k: K, v: CardFilters[K]) => {
    setFilters((f) => ({ ...f, [k]: v }));
  };
  const numOrNull = (v: string) => (v === "" ? null : Number(v));
  const nFilters = activeFilterCount(filters);
  const scorePos = filters.position !== "" ? filters.position : undefined;

  return (
    <div className="page">
      <div className="page-head">
        <h1 className="page-title">My Club</h1>
        <div className="row">
          <SnapshotPicker />
          <button
            type="button"
            className="btn"
            aria-expanded={showImport}
            onClick={() => {
              setShowImport((v) => !v);
            }}
          >
            Import file
          </button>
        </div>
      </div>
      {showImport && (
        <Panel title="Import a club export">
          <ImportPanel compact />
        </Panel>
      )}
      {!club ? (
        <Panel>
          <Empty title="No club loaded">
            <p className="muted">{clubError ?? "Loading…"}</p>
          </Empty>
          {!showImport && <ImportPanel />}
        </Panel>
      ) : (
        <>
          <div className="toolbar" role="search">
            <label className="field field-grow" htmlFor={ids.search}>
              <span>Search</span>
              <input
                id={ids.search}
                type="search"
                placeholder="Player, card version, club or league"
                value={filters.search}
                onChange={(e) => {
                  set("search", e.target.value);
                }}
              />
            </label>
            <label className="field" htmlFor={ids.sort}>
              <span>Sort by</span>
              <select
                id={ids.sort}
                value={sortKey}
                onChange={(e) => {
                  setSortKey(e.target.value as SortKey);
                }}
              >
                <option value="rating">Rating</option>
                <option value="score">
                  {filters.position === ""
                    ? "Best positional score"
                    : `Score at ${filters.position}`}
                </option>
                <option value="ref">Reference</option>
              </select>
            </label>
            <label className="field" htmlFor={ids.profile}>
              <span>Playing style</span>
              <select
                id={ids.profile}
                value={clubProfileId}
                onChange={(e) => {
                  setClubProfileId(e.target.value);
                }}
              >
                {(meta?.profiles ?? []).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            <ScoringModeSelect
              id="club-scoring-mode"
              value={settings.scoringMode}
              modes={meta?.scoringModes ?? []}
              onChange={(m) => {
                setSettings((s) => ({ ...s, scoringMode: m }));
              }}
            />
            <Segmented
              label="View"
              value={view}
              onChange={setView}
              options={[
                { value: "grid", label: "Grid" },
                { value: "table", label: "Table" },
              ]}
            />
          </div>

          <details
            className="filters"
            open={filtersOpen || nFilters > 0}
            onToggle={(e) => {
              setFiltersOpen(e.currentTarget.open);
            }}
          >
            <summary>
              Filters {nFilters > 0 && <Badge tone="blue">{nFilters} active</Badge>}
            </summary>
            <div className="filter-grid">
              <label className="field">
                <span>Position (eligible)</span>
                <select
                  value={filters.position}
                  onChange={(e) => {
                    set("position", e.target.value);
                  }}
                >
                  <option value="">Any</option>
                  {POSITIONS.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>League</span>
                <select
                  value={filters.leagueId ?? ""}
                  onChange={(e) => {
                    set("leagueId", numOrNull(e.target.value));
                  }}
                >
                  <option value="">Any</option>
                  {leagues.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label ?? `ID ${String(o.value)}`} ({o.count})
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>Nation</span>
                <select
                  value={filters.nationId ?? ""}
                  onChange={(e) => {
                    set("nationId", numOrNull(e.target.value));
                  }}
                >
                  <option value="">Any</option>
                  {nations.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label ?? `ID ${String(o.value)}`} ({o.count})
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>Club</span>
                <select
                  value={filters.clubId ?? ""}
                  onChange={(e) => {
                    set("clubId", numOrNull(e.target.value));
                  }}
                >
                  <option value="">Any</option>
                  {clubs.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label ?? `ID ${String(o.value)}`} ({o.count})
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>Special version</span>
                <select
                  value={filters.special}
                  onChange={(e) => {
                    set("special", e.target.value as CardFilters["special"]);
                  }}
                >
                  <option value="any">Any</option>
                  <option value="yes">Special only</option>
                  <option value="no">Base only</option>
                </select>
              </label>
              <label className="field">
                <span>Tradeability</span>
                <select
                  value={filters.tradeability}
                  onChange={(e) => {
                    set("tradeability", e.target.value as CardFilters["tradeability"]);
                  }}
                >
                  <option value="any">Any</option>
                  <option value="tradeable">Tradeable</option>
                  <option value="untradeable">Untradeable</option>
                  <option value="unknown">Unknown</option>
                </select>
              </label>
              <label className="field">
                <span>Loans</span>
                <select
                  value={filters.loans}
                  onChange={(e) => {
                    set("loans", e.target.value as CardFilters["loans"]);
                  }}
                >
                  <option value="any">Any</option>
                  <option value="yes">Loans only</option>
                  <option value="no">No loans</option>
                </select>
              </label>
              <label className="field">
                <span>Optimizer status</span>
                <select
                  value={filters.status}
                  onChange={(e) => {
                    set("status", e.target.value as CardFilters["status"]);
                  }}
                >
                  <option value="any">Any</option>
                  <option value="locked">Locked</option>
                  <option value="excluded">Excluded</option>
                </select>
              </label>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => {
                  setFilters({ ...EMPTY_FILTERS, search: filters.search });
                }}
                disabled={nFilters === 0}
              >
                Clear filters
              </button>
            </div>
          </details>

          <p className="muted small" aria-live="polite">
            Showing {shown.length} of {cards.length} cards.
            {affiliationNote === null ? null : ` ${affiliationNote}`}
          </p>

          {shown.length === 0 ? (
            <Empty title="No cards match" />
          ) : view === "grid" ? (
            <div className="card-grid">
              {shown.map((c) => (
                <ClubCard
                  key={c.itemId}
                  card={c}
                  onOpen={(x) => {
                    setSelected(x.itemId);
                  }}
                  {...(scorePos !== undefined ? { scorePosition: scorePos } : {})}
                />
              ))}
            </div>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <caption className="sr-only">Club cards</caption>
                <thead>
                  <tr>
                    <th scope="col">Card</th>
                    <th scope="col" className="num">
                      OVR
                    </th>
                    <th scope="col">Pos</th>
                    <th scope="col">Alt</th>
                    <th scope="col" className="num">
                      {scorePos ? `Score ${scorePos}` : "Best score"}
                    </th>
                    <th scope="col">Club · League · Nation</th>
                    <th scope="col">Trade</th>
                    <th scope="col">Flags</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((c) => {
                    const sc = scorePos ? scoreAt(c, scorePos) : (c.bestScore?.score ?? null);
                    return (
                      <tr key={c.itemId} className={c.excluded ? "row-muted" : undefined}>
                        <td>
                          <button
                            type="button"
                            className="link"
                            onClick={() => {
                              setSelected(c.itemId);
                            }}
                          >
                            {displayName(c)}
                          </button>
                          {versionLabel(c) !== null && (
                            <span className="muted small"> {versionLabel(c)}</span>
                          )}
                        </td>
                        <td className="num">{c.rating}</td>
                        <td>{c.preferred}</td>
                        <td>{c.alternates.join(" ")}</td>
                        <td className="num">
                          {sc === null ? "—" : fmt1(sc)}
                          {!scorePos && c.bestScore && (
                            <span className="muted"> {c.bestScore.position}</span>
                          )}
                        </td>
                        <td className="muted">
                          {[
                            [c.metadata.club.name, c.clubId],
                            [c.metadata.league.name, c.leagueId],
                            [c.metadata.nation.name, c.nationId],
                          ]
                            .map(([n, id]) => n ?? (id === null ? "?" : `ID ${String(id)}`))
                            .join(" · ")}
                        </td>
                        <td>{TRADEABILITY_LABEL[c.tradeability]}</td>
                        <td>
                          {c.specialVersion && <Badge tone="blue">Special</Badge>}
                          {c.loan && <Badge tone="warn">Loan</Badge>}
                          {c.locked && <Badge tone="gold">Locked</Badge>}
                          {c.excluded && <Badge tone="bad">Excluded</Badge>}
                          {c.classification !== "unknown" && (
                            <Badge tone="green">
                              {CLASSIFICATION_LABEL[c.classification] ?? c.classification}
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
        </>
      )}
      <PlayerDrawer
        card={selectedCard}
        onClose={() => {
          setSelected(null);
        }}
      />
    </div>
  );
}
