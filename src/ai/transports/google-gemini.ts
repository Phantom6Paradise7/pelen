import { PelenError } from "../errors.js";
import type {
  Completion,
  ModelCapabilities,
  ModelDefinition,
  Route,
  StreamEvent,
  Transport,
  TransportRequest,
} from "../types.js";
import { buildGeminiRequest, normalizeGeminiModelId } from "./google-gemini-content.js";
import {
  classifyGeminiFailure,
  mapGeminiTransportError,
  readGeminiErrorBody,
} from "./google-gemini-errors.js";
import {
  createGeminiStreamNormalizer,
  normalizeGeminiCompletion,
} from "./google-gemini-response.js";
import { parseRateLimitHeaders } from "./rate-limits.js";
import type { ProviderRateLimits, RateLimitHeadersInput } from "./rate-limits.js";
import { parseSse } from "./sse.js";

export interface GoogleGeminiTransportOptions {
  apiKey: string;
  baseURL: string;
  fetch?: typeof globalThis.fetch;
  headers?: HeadersInit;
  models?: readonly ModelDefinition[];
  onRateLimits?: (rateLimits: ProviderRateLimits) => void;
}

const MODELS_PREFIX = "models/";
const MAX_LIST_MODELS_PAGES = 10;
const MAX_LIST_MODELS_ITEMS = 1_000;

const BLOCKED_HEADERS = new Set([
  "authorization",
  "x-api-key",
  "api-key",
  "x-goog-api-key",
  "x-opencode-session",
  "anthropic-version",
  "__proto__",
]);

function setSanitizedHeader(
  target: Record<string, string>,
  rawKey: string,
  value: string,
): void {
  const key = rawKey.trim().toLowerCase();
  if (key.length === 0 || BLOCKED_HEADERS.has(key)) {
    return;
  }
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function sanitizeHeaders(source: HeadersInit | undefined): Record<string, string> {
  const result = Object.create(null) as Record<string, string>;
  if (source === undefined) {
    return result;
  }

  if (source instanceof Headers) {
    source.forEach((value, key) => {
      setSanitizedHeader(result, key, value);
    });
    return result;
  }

  if (Array.isArray(source)) {
    for (const [key, value] of source) {
      setSanitizedHeader(result, key, value);
    }
    return result;
  }

  for (const [key, value] of Object.entries(source)) {
    setSanitizedHeader(result, key, value);
  }

  return result;
}

function snapshotModel(model: ModelDefinition): ModelDefinition {
  return {
    ...model,
    ...(model.capabilities !== undefined ? { capabilities: { ...model.capabilities } } : {}),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function stripModelsPrefix(id: string): string {
  return id.startsWith(MODELS_PREFIX) ? id.slice(MODELS_PREFIX.length) : id;
}

function normalizeListedModelId(value: unknown): string | undefined {
  const raw = nonEmptyString(value);
  if (raw === undefined) {
    return undefined;
  }
  const stripped = stripModelsPrefix(raw).trim();
  return stripped.length > 0 ? stripped : undefined;
}

function isRedirectResponse(response: Response): boolean {
  return (
    response.type === "opaqueredirect" ||
    (response.status >= 300 && response.status < 400)
  );
}

async function rejectIfRedirect(
  response: Response,
  route: Route | undefined,
): Promise<void> {
  if (!isRedirectResponse(response)) {
    return;
  }
  await response.body?.cancel().catch(() => undefined);
  throw new PelenError("invalid_request", {
    ...(route !== undefined ? { route } : {}),
    ...(response.status > 0 ? { status: response.status } : {}),
  });
}

async function readJsonResponse(
  response: Response,
  route: Route | undefined,
  signal: AbortSignal,
): Promise<unknown> {
  let rawText: string;
  try {
    rawText = await response.text();
  } catch (error) {
    const mapped = mapGeminiTransportError(error, { route, signal });
    if (
      error instanceof PelenError ||
      mapped.code === "aborted" ||
      mapped.code === "provider_unavailable"
    ) {
      throw mapped;
    }
    throw new PelenError("invalid_output", route !== undefined ? { route } : undefined);
  }

  try {
    return JSON.parse(rawText) as unknown;
  } catch {
    throw new PelenError("invalid_output", route !== undefined ? { route } : undefined);
  }
}

export class GoogleGeminiTransport implements Transport {
  private readonly apiKey: string;
  private readonly baseURL: string;
  private readonly fetchImpl: typeof globalThis.fetch;
  private readonly defaultHeaders: Readonly<Record<string, string>>;
  private readonly modelsById: ReadonlyMap<string, ModelDefinition>;
  private readonly modelsByNormalizedId: ReadonlyMap<string, ModelDefinition>;
  private readonly onRateLimits: ((rateLimits: ProviderRateLimits) => void) | undefined;

  constructor(options: GoogleGeminiTransportOptions) {
    this.apiKey = options.apiKey;
    this.baseURL = options.baseURL.replace(/\/+$/, "");
    this.fetchImpl = options.fetch ?? globalThis.fetch;
    this.defaultHeaders = sanitizeHeaders(options.headers);
    this.onRateLimits = options.onRateLimits;

    const byId = new Map<string, ModelDefinition>();
    const byNormalizedId = new Map<string, ModelDefinition>();
    for (const model of options.models ?? []) {
      const snap = snapshotModel(model);
      byId.set(snap.id, snap);
      const normalized = stripModelsPrefix(snap.id);
      if (normalized.length > 0 && !byNormalizedId.has(normalized)) {
        byNormalizedId.set(normalized, snap);
      }
    }
    this.modelsById = byId;
    this.modelsByNormalizedId = byNormalizedId;
  }

  private findConfiguredModel(
    rawModelId: string,
    normalizedModelId: string,
  ): ModelDefinition | undefined {
    return (
      this.modelsById.get(rawModelId) ??
      this.modelsById.get(normalizedModelId) ??
      this.modelsByNormalizedId.get(normalizedModelId)
    );
  }

  private findCapabilities(
    rawModelId: string,
    normalizedModelId: string,
  ): ModelCapabilities | undefined {
    return this.findConfiguredModel(rawModelId, normalizedModelId)?.capabilities;
  }

  private buildHeaders(
    requestHeaders?: Readonly<Record<string, string>>,
    options: { contentType?: string; accept?: string; route?: Route } = {},
  ): Headers {
    try {
      const headers = new Headers();

      for (const [key, value] of Object.entries(this.defaultHeaders)) {
        headers.set(key, value);
      }

      if (requestHeaders !== undefined) {
        const sanitized = sanitizeHeaders(requestHeaders);
        for (const [key, value] of Object.entries(sanitized)) {
          headers.set(key, value);
        }
      }

      if (options.contentType !== undefined) {
        headers.set("content-type", options.contentType);
      }
      if (options.accept !== undefined) {
        headers.set("accept", options.accept);
      }

      headers.set("x-goog-api-key", this.apiKey);

      return headers;
    } catch {
      throw new PelenError(
        options.route !== undefined ? "invalid_request" : "configuration",
        options.route !== undefined ? { route: options.route } : undefined,
      );
    }
  }

  private reportRateLimits(headers: RateLimitHeadersInput): void {
    if (this.onRateLimits === undefined) {
      return;
    }
    try {
      const parsed = parseRateLimitHeaders(headers);
      if (parsed !== undefined) {
        this.onRateLimits(parsed);
      }
    } catch {
      // Rate-limit parsing and callbacks must never disrupt transport execution.
    }
  }

  async complete(transportRequest: TransportRequest): Promise<Completion> {
    const { route, signal, headers: requestHeaders } = transportRequest;
    if (signal.aborted) {
      throw new PelenError("aborted", { route });
    }

    const normalizedModel = normalizeGeminiModelId(route.model, route);
    const capabilities = this.findCapabilities(route.model, normalizedModel);
    const body = buildGeminiRequest(transportRequest, capabilities);
    const headers = this.buildHeaders(requestHeaders, {
      contentType: "application/json",
      accept: "application/json",
      route,
    });
    const url = `${this.baseURL}/models/${encodeURIComponent(normalizedModel)}:generateContent`;

    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        redirect: "manual",
        signal,
      });
    } catch (error) {
      throw mapGeminiTransportError(error, { route, signal });
    }

    await rejectIfRedirect(response, route);
    this.reportRateLimits(response.headers);

    if (!response.ok) {
      const errorPayload = await readGeminiErrorBody(response);
      throw classifyGeminiFailure({
        status: response.status,
        payload: errorPayload,
        retryAfterHeader: response.headers.get("retry-after"),
        route,
        signal,
      });
    }

    const payload = await readJsonResponse(response, route, signal);

    return normalizeGeminiCompletion(payload, transportRequest);
  }

  async *stream(transportRequest: TransportRequest): AsyncIterable<StreamEvent> {
    const { route, request, signal, headers: requestHeaders } = transportRequest;
    if (signal.aborted) {
      throw new PelenError("aborted", { route });
    }

    const normalizedModel = normalizeGeminiModelId(route.model, route);
    const capabilities = this.findCapabilities(route.model, normalizedModel);
    const body = buildGeminiRequest(transportRequest, capabilities);
    const headers = this.buildHeaders(requestHeaders, {
      contentType: "application/json",
      accept: "text/event-stream",
      route,
    });
    const url = `${this.baseURL}/models/${encodeURIComponent(normalizedModel)}:streamGenerateContent?alt=sse`;

    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        redirect: "manual",
        signal,
      });
    } catch (error) {
      throw mapGeminiTransportError(error, { route, signal });
    }

    await rejectIfRedirect(response, route);
    this.reportRateLimits(response.headers);

    if (!response.ok) {
      const errorPayload = await readGeminiErrorBody(response);
      throw classifyGeminiFailure({
        status: response.status,
        payload: errorPayload,
        retryAfterHeader: response.headers.get("retry-after"),
        route,
        signal,
      });
    }

    if (response.body === null) {
      throw new PelenError("invalid_output", { route });
    }

    const responseBody = response.body;
    const routeCopy: Route = { provider: route.provider, model: route.model };
    const normalizer = createGeminiStreamNormalizer(
      routeCopy,
      request.reasoning ?? "preserve",
    );

    let started = false;
    let sseStarted = false;

    try {
      if (signal.aborted) {
        throw new PelenError("aborted", { route: routeCopy });
      }

      sseStarted = true;
      for await (const sseEvent of parseSse(responseBody, signal)) {
        if (signal.aborted) {
          throw new PelenError("aborted", { route: routeCopy });
        }

        let payload: unknown;
        try {
          payload = JSON.parse(sseEvent.data) as unknown;
        } catch {
          throw new PelenError("invalid_output", { route: routeCopy });
        }

        if (!isRecord(payload)) {
          throw new PelenError("invalid_output", { route: routeCopy });
        }

        if (payload.error !== undefined) {
          if (!isRecord(payload.error)) {
            throw new PelenError("invalid_output", { route: routeCopy });
          }
          const rawCode = payload.error.code;
          const httpStatus =
            typeof rawCode === "number" &&
            Number.isInteger(rawCode) &&
            rawCode >= 400 &&
            rawCode <= 599
              ? rawCode
              : undefined;
          throw classifyGeminiFailure({
            ...(httpStatus !== undefined ? { status: httpStatus } : {}),
            payload,
            route: routeCopy,
            signal,
          });
        }

        const events = normalizer.pushFrame(payload);

        if (!started) {
          started = true;
          yield { type: "start", route: routeCopy };
        }

        for (const event of events) {
          yield event;
        }
      }

      if (signal.aborted) {
        throw new PelenError("aborted", { route: routeCopy });
      }

      const end = normalizer.finish();
      if (!end.hasTerminalSignal) {
        throw new PelenError("provider_unavailable", { route: routeCopy });
      }

      for (const event of end.events) {
        if (!started) {
          started = true;
          yield { type: "start", route: routeCopy };
        }
        yield event;
      }

      if (!started) {
        started = true;
        yield { type: "start", route: routeCopy };
      }

      yield {
        type: "finish",
        route: routeCopy,
        reason: end.finishReason,
        ...(end.usage !== undefined ? { usage: end.usage } : {}),
      };
    } catch (error) {
      throw mapGeminiTransportError(error, { route: routeCopy, signal });
    } finally {
      if (!sseStarted && !responseBody.locked) {
        await responseBody.cancel().catch(() => undefined);
      }
    }
  }

  async listModels(options: { signal: AbortSignal }): Promise<readonly ModelDefinition[]> {
    const { signal } = options;
    if (signal.aborted) {
      throw new PelenError("aborted");
    }

    const headers = this.buildHeaders(undefined, { accept: "application/json" });
    const models: ModelDefinition[] = [];
    const seenIds = new Set<string>();
    const seenTokens = new Set<string>();
    let encodedPageToken = "";
    let itemCount = 0;

    for (
      let page = 0;
      page < MAX_LIST_MODELS_PAGES && itemCount < MAX_LIST_MODELS_ITEMS;
      page += 1
    ) {
      if (signal.aborted) {
        throw new PelenError("aborted");
      }

      const query = encodedPageToken === "" ? "" : `?pageToken=${encodedPageToken}`;
      let response: Response;
      try {
        response = await this.fetchImpl(`${this.baseURL}/models${query}`, {
          method: "GET",
          headers,
          redirect: "manual",
          signal,
        });
      } catch (error) {
        throw mapGeminiTransportError(error, { signal });
      }

      await rejectIfRedirect(response, undefined);

      if (!response.ok) {
        const errorPayload = await readGeminiErrorBody(response);
        throw classifyGeminiFailure({
          status: response.status,
          payload: errorPayload,
          retryAfterHeader: response.headers.get("retry-after"),
          signal,
        });
      }

      const payload = await readJsonResponse(response, undefined, signal);
      if (!isRecord(payload) || !Array.isArray(payload.models)) {
        throw new PelenError("invalid_output");
      }

      const items: readonly unknown[] = payload.models.slice(
        0,
        MAX_LIST_MODELS_ITEMS - itemCount,
      );
      itemCount += items.length;

      for (const item of items) {
        if (!isRecord(item)) {
          continue;
        }
        const methods = item.supportedGenerationMethods;
        if (!Array.isArray(methods) || !methods.includes("generateContent")) {
          continue;
        }

        const id = normalizeListedModelId(item.name);
        if (id === undefined || seenIds.has(id)) {
          continue;
        }
        seenIds.add(id);

        const rawName = nonEmptyString(item.name) ?? id;
        const configured = this.findConfiguredModel(rawName, id);
        const name = configured?.name ?? nonEmptyString(item.displayName);

        models.push({
          id,
          ...(name !== undefined ? { name } : {}),
          protocol: "google-gemini",
          ...(configured?.capabilities !== undefined
            ? { capabilities: { ...configured.capabilities } }
            : {}),
        });
      }

      const nextPageToken = payload.nextPageToken;
      if (nextPageToken === undefined || nextPageToken === "") {
        break;
      }
      if (
        typeof nextPageToken !== "string" ||
        nextPageToken.trim().length === 0 ||
        seenTokens.has(nextPageToken)
      ) {
        throw new PelenError("invalid_output");
      }
      seenTokens.add(nextPageToken);

      try {
        encodedPageToken = encodeURIComponent(nextPageToken);
      } catch {
        throw new PelenError("invalid_output");
      }
    }

    return models;
  }

  async probe(options: { signal: AbortSignal }): Promise<"ready" | "unreachable" | "unknown"> {
    if (options.signal.aborted) {
      return "unreachable";
    }

    try {
      const headers = this.buildHeaders(undefined, { accept: "application/json" });
      const response = await this.fetchImpl(`${this.baseURL}/models?pageSize=1`, {
        method: "GET",
        headers,
        redirect: "manual",
        signal: options.signal,
      });
      await response.body?.cancel().catch(() => undefined);
      return !options.signal.aborted && response.ok && !isRedirectResponse(response)
        ? "ready"
        : "unreachable";
    } catch {
      return "unreachable";
    }
  }
}
