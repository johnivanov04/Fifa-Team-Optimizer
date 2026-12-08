/**
 * Compact settings: search budgets, declared classifications, data and privacy.
 */
import { useEffect, useState } from "react";
import { errorText } from "../api.js";
import { capitalize, CLASSIFICATION_LABEL } from "../lib/format.js";
import { useStore } from "../store.js";
import type { DeclaredClassification } from "../types.js";
import { Banner, Drawer } from "./ui.js";

const ALLOWED = new Set(["standard", "icon", "hero", "hall-of-fut"]);

export function SettingsDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { prefs, updatePrefs, notify, status } = useStore();
  const [budgets, setBudgets] = useState({ quick: "3", standard: "10", thorough: "30" });
  const [json, setJson] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!prefs) return;
    setBudgets({
      quick: String(prefs.budgets.quick / 1000),
      standard: String(prefs.budgets.standard / 1000),
      thorough: String(prefs.budgets.thorough / 1000),
    });
  }, [prefs]);

  const saveBudgets = () => {
    const ms = (v: string) => Math.round(Number(v) * 1000);
    const next = {
      quick: ms(budgets.quick),
      standard: ms(budgets.standard),
      thorough: ms(budgets.thorough),
    };
    if (Object.values(next).some((v) => !Number.isFinite(v) || v < 1000 || v > 120_000)) {
      setError("Each duration must be between 1 and 120 seconds.");
      return;
    }
    setError(null);
    updatePrefs((p) => ({ ...p, budgets: next })).then(
      () => {
        notify("good", "Search durations saved.");
      },
      (err: unknown) => {
        setError(errorText(err));
      },
    );
  };

  const importClassifications = () => {
    let data: unknown;
    try {
      data = JSON.parse(json);
    } catch {
      setError('Classifications must be JSON, e.g. {"123456789": "icon"}.');
      return;
    }
    if (typeof data !== "object" || data === null || Array.isArray(data)) {
      setError("Expected an object mapping item IDs to classifications.");
      return;
    }
    const entries = Object.entries(data as Record<string, unknown>);
    const bad = entries.filter(
      ([k, v]) => !/^\d{1,16}$/.test(k) || typeof v !== "string" || !ALLOWED.has(v),
    );
    if (bad.length > 0) {
      setError(
        `${String(bad.length)} entr${bad.length === 1 ? "y is" : "ies are"} invalid. Use standard, icon, hero or hall-of-fut.`,
      );
      return;
    }
    setError(null);
    updatePrefs((p) => ({
      ...p,
      classifications: {
        ...p.classifications,
        ...(Object.fromEntries(entries) as Record<string, DeclaredClassification>),
      },
    })).then(
      () => {
        setJson("");
        notify("good", `Declared ${String(entries.length)} classification(s).`);
      },
      (err: unknown) => {
        setError(errorText(err));
      },
    );
  };

  const declared = Object.entries(prefs?.classifications ?? {});
  return (
    <Drawer open={open} title="Settings" onClose={onClose}>
      {error !== null && (
        <Banner tone="bad" title="Not saved">
          {error}
        </Banner>
      )}
      <h3 className="detail-h">Search durations</h3>
      <div className="grid-3">
        {(["quick", "standard", "thorough"] as const).map((k) => (
          <label key={k} className="field">
            <span>{capitalize(k)} (s)</span>
            <input
              inputMode="decimal"
              value={budgets[k]}
              onChange={(e) => {
                setBudgets((b) => ({ ...b, [k]: e.target.value }));
              }}
            />
          </label>
        ))}
      </div>
      <button type="button" className="btn" onClick={saveBudgets}>
        Save durations
      </button>

      <h3 className="detail-h">Declared chemistry classifications</h3>
      <p className="muted small">
        {declared.length === 0
          ? "None declared. Undeclared cards use standard chemistry and results are marked provisional."
          : `${String(declared.length)} declared: ${declared
              .slice(0, 6)
              .map(([, c]) => CLASSIFICATION_LABEL[c] ?? c)
              .join(", ")}${declared.length > 6 ? "…" : ""}`}
      </p>
      <label className="field">
        <span>
          Add from JSON ({"{"}"itemId": "icon" | "hero" | "hall-of-fut" | "standard"{"}"})
        </span>
        <textarea
          rows={3}
          value={json}
          onChange={(e) => {
            setJson(e.target.value);
          }}
          spellCheck={false}
        />
      </label>
      <div className="row">
        <button
          type="button"
          className="btn"
          onClick={importClassifications}
          disabled={json.trim() === ""}
        >
          Add declarations
        </button>
        <button
          type="button"
          className="btn btn-ghost"
          disabled={declared.length === 0}
          onClick={() => {
            if (!window.confirm("Remove all declared classifications?")) return;
            updatePrefs((p) => ({ ...p, classifications: {} })).then(
              () => {
                notify("info", "Declarations cleared.");
              },
              (err: unknown) => {
                setError(errorText(err));
              },
            );
          }}
        >
          Clear all
        </button>
      </div>

      <h3 className="detail-h">Club sync</h3>
      <p className="small">{status?.liveSync.message}</p>

      <h3 className="detail-h">Data and privacy</h3>
      <ul className="small plain-list">
        <li>Everything runs on this computer. The server listens on loopback only.</li>
        <li>
          Imports, preferences and saved squads are stored in the local data folder, which is
          excluded from Git.
        </li>
        <li>
          No analytics, telemetry or third-party requests. No EA or FUT.GG access, no credentials.
        </li>
      </ul>
    </Drawer>
  );
}
