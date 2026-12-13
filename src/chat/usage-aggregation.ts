import type { ChatRouteInfo, ChatUsage } from "./protocol.js";

/** Minimal message shape required to aggregate completed assistant usage. */
export interface UsageBearingMessage {
  readonly role: "user" | "assistant" | "tool";
  readonly status?: "streaming" | "done" | "aborted" | "error";
  readonly usage?: ChatUsage;
}

const NUMERIC_USAGE_KEYS = [
  "inputTokens",
  "outputTokens",
  "totalTokens",
  "cachedInputTokens",
  "estimatedCostUsd",
] as const;

function isNonNegativeFinite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function hasPositiveTokens(usage: ChatUsage): boolean {
  return (
    (isNonNegativeFinite(usage.inputTokens) && usage.inputTokens > 0) ||
    (isNonNegativeFinite(usage.outputTokens) && usage.outputTokens > 0) ||
    (isNonNegativeFinite(usage.totalTokens) && usage.totalTokens > 0) ||
    (isNonNegativeFinite(usage.cachedInputTokens) && usage.cachedInputTokens > 0)
  );
}

function hasReportedUsageField(usage: ChatUsage): boolean {
  for (const key of NUMERIC_USAGE_KEYS) {
    if (isNonNegativeFinite(usage[key])) {
      return true;
    }
  }
  return usage.costIncomplete === true;
}

/**
 * Returns a fresh, sanitized copy of a {@link ChatRouteInfo}, or `undefined` when absent.
 */
export function cloneChatRoute(route: ChatRouteInfo | undefined): ChatRouteInfo | undefined {
  if (route === undefined) {
    return undefined;
  }
  return {
    provider: route.provider,
    model: route.model,
  };
}

/**
 * Returns a fresh copy of a {@link ChatUsage} containing only finite non-negative numeric fields
 * and an optional boolean `costIncomplete` flag, or `undefined` when absent.
 */
export function cloneChatUsage(usage: ChatUsage | undefined): ChatUsage | undefined {
  if (usage === undefined) {
    return undefined;
  }
  const copy: ChatUsage = {};
  for (const key of NUMERIC_USAGE_KEYS) {
    const value = usage[key];
    if (isNonNegativeFinite(value)) {
      copy[key] = value;
    }
  }
  if (typeof usage.costIncomplete === "boolean") {
    copy.costIncomplete = usage.costIncomplete;
  }
  return copy;
}

/**
 * Immutably merges two {@link ChatUsage} records.
 *
 * Sums only finite non-negative reported counts, preserves explicit zeros, never folds
 * `cachedInputTokens` into `totalTokens`, and sets `costIncomplete: true` when either side marks
 * `costIncomplete: true` or mixes priced and unpriced turns that carry tokens. Returns `undefined`
 * when neither input carries any reported usage.
 */
export function mergeChatUsage(
  total: ChatUsage | undefined,
  next: ChatUsage | undefined,
): ChatUsage | undefined {
  const left = total !== undefined && hasReportedUsageField(total) ? cloneChatUsage(total) : undefined;
  const right = next !== undefined && hasReportedUsageField(next) ? cloneChatUsage(next) : undefined;

  if (left === undefined) {
    return right;
  }
  if (right === undefined) {
    return left;
  }

  const merged: ChatUsage = {};
  for (const key of NUMERIC_USAGE_KEYS) {
    const a = left[key];
    const b = right[key];
    if (a !== undefined && b !== undefined) {
      merged[key] = a + b;
    } else if (a !== undefined) {
      merged[key] = a;
    } else if (b !== undefined) {
      merged[key] = b;
    }
  }

  const leftHasCost = left.estimatedCostUsd !== undefined;
  const rightHasCost = right.estimatedCostUsd !== undefined;
  const mixedPricedAndUnpriced =
    (leftHasCost && !rightHasCost && hasPositiveTokens(right)) ||
    (rightHasCost && !leftHasCost && hasPositiveTokens(left));

  if (left.costIncomplete === true || right.costIncomplete === true || mixedPricedAndUnpriced) {
    merged.costIncomplete = true;
  }

  return merged;
}

/**
 * Aggregates {@link ChatUsage} across completed assistant messages.
 *
 * Ignores user, tool, streaming, aborted and error messages. Returns `undefined` when no completed
 * assistant message carries reported usage.
 */
export function aggregateMessagesUsage(
  messages: readonly UsageBearingMessage[],
): ChatUsage | undefined {
  let total: ChatUsage | undefined;
  for (const message of messages) {
    if (message.role !== "assistant") {
      continue;
    }
    if (message.status !== undefined && message.status !== "done") {
      continue;
    }
    total = mergeChatUsage(total, message.usage);
  }
  return total;
}
