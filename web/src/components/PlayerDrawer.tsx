/**
 * Club card detail: verified values only, unknowns stated, plus the user's
 * optimization controls (lock, exclude, declared chemistry classification).
 */
import { useState } from "react";
import { errorText } from "../api.js";
import { CLASSIFICATION_LABEL, fmt1, pct, TRADEABILITY_LABEL } from "../lib/format.js";
import { useStore } from "../store.js";
import type { ClubCardDto, CodeDto, DeclaredClassification } from "../types.js";
import { ScoreBreakdown } from "./ScoreBreakdown.js";
import { PlayerStyleRecommendations } from "./ChemistryStyles.js";
import { MetadataPanel } from "./MetadataPanel.js";
import { displayName } from "./PlayerCard.js";
import { Badge, Drawer } from "./ui.js";

function Codes({ title, codes }: { title: string; codes: readonly CodeDto[] }) {
  return (
    <div className="kv-block">
      <h4>{title}</h4>
      {codes.length === 0 ? (
        <p className="muted">None on this card.</p>
      ) : (
        <ul className="chips">
          {codes.map((c, i) => (
            <li
              key={`${String(c.code)}-${String(i)}`}
              className={c.label ? "chip" : "chip chip-unknown"}
            >
              {c.label ?? `Code ${String(c.code)}`}
              {c.label === null && <span className="sr-only"> (meaning not verified)</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function affiliationText(name: string | null, id: number | null): string {
  if (id === null) return "Unknown";
  return name === null ? `ID ${String(id)}` : `${name} (ID ${String(id)})`;
}

const DECLARABLE: readonly (DeclaredClassification | "")[] = [
  "",
  "standard",
  "icon",
  "hero",
  "hall-of-fut",
];

export function PlayerDrawer({ card, onClose }: { card: ClubCardDto | null; onClose: () => void }) {
  const { updatePrefs, notify } = useStore();
  const [busy, setBusy] = useState(false);
  if (!card) return null;
  const id = card.itemId;

  const change = (fn: Parameters<typeof updatePrefs>[0], done: string) => {
    setBusy(true);
    updatePrefs(fn)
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
    change(
      (p) => ({
        ...p,
        locked: card.locked ? p.locked.filter((x) => x !== id) : [...p.locked, id],
        excluded: p.excluded.filter((x) => x !== id),
      }),
      card.locked ? "Card unlocked." : "Card locked into every optimized XI.",
    );
  };
  const toggleExclude = () => {
    change(
      (p) => ({
        ...p,
        excluded: card.excluded ? p.excluded.filter((x) => x !== id) : [...p.excluded, id],
        locked: p.locked.filter((x) => x !== id),
      }),
      card.excluded ? "Card can be selected again." : "Card excluded from optimization.",
    );
  };
  const declare = (value: DeclaredClassification | "") => {
    change(
      (p) => {
        const rest = Object.fromEntries(
          Object.entries(p.classifications).filter(([k]) => k !== String(id)),
        );
        return { ...p, classifications: value === "" ? rest : { ...rest, [String(id)]: value } };
      },
      value === ""
        ? "Classification cleared."
        : `Declared as ${CLASSIFICATION_LABEL[value] ?? value}.`,
    );
  };

  const scores = [...card.scores].sort((a, b) => b.score - a.score);
  const maxScore = Math.max(1, ...scores.map((s) => s.score));
  return (
    <Drawer open title={displayName(card)} onClose={onClose}>
      <div className="detail-hero">
        <div className="detail-rating">{card.rating}</div>
        <div>
          <div className="detail-positions">
            <strong>{card.preferred}</strong>
            {card.alternates.length > 0 && (
              <span className="muted"> · also {card.alternates.join(", ")}</span>
            )}
          </div>
          <div className="badges">
            {card.name === null && (
              <Badge title="No verified metadata names this card">Name not verified</Badge>
            )}
            {card.specialVersion && <Badge tone="blue">Special version</Badge>}
            <Badge>{TRADEABILITY_LABEL[card.tradeability]}</Badge>
            {card.loan && <Badge tone="warn">Loan</Badge>}
            {card.locked && <Badge tone="gold">Locked</Badge>}
            {card.excluded && <Badge tone="bad">Excluded</Badge>}
          </div>
          <div className="muted small">
            Reference {card.ref} · Item ID {card.itemId}
          </div>
        </div>
      </div>

      <div className="detail-actions">
        <button
          type="button"
          className={card.locked ? "btn btn-gold" : "btn"}
          onClick={toggleLock}
          disabled={busy}
          aria-pressed={card.locked}
        >
          {card.locked ? "Unlock" : "Lock in XI"}
        </button>
        <button
          type="button"
          className={card.excluded ? "btn btn-bad" : "btn"}
          onClick={toggleExclude}
          disabled={busy}
          aria-pressed={card.excluded}
        >
          {card.excluded ? "Include again" : "Exclude"}
        </button>
      </div>

      <h3 className="detail-h">Face attributes</h3>
      <div className="face-grid">
        {card.face.map((f) => (
          <div key={f.label} className="face-cell">
            <span className="face-cell-v">{f.value}</span>
            <span className="face-cell-l">{f.label}</span>
          </div>
        ))}
      </div>
      <MetadataPanel m={card.metadata} />

      <h3 className="detail-h">Positional suitability</h3>
      <p className="muted small">
        Heuristic scores from this app's model (selected tactical profile and scoring mode), not
        in-game values.
      </p>
      <ul className="bars" aria-label="Positional scores">
        {scores.map((s) => (
          <li key={s.position} className="bar-row">
            <span className="bar-label">{s.position}</span>
            <span className="bar-track" aria-hidden="true">
              <span
                className="bar-fill bar-green"
                style={{ width: `${String((s.score / maxScore) * 100)}%` }}
              />
            </span>
            <span className="bar-value">{fmt1(s.score)}</span>
          </li>
        ))}
      </ul>
      {card.bestScore?.breakdown && (
        <>
          <h4 className="detail-h small">How the {card.bestScore.position} score is built</h4>
          <ScoreBreakdown b={card.bestScore.breakdown} />
        </>
      )}
      {card.chemistryStyle && (
        <>
          <h4 className="detail-h small">
            Chemistry style <Badge tone="warn">experimental</Badge>
          </h4>
          <p className="small">
            Equipped:{" "}
            <strong>
              {card.chemistryStyle.name ??
                (card.chemistryStyle.id === null
                  ? "none recorded"
                  : `unknown style #${String(card.chemistryStyle.id)}`)}
            </strong>
            . {card.chemistryStyle.scorable ? "" : card.chemistryStyle.reason}
          </p>
          {card.bestScore?.chemistryLevels && (
            <table className="mini-table" aria-label="Score by individual chemistry">
              <thead>
                <tr>
                  <th scope="col">{card.bestScore.position} at chemistry</th>
                  {card.bestScore.chemistryLevels.map((_, k) => (
                    <th key={k} scope="col">
                      {k}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                <tr>
                  <th scope="row">Score</th>
                  {card.bestScore.chemistryLevels.map((v, k) => (
                    <td key={k} className="num">
                      {fmt1(v)}
                    </td>
                  ))}
                </tr>
              </tbody>
            </table>
          )}
          <p className="muted small">
            Used only by the chemistry-adjusted objective. Boosts come from a provider table, not
            verified in-game; a card without checked detailed attributes gets none.
          </p>
          {card.chemistryStyle.scorable ? (
            <PlayerStyleRecommendations key={card.itemId} card={card} />
          ) : (
            <p className="muted small">
              No style recommendations: they need checked, unmodified detailed attributes.
            </p>
          )}
        </>
      )}

      <h3 className="detail-h">PlayStyles and Roles</h3>
      <Codes title="PlayStyles" codes={card.playStyles} />
      <Codes title="PlayStyles+" codes={card.playStylesPlus} />
      <Codes title="Roles+" codes={card.rolesPlus} />
      <Codes title="Roles++" codes={card.rolesPlusPlus} />
      <p className="muted small">
        Codes without a verified mapping are shown as raw codes, never guessed.
      </p>

      <h3 className="detail-h">Chemistry</h3>
      <dl className="kv">
        <dt>Club</dt>
        <dd>{affiliationText(card.metadata.club.name, card.clubId)}</dd>
        <dt>League</dt>
        <dd>{affiliationText(card.metadata.league.name, card.leagueId)}</dd>
        <dt>Nation</dt>
        <dd>{affiliationText(card.metadata.nation.name, card.nationId)}</dd>
      </dl>
      <label className="field">
        <span>Declared classification</span>
        <select
          value={
            card.classification === "unknown" || card.classification === "custom-boost"
              ? ""
              : card.classification
          }
          onChange={(e) => {
            declare(e.target.value as DeclaredClassification | "");
          }}
          disabled={busy}
        >
          {DECLARABLE.map((v) => (
            <option key={v} value={v}>
              {v === "" ? "Not declared (chemistry provisional)" : CLASSIFICATION_LABEL[v]}
            </option>
          ))}
        </select>
      </label>
      <p className="muted small">
        Declare Icon, Hero or Hall of FUT only after checking the card in-game. It is never inferred
        from card codes.
      </p>

      <h3 className="detail-h">Other details</h3>
      <dl className="kv">
        <dt>Loan</dt>
        <dd>
          {card.loan
            ? card.loan.matchesRemaining !== null
              ? `${String(card.loan.matchesRemaining)} matches left`
              : card.loan.expiresAt !== null
                ? `Expires ${new Date(card.loan.expiresAt).toLocaleString()}`
                : "Loan (terms unknown)"
            : "Not a loan"}
        </dd>
        <dt>Skill moves code</dt>
        <dd>{card.skillMovesCode === null ? "Unknown" : `Code ${String(card.skillMovesCode)}`}</dd>
        <dt>Weak foot code</dt>
        <dd>{card.weakFootCode === null ? "Unknown" : `Code ${String(card.weakFootCode)}`}</dd>
        <dt>Metadata coverage</dt>
        <dd>{pct(card.coverage)} of scoring components have data</dd>
      </dl>
    </Drawer>
  );
}
