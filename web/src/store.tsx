/**
 * App-wide state: server status, metadata, preferences, the selected club
 * snapshot, the optimizer's settings, the running job, and the current
 * (persisted) result with any manual edits.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { api, errorText } from "./api.js";
import { DEFAULT_SETTINGS, type OptimizerSettings } from "./lib/settings.js";
import type {
  ClubDto,
  JobDto,
  MetaDto,
  PreferencesDto,
  ResultRecordDto,
  ResultSummaryDto,
  SnapshotsDto,
  StatusDto,
  ScoringMode,
} from "./types.js";

export type { OptimizerSettings, SearchMode } from "./lib/settings.js";
export { DEFAULT_SETTINGS } from "./lib/settings.js";

export interface Notice {
  readonly id: number;
  readonly tone: "info" | "good" | "warn" | "bad";
  readonly text: string;
}

interface Store {
  readonly status: StatusDto | null;
  readonly meta: MetaDto | null;
  readonly prefs: PreferencesDto | null;
  readonly snapshots: SnapshotsDto | null;
  readonly snapshotId: string | null;
  readonly setSnapshotId: (id: string | null) => void;
  readonly clubProfileId: string;
  readonly setClubProfileId: (id: string) => void;
  readonly club: ClubDto | null;
  readonly clubError: string | null;
  readonly clubLoading: boolean;
  readonly refreshAll: () => Promise<void>;
  readonly updatePrefs: (fn: (p: PreferencesDto) => PreferencesDto) => Promise<void>;
  readonly settings: OptimizerSettings;
  readonly setSettings: (fn: (s: OptimizerSettings) => OptimizerSettings) => void;
  readonly job: JobDto | null;
  readonly setJob: (j: JobDto | null) => void;
  /** The result on screen in the optimizer (persisted; survives restarts). */
  readonly record: ResultRecordDto | null;
  readonly setRecord: (r: ResultRecordDto | null) => void;
  readonly results: readonly ResultSummaryDto[];
  readonly refreshResults: () => Promise<void>;
  readonly notices: readonly Notice[];
  readonly notify: (tone: Notice["tone"], text: string) => void;
  readonly dismiss: (id: number) => void;
}

const Ctx = createContext<Store | null>(null);

export function useStore(): Store {
  const s = useContext(Ctx);
  if (!s) throw new Error("useStore outside StoreProvider");
  return s;
}

export function StoreProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<StatusDto | null>(null);
  const [meta, setMeta] = useState<MetaDto | null>(null);
  const [prefs, setPrefs] = useState<PreferencesDto | null>(null);
  const [snapshots, setSnapshots] = useState<SnapshotsDto | null>(null);
  const [snapshotId, setSnapshotId] = useState<string | null>(null);
  const [clubProfileId, setClubProfileId] = useState("balanced");
  const [club, setClub] = useState<ClubDto | null>(null);
  const [clubError, setClubError] = useState<string | null>(null);
  const [clubLoading, setClubLoading] = useState(false);
  const [settings, setSettingsState] = useState<OptimizerSettings>(DEFAULT_SETTINGS);
  const [job, setJob] = useState<JobDto | null>(null);
  const [record, setRecord] = useState<ResultRecordDto | null>(null);
  const [results, setResults] = useState<readonly ResultSummaryDto[]>([]);
  const [notices, setNotices] = useState<Notice[]>([]);
  const noticeId = useRef(0);
  const clubRequest = useRef(0);

  const notify = useCallback((tone: Notice["tone"], text: string) => {
    const id = ++noticeId.current;
    setNotices((n) => [...n.slice(-3), { id, tone, text }]);
    window.setTimeout(() => {
      setNotices((n) => n.filter((x) => x.id !== id));
    }, 6_000);
  }, []);
  const dismiss = useCallback((id: number) => {
    setNotices((n) => n.filter((x) => x.id !== id));
  }, []);

  const scoringMode = settings.scoringMode;
  const loadClub = useCallback(async (snap: string | null, profile: string, mode: ScoringMode) => {
    const req = ++clubRequest.current;
    setClubLoading(true);
    try {
      const c = await api.club(snap, profile, mode);
      if (req === clubRequest.current) {
        setClub(c);
        setClubError(null);
      }
    } catch (err) {
      if (req === clubRequest.current) {
        setClub(null);
        setClubError(errorText(err));
      }
    } finally {
      if (req === clubRequest.current) setClubLoading(false);
    }
  }, []);

  const refreshResults = useCallback(async () => {
    setResults(await api.results());
  }, []);

  const refreshAll = useCallback(async () => {
    const [st, sn, pr] = await Promise.all([api.status(), api.snapshots(), api.preferences()]);
    setStatus(st);
    setSnapshots(sn);
    setPrefs(pr);
    // Only ask for the club once one exists (no expected 404 on first run).
    if (st.hasClub) await loadClub(snapshotId, clubProfileId, scoringMode);
    else {
      setClub(null);
      setClubError(null);
    }
    await refreshResults();
  }, [loadClub, snapshotId, clubProfileId, scoringMode, refreshResults]);

  useEffect(() => {
    void api.meta().then(setMeta, (err: unknown) => {
      notify("bad", errorText(err));
    });
    // Reopen the most recent completed result (persisted across restarts).
    void api.latestResult().then(
      (r) => {
        setRecord((cur) => cur ?? r);
      },
      () => undefined,
    );
  }, [notify]);

  useEffect(() => {
    refreshAll().catch((err: unknown) => {
      notify("bad", errorText(err));
    });
  }, [refreshAll, notify]);

  const updatePrefs = useCallback(
    async (fn: (p: PreferencesDto) => PreferencesDto) => {
      const current = prefs ?? (await api.preferences());
      const saved = await api.savePreferences(fn(current));
      setPrefs(saved);
      if (status?.hasClub !== false) await loadClub(snapshotId, clubProfileId, scoringMode);
    },
    [prefs, loadClub, snapshotId, clubProfileId, scoringMode, status],
  );

  const setSettings = useCallback((fn: (s: OptimizerSettings) => OptimizerSettings) => {
    setSettingsState(fn);
  }, []);

  const value = useMemo<Store>(
    () => ({
      status,
      meta,
      prefs,
      snapshots,
      snapshotId,
      setSnapshotId,
      clubProfileId,
      setClubProfileId,
      club,
      clubError,
      clubLoading,
      refreshAll,
      updatePrefs,
      settings,
      setSettings,
      job,
      setJob,
      record,
      setRecord,
      results,
      refreshResults,
      notices,
      notify,
      dismiss,
    }),
    [
      status,
      meta,
      prefs,
      snapshots,
      snapshotId,
      clubProfileId,
      club,
      clubError,
      clubLoading,
      refreshAll,
      updatePrefs,
      settings,
      setSettings,
      job,
      record,
      results,
      refreshResults,
      notices,
      notify,
      dismiss,
    ],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** Hash routing: #/overview, #/club, #/optimizer, #/transfers, #/squads. */
export type Page = "overview" | "club" | "optimizer" | "transfers" | "squads";
const PAGES: readonly Page[] = ["overview", "club", "optimizer", "transfers", "squads"];

export function useRoute(): [Page, (p: Page) => void] {
  const read = (): Page => {
    const h = window.location.hash.replace(/^#\/?/, "");
    return (PAGES as readonly string[]).includes(h) ? (h as Page) : "overview";
  };
  const [page, setPage] = useState<Page>(read);
  useEffect(() => {
    const on = () => {
      setPage(read());
    };
    window.addEventListener("hashchange", on);
    return () => {
      window.removeEventListener("hashchange", on);
    };
  }, []);
  const go = useCallback((p: Page) => {
    window.location.hash = `/${p}`;
  }, []);
  return [page, go];
}
