/**
 * Generic player cards. Original design: no game artwork, photos, crests or
 * flags; only verified values from the owned card. A media area is reserved
 * for licensed images, badges and nation identifiers but renders nothing
 * until an authorized source exists.
 */
import { CLASSIFICATION_LABEL, fmt1 } from "../lib/format.js";
import type { ClubCardDto, DisplaySlotDto } from "../types.js";
import { ChemPips } from "./ui.js";

function tier(card: Pick<ClubCardDto, "rating" | "specialVersion">): string {
  if (card.specialVersion) return "tier-special";
  if (card.rating >= 85) return "tier-elite";
  if (card.rating >= 75) return "tier-gold";
  return "tier-base";
}

/** Verified name when available; otherwise the local reference. */
export function displayName(card: Pick<ClubCardDto, "name" | "ref">): string {
  return card.name ?? card.ref;
}

/** Shortest verified name for tight spaces (the pitch); otherwise the local reference. */
export function pitchName(card: Pick<ClubCardDto, "name" | "shortName" | "ref">): string {
  return card.shortName ?? card.name ?? card.ref;
}

/** The card version's verified name (e.g. a promo name); null when not verified. */
export function versionLabel(card: Pick<ClubCardDto, "metadata">): string | null {
  const v = card.metadata.versionName;
  return v.status === "verified" ? v.value : null;
}

const FIT_TITLE =
  "Positional fit: how well this card suits the position under this app's scoring model (0–100). Not an in-game rating.";

export function ClubCard({
  card,
  onOpen,
  scorePosition,
}: {
  card: ClubCardDto;
  onOpen: (c: ClubCardDto) => void;
  scorePosition?: string;
}) {
  const shown =
    scorePosition !== undefined && scorePosition !== ""
      ? card.scores.find((s) => s.position === scorePosition)
      : card.bestScore;
  const key = new Set(card.keyAttributes);
  const version = versionLabel(card);
  const declared = card.classification !== "unknown" && card.classification !== "standard";
  return (
    <button
      type="button"
      className={`pcard ${tier(card)}${card.excluded ? " is-excluded" : ""}`}
      onClick={() => {
        onOpen(card);
      }}
      aria-label={`${displayName(card)}${version ? `, ${version}` : ""}, rated ${String(card.rating)}, ${card.preferred}${card.loan ? ", loan" : ""}. Open details.`}
    >
      <span className="pcard-head">
        <span className="pcard-rating">{card.rating}</span>
        <span className="pcard-positions">
          <span className="pcard-pos">{card.preferred}</span>
          {card.alternates.length > 0 && (
            <span className="pcard-alts" title={`Also plays ${card.alternates.join(", ")}`}>
              also {card.alternates.join(" · ")}
            </span>
          )}
        </span>
        {/* card.media is reserved for licensed portraits, badges and flags (all null today). */}
      </span>
      <span className="pcard-identity">
        <span
          className={card.name === null ? "pcard-name pcard-name-ref" : "pcard-name"}
          title={card.name ?? "No verified name for this card version; shown by its reference"}
        >
          {pitchName(card)}
        </span>
        {version !== null && <span className="pcard-version">{version}</span>}
      </span>
      <span className="pcard-face">
        {card.face.map((f) => (
          <span key={f.label} className={key.has(f.label) ? "face face-key" : "face"}>
            <span className="face-v">{f.value}</span>
            <span className="face-l">{f.label}</span>
          </span>
        ))}
      </span>
      <span className="pcard-foot">
        {shown ? (
          <span className="pcard-score" title={FIT_TITLE}>
            <span className="pcard-score-pos">
              {scorePosition ? "Fit" : "Best fit"} {shown.position}
            </span>
            <span className="pcard-score-bar" aria-hidden="true">
              <span style={{ width: `${String(Math.max(0, Math.min(100, shown.score)))}%` }} />
            </span>
            <strong>{fmt1(shown.score)}</strong>
          </span>
        ) : (
          <span className="pcard-score muted">Can&apos;t play {scorePosition ?? "here"}</span>
        )}
      </span>
      <span className="pcard-flags">
        {card.specialVersion && <span className="flag flag-special">Special</span>}
        {declared && (
          <span className="flag flag-special" title="Declared by you">
            {CLASSIFICATION_LABEL[card.classification] ?? card.classification}
          </span>
        )}
        {card.loan && <span className="flag flag-loan">Loan</span>}
        {card.locked && (
          <span className="flag flag-lock" title="Locked into every XI">
            Locked
          </span>
        )}
        {card.excluded && (
          <span className="flag flag-excl" title="Excluded from optimization">
            Excluded
          </span>
        )}
      </span>
    </button>
  );
}

export function PitchCard({
  slot,
  card,
  onOpen,
  locked,
  selected,
  highlight,
  interactive,
}: {
  slot: DisplaySlotDto;
  card: ClubCardDto | undefined;
  onOpen: () => void;
  locked: boolean;
  selected: boolean;
  highlight: boolean;
  interactive: boolean;
}) {
  const name = card ? pitchName(card) : `Card ${String(slot.itemId)}`;
  const cls = [
    "mini",
    card ? tier(card) : "tier-base",
    slot.edited ? "is-edited" : "",
    selected ? "is-selected" : "",
    highlight ? "is-changed" : "",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <button
      type="button"
      className={cls}
      onClick={onOpen}
      aria-pressed={selected}
      aria-label={`${slot.slotId} (${slot.position}): ${name}, rating ${String(slot.rating)}, positional score ${fmt1(slot.positionalScore)}, chemistry ${String(slot.chemistry)} of 3${slot.loan ? ", loan" : ""}${slot.edited ? ", edited by hand" : ""}${locked ? ", locked to this slot" : ""}. ${interactive ? "Open to view, replace or lock." : "Open player analysis."}`}
    >
      <span className="mini-top">
        <span className="mini-pos">{slot.position}</span>
        <span className="mini-rating">{slot.rating}</span>
        <span className="mini-marks">
          {locked && (
            <span className="mini-lock" title="Locked to this slot">
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path d="M5 7V5a3 3 0 0 1 6 0v2h1v7H4V7h1zm1.5 0h3V5a1.5 1.5 0 0 0-3 0v2z" />
              </svg>
            </span>
          )}
          {slot.edited && <span className="mini-edited" title="Edited by hand" />}
        </span>
      </span>
      <span
        className="mini-name"
        title={
          card?.name == null
            ? "No verified name for this card version; shown by its reference"
            : card.nameSource === "metadata"
              ? `${card.name} (name from local metadata, matched by exact card version; the saved result is unchanged)`
              : card.name
        }
      >
        {name}
      </span>
      <span className="mini-foot">
        <span className="mini-score">{fmt1(slot.positionalScore)}</span>
        <ChemPips value={slot.chemistry} />
      </span>
      {slot.loan && <span className="mini-loan">Loan</span>}
      {interactive && (
        <span className="mini-hint" aria-hidden="true">
          Tap to edit
        </span>
      )}
    </button>
  );
}
