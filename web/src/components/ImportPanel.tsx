/**
 * Local import and snapshot selection. Files are read in the browser and sent
 * to the local server, which validates them with the existing provider layer.
 */
import { useId, useRef, useState } from "react";
import { api, errorText } from "../api.js";
import { dateTime } from "../lib/format.js";
import { useStore } from "../store.js";
import type { ImportResultDto } from "../types.js";
import { Badge, Banner } from "./ui.js";

const MAX_BYTES = 25 * 1024 * 1024;

export function SyncStatus() {
  const { status } = useStore();
  return (
    <div className="sync" title={status?.liveSync.message}>
      <span className="sync-dot" aria-hidden="true" />
      <span>
        <strong>Local imports only</strong>
        <span className="muted"> · automatic sync pending</span>
      </span>
    </div>
  );
}

export function ImportPanel({ compact }: { compact?: boolean }) {
  const { refreshAll, notify, setSnapshotId } = useStore();
  const [file, setFile] = useState<File | null>(null);
  const [expected, setExpected] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ImportResultDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const fileId = useId();
  const totalId = useId();

  const submit = async () => {
    if (!file) return;
    setError(null);
    setResult(null);
    if (file.size > MAX_BYTES) {
      setError("That file is larger than 25 MB.");
      return;
    }
    const total = expected.trim() === "" ? null : Number(expected);
    if (total !== null && (!Number.isInteger(total) || total < 1)) {
      setError("Club size must be a whole number.");
      return;
    }
    setBusy(true);
    try {
      const content = await file.text();
      const r = await api.importClub({
        fileName: file.name.replace(/[^\w .()-]/g, "_").slice(-100),
        content,
        expectedTotal: total,
      });
      setResult(r);
      if (r.outcome === "succeeded") {
        setSnapshotId(null);
        notify("good", `Imported ${String(r.imported)} cards.`);
      }
      await refreshAll();
      setFile(null);
      if (input.current) input.current.value = "";
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className={compact ? "import import-compact" : "import"}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <div className="import-fields">
        <label className="field" htmlFor={fileId}>
          <span>Club export file (.json)</span>
          <input
            ref={input}
            id={fileId}
            type="file"
            accept=".json,application/json"
            onChange={(e) => {
              setFile(e.target.files?.[0] ?? null);
            }}
          />
        </label>
        <label className="field" htmlFor={totalId}>
          <span>Total cards in club (optional)</span>
          <input
            id={totalId}
            inputMode="numeric"
            placeholder="e.g. 554"
            value={expected}
            onChange={(e) => {
              setExpected(e.target.value);
            }}
          />
        </label>
        <button type="submit" className="btn btn-primary" disabled={!file || busy}>
          {busy ? "Importing…" : "Import"}
        </button>
      </div>
      <p className="muted small">
        The file stays on this computer. Without the club total, completeness cannot be confirmed.
      </p>
      {error !== null && (
        <Banner tone="bad" title="Import failed">
          {error}
        </Banner>
      )}
      {result && (
        <Banner
          tone={
            result.outcome === "succeeded" ? (result.snapshot.complete ? "good" : "warn") : "bad"
          }
          title={
            result.outcome === "succeeded"
              ? `Imported ${String(result.imported)} cards${result.snapshot.complete ? " — complete club" : " — completeness not confirmed"}`
              : "The file could not be imported"
          }
        >
          {result.rejected > 0 && <div>{result.rejected} record(s) were rejected as invalid.</div>}
          {result.errors.slice(0, 5).map((e) => (
            <div key={e}>{e}</div>
          ))}
          {result.outcome !== "succeeded" && <div>Your previous club data is unchanged.</div>}
        </Banner>
      )}
    </form>
  );
}

export function SnapshotPicker() {
  const { snapshots, snapshotId, setSnapshotId, club } = useStore();
  const id = useId();
  const usable = (snapshots?.snapshots ?? []).filter((s) => s.outcome === "succeeded");
  return (
    <label className="field field-inline" htmlFor={id}>
      <span>Snapshot</span>
      <select
        id={id}
        value={snapshotId ?? ""}
        onChange={(e) => {
          setSnapshotId(e.target.value === "" ? null : e.target.value);
        }}
      >
        <option value="">Latest complete (or latest)</option>
        {usable.map((s) => (
          <option key={s.id} value={s.id}>
            {dateTime(s.createdAt)} · {s.playerCount} cards ·{" "}
            {s.complete ? "complete" : s.completeness.status}
          </option>
        ))}
      </select>
      {club && (
        <Badge tone={club.snapshot.complete ? "green" : "warn"}>
          {club.snapshot.complete ? "Complete" : "Partial / unconfirmed"}
        </Badge>
      )}
    </label>
  );
}
