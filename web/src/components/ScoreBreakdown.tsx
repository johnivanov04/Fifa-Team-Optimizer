/**
 * How one positional score is built, in the scoring mode it was computed in:
 * baseline → detailed adjustment → PlayStyles → final, each with its
 * evidence. Inferred mappings carry a visible "inferred" marker; the full
 * per-component notes are behind a disclosure so the panel stays compact.
 */
import { fmt2, SCORING_MODE_LABEL } from "../lib/format.js";
import type { ScoreBreakdownDto, ScoringMode, ScoringModeDto } from "../types.js";
import { Badge } from "./ui.js";
import { attributeName } from "../lib/labels.js";

const signed = (n: number) => `${n >= 0 ? "+" : "−"}${fmt2(Math.abs(n))}`;

const EVIDENCE: Record<
  ScoreBreakdownDto["evidence"],
  { tone: "neutral" | "blue" | "warn"; text: string }
> = {
  "face-only": { tone: "neutral", text: "Face-stat score only" },
  "consistency-checked": { tone: "blue", text: "Consistency-checked detail" },
  "includes-inferred": { tone: "warn", text: "Includes inferred PlayStyles" },
};

export function ScoreBreakdown({ b }: { b: ScoreBreakdownDto }) {
  const ev = EVIDENCE[b.evidence];
  const baselineMode = b.mode === "baseline";
  return (
    <div className="breakdown" aria-label={`Score breakdown at ${b.position}`}>
      <div className="row">
        <Badge tone="neutral">{SCORING_MODE_LABEL[b.mode]}</Badge>
        <Badge tone={ev.tone}>{ev.text}</Badge>
      </div>
      <dl className="kv breakdown-kv">
        <dt>Baseline positional score</dt>
        <dd className="num">{fmt2(b.baseline)}</dd>
        {!baselineMode && (
          <>
            <dt>Detailed attribute adjustment</dt>
            <dd className="num">
              {b.detailed.status === "applied" ? (
                <>
                  {signed(b.detailed.points)}{" "}
                  <span className="muted small">consistency-checked</span>
                </>
              ) : (
                <span className="muted">0 (no usable detail: scored at the reference average)</span>
              )}
            </dd>
            <dt>PlayStyle contributions</dt>
            <dd className="num">
              {b.playStyles.status === "applied" || b.playStyles.status === "partial" ? (
                signed(b.playStyles.points)
              ) : (
                <span className="muted">0</span>
              )}
            </dd>
          </>
        )}
        {b.clampAdjustment !== 0 && (
          <>
            <dt>Clamped to 0–100</dt>
            <dd className="num">{signed(b.clampAdjustment)}</dd>
          </>
        )}
        <dt>
          <strong>{b.chemistry ? "Unadjusted positional score" : "Final positional score"}</strong>
        </dt>
        <dd className="num">
          <strong>{fmt2(b.final)}</strong>
        </dd>
        {b.chemistry && (
          <>
            <dt>
              {b.chemistry.hypothetical === true
                ? "Recommended chemistry style"
                : "Equipped chemistry style"}
            </dt>
            <dd>
              {b.chemistry.style.name ??
                (b.chemistry.style.id === null
                  ? "none recorded"
                  : `#${String(b.chemistry.style.id)}`)}{" "}
              {b.chemistry.hypothetical === true && (
                <Badge tone="warn">hypothetical: not on the card</Badge>
              )}{" "}
              <Badge tone="warn">provider data, not verified in-game</Badge>
            </dd>
            <dt>Individual chemistry</dt>
            <dd className="num">{b.chemistry.level}/3</dd>
            <dt>Chemistry-style adjustment</dt>
            <dd className="num">
              {b.chemistry.applied ? (
                signed(b.chemistry.delta)
              ) : (
                <span className="muted">0 (no boost: see below)</span>
              )}
            </dd>
            <dt>
              <strong>Final adjusted positional score</strong>
            </dt>
            <dd className="num">
              <strong>{fmt2(b.chemistry.adjusted)}</strong>
            </dd>
          </>
        )}
      </dl>
      {b.chemistry && b.chemistry.boosts.length > 0 && (
        <ul className="chips" aria-label="Chemistry-style boosts">
          {b.chemistry.boosts.map((x) => (
            <li
              key={x.attribute}
              className="chip chip-inferred"
              title={`${attributeName(x.attribute)}: ${String(x.base)} → ${String(x.boosted)} (boost +${String(x.boost)}${x.applied < x.boost ? ", capped at 99" : ""}) × ${x.weight.toFixed(3)}`}
            >
              {attributeName(x.attribute)} +{x.applied} {signed(x.points)}
            </li>
          ))}
        </ul>
      )}
      {b.chemistry && (
        <details className="small">
          <summary>Chemistry-style evidence</summary>
          <ul className="plain-list muted">
            <li>{b.chemistry.reason}</li>
            {b.chemistry.unscored.length > 0 && (
              <li>
                Not scored (no base value, never estimated): {b.chemistry.unscored.join(", ")}.
              </li>
            )}
            <li>
              Table {b.chemistry.tableId ?? "none"}: provider-sourced boosts, not verified in-game.
            </li>
          </ul>
        </details>
      )}
      {!baselineMode && b.playStyles.items.length > 0 && (
        <ul className="chips" aria-label="PlayStyle points">
          {b.playStyles.items.map((i) => (
            <li
              key={`${i.label}${i.plus ? "+" : ""}`}
              className={`chip${i.evidence === "inferred" ? " chip-inferred" : ""}`}
              title={
                i.evidence === "inferred"
                  ? "Code-to-name mapping inferred from provider data; not verified in-game."
                  : "Verified mapping."
              }
            >
              {i.label}
              {i.plus ? "+" : ""} {signed(i.points)}
              {i.evidence === "inferred" && <span className="chip-note"> inferred</span>}
            </li>
          ))}
          {b.playStyles.uncapped !== null && (
            <li className="chip muted">capped (from {fmt2(b.playStyles.uncapped)})</li>
          )}
        </ul>
      )}
      {!baselineMode && (
        <details className="small">
          <summary>Evidence and missing data</summary>
          <ul className="plain-list muted">
            <li>Detailed attributes: {b.detailed.note}</li>
            <li>PlayStyles: {b.playStyles.note}</li>
            {b.notScored.map((n) => (
              <li key={n.component}>
                {n.component}: not scored. {n.reason}
              </li>
            ))}
            <li>Roles never add points until their mappings are verified.</li>
          </ul>
        </details>
      )}
    </div>
  );
}

/** App-wide scoring mode selector (baseline is the default). */
export function ScoringModeSelect({
  id,
  value,
  modes,
  onChange,
  disabled = false,
}: {
  id: string;
  value: ScoringMode;
  modes: readonly ScoringModeDto[];
  onChange: (m: ScoringMode) => void;
  disabled?: boolean;
}) {
  const current = modes.find((m) => m.id === value);
  return (
    <label className="field" htmlFor={id}>
      <span>Scoring mode</span>
      <select
        id={id}
        value={value}
        disabled={disabled}
        onChange={(e) => {
          const m = modes.find((x) => x.id === e.target.value);
          if (m) onChange(m.id);
        }}
        aria-describedby={`${id}-help`}
      >
        {modes.map((m) => (
          <option key={m.id} value={m.id}>
            {m.name}
            {m.id === "baseline" ? " (default)" : ""}
          </option>
        ))}
      </select>
      <span id={`${id}-help`} className="muted small">
        {current?.description}
      </span>
    </label>
  );
}
