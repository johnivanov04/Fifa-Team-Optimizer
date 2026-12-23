/**
 * Searchable manager nation or league: type a name from your club. The exact
 * numeric id is what gets stored and sent; names come only from loaded code
 * mappings. Ids without a known name are set through the raw ID fields in
 * Advanced, and show here as such.
 */
import { useEffect, useId, useState } from "react";
import { choiceText, matchChoice, type NamedId } from "../lib/labels.js";

export function ManagerPicker({
  label,
  value,
  choices,
  onChange,
  disabled = false,
}: {
  label: "Nation" | "League";
  /** The stored id as text ("" = none). */
  value: string;
  choices: readonly NamedId[];
  onChange: (idText: string) => void;
  disabled?: boolean;
}) {
  const id = useId();
  const listId = useId();
  const errorId = useId();
  const named = choiceText(choices, value);
  const [text, setText] = useState(named);

  // Follow changes made elsewhere (Reset, raw IDs in Advanced, copied
  // settings) without wiping a name that is still being typed.
  useEffect(() => {
    setText((t) => {
      const m = matchChoice(choices, t);
      if (value.trim() === "") return m ? "" : t;
      return m !== null && String(m.id) === value.trim() ? t : named;
    });
  }, [value, named, choices]);

  const unmapped = value.trim() !== "" && named === "";
  const invalid = text.trim() !== "" && matchChoice(choices, text) === null;
  return (
    <label className="field" htmlFor={id}>
      <span>{label}</span>
      <input
        id={id}
        list={listId}
        value={text}
        disabled={disabled}
        autoComplete="off"
        spellCheck={false}
        placeholder={unmapped ? `ID ${value.trim()} (set in Advanced)` : "Any"}
        aria-invalid={invalid}
        {...(invalid ? { "aria-describedby": errorId } : {})}
        onChange={(e) => {
          const t = e.target.value;
          setText(t);
          const m = matchChoice(choices, t);
          // An unfinished name sets no manager until it matches one.
          onChange(m ? String(m.id) : "");
        }}
      />
      <datalist id={listId}>
        {choices.map((c) => (
          <option key={c.id} value={c.name} />
        ))}
      </datalist>
      {invalid && (
        <span id={errorId} className="field-error">
          Pick a {label.toLowerCase()} from the list ({choices.length} in your club).
        </span>
      )}
    </label>
  );
}
