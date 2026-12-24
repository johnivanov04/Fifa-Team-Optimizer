/**
 * Typed client for the local API. Relative URLs only: the app talks to the
 * server it was served from (or the Vite proxy in development), nothing else.
 */
import type {
  ApiError,
  ClubDto,
  ImportRequestDto,
  ImportResultDto,
  InspectDto,
  InspectRequestDto,
  JobDto,
  LineupMetricsDto,
  LineupRequestDto,
  MetaDto,
  OptimizeRequestDto,
  PreferencesDto,
  EditRequestDto,
  RecentOptimizationDto,
  ResultInspectRequestDto,
  ResultRecordDto,
  ResultSummaryDto,
  SavedSquadDto,
  SavedSquadSummaryDto,
  SaveSquadRequestDto,
  SnapshotsDto,
  StatusDto,
  StyleRecommendationsRequestDto,
  PlayerStylesDto,
  ScoringMode,
  MarketSummaryDto,
  SavedTransferPlanDto,
  SavedTransferPlanSummaryDto,
  TransferRequestDto,
} from "./types.js";

const CLIENT_HEADER = "X-FC27-Client";

export class ApiRequestError extends Error {
  override readonly name = "ApiRequestError";
  constructor(
    readonly status: number,
    message: string,
    readonly details: readonly string[] = [],
  ) {
    super(message);
  }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const init: RequestInit = { method, credentials: "same-origin", cache: "no-store" };
  if (method !== "GET") {
    init.headers = { "Content-Type": "application/json", [CLIENT_HEADER]: "web" };
    init.body = JSON.stringify(body ?? {});
  }
  let res: Response;
  try {
    res = await fetch(path, init);
  } catch {
    throw new ApiRequestError(0, "The local server is not reachable. Is it running?");
  }
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  let data: unknown;
  try {
    data = JSON.parse(text) as unknown;
  } catch {
    data = text;
  }
  if (!res.ok) {
    const e = data as Partial<ApiError> | null;
    throw new ApiRequestError(
      res.status,
      typeof e?.error === "string" ? e.error : `Request failed (${String(res.status)}).`,
      Array.isArray(e?.details) ? e.details : [],
    );
  }
  return data as T;
}

const q = (params: Record<string, string | null>): string => {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== null) u.set(k, v);
  const s = u.toString();
  return s === "" ? "" : `?${s}`;
};

export const api = {
  status: () => call<StatusDto>("GET", "/api/status"),
  meta: () => call<MetaDto>("GET", "/api/meta"),
  snapshots: () => call<SnapshotsDto>("GET", "/api/snapshots"),
  club: (snapshotId: string | null, profileId: string, mode: ScoringMode) =>
    call<ClubDto>(
      "GET",
      `/api/club${q({ snapshot: snapshotId, profile: profileId, mode: mode === "baseline" ? null : mode })}`,
    ),
  importClub: (req: ImportRequestDto) => call<ImportResultDto>("POST", "/api/import", req),
  preferences: () => call<PreferencesDto>("GET", "/api/preferences"),
  savePreferences: (p: PreferencesDto) => call<PreferencesDto>("PUT", "/api/preferences", p),
  optimize: (req: OptimizeRequestDto) => call<JobDto>("POST", "/api/optimize", req),
  job: (id: string) => call<JobDto>("GET", `/api/jobs/${encodeURIComponent(id)}`),
  cancel: (id: string) => call<JobDto>("POST", `/api/jobs/${encodeURIComponent(id)}/cancel`),
  evaluate: (req: LineupRequestDto) => call<LineupMetricsDto>("POST", "/api/lineup/evaluate", req),
  inspect: (req: InspectRequestDto) => call<InspectDto>("POST", "/api/lineup/inspect", req),
  styles: (req: StyleRecommendationsRequestDto) =>
    call<PlayerStylesDto>("POST", "/api/styles/recommend", req),
  recent: () => call<RecentOptimizationDto[]>("GET", "/api/optimizations/recent"),
  squads: () => call<SavedSquadSummaryDto[]>("GET", "/api/squads"),
  squad: (id: string) => call<SavedSquadDto>("GET", `/api/squads/${encodeURIComponent(id)}`),
  saveSquad: (req: SaveSquadRequestDto) => call<SavedSquadDto>("POST", "/api/squads", req),
  deleteSquad: (id: string) => call<undefined>("DELETE", `/api/squads/${encodeURIComponent(id)}`),
  exportUrl: (id: string) => `/api/squads/${encodeURIComponent(id)}/export`,
  results: () => call<ResultSummaryDto[]>("GET", "/api/results"),
  latestResult: () => call<ResultRecordDto | null>("GET", "/api/results/latest"),
  result: (id: string) => call<ResultRecordDto>("GET", `/api/results/${encodeURIComponent(id)}`),
  editResult: (id: string, req: EditRequestDto) =>
    call<ResultRecordDto>("POST", `/api/results/${encodeURIComponent(id)}/edit`, req),
  undoResult: (id: string, rank: number) =>
    call<ResultRecordDto>("POST", `/api/results/${encodeURIComponent(id)}/undo`, { rank }),
  restoreResult: (id: string, rank: number) =>
    call<ResultRecordDto>("POST", `/api/results/${encodeURIComponent(id)}/restore`, { rank }),
  inspectResult: (id: string, req: ResultInspectRequestDto) =>
    call<InspectDto>("POST", `/api/results/${encodeURIComponent(id)}/inspect`, req),
  market: (p: {
    snapshotId: string | null;
    market: string;
    platform: string;
    maxPriceAgeHours: number;
    stalePolicy: string;
    quoteQuality: string;
    specialPolicy: string;
  }) =>
    call<MarketSummaryDto>(
      "GET",
      `/api/transfers/market${q({
        snapshotId: p.snapshotId,
        market: p.market,
        platform: p.platform,
        maxPriceAgeHours: String(p.maxPriceAgeHours),
        stalePolicy: p.stalePolicy,
        quoteQuality: p.quoteQuality,
        specialPolicy: p.specialPolicy,
      })}`,
    ),
  demoMarket: (req: { snapshotId: string | null; platform: string; size: number }) =>
    call<MarketSummaryDto>("POST", "/api/transfers/demo-market", req),
  transfers: (req: TransferRequestDto) => call<JobDto>("POST", "/api/transfers", req),
  transferPlans: () => call<SavedTransferPlanSummaryDto[]>("GET", "/api/transfer-plans"),
  transferPlan: (id: string) =>
    call<SavedTransferPlanDto>("GET", `/api/transfer-plans/${encodeURIComponent(id)}`),
  saveTransferPlan: (req: { name: string; jobId: string }) =>
    call<SavedTransferPlanDto>("POST", "/api/transfer-plans", req),
  deleteTransferPlan: (id: string) =>
    call<undefined>("DELETE", `/api/transfer-plans/${encodeURIComponent(id)}`),
};

export function errorText(err: unknown): string {
  if (err instanceof ApiRequestError)
    return err.details.length > 0 ? `${err.message} ${err.details.join("; ")}` : err.message;
  return err instanceof Error ? err.message : String(err);
}
