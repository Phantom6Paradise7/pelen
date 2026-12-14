import {
  PelenError,
  isNonResponseFormatCapabilityError,
  markNonResponseFormatCapabilityError,
  parseRetryAfter,
} from "../errors.js";
import type { PelenErrorOptions } from "../errors.js";
import type { Route } from "../types.js";
import { classifyHttpFailure } from "./http-errors.js";

const MAX_ERROR_BODY_BYTES = 65_536;
const MAX_RETRY_AFTER_MS = 86_400_000;

const ERROR_INFO_TYPE = "type.googleapis.com/google.rpc.ErrorInfo";
const RETRY_INFO_TYPE = "type.googleapis.com/google.rpc.RetryInfo";

const AUTH_ERROR_INFO_REASONS = new Set([
  "API_KEY_INVALID",
  "API_KEY_SERVICE_BLOCKED",
  "API_KEY_EXPIRED",
]);

const PROTO_DURATION_RE = /^(\d+)(?:\.(\d+))?s$/;

const NETWORK_ERROR_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ECONNABORTED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EPIPE",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ENETDOWN",
  "EHOSTDOWN",
  "ESOCKETTIMEDOUT",
  "ERR_SOCKET_CLOSED",
  "ERR_STREAM_PREMATURE_CLOSE",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_SOCKET",
  "UND_ERR_CLOSED",
  "UND_ERR_DESTROYED",
  "UND_ERR_RESET",
]);

export interface ClassifyGeminiFailureInput {
  status?: number;
  payload?: unknown;
  retryAfterHeader?: string | null;
  route?: Route;
  signal?: AbortSignal;
  now?: number;
}

export interface MapGeminiTransportErrorContext {
  route?: Route;
  signal?: AbortSignal;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorOptions(
  route: Route | undefined,
  status?: number,
  retryAfterMs?: number,
): PelenErrorOptions {
  return {
    ...(route !== undefined ? { route } : {}),
    ...(status !== undefined ? { status } : {}),
    ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
  };
}

function isNetworkErrorCode(code: unknown): boolean {
  if (typeof code !== "string") {
    return false;
  }
  return NETWORK_ERROR_CODES.has(code.trim().toUpperCase());
}

function isAbortLikeError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) {
    return false;
  }
  return (error as { name?: unknown }).name === "AbortError";
}

function isNetworkTransportError(error: unknown): boolean {
  if (error instanceof TypeError) {
    return true;
  }

  const queue: unknown[] = [error];
  const visited = new Set<unknown>();

  while (queue.length > 0 && visited.size < 16) {
    const current = queue.shift();
    if (typeof current !== "object" || current === null || visited.has(current)) {
      continue;
    }
    visited.add(current);

    if (current instanceof TypeError) {
      return true;
    }

    const record = current as { code?: unknown; cause?: unknown; errors?: unknown };
    if (isNetworkErrorCode(record.code)) {
      return true;
    }

    if (record.cause !== undefined) {
      queue.push(record.cause);
    }

    if (Array.isArray(record.errors)) {
      for (const nested of record.errors) {
        queue.push(nested);
      }
    }
  }

  return false;
}

export function parseGeminiRetryDelayMs(
  value: unknown,
  maxMs: number = MAX_RETRY_AFTER_MS,
): number | undefined {
  if (typeof value !== "string") {
    return undefined;
  }

  const trimmed = value.trim();
  const match = PROTO_DURATION_RE.exec(trimmed);
  if (match === null) {
    return undefined;
  }

  const effectiveMaxMs = Number.isFinite(maxMs) ? Math.max(0, maxMs) : MAX_RETRY_AFTER_MS;
  const wholeStr = match[1] ?? "0";
  const fracStr = match[2] ?? "";

  const wholeSeconds = Number(wholeStr);
  if (!Number.isFinite(wholeSeconds) || wholeSeconds * 1_000 >= effectiveMaxMs) {
    return effectiveMaxMs;
  }

  const msPart = fracStr.length > 0 ? Number(fracStr.slice(0, 3).padEnd(3, "0")) : 0;
  const hasNonZeroSubMs = fracStr.length > 3 && /[1-9]/.test(fracStr.slice(3));
  const totalMs = wholeSeconds * 1_000 + msPart + (hasNonZeroSubMs ? 1 : 0);

  return Math.min(totalMs, effectiveMaxMs);
}

export async function readGeminiErrorBody(response: Response): Promise<unknown> {
  if (response.body === null) {
    return undefined;
  }

  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  const decoder = new TextDecoder("utf-8", { fatal: false });
  let totalBytes = 0;
  let text = "";

  try {
    reader = response.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (value === undefined || value.byteLength === 0) {
        continue;
      }

      totalBytes += value.byteLength;
      if (totalBytes > MAX_ERROR_BODY_BYTES) {
        await reader.cancel().catch(() => undefined);
        return undefined;
      }

      text += decoder.decode(value, { stream: true });
    }

    text += decoder.decode();
  } catch {
    await reader?.cancel().catch(() => undefined);
    return undefined;
  } finally {
    try {
      reader?.releaseLock();
    } catch {
      // Lock already released or stream closed.
    }
  }

  if (totalBytes === 0) {
    return undefined;
  }

  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return undefined;
  }

  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return undefined;
  }
}

interface ParsedGoogleErrorEnvelope {
  rpcStatus?: string;
  hasAuthErrorInfo: boolean;
  retryDelayMs?: number;
}

function parseGoogleErrorEnvelope(payload: unknown): ParsedGoogleErrorEnvelope {
  if (!isRecord(payload) || !isRecord(payload.error)) {
    return { hasAuthErrorInfo: false };
  }

  const errorObj = payload.error;
  const rawStatus = typeof errorObj.status === "string" ? errorObj.status.trim() : "";
  const rpcStatus = rawStatus.length > 0 ? rawStatus : undefined;

  let hasAuthErrorInfo = false;
  let retryDelayMs: number | undefined;

  if (Array.isArray(errorObj.details)) {
    for (const detail of errorObj.details) {
      if (!isRecord(detail)) {
        continue;
      }

      const detailType = detail["@type"];
      if (detailType === ERROR_INFO_TYPE && typeof detail.reason === "string") {
        if (AUTH_ERROR_INFO_REASONS.has(detail.reason)) {
          hasAuthErrorInfo = true;
        }
      } else if (detailType === RETRY_INFO_TYPE) {
        const parsedMs = parseGeminiRetryDelayMs(detail.retryDelay);
        if (parsedMs !== undefined) {
          retryDelayMs = retryDelayMs === undefined ? parsedMs : Math.max(retryDelayMs, parsedMs);
        }
      }
    }
  }

  return {
    ...(rpcStatus !== undefined ? { rpcStatus } : {}),
    hasAuthErrorInfo,
    ...(retryDelayMs !== undefined ? { retryDelayMs } : {}),
  };
}

function maxDefined(a: number | undefined, b: number | undefined): number | undefined {
  if (a !== undefined && b !== undefined) {
    return Math.max(a, b);
  }
  return a ?? b;
}

export function classifyGeminiFailure(input: ClassifyGeminiFailureInput): PelenError {
  const { status, payload, retryAfterHeader, route, signal, now } = input;

  if (signal?.aborted === true) {
    return new PelenError("aborted", errorOptions(route));
  }

  const envelope = parseGoogleErrorEnvelope(payload);
  const headerRetryMs = parseRetryAfter(retryAfterHeader, now, MAX_RETRY_AFTER_MS);
  const retryAfterMs = maxDefined(headerRetryMs, envelope.retryDelayMs);

  if (envelope.hasAuthErrorInfo) {
    return new PelenError("auth", errorOptions(route, status));
  }

  if (status === 429 || envelope.rpcStatus === "RESOURCE_EXHAUSTED") {
    return new PelenError("rate_limited", errorOptions(route, status, retryAfterMs));
  }

  if (
    status === 401 ||
    status === 403 ||
    envelope.rpcStatus === "UNAUTHENTICATED" ||
    envelope.rpcStatus === "PERMISSION_DENIED"
  ) {
    return new PelenError("auth", errorOptions(route, status));
  }

  if (status === 408 || status === 504 || envelope.rpcStatus === "DEADLINE_EXCEEDED") {
    return new PelenError("timeout", errorOptions(route, status));
  }

  if (
    status === 500 ||
    status === 502 ||
    status === 503 ||
    envelope.rpcStatus === "INTERNAL" ||
    envelope.rpcStatus === "UNAVAILABLE"
  ) {
    return new PelenError("provider_unavailable", errorOptions(route, status, retryAfterMs));
  }

  if (
    status === 400 ||
    status === 404 ||
    status === 413 ||
    status === 422 ||
    envelope.rpcStatus === "INVALID_ARGUMENT" ||
    envelope.rpcStatus === "NOT_FOUND" ||
    envelope.rpcStatus === "FAILED_PRECONDITION" ||
    envelope.rpcStatus === "OUT_OF_RANGE"
  ) {
    return new PelenError("invalid_request", errorOptions(route, status));
  }

  const fallback = classifyHttpFailure({
    route,
    status,
    retryAfter: retryAfterHeader,
    signal,
  });

  if (
    retryAfterMs !== undefined &&
    fallback.retryAfterMs !== retryAfterMs &&
    (fallback.code === "rate_limited" || fallback.code === "provider_unavailable")
  ) {
    return new PelenError(fallback.code, errorOptions(route, status, retryAfterMs));
  }

  return fallback;
}

export function mapGeminiTransportError(
  error: unknown,
  context: MapGeminiTransportErrorContext = {},
): PelenError {
  const { route, signal } = context;

  if (error instanceof PelenError) {
    if (error.route !== undefined || route === undefined) {
      return error;
    }
    const wrapped = new PelenError(error.code, {
      route,
      ...(error.status !== undefined ? { status: error.status } : {}),
      ...(error.retryAfterMs !== undefined ? { retryAfterMs: error.retryAfterMs } : {}),
      ...(error.hint !== undefined ? { hint: error.hint } : {}),
    });
    return isNonResponseFormatCapabilityError(error)
      ? markNonResponseFormatCapabilityError(wrapped)
      : wrapped;
  }

  if (signal?.aborted === true || isAbortLikeError(error)) {
    return new PelenError("aborted", errorOptions(route));
  }

  if (isNetworkTransportError(error)) {
    return new PelenError("provider_unavailable", errorOptions(route));
  }

  return new PelenError("internal", errorOptions(route));
}
