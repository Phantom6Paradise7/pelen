import type { ProviderId, Usage } from "../types.js";

/**
 * Token prices of one Model in US dollars per million tokens.
 */
export interface ModelPricing {
  /** Price per million uncached input tokens. */
  readonly inputPerMillionUsd: number;
  /** Price per million output tokens. */
  readonly outputPerMillionUsd: number;
  /** Price per million cached input tokens; the input price applies when omitted. */
  readonly cachedInputPerMillionUsd?: number;
}

/**
 * Model prices keyed by exact Model ID, used for usage cost estimates.
 */
export type ProviderPricingTable = Readonly<Record<string, ModelPricing>>;

/**
 * High-level Usage Scope identifying which subsystem initiated an LLM request.
 */
export type UsageScope = "chat" | "eval" | (string & {});

/**
 * Metadata attached to a Router request and recorded alongside its usage entry.
 */
export interface UsageAttribution {
  /** High-level Usage Scope (for example `"chat"` or `"eval"`). */
  readonly scope?: UsageScope;
  /** Session identifier associated with the request. */
  readonly sessionId?: string;
  /** Additional string key-value tags recorded with the request. */
  readonly tags?: Readonly<Record<string, string>>;
}

/**
 * Half-open time window (`[since, until)`) in epoch milliseconds for filtering usage queries.
 */
export interface UsageWindow {
  /** Inclusive lower timestamp bound in epoch milliseconds. */
  readonly since?: number;
  /** Exclusive upper timestamp bound in epoch milliseconds. */
  readonly until?: number;
}

/**
 * Filter criteria for {@link UsageLedger.query} and {@link RouterUsage.query}.
 */
export interface UsageQuery extends UsageWindow, UsageAttribution {
  /** Only records of this Provider; all Providers when omitted. */
  readonly provider?: ProviderId;
  /** Only records of this exact Model ID; all Models when omitted. */
  readonly model?: string;
}

/**
 * Token counts and estimated cost of one successful completion, written to a {@link UsageLedger}.
 */
export interface UsageRecord {
  /** Provider that served the completion. */
  readonly provider: ProviderId;
  /** Model that served the completion. */
  readonly model: string;
  /** Input tokens, including cached ones. */
  readonly inputTokens: number;
  /** Output tokens. */
  readonly outputTokens: number;
  /** Cached subset of `inputTokens`, when reported. */
  readonly cachedInputTokens?: number;
  /** Estimated cost in US dollars; `0` for Models without pricing. */
  readonly estimatedCostUsd: number;
  /** Epoch milliseconds at which the completion finished. */
  readonly timestamp: number;
  /** Normalized Usage Attribution describing the caller scope, session and tags. */
  readonly attribution?: UsageAttribution;
  /** Whether the Model had a known pricing entry when this record was estimated. */
  readonly pricingKnown?: boolean;
  /** Whether the Provider reported token counts for this completion. */
  readonly tokensReported?: boolean;
}

/**
 * Aggregated usage over the records that match a {@link UsageSummaryFilter}.
 */
export interface UsageSummary {
  /** Number of recorded completions. */
  readonly requests: number;
  /** Sum of input tokens. */
  readonly inputTokens: number;
  /** Sum of output tokens. */
  readonly outputTokens: number;
  /** Sum of estimated cost in US dollars. */
  readonly estimatedCostUsd: number;
}

/**
 * Expanded usage totals returned by {@link UsageLedger.query} and {@link RouterUsage.query}.
 */
export interface UsageTotals extends UsageSummary {
  /** Sum of cached input tokens across matching records that reported them. */
  readonly cachedInputTokens?: number;
  /** Sum of input and output tokens (`inputTokens + outputTokens`). */
  readonly totalTokens: number;
  /** Number of matching records whose Model lacked a known pricing entry. */
  readonly unpricedRequests?: number;
  /** Number of matching records whose Provider omitted token usage counts. */
  readonly unreportedRequests?: number;
}

/**
 * Aggregated usage totals for one breakdown dimension key.
 */
export interface UsageBreakdownRow extends UsageTotals {
  /** Grouping key for this row, or `null` for records without a Usage Scope. */
  readonly key: string | null;
}

/**
 * Queryable usage aggregation returned by {@link UsageLedger.query}.
 */
export interface UsageReport {
  /** Aggregated totals across all matching records. */
  readonly totals: UsageTotals;
  /** Totals grouped by Provider ID, when supported by the Usage Ledger. */
  readonly byProvider?: readonly UsageBreakdownRow[];
  /** Totals grouped by exact Model ID, when supported by the Usage Ledger. */
  readonly byModel?: readonly UsageBreakdownRow[];
  /** Totals grouped by Usage Scope (`null` for unscoped records), when supported by the Usage Ledger. */
  readonly byScope?: readonly UsageBreakdownRow[];
  /** Whether earlier records were evicted before this report was computed. */
  readonly truncated?: boolean;
}

/**
 * Filter for {@link UsageLedger.summary}.
 */
export interface UsageSummaryFilter {
  /** Only records of this Provider; all Providers when omitted. */
  readonly provider?: ProviderId;
  /** Only records with a `timestamp` at or after these epoch milliseconds; all records when omitted. */
  readonly since?: number;
}

/**
 * Database-agnostic persistence seam for provider token and cost usage tracking.
 *
 * @remarks The Router records every successful completion and reads summaries for its
 * {@link BudgetPolicy} and {@link Router.status}. Ledger failures are swallowed and never break a
 * request. {@link memoryUsageLedger} is the in-memory default.
 */
export interface UsageLedger {
  /**
   * Appends one usage record.
   * @param entry - Record to store.
   */
  record(entry: UsageRecord): Promise<void>;
  /**
   * Aggregates the records that match a filter.
   * @param filter - Provider and time filter; omit it to aggregate everything.
   * @returns Resolves to the aggregated usage.
   */
  summary(filter?: UsageSummaryFilter): Promise<UsageSummary>;
  /**
   * Queries matching records and returns expanded totals and optional breakdowns.
   * @param filter - Provider, Model, Usage Attribution and time-window filters.
   * @returns Resolves to the usage report.
   */
  query?(filter?: UsageQuery): Promise<UsageReport>;
}

/**
 * A {@link UsageLedger} that implements {@link UsageLedger.query}.
 */
export interface QueryableUsageLedger extends UsageLedger {
  /**
   * Queries matching records and returns expanded totals and breakdowns.
   * @param filter - Provider, Model, Usage Attribution and time-window filters.
   * @returns Resolves to the usage report.
   */
  query(filter?: UsageQuery): Promise<UsageReport>;
}

/**
 * Budget Policy mode: `warn` only reports exceeded caps, `enforce` skips Providers over a cap.
 */
export type BudgetMode = "warn" | "enforce";

/**
 * Spend caps evaluated against the Usage Ledger before each Route is attempted.
 */
export interface BudgetPolicy {
  /** Spend cap in US dollars per Provider ID. */
  readonly providerCapsUsd?: Readonly<Record<ProviderId, number>>;
  /** Spend cap in US dollars across all Providers. */
  readonly totalCapUsd?: number;
  /**
   * Whether exceeded caps are only reported or also block Routes.
   * @default "warn"
   */
  readonly mode?: BudgetMode;
}

/**
 * Result of {@link evaluateProviderBudget}.
 */
export interface BudgetEvaluation {
  /** Cap that applies: the Provider cap, else the total cap. */
  readonly capUsd?: number;
  /** Spend divided by `capUsd`; `1` or more means the cap is reached. */
  readonly utilization?: number;
  /** Whether the Provider cap or the total cap is reached. */
  readonly exceeded: boolean;
  /** Whether the Provider must be skipped: `exceeded` in `enforce` mode. */
  readonly blocked: boolean;
}

/**
 * Budget evaluation enriched with unfiltered spend and the configured cap in US dollars.
 */
export interface UsageBudgetStatus extends BudgetEvaluation {
  /** Unfiltered spend in US dollars for this budget scope. */
  readonly spentUsd: number;
  /** Configured spend cap in US dollars. */
  readonly capUsd: number;
}

/**
 * Snapshot of the Router's unfiltered {@link BudgetPolicy} state attached to a {@link RouterUsageReport}.
 */
export interface UsageBudgetSnapshot {
  /** Active Budget Policy mode (`"warn"` or `"enforce"`). */
  readonly mode: BudgetMode;
  /** Router-wide total cap evaluation, when `totalCapUsd` is configured. */
  readonly total?: UsageBudgetStatus;
  /** Per-Provider cap evaluations for every Provider listed in `providerCapsUsd`. */
  readonly providers: readonly (UsageBudgetStatus & {
    /** Provider ID this budget cap applies to. */
    readonly provider: ProviderId;
  })[];
}

/**
 * Usage report returned by {@link RouterUsage.query}, stamped with Router clock time and optional budget state.
 */
export interface RouterUsageReport extends UsageReport {
  /** Epoch milliseconds from the Router clock when this report was generated. */
  readonly generatedAt: number;
  /** Unfiltered Budget Policy evaluation, when the Router has a Budget Policy. */
  readonly budget?: UsageBudgetSnapshot;
}

/**
 * Usage query and cost-estimation facade exposed on {@link Router.usage}.
 */
export interface RouterUsage {
  /**
   * Queries recorded usage from the Router's Usage Ledger and attaches any configured Budget Policy snapshot.
   * @param filter - Optional Provider, Model, Usage Attribution and time-window filters.
   * @returns Resolves to the usage report stamped with the Router clock.
   * @throws {@link UnsupportedUsageQueryError} Rejects when a legacy Usage Ledger without `query()` receives unsupported filter fields.
   */
  query(filter?: UsageQuery): Promise<RouterUsageReport>;
  /**
   * Estimates USD cost for a Model using the Router's effective pricing table.
   * @param model - Exact Model ID to look up in the pricing table.
   * @param usage - Input, output and optional cached input token counts.
   * @returns Estimated cost in US dollars, or `undefined` when pricing is unknown or token counts are invalid.
   */
  estimate(
    model: string,
    usage: Pick<Usage, "inputTokens" | "outputTokens" | "cachedInputTokens">,
  ): number | undefined;
}

/**
 * Usage and Budget Policy state of one Provider, reported on {@link ProviderStatus.usage}.
 */
export interface ProviderUsageStatus {
  /** Number of recorded completions. */
  readonly requests: number;
  /** Sum of input tokens. */
  readonly inputTokens: number;
  /** Sum of output tokens. */
  readonly outputTokens: number;
  /** Sum of estimated cost in US dollars. */
  readonly estimatedCostUsd: number;
  /** Cap that applies to the Provider, when a Budget Policy sets one. */
  readonly capUsd?: number;
  /** Spend divided by `capUsd`. */
  readonly utilization?: number;
  /** Whether a cap is reached. */
  readonly exceeded?: boolean;
}
