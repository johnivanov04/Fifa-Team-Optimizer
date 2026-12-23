/**
 * Layout: sidebar navigation (bottom bar on phones), sync status, settings.
 */
import { useState } from "react";
import { SyncStatus } from "./components/ImportPanel.js";
import { SettingsDrawer } from "./components/SettingsDrawer.js";
import { Club } from "./pages/Club.js";
import { Optimizer } from "./pages/Optimizer.js";
import { Overview } from "./pages/Overview.js";
import { Squads } from "./pages/Squads.js";
import { Transfers } from "./pages/Transfers.js";
import { useRoute, useStore, type Page } from "./store.js";
import { TERMINAL } from "./lib/jobs.js";

const NAV: readonly { page: Page; label: string; icon: string }[] = [
  {
    page: "overview",
    label: "Overview",
    icon: "M3 13h8V3H3v10zm0 8h8v-6H3v6zm10 0h8V11h-8v10zm0-18v6h8V3h-8z",
  },
  {
    page: "club",
    label: "My Club",
    icon: "M4 4h7v7H4V4zm9 0h7v7h-7V4zM4 13h7v7H4v-7zm9 0h7v7h-7v-7z",
  },
  {
    page: "optimizer",
    label: "Lineup Optimizer",
    icon: "M12 2l3 7h7l-5.5 4.5L18.5 21 12 16.5 5.5 21l2-7.5L2 9h7z",
  },
  {
    page: "transfers",
    label: "Transfers",
    icon: "M4 7h13l-3-3 1.4-1.4L21 8l-5.6 5.4L14 12l3-3H4V7zm16 10H7l3 3-1.4 1.4L3 16l5.6-5.4L10 12l-3 3h13v2z",
  },
  { page: "squads", label: "Saved Squads", icon: "M5 3h14v18l-7-4-7 4V3z" },
];

export function App() {
  const [page, go] = useRoute();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const { notices, dismiss, job } = useStore();
  const running = job !== null && !TERMINAL.has(job.state);
  return (
    <div className="app">
      <a className="skip" href="#main">
        Skip to content
      </a>
      <aside className="side">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true" />
          <span className="brand-text">
            FC 27 <strong>Lineup</strong>
          </span>
        </div>
        <nav aria-label="Main">
          <ul className="nav">
            {NAV.map((n) => (
              <li key={n.page}>
                <a
                  href={`#/${n.page}`}
                  className={page === n.page ? "nav-item nav-on" : "nav-item"}
                  aria-current={page === n.page ? "page" : undefined}
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true" className="nav-icon">
                    <path d={n.icon} />
                  </svg>
                  <span>{n.label}</span>
                  {n.page === "optimizer" && running && (
                    <span className="nav-live" title="Optimization running" />
                  )}
                </a>
              </li>
            ))}
          </ul>
        </nav>
        <div className="side-foot">
          <SyncStatus />
          <button
            type="button"
            className="btn btn-ghost btn-block"
            onClick={() => {
              setSettingsOpen(true);
            }}
          >
            Settings
          </button>
        </div>
      </aside>
      <main id="main" className="main" tabIndex={-1}>
        {page === "overview" && <Overview go={go} />}
        {page === "club" && <Club />}
        {page === "optimizer" && <Optimizer go={go} />}
        {page === "transfers" && <Transfers />}
        {page === "squads" && <Squads go={go} />}
      </main>
      <SettingsDrawer
        open={settingsOpen}
        onClose={() => {
          setSettingsOpen(false);
        }}
      />
      <div className="toasts" aria-live="polite">
        {notices.map((n) => (
          <div key={n.id} className={`toast toast-${n.tone}`}>
            <span>{n.text}</span>
            <button
              type="button"
              className="toast-x"
              aria-label="Dismiss"
              onClick={() => {
                dismiss(n.id);
              }}
            >
              ×
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
