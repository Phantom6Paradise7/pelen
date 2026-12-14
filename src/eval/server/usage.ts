import {
  DEFAULT_MODEL_PRICING,
  resolveUsageCostUsd,
  type Completion,
  type ProviderPricingTable,
  type RouterUsage,
} from "../../ai/index.js";
import type { EvalUsageMetrics } from "../index.js";

/** Minimal Router usage surface inspected when pricing Eval Target and judge completions. */
export interface EvalUsageRouter {
  /** Optional Router usage estimator used when no explicit pricing entry overrides the model. */
  readonly usage?: Pick<RouterUsage, "estimate">;
}

/** Options for {@link extractCompletionUsage}. */
export interface ExtractCompletionUsageOptions {
  /** Explicit per-model pricing table evaluated first using own-property lookup. */
  pricing?: ProviderPricingTable;
  /** Router exposing `usage.estimate`, evaluated second when explicit pricing does not list the model. */
  router?: EvalUsageRouter;
}

function isNonNegativeFinite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/**
 * Extracts normalized token counts and estimated USD cost from a Router completion.
 *
 * Pricing precedence for the serving route's exact `model` ID is:
 * 1. Own-property lookup in `options.pricing`
 * 2. `options.router.usage.estimate(model, usage)`
 * 3. Built-in `DEFAULT_MODEL_PRICING`
 *
 * Known `$0` rates stay `0`; models with no pricing entry leave `costUsd` undefined and set
 * `costIncomplete: true` whenever token counts were reported.
 */
export function extractCompletionUsage(
  completion: Pick<Completion, "usage" | "route">,
  options: ExtractCompletionUsageOptions = {},
): EvalUsageMetrics | undefined {
  const rawUsage = completion.usage;
  if (rawUsage === undefined) {
    return undefined;
  }

  const inputTokens = isNonNegativeFinite(rawUsage.inputTokens) ? rawUsage.inputTokens : undefined;
  const outputTokens = isNonNegativeFinite(rawUsage.outputTokens)
    ? rawUsage.outputTokens
    : undefined;
  const cachedInputTokens = isNonNegativeFinite(rawUsage.cachedInputTokens)
    ? rawUsage.cachedInputTokens
    : undefined;

  if (inputTokens === undefined && outputTokens === undefined && cachedInputTokens === undefined) {
    return undefined;
  }

  const model = completion.route.model;
  const hasBillableTokens = inputTokens !== undefined || outputTokens !== undefined;
  let costUsd: number | undefined;
  let costIncomplete = false;

  if (hasBillableTokens) {
    const safeInput = inputTokens ?? 0;
    const safeOutput = outputTokens ?? 0;

    if (options.pricing !== undefined && Object.hasOwn(options.pricing, model)) {
      const resolved = resolveUsageCostUsd(
        model,
        safeInput,
        safeOutput,
        options.pricing,
        cachedInputTokens,
      );
      if (resolved.pricingKnown && isNonNegativeFinite(resolved.costUsd)) {
        costUsd = resolved.costUsd;
      }
    }

    if (costUsd === undefined && typeof options.router?.usage?.estimate === "function") {
      const estimated = options.router.usage.estimate(model, {
        inputTokens: safeInput,
        outputTokens: safeOutput,
        ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
      });
      if (isNonNegativeFinite(estimated)) {
        costUsd = estimated;
      }
    }

    if (costUsd === undefined) {
      const resolved = resolveUsageCostUsd(
        model,
        safeInput,
        safeOutput,
        DEFAULT_MODEL_PRICING,
        cachedInputTokens,
      );
      if (resolved.pricingKnown && isNonNegativeFinite(resolved.costUsd)) {
        costUsd = resolved.costUsd;
      }
    }

    if (costUsd === undefined) {
      costIncomplete = true;
    }
  } else if (cachedInputTokens !== undefined && cachedInputTokens > 0) {
    costIncomplete = true;
  }

  return {
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
    ...(costUsd !== undefined ? { costUsd } : {}),
    ...(costIncomplete ? { costIncomplete: true } : {}),
  };
}
