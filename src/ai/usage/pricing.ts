import type { ModelPricing, ProviderPricingTable } from "./types.js";

const ONE_MILLION = 1_000_000;

/**
 * Built-in prices for common OpenAI and Anthropic Models, used for usage cost estimates.
 *
 * @remarks Frozen. Keys are exact Model IDs; Models missing from the table are estimated at `0`.
 * Pass {@link RouterConfig.pricing} to add or override entries.
 */
export const DEFAULT_MODEL_PRICING: ProviderPricingTable = Object.freeze({
  // OpenAI
  "gpt-4o": Object.freeze({
    inputPerMillionUsd: 2.5,
    outputPerMillionUsd: 10,
    cachedInputPerMillionUsd: 1.25,
  }),
  "gpt-4o-mini": Object.freeze({
    inputPerMillionUsd: 0.15,
    outputPerMillionUsd: 0.6,
    cachedInputPerMillionUsd: 0.075,
  }),
  "gpt-4.1": Object.freeze({
    inputPerMillionUsd: 2,
    outputPerMillionUsd: 8,
    cachedInputPerMillionUsd: 0.5,
  }),
  "gpt-4.1-mini": Object.freeze({
    inputPerMillionUsd: 0.4,
    outputPerMillionUsd: 1.6,
    cachedInputPerMillionUsd: 0.1,
  }),
  "gpt-4.1-nano": Object.freeze({
    inputPerMillionUsd: 0.1,
    outputPerMillionUsd: 0.4,
    cachedInputPerMillionUsd: 0.025,
  }),
  "o3-mini": Object.freeze({
    inputPerMillionUsd: 1.1,
    outputPerMillionUsd: 4.4,
    cachedInputPerMillionUsd: 0.55,
  }),
  "o4-mini": Object.freeze({
    inputPerMillionUsd: 1.1,
    outputPerMillionUsd: 4.4,
    cachedInputPerMillionUsd: 0.275,
  }),
  // Anthropic
  "claude-sonnet-4-5": Object.freeze({
    inputPerMillionUsd: 3,
    outputPerMillionUsd: 15,
    cachedInputPerMillionUsd: 0.3,
  }),
  "claude-sonnet-4-0": Object.freeze({
    inputPerMillionUsd: 3,
    outputPerMillionUsd: 15,
    cachedInputPerMillionUsd: 0.3,
  }),
  "claude-3-5-sonnet-latest": Object.freeze({
    inputPerMillionUsd: 3,
    outputPerMillionUsd: 15,
    cachedInputPerMillionUsd: 0.3,
  }),
  "claude-3-5-haiku-latest": Object.freeze({
    inputPerMillionUsd: 0.8,
    outputPerMillionUsd: 4,
    cachedInputPerMillionUsd: 0.08,
  }),
  "claude-haiku-4-5": Object.freeze({
    inputPerMillionUsd: 1,
    outputPerMillionUsd: 5,
    cachedInputPerMillionUsd: 0.1,
  }),
  "claude-opus-4-1": Object.freeze({
    inputPerMillionUsd: 15,
    outputPerMillionUsd: 75,
    cachedInputPerMillionUsd: 1.5,
  }),
  "claude-opus-4-0": Object.freeze({
    inputPerMillionUsd: 15,
    outputPerMillionUsd: 75,
    cachedInputPerMillionUsd: 1.5,
  }),
});

function nonNegativeFinite(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

function lookupPricing(
  model: string,
  pricing: ProviderPricingTable,
): ModelPricing | undefined {
  return Object.hasOwn(pricing, model) ? pricing[model] : undefined;
}

/**
 * Resolves USD cost and pricing coverage for a completion given token counts and a pricing table.
 *
 * Distinguishes a known `$0` rate (`pricingKnown: true`) from an unlisted Model
 * (`pricingKnown: false`). When `cachedInputTokens` is provided, it is treated as the cached
 * subset of `inputTokens` billed at `cachedInputPerMillionUsd`.
 *
 * @param model - Exact Model ID to look up in `pricing`.
 * @param inputTokens - Input tokens, including cached ones.
 * @param outputTokens - Output tokens.
 * @param pricing - Price table; defaults to {@link DEFAULT_MODEL_PRICING}.
 * @param cachedInputTokens - Cached subset of `inputTokens`, capped at `inputTokens`.
 * @returns The non-negative USD cost and whether `model` was present in `pricing`.
 * @example
 * ```ts
 * import { DEFAULT_MODEL_PRICING, resolveUsageCostUsd } from "@pelen/kit/ai";
 *
 * const pricing = {
 *   ...DEFAULT_MODEL_PRICING,
 *   "gpt-6-luna": { inputPerMillionUsd: 0.4, outputPerMillionUsd: 1.6, cachedInputPerMillionUsd: 0.1 },
 * };
 * const { costUsd, pricingKnown } = resolveUsageCostUsd("gpt-6-luna", 12_000, 800, pricing, 4_000);
 * ```
 */
export function resolveUsageCostUsd(
  model: string,
  inputTokens: number,
  outputTokens: number,
  pricing: ProviderPricingTable = DEFAULT_MODEL_PRICING,
  cachedInputTokens?: number,
): { costUsd: number; pricingKnown: boolean } {
  const entry = lookupPricing(model, pricing);
  if (entry === undefined) {
    return { costUsd: 0, pricingKnown: false };
  }

  const safeInput = nonNegativeFinite(inputTokens);
  const safeOutput = nonNegativeFinite(outputTokens);
  const safeCached = Math.min(nonNegativeFinite(cachedInputTokens), safeInput);
  const uncachedInput = safeInput - safeCached;

  const inputRate = nonNegativeFinite(entry.inputPerMillionUsd);
  const outputRate = nonNegativeFinite(entry.outputPerMillionUsd);
  const cachedRate =
    entry.cachedInputPerMillionUsd !== undefined
      ? nonNegativeFinite(entry.cachedInputPerMillionUsd)
      : inputRate;

  const cost =
    (uncachedInput / ONE_MILLION) * inputRate +
    (safeCached / ONE_MILLION) * cachedRate +
    (safeOutput / ONE_MILLION) * outputRate;

  return {
    costUsd: Number.isFinite(cost) && cost >= 0 ? cost : 0,
    pricingKnown: true,
  };
}

/**
 * Estimates USD cost for a completion given token counts and a pricing table.
 *
 * Unknown Models return `0`. When `cachedInputTokens` is provided, it is treated
 * as the cached subset of `inputTokens` billed at `cachedInputPerMillionUsd`.
 *
 * @param model - Exact Model ID to look up in `pricing`.
 * @param inputTokens - Input tokens, including cached ones.
 * @param outputTokens - Output tokens.
 * @param pricing - Price table; defaults to {@link DEFAULT_MODEL_PRICING}.
 * @param cachedInputTokens - Cached subset of `inputTokens`, capped at `inputTokens`.
 * @returns Estimated cost in US dollars, never negative.
 * @example
 * ```ts
 * import { DEFAULT_MODEL_PRICING, estimateUsageCostUsd } from "@pelen/kit/ai";
 *
 * const pricing = {
 *   ...DEFAULT_MODEL_PRICING,
 *   "gpt-6.2-sol": { inputPerMillionUsd: 2, outputPerMillionUsd: 8, cachedInputPerMillionUsd: 0.5 },
 * };
 * const usd = estimateUsageCostUsd("gpt-6.2-sol", 12_000, 800, pricing, 4_000);
 * ```
 */
export function estimateUsageCostUsd(
  model: string,
  inputTokens: number,
  outputTokens: number,
  pricing: ProviderPricingTable = DEFAULT_MODEL_PRICING,
  cachedInputTokens?: number,
): number {
  return resolveUsageCostUsd(model, inputTokens, outputTokens, pricing, cachedInputTokens).costUsd;
}
