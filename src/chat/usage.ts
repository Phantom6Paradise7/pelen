/** Default API Base used by every pelen client when none is given. */
const DEFAULT_API_BASE = "/api";

/** Maximum character length for a Usage Scope query filter. */
export const MAX_USAGE_SCOPE_LEN = 64;

/** Maximum character length for a Provider or Model query filter. */
export const MAX_USAGE_FILTER_LEN = 256;

const ALLOWED_QUERY_KEYS: ReadonlySet<string> = new Set([
  "since",
  "until",
  "provider",
  "model",
  "scope",
]);

/**
 * Client-safe filter parameters for querying a {@link UsageSnapshot}.
 *
 * @remarks
 * Principal-scoped filters such as session IDs and custom tags are intentionally excluded from
 * the public client query and applied server-side by a Usage Service.
 */
export interface UsageSnapshotQuery {
  /** Inclusive lower timestamp bound in epoch milliseconds. */
  readonly since?: number;
  /** Exclusive upper timestamp bound in epoch milliseconds. */
  readonly until?: number;
  /** Only include usage from this Provider ID. */
  readonly provider?: string;
  /** Only include usage from this exact Model ID. */
  readonly model?: string;
  /** Only include usage from this Usage Scope (for example `"chat"` or `"eval"`). */
  readonly scope?: string;
}

/**
 * Aggregated token, request and estimated USD spend totals in a {@link UsageSnapshot}.
 */
export interface UsageSnapshotTotals {
  /** Number of recorded completions. */
  readonly requests: number;
  /** Sum of input tokens, including cached input tokens. */
  readonly inputTokens: number;
  /** Sum of output tokens. */
  readonly outputTokens: number;
  /** Sum of input and output tokens (`inputTokens + outputTokens`). */
  readonly totalTokens: number;
  /** Sum of cached input tokens across completions that reported them. */
  readonly cachedInputTokens?: number;
  /** Sum of estimated spend in US dollars based on configured rates. */
  readonly estimatedCostUsd: number;
  /** Number of completions whose Model lacked a known pricing entry. */
  readonly unpricedRequests?: number;
  /** Number of completions whose Provider omitted token usage counts. */
  readonly unreportedRequests?: number;
}

/**
 * Aggregated usage totals for one breakdown dimension key in a {@link UsageSnapshot}.
 */
export interface UsageSnapshotRow extends UsageSnapshotTotals {
  /** Grouping key for this row, or `null` for completions without a Usage Scope. */
  readonly key: string | null;
}

/**
 * Spend cap evaluation for a single Provider or Router-wide total in a {@link UsageSnapshotBudget}.
 */
export interface UsageSnapshotCap {
  /** Unfiltered spend in US dollars for this budget scope. */
  readonly spentUsd: number;
  /** Configured spend cap in US dollars. */
  readonly capUsd: number;
  /** Spend divided by `capUsd` (`1` or more means the cap is reached), when finite. */
  readonly utilization?: number;
  /** Whether spend reached the cap. */
  readonly exceeded: boolean;
  /** Whether requests are blocked (`exceeded` in `"enforce"` mode). */
  readonly blocked: boolean;
}

/**
 * Unfiltered Budget Policy state attached to a {@link UsageSnapshot}.
 */
export interface UsageSnapshotBudget {
  /** Active Budget Policy mode (`"warn"` reports exceeded caps; `"enforce"` also blocks). */
  readonly mode: "warn" | "enforce";
  /** Router-wide total spend cap evaluation, when a total cap is configured. */
  readonly total?: UsageSnapshotCap;
  /** Per-Provider spend cap evaluations. */
  readonly providers: readonly (UsageSnapshotCap & {
    /** Provider ID this spend cap applies to. */
    readonly provider: string;
  })[];
}

/**
 * Client-safe aggregate usage report returned by a Usage Service or {@link UsageClient}.
 *
 * @remarks
 * Estimated USD values reflect configured pricing rates rather than authoritative vendor invoices.
 * Legacy Usage Ledgers without query support may omit `byProvider`, `byModel` and `byScope`.
 */
export interface UsageSnapshot {
  /** Epoch milliseconds when this snapshot was generated. */
  readonly generatedAt: number;
  /** Public filter parameters that produced this snapshot. */
  readonly query: UsageSnapshotQuery;
  /** Aggregated totals across all matching completions. */
  readonly totals: UsageSnapshotTotals;
  /** Totals grouped by Provider ID, when supported by the backing Usage Ledger. */
  readonly byProvider?: readonly UsageSnapshotRow[];
  /** Totals grouped by exact Model ID, when supported by the backing Usage Ledger. */
  readonly byModel?: readonly UsageSnapshotRow[];
  /** Totals grouped by Usage Scope (`null` for unscoped completions), when supported. */
  readonly byScope?: readonly UsageSnapshotRow[];
  /** Unfiltered Budget Policy state, when configured and disclosed by the server. */
  readonly budget?: UsageSnapshotBudget;
  /** Whether earlier records were evicted before this snapshot was computed. */
  readonly truncated?: boolean;
}

/**
 * Client interface for reading {@link UsageSnapshot} payloads from a Usage Service.
 */
export interface UsageClient {
  /**
   * Fetches a {@link UsageSnapshot} matching `query`. Pass `options.signal` to cancel the request.
   */
  get(
    query?: UsageSnapshotQuery,
    options?: {
      /** Signal that aborts the in-flight request. */
      signal?: AbortSignal;
    },
  ): Promise<UsageSnapshot>;
}

/** Usage Endpoint Helpers: concrete Pelen Server paths for usage clients. */
export interface UsageEndpoints {
  /** `GET` Usage Snapshot endpoint, e.g. `"/api/ai/usage"`. */
  readonly usage: string;
}

/** Options for {@link createUsageClient}. */
export interface CreateUsageClientOptions {
  /**
   * Explicit Usage Snapshot endpoint URL. Wins over `apiBase` when both are given.
   *
   * @default undefined — uses `usageEndpoints(apiBase).usage`.
   */
  endpoint?: string;
  /**
   * API Base the usage endpoint URL is derived from when `endpoint` is omitted.
   *
   * @default "/api"
   */
  apiBase?: string;
  /**
   * Extra request headers sent with every `GET` request.
   *
   * @default undefined
   */
  headers?: HeadersInit;
  /**
   * Fetch `credentials` mode for every request. Omitted when unset so the Fetch default applies.
   *
   * @default undefined
   */
  credentials?: RequestCredentials;
  /**
   * Fetch implementation used for every request.
   *
   * @default globalThis.fetch
   */
  fetch?: typeof globalThis.fetch;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonNegativeFinite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isOptionalNonNegativeFinite(value: unknown): boolean {
  return value === undefined || isNonNegativeFinite(value);
}

function isSafeNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isBoundedNonEmptyString(value: unknown, maxLen: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= maxLen;
}

function isUsageSnapshotQuery(value: unknown): value is UsageSnapshotQuery {
  if (!isRecord(value)) {
    return false;
  }
  for (const key of Object.keys(value)) {
    if (!ALLOWED_QUERY_KEYS.has(key)) {
      return false;
    }
  }
  const { since, until, provider, model, scope } = value;
  if (since !== undefined && !isSafeNonNegativeInteger(since)) {
    return false;
  }
  if (until !== undefined && !isSafeNonNegativeInteger(until)) {
    return false;
  }
  if (since !== undefined && until !== undefined && since >= until) {
    return false;
  }
  if (provider !== undefined && !isBoundedNonEmptyString(provider, MAX_USAGE_FILTER_LEN)) {
    return false;
  }
  if (model !== undefined && !isBoundedNonEmptyString(model, MAX_USAGE_FILTER_LEN)) {
    return false;
  }
  if (scope !== undefined && !isBoundedNonEmptyString(scope, MAX_USAGE_SCOPE_LEN)) {
    return false;
  }
  return true;
}

function isUsageSnapshotTotals(value: unknown): value is UsageSnapshotTotals {
  return (
    isRecord(value) &&
    isNonNegativeFinite(value.requests) &&
    isNonNegativeFinite(value.inputTokens) &&
    isNonNegativeFinite(value.outputTokens) &&
    isNonNegativeFinite(value.totalTokens) &&
    isNonNegativeFinite(value.estimatedCostUsd) &&
    isOptionalNonNegativeFinite(value.cachedInputTokens) &&
    isOptionalNonNegativeFinite(value.unpricedRequests) &&
    isOptionalNonNegativeFinite(value.unreportedRequests)
  );
}

function isUsageSnapshotRow(value: unknown): value is UsageSnapshotRow {
  if (!isUsageSnapshotTotals(value)) {
    return false;
  }
  const raw = value as unknown as Record<string, unknown>;
  if (!Object.hasOwn(raw, "key")) {
    return false;
  }
  return raw.key === null || typeof raw.key === "string";
}

function isOptionalRows(value: unknown): boolean {
  return value === undefined || (Array.isArray(value) && value.every(isUsageSnapshotRow));
}

function isUsageSnapshotCap(value: unknown): value is UsageSnapshotCap {
  return (
    isRecord(value) &&
    isNonNegativeFinite(value.spentUsd) &&
    isNonNegativeFinite(value.capUsd) &&
    isOptionalNonNegativeFinite(value.utilization) &&
    typeof value.exceeded === "boolean" &&
    typeof value.blocked === "boolean"
  );
}

function isUsageSnapshotProviderCap(
  value: unknown,
): value is UsageSnapshotCap & { readonly provider: string } {
  if (!isUsageSnapshotCap(value)) {
    return false;
  }
  const raw = value as unknown as Record<string, unknown>;
  return isBoundedNonEmptyString(raw.provider, MAX_USAGE_FILTER_LEN);
}

function isUsageSnapshotBudget(value: unknown): value is UsageSnapshotBudget {
  if (!isRecord(value)) {
    return false;
  }
  if (value.mode !== "warn" && value.mode !== "enforce") {
    return false;
  }
  if (value.total !== undefined && !isUsageSnapshotCap(value.total)) {
    return false;
  }
  return Array.isArray(value.providers) && value.providers.every(isUsageSnapshotProviderCap);
}

/**
 * Derives the usage Endpoint Helpers from an API Base (the client-side mount point of a Pelen
 * Server).
 *
 * @param apiBase - API Base path or absolute URL; trailing slashes are ignored and `""`/`"/"`
 *   mean the origin root. Defaults to `"/api"` when omitted.
 * @returns The Usage Snapshot endpoint URL.
 * @remarks Throws a `TypeError` when `apiBase` contains `?` or `#`.
 * @example
 * ```ts
 * import { createUsageClient, usageEndpoints } from "@pelen/kit/chat";
 *
 * const { usage } = usageEndpoints("/api"); // "/api/ai/usage"
 * const client = createUsageClient({ endpoint: usage });
 * ```
 */
export function usageEndpoints(apiBase = DEFAULT_API_BASE): UsageEndpoints {
  if (apiBase.includes("?") || apiBase.includes("#")) {
    throw new TypeError(`apiBase must not contain "?" or "#" (received ${JSON.stringify(apiBase)}).`);
  }
  return {
    usage: `${apiBase.replace(/\/+$/, "")}/ai/usage`,
  };
}

/**
 * Checks whether an untrusted value is a well-formed {@link UsageSnapshot}.
 *
 * Validates safe non-negative integer epoch timestamps, allowed public query keys and bounds,
 * finite non-negative totals and breakdown rows, budget policy modes and boolean flags.
 *
 * @param value - Value to check, usually parsed JSON from a Usage Service endpoint.
 * @returns `true` when `value` conforms to {@link UsageSnapshot}.
 * @example
 * ```ts
 * import { isUsageSnapshot } from "@pelen/kit/chat";
 *
 * const raw: unknown = JSON.parse(
 *   '{"generatedAt":1766000000000,"query":{},"totals":{"requests":0,"inputTokens":0,"outputTokens":0,"totalTokens":0,"estimatedCostUsd":0}}',
 * );
 * if (isUsageSnapshot(raw)) {
 *   console.log(raw.totals.estimatedCostUsd);
 * }
 * ```
 */
export function isUsageSnapshot(value: unknown): value is UsageSnapshot {
  if (!isRecord(value)) {
    return false;
  }
  if (!isSafeNonNegativeInteger(value.generatedAt)) {
    return false;
  }
  if (!isUsageSnapshotQuery(value.query)) {
    return false;
  }
  if (!isUsageSnapshotTotals(value.totals)) {
    return false;
  }
  if (
    !isOptionalRows(value.byProvider) ||
    !isOptionalRows(value.byModel) ||
    !isOptionalRows(value.byScope)
  ) {
    return false;
  }
  if (value.budget !== undefined && !isUsageSnapshotBudget(value.budget)) {
    return false;
  }
  if (value.truncated !== undefined && typeof value.truncated !== "boolean") {
    return false;
  }
  return true;
}

type FetchFn = (
  ...args: Parameters<typeof globalThis.fetch>
) => ReturnType<typeof globalThis.fetch>;

const defaultFetch: FetchFn = (input, init) => globalThis.fetch(input, init);

function buildUsageUrl(endpoint: string, query?: UsageSnapshotQuery): string {
  if (query === undefined) {
    return endpoint;
  }
  const params = new URLSearchParams();
  if (query.since !== undefined) {
    params.set("since", String(query.since));
  }
  if (query.until !== undefined) {
    params.set("until", String(query.until));
  }
  if (query.provider !== undefined) {
    params.set("provider", query.provider);
  }
  if (query.model !== undefined) {
    params.set("model", query.model);
  }
  if (query.scope !== undefined) {
    params.set("scope", query.scope);
  }
  const encoded = params.toString();
  if (encoded.length === 0) {
    return endpoint;
  }
  return `${endpoint}${endpoint.includes("?") ? "&" : "?"}${encoded}`;
}

/**
 * Creates a Fetch-based {@link UsageClient} that requests {@link UsageSnapshot} JSON payloads from
 * a Pelen Server Usage Handler.
 *
 * Encodes only the allowed public query keys (`since`, `until`, `provider`, `model`, `scope`),
 * sends `GET` with `cache: "no-store"`, forwards `signal`, `headers` and `credentials`, and
 * validates decoded JSON with {@link isUsageSnapshot}.
 *
 * @param options - Endpoint URL or API Base, headers, credentials and optional Fetch implementation.
 * @returns A {@link UsageClient} ready to query usage snapshots.
 * @remarks Isomorphic: uses only Web-standard `fetch`, `Headers` and `URLSearchParams`.
 * When `endpoint` is omitted, an `apiBase` containing `?` or `#` throws a `TypeError` at
 * creation. `get()` rejects with a sanitized `Error` on non-2xx responses, malformed JSON or
 * payloads failing {@link isUsageSnapshot}; network errors and `AbortSignal` cancellations
 * propagate from `fetch`.
 * @example
 * ```ts
 * import { createUsageClient } from "@pelen/kit/chat";
 *
 * const client = createUsageClient({ apiBase: "/api", credentials: "include" });
 * const snapshot = await client.get(
 *   { scope: "chat" },
 *   { signal: AbortSignal.timeout(5_000) },
 * );
 * console.log(snapshot.totals.estimatedCostUsd);
 * ```
 */
export function createUsageClient(options: CreateUsageClientOptions = {}): UsageClient {
  const endpoint = options.endpoint ?? usageEndpoints(options.apiBase).usage;
  const fetchFn: FetchFn = options.fetch ?? defaultFetch;

  return {
    async get(
      query?: UsageSnapshotQuery,
      callOptions?: { signal?: AbortSignal },
    ): Promise<UsageSnapshot> {
      const url = buildUsageUrl(endpoint, query);
      const headers = new Headers(options.headers);
      if (!headers.has("accept")) {
        headers.set("accept", "application/json");
      }

      const response = await fetchFn(url, {
        method: "GET",
        cache: "no-store",
        headers,
        ...(options.credentials !== undefined ? { credentials: options.credentials } : {}),
        ...(callOptions?.signal !== undefined ? { signal: callOptions.signal } : {}),
      });

      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        throw new Error(`Failed to fetch usage snapshot: HTTP ${response.status}`);
      }

      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        throw new Error("Invalid usage snapshot JSON response");
      }

      if (!isUsageSnapshot(payload)) {
        throw new Error("Invalid usage snapshot payload");
      }
      return payload;
    },
  };
}
