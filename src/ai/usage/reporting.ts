import type { Clock, Usage } from "../types.js";
import { evaluateProviderBudget } from "./budget.js";
import { resolveUsageCostUsd } from "./pricing.js";
import type {
  BudgetMode,
  BudgetPolicy,
  ProviderPricingTable,
  RouterUsage,
  RouterUsageReport,
  UsageBudgetSnapshot,
  UsageBudgetStatus,
  UsageLedger,
  UsageQuery,
  UsageReport,
  UsageSummaryFilter,
} from "./types.js";

/**
 * Error raised when {@link RouterUsage.query} receives filter fields that a legacy
 * {@link UsageLedger} without a `query` method cannot evaluate.
 */
export class UnsupportedUsageQueryError extends Error {
  /** Stable machine-readable error code. */
  readonly code = "unsupported_usage_query";

  /**
   * Creates an unsupported usage query error.
   * @param message - Explanation of why the configured Usage Ledger cannot evaluate the query.
   */
  constructor(
    message = "Configured UsageLedger does not implement query() for the requested filter.",
  ) {
    super(message);
    this.name = "UnsupportedUsageQueryError";
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface CreateRouterUsageOptions {
  readonly ledger: UsageLedger;
  readonly pricing: ProviderPricingTable;
  readonly budget?: BudgetPolicy;
  readonly clock: Clock;
}

function isNonNegativeFinite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function nonNegativeFinite(value: number | undefined): number {
  return isNonNegativeFinite(value) ? value : 0;
}

function hasUnsupportedLegacyFilter(filter?: UsageQuery): boolean {
  if (filter === undefined) {
    return false;
  }
  if (
    filter.until !== undefined ||
    filter.model !== undefined ||
    filter.scope !== undefined ||
    filter.sessionId !== undefined
  ) {
    return true;
  }
  if (filter.tags !== undefined && Object.keys(filter.tags).length > 0) {
    return true;
  }
  return false;
}

async function buildBudgetSnapshot(
  ledger: UsageLedger,
  budget: BudgetPolicy,
): Promise<UsageBudgetSnapshot> {
  const mode: BudgetMode = budget.mode ?? "warn";
  const hasTotalCap = isNonNegativeFinite(budget.totalCapUsd);
  const providerCapEntries =
    budget.providerCapsUsd !== undefined
      ? Object.entries(budget.providerCapsUsd).filter(([, cap]) => isNonNegativeFinite(cap))
      : [];

  const [totalSummary, providerSummaries] = await Promise.all([
    hasTotalCap ? ledger.summary() : Promise.resolve(undefined),
    Promise.all(
      providerCapEntries.map(async ([provider, capUsd]) => ({
        provider,
        capUsd,
        summary: await ledger.summary({ provider }),
      })),
    ),
  ]);

  let total: UsageBudgetStatus | undefined;
  if (hasTotalCap && totalSummary !== undefined) {
    const capUsd = budget.totalCapUsd!;
    const spentUsd = nonNegativeFinite(totalSummary.estimatedCostUsd);
    const evaluation = evaluateProviderBudget(
      { totalCapUsd: capUsd, mode },
      "",
      spentUsd,
      spentUsd,
    );
    total = {
      ...evaluation,
      spentUsd,
      capUsd,
    };
  }

  const totalSpentUsd = total?.spentUsd;
  const providers = providerSummaries.map(({ provider, capUsd, summary }) => {
    const spentUsd = nonNegativeFinite(summary.estimatedCostUsd);
    const evaluation = evaluateProviderBudget(
      budget,
      provider,
      spentUsd,
      totalSpentUsd ?? spentUsd,
    );
    return {
      ...evaluation,
      provider,
      spentUsd,
      capUsd,
    };
  });

  return {
    mode,
    ...(total !== undefined ? { total } : {}),
    providers,
  };
}

export function createRouterUsage(options: CreateRouterUsageOptions): RouterUsage {
  const { ledger, pricing, budget, clock } = options;

  return {
    async query(filter?: UsageQuery): Promise<RouterUsageReport> {
      let report: UsageReport;

      if (typeof ledger.query === "function") {
        report = await ledger.query(filter);
      } else {
        if (hasUnsupportedLegacyFilter(filter)) {
          throw new UnsupportedUsageQueryError();
        }
        const summaryFilter: UsageSummaryFilter | undefined =
          filter?.provider !== undefined || filter?.since !== undefined
            ? {
                ...(filter.provider !== undefined ? { provider: filter.provider } : {}),
                ...(filter.since !== undefined ? { since: filter.since } : {}),
              }
            : undefined;
        const summary = await ledger.summary(summaryFilter);
        report = {
          totals: {
            requests: summary.requests,
            inputTokens: summary.inputTokens,
            outputTokens: summary.outputTokens,
            totalTokens: summary.inputTokens + summary.outputTokens,
            estimatedCostUsd: summary.estimatedCostUsd,
          },
        };
      }

      const budgetSnapshot =
        budget !== undefined ? await buildBudgetSnapshot(ledger, budget) : undefined;

      return {
        ...report,
        generatedAt: clock.now(),
        ...(budgetSnapshot !== undefined ? { budget: budgetSnapshot } : {}),
      };
    },

    estimate(
      model: string,
      usage: Pick<Usage, "inputTokens" | "outputTokens" | "cachedInputTokens">,
    ): number | undefined {
      if (usage === null || typeof usage !== "object") {
        return undefined;
      }
      if (!isNonNegativeFinite(usage.inputTokens) || !isNonNegativeFinite(usage.outputTokens)) {
        return undefined;
      }
      if (usage.cachedInputTokens !== undefined && !isNonNegativeFinite(usage.cachedInputTokens)) {
        return undefined;
      }
      const resolved = resolveUsageCostUsd(
        model,
        usage.inputTokens,
        usage.outputTokens,
        pricing,
        usage.cachedInputTokens,
      );
      return resolved.pricingKnown ? resolved.costUsd : undefined;
    },
  };
}
