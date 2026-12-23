/**
 * Reference metadata for one card, in parts the player details place in
 * their own sections, each value with how it is known. Owned-card values stay
 * authoritative; nothing here changes scoring. No images.
 *
 * Detailed attributes are labelled "consistency-checked": they are consistent
 * with the owned card's face ratings, which does not verify each value.
 */
import type { AffiliationDto, CardMetadataDto, MetaStatusDto, MetaValueDto } from "../types.js";
import { ageDays } from "../lib/format.js";
import { attributeName } from "../lib/labels.js";
import { Badge } from "./ui.js";

const STATUS: Record<MetaStatusDto, { text: string; tone: "green" | "blue" | "warn" | "neutral" }> =
  {
    verified: { text: "Verified", tone: "green" },
    inferred: { text: "Inferred", tone: "blue" },
    conflicting: { text: "Conflicting", tone: "warn" },
    unavailable: { text: "Unavailable", tone: "neutral" },
  };

export function StatusBadge({ status, note }: { status: MetaStatusDto; note?: string | null }) {
  const s = STATUS[status];
  return (
    <Badge tone={s.tone} {...(note ? { title: note } : {})}>
      {s.text}
    </Badge>
  );
}

/** Detailed attributes: "consistency-checked" instead of "verified". */
function DetailedStatusBadge({ status, note }: { status: MetaStatusDto; note: string | null }) {
  if (status !== "verified") return <StatusBadge status={status} note={note} />;
  return (
    <Badge
      tone="green"
      title="Consistent with your card's face ratings. Each value is not independently verified."
    >
      Consistency-checked
    </Badge>
  );
}

function Row<T>({
  label,
  v,
  show,
}: {
  label: string;
  v: MetaValueDto<T>;
  show: (value: T) => string;
}) {
  return (
    <>
      <dt>{label}</dt>
      <dd>
        {v.value === null ? <span className="muted">Unknown</span> : <span>{show(v.value)}</span>}{" "}
        <StatusBadge status={v.status} note={v.note} />
      </dd>
    </>
  );
}

function Affiliation({ label, a }: { label: string; a: AffiliationDto }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>
        {a.name === null ? (
          <span className="muted">{a.id === null ? "Unknown" : "Name unknown"}</span>
        ) : (
          <span>{a.name}</span>
        )}{" "}
        <StatusBadge status={a.status} />
      </dd>
    </>
  );
}

function freshness(iso: string | null): string {
  const d = ageDays(iso);
  if (iso === null || d === null) return "retrieval time unknown";
  const when = new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" });
  const rel = d === 0 ? "today" : d === 1 ? "yesterday" : `${String(d)} days ago`;
  return `retrieved ${when} (${rel})`;
}

const FOOT = { left: "Left", right: "Right" } as const;

/** Club, league, nation and physical facts (player overview). */
export function MetaFacts({ m }: { m: CardMetadataDto }) {
  return (
    <dl className="kv">
      <Affiliation label="Club" a={m.club} />
      <Affiliation label="League" a={m.league} />
      <Affiliation label="Nation" a={m.nation} />
      <Row label="Height" v={m.heightCm} show={(x) => `${String(x)} cm`} />
      <Row label="Preferred foot" v={m.preferredFoot} show={(x) => FOOT[x]} />
      <Row label="Skill moves" v={m.skillMoves} show={(x) => `${String(x)}★`} />
      <Row label="Weak foot" v={m.weakFoot} show={(x) => `${String(x)}★`} />
    </dl>
  );
}

export function DetailedAttributes({ m }: { m: CardMetadataDto }) {
  const detailed = m.detailedAttributes;
  return (
    <>
      <h4 className="detail-sub">
        Detailed attributes <DetailedStatusBadge status={detailed.status} note={detailed.note} />
      </h4>
      {m.modifiedFromReference && (
        <p className="small">
          <Badge tone="warn">Modified card</Badge> This card differs from its reference version (for
          example an Evolution), so reference attributes and PlayStyles are withheld.
        </p>
      )}
      {detailed.value === null || detailed.value.length === 0 ? (
        <p className="muted small">{detailed.note ?? "Not available for this card."}</p>
      ) : (
        <ul className="attr-grid" aria-label="Detailed attributes">
          {detailed.value.map((a) => (
            <li key={a.key} className="attr-cell">
              <span className="attr-l">{attributeName(a.key)}</span>
              <span className="attr-v">{a.value}</span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

export function NamedPlayStyles({ m }: { m: CardMetadataDto }) {
  const styles = m.playStyles;
  return (
    <>
      <h4 className="detail-sub">
        PlayStyles <StatusBadge status={styles.status} note={styles.note} />
      </h4>
      {styles.value === null ? (
        <p className="muted small">{styles.note ?? "Not available for this card."}</p>
      ) : (
        <>
          <ul className="chips" aria-label="Named PlayStyles">
            {styles.value.plus.map((n) => (
              <li key={`p-${n}`} className="chip chip-plus">
                {n}+
              </li>
            ))}
            {styles.value.base.map((n) => (
              <li key={`b-${n}`} className="chip">
                {n}
              </li>
            ))}
          </ul>
          {styles.status !== "verified" && (
            <p className="muted small">
              Names describe the reference card and are not confirmed for this item; they add no
              scoring bonus.
            </p>
          )}
        </>
      )}
    </>
  );
}

export function Roles({ m }: { m: CardMetadataDto }) {
  const all = [
    ...m.roles.plusPlus.map((r) => ({ ...r, tier: "++" })),
    ...m.roles.plus.map((r) => ({ ...r, tier: "+" })),
  ];
  const named = all.filter((r) => r.name !== null);
  const unnamed = all.filter((r) => r.name === null);
  return (
    <>
      <h4 className="detail-sub">Roles</h4>
      {all.length === 0 ? (
        <p className="muted small">None on this card.</p>
      ) : (
        <>
          {named.length > 0 && (
            <ul className="chips" aria-label="Named roles">
              {named.map((r, i) => (
                <li key={`n-${String(r.id)}-${String(i)}`} className="chip">
                  {r.name}
                  {r.tier}
                </li>
              ))}
            </ul>
          )}
          {unnamed.length > 0 && (
            <details className="tech-details">
              <summary>
                {unnamed.length} role{unnamed.length === 1 ? "" : "s"} not yet named
              </summary>
              <ul className="chips" aria-label="Unnamed role IDs">
                {unnamed.map((r, i) => (
                  <li key={`u-${String(r.id)}-${String(i)}`} className="chip chip-unknown">
                    Role {r.id}
                    {r.tier}
                  </li>
                ))}
              </ul>
              <p className="muted small">
                These IDs come from your card. No verified mapping names them yet, so none is
                guessed and no role bonus is applied.
              </p>
            </details>
          )}
        </>
      )}
    </>
  );
}

/** Where the reference data came from, the name fields' evidence, and conflicts. */
export function MetaEvidence({ m }: { m: CardMetadataDto }) {
  return (
    <section aria-label="Reference metadata">
      <p className="muted small">
        {m.source
          ? `Source: ${m.source.sourceId} (${m.source.sourceRef}), ${freshness(m.source.retrievedAt)}.`
          : "No local metadata dataset covers this card."}{" "}
        Values from your own card (rating, positions, attribute ratings, loans, tradeability) always
        take precedence.
      </p>
      <dl className="kv">
        <Row label="Name" v={m.name} show={(x) => x} />
        <Row label="Short name" v={m.shortName} show={(x) => x} />
        <Row label="Card version" v={m.versionName} show={(x) => x} />
        <Row label="AcceleRATE" v={m.accelerate} show={(x) => x} />
        <dt>Club / league / nation IDs</dt>
        <dd>
          {m.club.id ?? "?"} / {m.league.id ?? "?"} / {m.nation.id ?? "?"}
        </dd>
      </dl>
      {m.conflicts.length > 0 && (
        <>
          <h4 className="detail-sub">
            Differences from the reference <StatusBadge status="conflicting" />
          </h4>
          <ul className="small">
            {m.conflicts.map((c) => (
              <li key={c.field}>
                {c.field}: yours {c.owned}, reference {c.reference} (yours is used)
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
