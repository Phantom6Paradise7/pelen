import {
  MAX_USAGE_FILTER_LEN,
  MAX_USAGE_SCOPE_LEN,
  type UsageSnapshotQuery,
} from "../usage.js";
import {
  USAGE_SERVICE_ERROR_MESSAGES,
  UsageServiceError,
  type UsageService,
  type UsageServiceErrorCode,
} from "./usage-service.js";

type MaybePromise<T> = T | Promise<T>;

const DECIMAL_NON_NEGATIVE_INT_RE = /^\d+$/;

const ALLOWED_QUERY_KEYS: ReadonlySet<string> = new Set([
  "since",
  "until",
  "provider",
  "model",
  "scope",
]);

const HTTP_METHOD_NOT_ALLOWED_MESSAGE = "Method not allowed.";

const ERROR_STATUS_BY_CODE: Readonly<
  Record<UsageServiceErrorCode, { readonly status: number; readonly retryable: boolean }>
> = {
  bad_request: { status: 400, retryable: false },
  unsupported_usage_query: { status: 400, retryable: false },
  unauthorized: { status: 401, retryable: false },
  forbidden: { status: 403, retryable: false },
  usage_unavailable: { status: 503, retryable: true },
  internal: { status: 500, retryable: false },
};

/**
 * Options for {@link createUsageHandler}.
 *
 * @typeParam Ctx - Request context returned by `authorize`.
 */
export interface CreateUsageHandlerOptions<Ctx = undefined> {
  /** Usage Service that computes client-safe Usage Snapshots. */
  service: UsageService<Ctx>;
  /**
   * Resolves the request context; return `null` to reject with `401`.
   * @default undefined — every request is authorized with an `undefined` context.
   */
  authorize?: (req: Request) => MaybePromise<Ctx | null>;
  /**
   * Receives unexpected raw errors for server-side logging.
   *
   * Errors thrown by `authorize` are reported with an `undefined` context. Throws from `onError`
   * itself are swallowed.
   * @default undefined
   */
  onError?: (err: unknown, ctx: Ctx | undefined) => void;
}

/** Fetch-standard Usage Handler: answers `GET` requests with a JSON Usage Snapshot `Response`. */
export type UsageHandler = (req: Request) => Promise<Response>;

function jsonResponse(status: number, body: unknown, headers: HeadersInit = {}): Response {
  const h = new Headers(headers);
  h.set("content-type", "application/json; charset=utf-8");
  h.set("cache-control", "no-store");
  return new Response(JSON.stringify(body), { status, headers: h });
}

function jsonError(
  status: number,
  code: UsageServiceErrorCode,
  message: string,
  retryable: boolean,
  headers?: HeadersInit,
): Response {
  return jsonResponse(status, { error: { code, message, retryable } }, headers);
}

function parseTimestampParam(raw: string): number | null {
  if (!DECIMAL_NON_NEGATIVE_INT_RE.test(raw)) {
    return null;
  }
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function parseStringParam(raw: string, maxLen: number): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > maxLen) {
    return null;
  }
  return trimmed;
}

function parseUsageQueryFromUrl(rawUrl: string): UsageSnapshotQuery | null {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }

  const seen = new Set<string>();
  let since: number | undefined;
  let until: number | undefined;
  let provider: string | undefined;
  let model: string | undefined;
  let scope: string | undefined;

  for (const [key, value] of url.searchParams.entries()) {
    if (!ALLOWED_QUERY_KEYS.has(key) || seen.has(key)) {
      return null;
    }
    seen.add(key);

    switch (key) {
      case "since": {
        const parsed = parseTimestampParam(value);
        if (parsed === null) return null;
        since = parsed;
        break;
      }
      case "until": {
        const parsed = parseTimestampParam(value);
        if (parsed === null) return null;
        until = parsed;
        break;
      }
      case "provider": {
        const parsed = parseStringParam(value, MAX_USAGE_FILTER_LEN);
        if (parsed === null) return null;
        provider = parsed;
        break;
      }
      case "model": {
        const parsed = parseStringParam(value, MAX_USAGE_FILTER_LEN);
        if (parsed === null) return null;
        model = parsed;
        break;
      }
      case "scope": {
        const parsed = parseStringParam(value, MAX_USAGE_SCOPE_LEN);
        if (parsed === null) return null;
        scope = parsed;
        break;
      }
      default:
        return null;
    }
  }

  if (since !== undefined && until !== undefined && since >= until) {
    return null;
  }

  return {
    ...(since !== undefined ? { since } : {}),
    ...(until !== undefined ? { until } : {}),
    ...(provider !== undefined ? { provider } : {}),
    ...(model !== undefined ? { model } : {}),
    ...(scope !== undefined ? { scope } : {}),
  };
}

/**
 * Creates a Fetch-standard HTTP handler that serves client-safe Usage Snapshots from a
 * {@link UsageService}.
 *
 * Accepts `GET` requests with optional public query parameters (`since`, `until`, `provider`,
 * `model`, `scope`), enforces strict scalar query parsing, and answers with `cache-control: no-store`.
 *
 * @typeParam Ctx - Request context returned by `authorize`.
 * @param options - Usage Service, optional authorization callback and error logger.
 * @returns A {@link UsageHandler} ready for any Fetch-standard server or framework.
 * @remarks Server-only. Never throws: unsupported methods return `405` with `allow: GET`, invalid
 * queries return `400`, failed authorization returns `401`, service errors map by
 * {@link UsageServiceErrorCode}, and unexpected exceptions return sanitized `500` responses after
 * calling `onError`.
 * @example
 * ```ts
 * import { createUsageHandler, createUsageService } from "@pelen/kit/chat/server";
 * import type { Router } from "@pelen/kit/ai";
 *
 * declare const router: Router;
 *
 * const service = createUsageService({ router });
 * export const GET = createUsageHandler({
 *   service,
 *   onError: (err) => console.error("usage handler failed", err),
 * });
 * ```
 */
export function createUsageHandler<Ctx = undefined>(
  options: CreateUsageHandlerOptions<Ctx>,
): UsageHandler {
  const reportError = (err: unknown, ctx: Ctx | undefined): void => {
    try {
      const pending: unknown = options.onError?.(err, ctx);
      if (
        pending !== null &&
        (typeof pending === "object" || typeof pending === "function") &&
        typeof (pending as PromiseLike<unknown>).then === "function"
      ) {
        void Promise.resolve(pending).catch(() => {});
      }
    } catch {
      // A failing logger must never break the response.
    }
  };

  return async (req: Request): Promise<Response> => {
    if (req.method !== "GET") {
      return jsonError(405, "bad_request", HTTP_METHOD_NOT_ALLOWED_MESSAGE, false, {
        allow: "GET",
      });
    }

    let ctx: Ctx | undefined = undefined;
    if (options.authorize !== undefined) {
      let authorized: Ctx | null;
      try {
        authorized = await options.authorize(req);
      } catch (err) {
        reportError(err, undefined);
        return jsonError(500, "internal", USAGE_SERVICE_ERROR_MESSAGES.internal, false);
      }
      if (authorized === null) {
        return jsonError(401, "unauthorized", USAGE_SERVICE_ERROR_MESSAGES.unauthorized, false);
      }
      ctx = authorized;
    }

    const query = parseUsageQueryFromUrl(req.url);
    if (query === null) {
      return jsonError(400, "bad_request", USAGE_SERVICE_ERROR_MESSAGES.bad_request, false);
    }

    try {
      const snapshot = await options.service.get(ctx as Ctx, query);
      return jsonResponse(200, snapshot);
    } catch (err) {
      if (err instanceof UsageServiceError) {
        const mapped = ERROR_STATUS_BY_CODE[err.code];
        if (err.code === "internal") {
          reportError(err, ctx);
        }
        return jsonError(mapped.status, err.code, err.message, mapped.retryable);
      }
      reportError(err, ctx);
      return jsonError(500, "internal", USAGE_SERVICE_ERROR_MESSAGES.internal, false);
    }
  };
}
