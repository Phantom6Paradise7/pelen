import type { Router } from "../../ai/types.js";
import { UnsupportedUsageQueryError } from "../../ai/usage/reporting.js";
import type { UsageQuery } from "../../ai/usage/types.js";
import {
  isUsageSnapshot,
  MAX_USAGE_FILTER_LEN,
  MAX_USAGE_SCOPE_LEN,
  type UsageSnapshot,
  type UsageSnapshotBudget,
  type UsageSnapshotCap,
  type UsageSnapshotQuery,
  type UsageSnapshotRow,
  type UsageSnapshotTotals,
} from "../usage.js";

type MaybePromise<T> = T | Promise<T>;

const MAX_SESSION_ID_LEN = 256;
const MAX_TAG_KEY_LEN = 64;
const MAX_TAG_VALUE_LEN = 256;
const MAX_TAGS = 16;

const ALLOWED_PUBLIC_QUERY_KEYS: ReadonlySet<string> = new Set([
  "since",
  "until",
  "provider",
  "model",
  "scope",
]);

const ALLOWED_EFFECTIVE_QUERY_KEYS: ReadonlySet<string> = new Set([
  "since",
  "until",
  "provider",
  "model",
  "scope",
  "sessionId",
  "tags",
]);

const FORBIDDEN_TAG_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

/**
 * Stable client-safe error code raised by a {@link UsageService}.
 */
export type UsageServiceErrorCode =
  | "bad_request"
  | "unsupported_usage_query"
  | "unauthorized"
  | "forbidden"
  | "usage_unavailable"
  | "internal";

/** Fixed client-safe messages for every {@link UsageServiceErrorCode}. */
export const USAGE_SERVICE_ERROR_MESSAGES: Readonly<Record<UsageServiceErrorCode, string>> = {
  bad_request: "Invalid usage query.",
  unsupported_usage_query: "Configured usage ledger does not support the requested filter.",
  unauthorized: "Unauthorized.",
  forbidden: "Forbidden.",
  usage_unavailable: "Usage reporting is currently unavailable.",
  internal: "Something went wrong. Please try again.",
};

/**
 * Client-safe error raised by a {@link UsageService} when a usage query is rejected or cannot be served.
 *
 * @remarks Every code carries a fixed client-safe message that never echoes raw upstream, ledger
 * or private query text. {@link createUsageHandler} maps each code to its HTTP status.
 */
export class UsageServiceError extends Error {
  /** Machine-readable reason the usage query failed. */
  readonly code: UsageServiceErrorCode;

  /**
   * Creates a usage service error with a client-safe message.
   * @param code - Stable error code selecting the fixed message and transport status.
   * @param message - Optional client-safe message; defaults to the fixed message for `code`.
   */
  constructor(code: UsageServiceErrorCode, message?: string) {
    const resolved =
      typeof message === "string" && message.trim().length > 0
        ? message
        : USAGE_SERVICE_ERROR_MESSAGES[code];
    super(resolved);
    this.name = "UsageServiceError";
    this.code = code;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/**
 * Transport-neutral Usage Service that produces client-safe {@link UsageSnapshot} payloads.
 *
 * @typeParam Ctx - Request context resolved by the transport (for example `{ tenant }`).
 */
export interface UsageService<Ctx = unknown> {
  /**
   * Queries recorded usage for `ctx` and returns a validated, client-safe {@link UsageSnapshot}.
   * @param ctx - Request context passed to `resolveQuery` when configured.
   * @param query - Optional public filter parameters (`since`, `until`, `provider`, `model`, `scope`).
   * @returns Resolves to a fresh {@link UsageSnapshot}.
   * @throws {@link UsageServiceError} Rejects with `"bad_request"` for invalid public filters,
   * `"unsupported_usage_query"` when a legacy Usage Ledger cannot evaluate the filter,
   * `"usage_unavailable"` when the Router has no usage facade, or `"internal"` for malformed
   * ledger reports or invalid server-resolved filters.
   */
  get(ctx: Ctx, query?: UsageSnapshotQuery): Promise<UsageSnapshot>;
}

/**
 * Options for {@link createUsageService}.
 *
 * @typeParam Ctx - Request context passed to {@link UsageService.get}.
 */
export interface CreateUsageServiceOptions<Ctx = undefined> {
  /** Router whose `usage` facade supplies aggregated usage reports and Budget Policy state. */
  router: Router;
  /**
   * Resolves the effective server-side {@link UsageQuery} from the request context and validated
   * public query, for example adding principal-scoped `sessionId` or `tags` filters.
   */
  resolveQuery?: (ctx: Ctx, query: UsageSnapshotQuery) => MaybePromise<UsageQuery>;
  /**
   * Whether to include the Router's unfiltered Budget Policy state on returned snapshots.
   * @default undefined — `true` when `resolveQuery` is omitted, `false` when `resolveQuery` is provided.
   */
  includeBudget?: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonNegativeFinite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isSafeNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function parseBoundedString(value: unknown, maxLen: number): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > maxLen) {
    return undefined;
  }
  return trimmed;
}

function validatePublicQuery(raw: unknown): UsageSnapshotQuery {
  if (raw === undefined) {
    return {};
  }
  if (!isRecord(raw)) {
    throw new UsageServiceError("bad_request");
  }
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_PUBLIC_QUERY_KEYS.has(key)) {
      throw new UsageServiceError("bad_request");
    }
  }

  let since: number | undefined;
  if (Object.hasOwn(raw, "since") && raw.since !== undefined) {
    if (!isSafeNonNegativeInteger(raw.since)) {
      throw new UsageServiceError("bad_request");
    }
    since = raw.since;
  }

  let until: number | undefined;
  if (Object.hasOwn(raw, "until") && raw.until !== undefined) {
    if (!isSafeNonNegativeInteger(raw.until)) {
      throw new UsageServiceError("bad_request");
    }
    until = raw.until;
  }

  if (since !== undefined && until !== undefined && since >= until) {
    throw new UsageServiceError("bad_request");
  }

  let provider: string | undefined;
  if (Object.hasOwn(raw, "provider") && raw.provider !== undefined) {
    provider = parseBoundedString(raw.provider, MAX_USAGE_FILTER_LEN);
    if (provider === undefined) {
      throw new UsageServiceError("bad_request");
    }
  }

  let model: string | undefined;
  if (Object.hasOwn(raw, "model") && raw.model !== undefined) {
    model = parseBoundedString(raw.model, MAX_USAGE_FILTER_LEN);
    if (model === undefined) {
      throw new UsageServiceError("bad_request");
    }
  }

  let scope: string | undefined;
  if (Object.hasOwn(raw, "scope") && raw.scope !== undefined) {
    scope = parseBoundedString(raw.scope, MAX_USAGE_SCOPE_LEN);
    if (scope === undefined) {
      throw new UsageServiceError("bad_request");
    }
  }

  return {
    ...(since !== undefined ? { since } : {}),
    ...(until !== undefined ? { until } : {}),
    ...(provider !== undefined ? { provider } : {}),
    ...(model !== undefined ? { model } : {}),
    ...(scope !== undefined ? { scope } : {}),
  };
}

function validateEffectiveQuery(raw: unknown): UsageQuery {
  if (!isRecord(raw)) {
    throw new UsageServiceError("internal");
  }
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_EFFECTIVE_QUERY_KEYS.has(key)) {
      throw new UsageServiceError("internal");
    }
  }

  let since: number | undefined;
  if (Object.hasOwn(raw, "since") && raw.since !== undefined) {
    if (!isSafeNonNegativeInteger(raw.since)) {
      throw new UsageServiceError("internal");
    }
    since = raw.since;
  }

  let until: number | undefined;
  if (Object.hasOwn(raw, "until") && raw.until !== undefined) {
    if (!isSafeNonNegativeInteger(raw.until)) {
      throw new UsageServiceError("internal");
    }
    until = raw.until;
  }

  if (since !== undefined && until !== undefined && since >= until) {
    throw new UsageServiceError("internal");
  }

  let provider: string | undefined;
  if (Object.hasOwn(raw, "provider") && raw.provider !== undefined) {
    provider = parseBoundedString(raw.provider, MAX_USAGE_FILTER_LEN);
    if (provider === undefined) {
      throw new UsageServiceError("internal");
    }
  }

  let model: string | undefined;
  if (Object.hasOwn(raw, "model") && raw.model !== undefined) {
    model = parseBoundedString(raw.model, MAX_USAGE_FILTER_LEN);
    if (model === undefined) {
      throw new UsageServiceError("internal");
    }
  }

  let scope: string | undefined;
  if (Object.hasOwn(raw, "scope") && raw.scope !== undefined) {
    scope = parseBoundedString(raw.scope, MAX_USAGE_SCOPE_LEN);
    if (scope === undefined) {
      throw new UsageServiceError("internal");
    }
  }

  let sessionId: string | undefined;
  if (Object.hasOwn(raw, "sessionId") && raw.sessionId !== undefined) {
    sessionId = parseBoundedString(raw.sessionId, MAX_SESSION_ID_LEN);
    if (sessionId === undefined) {
      throw new UsageServiceError("internal");
    }
  }

  let tags: Readonly<Record<string, string>> | undefined;
  if (Object.hasOwn(raw, "tags") && raw.tags !== undefined) {
    if (!isRecord(raw.tags)) {
      throw new UsageServiceError("internal");
    }
    const keys = Object.keys(raw.tags);
    if (keys.length > MAX_TAGS) {
      throw new UsageServiceError("internal");
    }
    if (keys.length > 0) {
      const normalized: Record<string, string> = {};
      for (const rawKey of keys) {
        if (FORBIDDEN_TAG_KEYS.has(rawKey)) {
          throw new UsageServiceError("internal");
        }
        const key = parseBoundedString(rawKey, MAX_TAG_KEY_LEN);
        if (key === undefined || FORBIDDEN_TAG_KEYS.has(key) || Object.hasOwn(normalized, key)) {
          throw new UsageServiceError("internal");
        }
        const value = parseBoundedString(raw.tags[rawKey], MAX_TAG_VALUE_LEN);
        if (value === undefined) {
          throw new UsageServiceError("internal");
        }
        Object.defineProperty(normalized, key, {
          value,
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
      tags = normalized;
    }
  }

  return {
    ...(since !== undefined ? { since } : {}),
    ...(until !== undefined ? { until } : {}),
    ...(provider !== undefined ? { provider } : {}),
    ...(model !== undefined ? { model } : {}),
    ...(scope !== undefined ? { scope } : {}),
    ...(sessionId !== undefined ? { sessionId } : {}),
    ...(tags !== undefined ? { tags } : {}),
  };
}

function projectTotals(raw: unknown): UsageSnapshotTotals | null {
  if (!isRecord(raw)) {
    return null;
  }
  const requests = Object.hasOwn(raw, "requests") ? raw.requests : undefined;
  const inputTokens = Object.hasOwn(raw, "inputTokens") ? raw.inputTokens : undefined;
  const outputTokens = Object.hasOwn(raw, "outputTokens") ? raw.outputTokens : undefined;
  const totalTokens = Object.hasOwn(raw, "totalTokens") ? raw.totalTokens : undefined;
  const estimatedCostUsd = Object.hasOwn(raw, "estimatedCostUsd")
    ? raw.estimatedCostUsd
    : undefined;
  const cachedInputTokens = Object.hasOwn(raw, "cachedInputTokens")
    ? raw.cachedInputTokens
    : undefined;
  const unpricedRequests = Object.hasOwn(raw, "unpricedRequests")
    ? raw.unpricedRequests
    : undefined;
  const unreportedRequests = Object.hasOwn(raw, "unreportedRequests")
    ? raw.unreportedRequests
    : undefined;

  if (
    !isNonNegativeFinite(requests) ||
    !isNonNegativeFinite(inputTokens) ||
    !isNonNegativeFinite(outputTokens) ||
    !isNonNegativeFinite(totalTokens) ||
    !isNonNegativeFinite(estimatedCostUsd) ||
    (cachedInputTokens !== undefined && !isNonNegativeFinite(cachedInputTokens)) ||
    (unpricedRequests !== undefined && !isNonNegativeFinite(unpricedRequests)) ||
    (unreportedRequests !== undefined && !isNonNegativeFinite(unreportedRequests))
  ) {
    return null;
  }

  return {
    requests,
    inputTokens,
    outputTokens,
    totalTokens,
    ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
    estimatedCostUsd,
    ...(unpricedRequests !== undefined ? { unpricedRequests } : {}),
    ...(unreportedRequests !== undefined ? { unreportedRequests } : {}),
  };
}

function projectRows(raw: unknown): readonly UsageSnapshotRow[] | null {
  if (!Array.isArray(raw)) {
    return null;
  }
  const rows: UsageSnapshotRow[] = [];
  for (const item of raw) {
    if (!isRecord(item) || !Object.hasOwn(item, "key")) {
      return null;
    }
    const key = item.key;
    if (key !== null && typeof key !== "string") {
      return null;
    }
    const totals = projectTotals(item);
    if (totals === null) {
      return null;
    }
    rows.push({
      key,
      ...totals,
    });
  }
  return rows;
}

function projectCap(raw: unknown): UsageSnapshotCap | null {
  if (!isRecord(raw)) {
    return null;
  }
  const spentUsd = Object.hasOwn(raw, "spentUsd") ? raw.spentUsd : undefined;
  const capUsd = Object.hasOwn(raw, "capUsd") ? raw.capUsd : undefined;
  const utilization = Object.hasOwn(raw, "utilization") ? raw.utilization : undefined;
  const exceeded = Object.hasOwn(raw, "exceeded") ? raw.exceeded : undefined;
  const blocked = Object.hasOwn(raw, "blocked") ? raw.blocked : undefined;

  if (
    !isNonNegativeFinite(spentUsd) ||
    !isNonNegativeFinite(capUsd) ||
    (utilization !== undefined && !isNonNegativeFinite(utilization)) ||
    typeof exceeded !== "boolean" ||
    typeof blocked !== "boolean"
  ) {
    return null;
  }

  return {
    spentUsd,
    capUsd,
    ...(utilization !== undefined ? { utilization } : {}),
    exceeded,
    blocked,
  };
}

function projectBudget(raw: unknown): UsageSnapshotBudget | null {
  if (!isRecord(raw)) {
    return null;
  }
  const mode = Object.hasOwn(raw, "mode") ? raw.mode : undefined;
  if (mode !== "warn" && mode !== "enforce") {
    return null;
  }

  const rawTotal = Object.hasOwn(raw, "total") ? raw.total : undefined;
  let total: UsageSnapshotCap | undefined;
  if (rawTotal !== undefined) {
    const projected = projectCap(rawTotal);
    if (projected === null) {
      return null;
    }
    total = projected;
  }

  const rawProviders = Object.hasOwn(raw, "providers") ? raw.providers : undefined;
  if (!Array.isArray(rawProviders)) {
    return null;
  }
  const providers: (UsageSnapshotCap & { readonly provider: string })[] = [];
  for (const item of rawProviders) {
    if (!isRecord(item) || !Object.hasOwn(item, "provider")) {
      return null;
    }
    const provider = parseBoundedString(item.provider, MAX_USAGE_FILTER_LEN);
    if (provider === undefined) {
      return null;
    }
    const cap = projectCap(item);
    if (cap === null) {
      return null;
    }
    providers.push({
      provider,
      ...cap,
    });
  }

  return {
    mode,
    ...(total !== undefined ? { total } : {}),
    providers,
  };
}

function isUnsupportedUsageQueryError(err: unknown): boolean {
  return (
    err instanceof UnsupportedUsageQueryError ||
    (err instanceof Error && (err as { code?: unknown }).code === "unsupported_usage_query")
  );
}

/**
 * Creates a transport-neutral {@link UsageService} backed by a Router's Usage Ledger.
 *
 * Validates public query parameters, resolves optional server-owned principal scoping through
 * `resolveQuery`, queries `router.usage`, strips any private fields from custom ledger reports,
 * and returns a fresh {@link UsageSnapshot} whose `query` echoes only the validated public keys.
 *
 * @typeParam Ctx - Request context identifying the caller.
 * @param options - Router, optional query resolver and budget disclosure setting.
 * @returns A {@link UsageService} ready for {@link createUsageHandler} or custom transports.
 * @remarks Server-only. When `resolveQuery` is provided, unfiltered Router budget caps are hidden
 * by default unless `includeBudget: true` is set explicitly.
 * @example
 * ```ts
 * import { createUsageService } from "@pelen/kit/chat/server";
 * import type { Router } from "@pelen/kit/ai";
 *
 * declare const router: Router;
 *
 * const service = createUsageService<{ tenantId: string }>({
 *   router,
 *   resolveQuery: (ctx, query) => ({
 *     ...query,
 *     tags: { tenant: ctx.tenantId },
 *   }),
 * });
 *
 * const snapshot = await service.get({ tenantId: "acme" }, { scope: "chat" });
 * console.log(snapshot.totals.estimatedCostUsd);
 * ```
 */
export function createUsageService<Ctx = undefined>(
  options: CreateUsageServiceOptions<Ctx>,
): UsageService<Ctx> {
  const includeBudget = options.includeBudget ?? options.resolveQuery === undefined;

  return {
    async get(ctx: Ctx, query?: UsageSnapshotQuery): Promise<UsageSnapshot> {
      const publicQuery = validatePublicQuery(query);
      const effectiveQuery =
        options.resolveQuery !== undefined
          ? validateEffectiveQuery(await options.resolveQuery(ctx, { ...publicQuery }))
          : { ...publicQuery };

      const routerUsage = options.router?.usage;
      if (routerUsage === undefined || typeof routerUsage.query !== "function") {
        throw new UsageServiceError("usage_unavailable");
      }

      let report: unknown;
      try {
        report = await routerUsage.query(effectiveQuery);
      } catch (err) {
        if (isUnsupportedUsageQueryError(err)) {
          throw new UsageServiceError("unsupported_usage_query");
        }
        throw err;
      }

      if (!isRecord(report)) {
        throw new UsageServiceError("internal");
      }
      const generatedAt = Object.hasOwn(report, "generatedAt") ? report.generatedAt : undefined;
      if (!isSafeNonNegativeInteger(generatedAt)) {
        throw new UsageServiceError("internal");
      }
      const totals = projectTotals(Object.hasOwn(report, "totals") ? report.totals : undefined);
      if (totals === null) {
        throw new UsageServiceError("internal");
      }

      const rawByProvider = Object.hasOwn(report, "byProvider") ? report.byProvider : undefined;
      const byProvider = rawByProvider !== undefined ? projectRows(rawByProvider) : undefined;
      if (byProvider === null) {
        throw new UsageServiceError("internal");
      }

      const rawByModel = Object.hasOwn(report, "byModel") ? report.byModel : undefined;
      const byModel = rawByModel !== undefined ? projectRows(rawByModel) : undefined;
      if (byModel === null) {
        throw new UsageServiceError("internal");
      }

      const rawByScope = Object.hasOwn(report, "byScope") ? report.byScope : undefined;
      const byScope = rawByScope !== undefined ? projectRows(rawByScope) : undefined;
      if (byScope === null) {
        throw new UsageServiceError("internal");
      }

      const rawBudget = Object.hasOwn(report, "budget") ? report.budget : undefined;
      let budget: UsageSnapshotBudget | undefined;
      if (includeBudget && rawBudget !== undefined) {
        const projected = projectBudget(rawBudget);
        if (projected === null) {
          throw new UsageServiceError("internal");
        }
        budget = projected;
      }

      const rawTruncated = Object.hasOwn(report, "truncated") ? report.truncated : undefined;
      if (rawTruncated !== undefined && typeof rawTruncated !== "boolean") {
        throw new UsageServiceError("internal");
      }

      const snapshot: UsageSnapshot = {
        generatedAt,
        query: { ...publicQuery },
        totals,
        ...(byProvider !== undefined ? { byProvider } : {}),
        ...(byModel !== undefined ? { byModel } : {}),
        ...(byScope !== undefined ? { byScope } : {}),
        ...(budget !== undefined ? { budget } : {}),
        ...(rawTruncated !== undefined ? { truncated: rawTruncated } : {}),
      };

      if (!isUsageSnapshot(snapshot)) {
        throw new UsageServiceError("internal");
      }

      return snapshot;
    },
  };
}
