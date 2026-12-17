/**
 * Reference metadata for one card, with how each value is known. Owned-card
 * values stay authoritative; nothing here changes scoring. No images.
 */
import type { AffiliationDto, CardMetadataDto, MetaStatusDto, MetaValueDto } from "../types.js";
import { ageDays } from "../lib/format.js";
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
        {a.name === null ? <span className="muted">Name unknown</span> : <span>{a.name}</span>}
        {a.id !== null && <span className="muted small"> · ID {a.id}</span>}{" "}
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

export function MetadataPanel({ m }: { m: CardMetadataDto }) {
  const styles = m.playStyles;
  const detailed = m.detailedAttributes;
  return (
    <section aria-label="Reference metadata">
      <h3 className="detail-h">Reference metadata</h3>
      <p className="muted small">
        {m.source
          ? `Source: ${m.source.sourceId} (${m.source.sourceRef}), ${freshness(m.source.retrievedAt)}.`
          : "No local metadata dataset covers this card."}{" "}
        Values from your own card (rating, positions, attribute ratings, loans, tradeability) always
        take precedence.
      </p>
      {m.modifiedFromReference && (
        <p className="small">
          <Badge tone="warn">Modified card</Badge> This card differs from its reference version (for
          example an Evolution), so reference attributes and PlayStyles are withheld.
        </p>
      )}

      <dl className="kv">
        <Row label="Name" v={m.name} show={(x) => x} />
        <Row label="Short name" v={m.shortName} show={(x) => x} />
        <Row label="Card version" v={m.versionName} show={(x) => x} />
        <Affiliation label="Club" a={m.club} />
        <Affiliation label="League" a={m.league} />
        <Affiliation label="Nation" a={m.nation} />
        <Row label="Height" v={m.heightCm} show={(x) => `${String(x)} cm`} />
        <Row label="Preferred foot" v={m.preferredFoot} show={(x) => FOOT[x]} />
        <Row label="Skill moves" v={m.skillMoves} show={(x) => `${String(x)}★`} />
        <Row label="Weak foot" v={m.weakFoot} show={(x) => `${String(x)}★`} />
        <Row label="AcceleRATE" v={m.accelerate} show={(x) => x} />
      </dl>

      <h4>
        Detailed attributes <StatusBadge status={detailed.status} note={detailed.note} />
      </h4>
      {detailed.value === null || detailed.value.length === 0 ? (
        <p className="muted small">{detailed.note ?? "Not available for this card."}</p>
      ) : (
        <ul className="attr-grid" aria-label="Detailed attributes">
          {detailed.value.map((a) => (
            <li key={a.key} className="attr-cell">
              <span className="attr-l">{a.label}</span>
              <span className="attr-v">{a.value}</span>
            </li>
          ))}
        </ul>
      )}

      <h4>
        Named PlayStyles <StatusBadge status={styles.status} note={styles.note} />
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

      <h4>Roles</h4>
      {m.roles.plus.length + m.roles.plusPlus.length === 0 ? (
        <p className="muted small">None on this card.</p>
      ) : (
        <ul className="chips" aria-label="Roles">
          {m.roles.plusPlus.map((r, i) => (
            <li
              key={`pp-${String(r.id)}-${String(i)}`}
              className={r.name ? "chip" : "chip chip-unknown"}
            >
              {r.name ?? `Role ${String(r.id)}`}++
            </li>
          ))}
          {m.roles.plus.map((r, i) => (
            <li
              key={`p-${String(r.id)}-${String(i)}`}
              className={r.name ? "chip" : "chip chip-unknown"}
            >
              {r.name ?? `Role ${String(r.id)}`}+
            </li>
          ))}
        </ul>
      )}
      <p className="muted small">
        Role IDs come from your card. Names appear only once a verified role mapping exists, and no
        role bonus is applied without one.
      </p>

      {m.conflicts.length > 0 && (
        <>
          <h4>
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
