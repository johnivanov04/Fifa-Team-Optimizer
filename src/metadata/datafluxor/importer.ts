/**
 * Executes an ImportPlan through an injected transport. Not activated: the
 * application ships no network transport, so the only transports that exist
 * are synthetic test fixtures. A future network transport must still pass
 * the license gate (authorizeImport) before this runs.
 *
 * Safeguards: the authorization's request cap and the shared budget are
 * checked before every request; requests are spaced at least 3.5 s apart; any
 * non-200 response stops the run (no retries); only records for the
 * planned cards are kept; nothing is paged beyond the plan.
 */
import {
  assertAuthorized,
  ImportNotAuthorizedError,
  type ImportAuthorization,
} from "./authorization.js";
import type { TransportKind } from "./license.js";
import {
  partitionPath,
  pricesPath,
  PAGE_SIZE,
  PRICES_BATCH,
  REQUEST_SPACING_MS,
  type ImportPlan,
} from "./planner.js";
import {
  DfCardDetailEnvelopeSchema,
  DfCardPageEnvelopeSchema,
  DfPricesEnvelopeSchema,
} from "./responses.js";

export interface DataFluxorTransport {
  readonly kind: TransportKind;
  /** One GET of a documented API path. Never retried by the importer. */
  get(
    path: string,
  ): Promise<{ readonly status: number; readonly body: unknown; readonly error?: string }>;
}

/** Persistent request counter shared across runs (e.g. the evaluation counter). */
export interface RequestBudget {
  readonly remaining: number;
  /** Records one request; throws BudgetExhaustedError when none remain. */
  consume(): void;
}

export class BudgetExhaustedError extends Error {
  override readonly name = "BudgetExhaustedError";
}

export class InMemoryBudget implements RequestBudget {
  constructor(private left: number) {}
  get remaining(): number {
    return this.left;
  }
  consume(): void {
    if (this.left <= 0) throw new BudgetExhaustedError("No requests remain in the budget.");
    this.left -= 1;
  }
}

export interface ImportRunOptions {
  readonly authorization: ImportAuthorization;
  readonly plan: ImportPlan;
  readonly strategy: "league-partitions" | "per-card";
  readonly transport: DataFluxorTransport;
  readonly budget: RequestBudget;
  /** Waits between requests; defaults to real time. */
  readonly sleep?: (ms: number) => Promise<void>;
}

export interface ImportRun {
  /** Raw card records for planned cards (validated by the dataset builder). */
  readonly records: readonly unknown[];
  readonly requestsUsed: number;
  readonly found: readonly number[];
  readonly missing: readonly number[];
  readonly truncatedPartitions: readonly number[];
  readonly stoppedReason: string | null;
}

class StopRun extends Error {}

export async function runImport(options: ImportRunOptions): Promise<ImportRun> {
  const { authorization, plan, transport, budget } = options;
  assertAuthorized(authorization);
  if (transport.kind !== authorization.transportKind) {
    throw new ImportNotAuthorizedError(
      `DataFluxor import refused: authorized for ${authorization.transportKind} transport, got ${transport.kind}.`,
    );
  }
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const gapMs = REQUEST_SPACING_MS;
  const targets = new Set(plan.targets);
  const records = new Map<number, unknown>();
  const truncated: number[] = [];
  let used = 0;
  let stoppedReason: string | null = null;

  const send = async (path: string): Promise<unknown> => {
    if (used >= authorization.maxRequests) {
      throw new StopRun(`Authorized request cap (${authorization.maxRequests}) reached.`);
    }
    try {
      budget.consume();
    } catch (err) {
      throw new StopRun(err instanceof Error ? err.message : String(err));
    }
    if (used > 0) await sleep(gapMs);
    used += 1;
    const res = await transport.get(path);
    if (res.status !== 200) {
      const why = res.error ? ` (${res.error})` : "";
      throw new StopRun(
        `${res.status === 0 ? "No response" : `HTTP ${res.status}`} for ${path}${why}; stopped without retrying.`,
      );
    }
    return res.body;
  };

  const keep = (record: unknown) => {
    const ea =
      typeof record === "object" && record !== null && "ea_id" in record ? record.ea_id : null;
    if (typeof ea === "number" && targets.has(ea) && !records.has(ea)) records.set(ea, record);
  };

  const perCard = async (ids: readonly number[]) => {
    for (let i = 0; i < ids.length; i += PRICES_BATCH) {
      const batch = ids.slice(i, i + PRICES_BATCH);
      const prices = DfPricesEnvelopeSchema.safeParse(await send(pricesPath(batch)));
      if (!prices.success) throw new StopRun("Unexpected /prices response shape; stopped.");
      for (const item of prices.data.data.items) {
        if (!batch.includes(item.ea_id) || item.card_id <= 0) continue;
        const detail = DfCardDetailEnvelopeSchema.safeParse(
          await send(`/api/v1/fut/cards/${item.card_id}`),
        );
        if (!detail.success) throw new StopRun("Unexpected card detail response shape; stopped.");
        keep(detail.data.data);
      }
    }
  };

  try {
    if (options.strategy === "per-card") {
      await perCard(plan.targets);
    } else {
      const strategy = plan.strategies.find((s) => s.id === "league-partitions");
      const maxPages = strategy?.planned[0]?.maxPages ?? 1;
      for (const partition of plan.partitions) {
        let offset = 0;
        for (let page = 1; ; page++) {
          const path = `${partitionPath(partition)}${offset > 0 ? `&offset=${offset}` : ""}`;
          const parsed = DfCardPageEnvelopeSchema.safeParse(await send(path));
          if (!parsed.success) throw new StopRun("Unexpected catalogue page shape; stopped.");
          parsed.data.data.cards.forEach(keep);
          offset += PAGE_SIZE;
          if (offset >= parsed.data.data.total) break;
          if (page >= maxPages) {
            truncated.push(partition.leagueId);
            break;
          }
        }
      }
      const partitioned = new Set(plan.partitions.flatMap((p) => p.targets));
      await perCard(plan.targets.filter((id) => !partitioned.has(id)));
    }
  } catch (err) {
    if (!(err instanceof StopRun)) throw err;
    stoppedReason = err.message;
  }

  const found = plan.targets.filter((id) => records.has(id));
  return {
    records: found.map((id) => records.get(id)),
    requestsUsed: used,
    found,
    missing: plan.targets.filter((id) => !records.has(id)),
    truncatedPartitions: truncated,
    stoppedReason,
  };
}
