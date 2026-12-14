import { z } from "zod";
import {
  MAX_USAGE_FILTER_LEN,
  MAX_USAGE_SCOPE_LEN,
  type UsageSnapshot,
  type UsageSnapshotBudget,
  type UsageSnapshotCap,
  type UsageSnapshotQuery,
  type UsageSnapshotRow,
  type UsageSnapshotTotals,
} from "../chat/usage.js";

const safeNonNegativeInt = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const nonNegativeFinite = z.number().finite().nonnegative();

function boundedNonEmptyString(maxLen: number, label: string) {
  return z
    .string()
    .max(maxLen)
    .refine((value) => value.trim().length > 0, {
      message: `${label} must be a non-empty string.`,
    });
}

const providerFilterSchema = boundedNonEmptyString(MAX_USAGE_FILTER_LEN, "provider");
const modelFilterSchema = boundedNonEmptyString(MAX_USAGE_FILTER_LEN, "model");
const scopeFilterSchema = boundedNonEmptyString(MAX_USAGE_SCOPE_LEN, "scope");

/**
 * Zod v4 schema for a public {@link UsageSnapshotQuery}.
 *
 * Rejects unknown or server-private keys such as `sessionId` and `tags`, enforces safe
 * non-negative integer epoch timestamps with `since < until`, and bounds `provider`/`model`
 * to 256 characters and `scope` to 64 characters.
 *
 * @example
 * ```ts
 * import { UsageSnapshotQuerySchema } from "@pelen/kit/rpc";
 *
 * const parsed = UsageSnapshotQuerySchema.parse({
 *   provider: "anthropic",
 *   model: "claude-sonnet-5-5",
 *   scope: "chat",
 * });
 * console.log(parsed.scope);
 * ```
 */
export const UsageSnapshotQuerySchema = z
  .strictObject({
    since: safeNonNegativeInt.optional(),
    until: safeNonNegativeInt.optional(),
    provider: providerFilterSchema.optional(),
    model: modelFilterSchema.optional(),
    scope: scopeFilterSchema.optional(),
  })
  .superRefine((query, ctx) => {
    if (query.since !== undefined && query.until !== undefined && query.since >= query.until) {
      ctx.addIssue({
        code: "custom",
        path: ["until"],
        message: "until must be greater than since.",
      });
    }
  }) satisfies z.ZodType<UsageSnapshotQuery, UsageSnapshotQuery>;

const usageSnapshotTotalsShape = {
  requests: nonNegativeFinite,
  inputTokens: nonNegativeFinite,
  outputTokens: nonNegativeFinite,
  totalTokens: nonNegativeFinite,
  cachedInputTokens: nonNegativeFinite.optional(),
  estimatedCostUsd: nonNegativeFinite,
  unpricedRequests: nonNegativeFinite.optional(),
  unreportedRequests: nonNegativeFinite.optional(),
};

/**
 * Zod v4 schema for {@link UsageSnapshotTotals} with finite, non-negative counts and estimated USD spend.
 */
export const UsageSnapshotTotalsSchema = z.strictObject(
  usageSnapshotTotalsShape,
) satisfies z.ZodType<UsageSnapshotTotals, UsageSnapshotTotals>;

/**
 * Zod v4 schema for one grouped {@link UsageSnapshotRow} with a nullable `key` and finite totals.
 */
export const UsageSnapshotRowSchema = z.strictObject({
  key: z.string().nullable(),
  ...usageSnapshotTotalsShape,
}) satisfies z.ZodType<UsageSnapshotRow, UsageSnapshotRow>;

const usageSnapshotCapShape = {
  spentUsd: nonNegativeFinite,
  capUsd: nonNegativeFinite,
  utilization: nonNegativeFinite.optional(),
  exceeded: z.boolean(),
  blocked: z.boolean(),
};

/**
 * Zod v4 schema for a {@link UsageSnapshotCap} spend-cap evaluation.
 */
export const UsageSnapshotCapSchema = z.strictObject(usageSnapshotCapShape) satisfies z.ZodType<
  UsageSnapshotCap,
  UsageSnapshotCap
>;

const UsageSnapshotProviderCapSchema = z.strictObject({
  provider: providerFilterSchema,
  ...usageSnapshotCapShape,
});

/**
 * Zod v4 schema for a {@link UsageSnapshotBudget} describing Budget Policy mode and cap evaluations.
 */
export const UsageSnapshotBudgetSchema = z.strictObject({
  mode: z.enum(["warn", "enforce"]),
  total: UsageSnapshotCapSchema.optional(),
  providers: z.array(UsageSnapshotProviderCapSchema).readonly(),
}) satisfies z.ZodType<UsageSnapshotBudget, UsageSnapshotBudget>;

/**
 * Zod v4 schema for a client-safe {@link UsageSnapshot}, matching `isUsageSnapshot` validation rules.
 *
 * @example
 * ```ts
 * import { UsageSnapshotSchema } from "@pelen/kit/rpc";
 *
 * const snapshot = UsageSnapshotSchema.parse({
 *   generatedAt: 1_766_000_000_000,
 *   query: { scope: "chat" },
 *   totals: {
 *     requests: 1,
 *     inputTokens: 120,
 *     outputTokens: 30,
 *     totalTokens: 150,
 *     estimatedCostUsd: 0.002,
 *   },
 * });
 * console.log(snapshot.totals.totalTokens);
 * ```
 */
export const UsageSnapshotSchema = z.strictObject({
  generatedAt: safeNonNegativeInt,
  query: UsageSnapshotQuerySchema,
  totals: UsageSnapshotTotalsSchema,
  byProvider: z.array(UsageSnapshotRowSchema).readonly().optional(),
  byModel: z.array(UsageSnapshotRowSchema).readonly().optional(),
  byScope: z.array(UsageSnapshotRowSchema).readonly().optional(),
  budget: UsageSnapshotBudgetSchema.optional(),
  truncated: z.boolean().optional(),
}) satisfies z.ZodType<UsageSnapshot, UsageSnapshot>;
