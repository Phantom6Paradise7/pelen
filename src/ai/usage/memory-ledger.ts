import { normalizeUsageAttribution } from "./attribution.js";
import type {
  QueryableUsageLedger,
  UsageBreakdownRow,
  UsageQuery,
  UsageRecord,
  UsageReport,
  UsageSummary,
  UsageSummaryFilter,
  UsageTotals,
} from "./types.js";

const DEFAULT_MAX_ENTRIES = 10_000;

/** Options for {@link memoryUsageLedger}. */
export interface MemoryUsageLedgerOptions {
  /**
   * Maximum number of usage records retained in memory; the oldest are dropped first.
   * @default 10000 — also used when the value is not a positive integer.
   */
  readonly maxEntries?: number;
}

interface MutableAccumulator {
  requests: number;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  hasCachedInputTokens: boolean;
  estimatedCostUsd: number;
  unpricedRequests: number;
  unreportedRequests: number;
}

function nonNegativeFinite(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

function createAccumulator(): MutableAccumulator {
  return {
    requests: 0,
    inputTokens: 0,
    outputTokens: 0,
    cachedInputTokens: 0,
    hasCachedInputTokens: false,
    estimatedCostUsd: 0,
    unpricedRequests: 0,
    unreportedRequests: 0,
  };
}

function addToAccumulator(acc: MutableAccumulator, entry: UsageRecord): void {
  acc.requests += 1;
  acc.inputTokens += entry.inputTokens;
  acc.outputTokens += entry.outputTokens;
  if (entry.cachedInputTokens !== undefined) {
    acc.hasCachedInputTokens = true;
    acc.cachedInputTokens += entry.cachedInputTokens;
  }
  acc.estimatedCostUsd += entry.estimatedCostUsd;
  if (entry.pricingKnown === false) {
    acc.unpricedRequests += 1;
  }
  if (entry.tokensReported === false) {
    acc.unreportedRequests += 1;
  }
}

function getOrCreateGroup<K extends string | null>(
  map: Map<K, MutableAccumulator>,
  key: K,
): MutableAccumulator {
  let acc = map.get(key);
  if (acc === undefined) {
    acc = createAccumulator();
    map.set(key, acc);
  }
  return acc;
}

function toTotals(acc: MutableAccumulator): UsageTotals {
  return {
    requests: acc.requests,
    inputTokens: acc.inputTokens,
    outputTokens: acc.outputTokens,
    ...(acc.hasCachedInputTokens ? { cachedInputTokens: acc.cachedInputTokens } : {}),
    totalTokens: acc.inputTokens + acc.outputTokens,
    estimatedCostUsd: acc.estimatedCostUsd,
    unpricedRequests: acc.unpricedRequests,
    unreportedRequests: acc.unreportedRequests,
  };
}

function compareBreakdownRows(a: UsageBreakdownRow, b: UsageBreakdownRow): number {
  if (b.estimatedCostUsd !== a.estimatedCostUsd) {
    return b.estimatedCostUsd - a.estimatedCostUsd;
  }
  if (b.requests !== a.requests) {
    return b.requests - a.requests;
  }
  if (a.key === b.key) {
    return 0;
  }
  if (a.key === null) {
    return 1;
  }
  if (b.key === null) {
    return -1;
  }
  return a.key < b.key ? -1 : 1;
}

function toBreakdownRows(map: Map<string | null, MutableAccumulator>): UsageBreakdownRow[] {
  const rows: UsageBreakdownRow[] = [];
  for (const [key, acc] of map.entries()) {
    rows.push({
      key,
      ...toTotals(acc),
    });
  }
  rows.sort(compareBreakdownRows);
  return rows;
}

/**
 * Creates an in-memory {@link QueryableUsageLedger} that keeps the most recent usage records.
 *
 * @param options - Record retention limit.
 * @returns A queryable Usage Ledger for `pelen().usage(…)` or {@link RouterConfig.usage}.
 * @remarks Records live only for the process lifetime and are not shared between processes;
 * implement {@link UsageLedger} over your database for durable spend tracking. Negative or
 * non-finite token counts and costs are stored as `0`. Models without a pricing entry (in
 * {@link DEFAULT_MODEL_PRICING} or `pelen().pricing(…)`) are recorded at $0, so their usage never
 * counts toward a cap (they are still blocked once other spend reaches it); price every Model you cap.
 * @example
 * ```ts
 * import { memoryUsageLedger, openai, pelen } from "@pelen/kit/ai";
 *
 * const ledger = memoryUsageLedger({ maxEntries: 50_000 });
 * const router = pelen()
 *   .use(openai({ defaultModel: "gpt-6.2-sol" }))
 *   .pricing({ "gpt-6.2-sol": { inputPerMillionUsd: 2, outputPerMillionUsd: 8 } })
 *   .usage(ledger)
 *   .budget({ totalCapUsd: 25, mode: "enforce" })
 *   .build();
 *
 * const today = await ledger.query({ since: Date.now() - 86_400_000 });
 * console.log(today.totals.estimatedCostUsd);
 * ```
 */
export function memoryUsageLedger(options?: MemoryUsageLedgerOptions): QueryableUsageLedger {
  const maxEntries =
    options?.maxEntries !== undefined &&
    Number.isInteger(options.maxEntries) &&
    options.maxEntries > 0
      ? options.maxEntries
      : DEFAULT_MAX_ENTRIES;

  const entries: UsageRecord[] = [];
  let evicted = false;

  return {
    async record(entry: UsageRecord): Promise<void> {
      const attribution = normalizeUsageAttribution(entry.attribution);
      const sanitized: UsageRecord = {
        provider: entry.provider,
        model: entry.model,
        inputTokens: nonNegativeFinite(entry.inputTokens),
        outputTokens: nonNegativeFinite(entry.outputTokens),
        ...(entry.cachedInputTokens !== undefined
          ? { cachedInputTokens: nonNegativeFinite(entry.cachedInputTokens) }
          : {}),
        estimatedCostUsd: nonNegativeFinite(entry.estimatedCostUsd),
        timestamp: Number.isFinite(entry.timestamp) ? entry.timestamp : Date.now(),
        ...(attribution !== undefined ? { attribution } : {}),
        ...(typeof entry.pricingKnown === "boolean" ? { pricingKnown: entry.pricingKnown } : {}),
        ...(typeof entry.tokensReported === "boolean"
          ? { tokensReported: entry.tokensReported }
          : {}),
      };

      entries.push(sanitized);
      if (entries.length > maxEntries) {
        entries.splice(0, entries.length - maxEntries);
        evicted = true;
      }
    },

    async summary(filter?: UsageSummaryFilter): Promise<UsageSummary> {
      const provider = filter?.provider;
      const since = filter?.since;

      let requests = 0;
      let inputTokens = 0;
      let outputTokens = 0;
      let estimatedCostUsd = 0;

      for (const entry of entries) {
        if (provider !== undefined && entry.provider !== provider) {
          continue;
        }
        if (since !== undefined && entry.timestamp < since) {
          continue;
        }
        requests += 1;
        inputTokens += entry.inputTokens;
        outputTokens += entry.outputTokens;
        estimatedCostUsd += entry.estimatedCostUsd;
      }

      return {
        requests,
        inputTokens,
        outputTokens,
        estimatedCostUsd,
      };
    },

    async query(filter?: UsageQuery): Promise<UsageReport> {
      const provider = filter?.provider;
      const model = filter?.model;
      const since = filter?.since;
      const until = filter?.until;
      const scope = filter?.scope;
      const sessionId = filter?.sessionId;
      const tagEntries =
        filter?.tags !== undefined
          ? Object.keys(filter.tags).map(
              (key): readonly [string, string] => [key, filter.tags![key]!],
            )
          : undefined;

      const totals = createAccumulator();
      const byProvider = new Map<string | null, MutableAccumulator>();
      const byModel = new Map<string | null, MutableAccumulator>();
      const byScope = new Map<string | null, MutableAccumulator>();

      for (const entry of entries) {
        if (provider !== undefined && entry.provider !== provider) {
          continue;
        }
        if (model !== undefined && entry.model !== model) {
          continue;
        }
        if (since !== undefined && entry.timestamp < since) {
          continue;
        }
        if (until !== undefined && entry.timestamp >= until) {
          continue;
        }
        if (scope !== undefined && entry.attribution?.scope !== scope) {
          continue;
        }
        if (sessionId !== undefined && entry.attribution?.sessionId !== sessionId) {
          continue;
        }
        if (tagEntries !== undefined && tagEntries.length > 0) {
          const entryTags = entry.attribution?.tags;
          if (entryTags === undefined) {
            continue;
          }
          let matchedAll = true;
          for (const [key, expectedValue] of tagEntries) {
            if (!Object.hasOwn(entryTags, key) || entryTags[key] !== expectedValue) {
              matchedAll = false;
              break;
            }
          }
          if (!matchedAll) {
            continue;
          }
        }

        addToAccumulator(totals, entry);
        addToAccumulator(getOrCreateGroup(byProvider, entry.provider), entry);
        addToAccumulator(getOrCreateGroup(byModel, entry.model), entry);
        addToAccumulator(getOrCreateGroup(byScope, entry.attribution?.scope ?? null), entry);
      }

      return {
        totals: toTotals(totals),
        byProvider: toBreakdownRows(byProvider),
        byModel: toBreakdownRows(byModel),
        byScope: toBreakdownRows(byScope),
        ...(evicted ? { truncated: true } : {}),
      };
    },
  };
}
