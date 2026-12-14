import type { AgentDefinition } from "../../ai/agents/define-agent.js";
import type { Route, Router } from "../../ai/types.js";
import type { UsageAttribution } from "../../ai/usage/types.js";
import { safeAttachmentUrl } from "../attachment-url.js";
import {
  CHAT_PROTOCOL_HEADER,
  CHAT_PROTOCOL_VERSION,
  type ChatAttachmentRef,
  type ChatRequest,
} from "../protocol.js";
import type { ChatToolLike } from "./agent-adapter.js";
import {
  chatEngineControls,
  ChatEngineError,
  createChatEngine,
  type ChatEngine,
  type PreparedChatTurn,
} from "./chat-engine.js";
import { SAFE_CHAT_ERROR_MESSAGES, type SafeChatError } from "./error-map.js";
import type { RouterStreamAdapter } from "./router-adapter.js";
import { createSSEResponse } from "./sse-response.js";
import type { ChatSessionStore, OnChatTurnStart } from "./types.js";

/** Request size limits enforced by {@link createChatHandler}. */
export interface ChatHandlerLimits {
  /**
   * Maximum request body size in bytes; larger bodies get a `413` response.
   * @default 1000000
   */
  maxBodyBytes?: number;
  /**
   * Maximum user message length in characters; longer messages get a `400` response.
   * @default 32000
   */
  maxMessageChars?: number;
}

type MaybePromise<T> = T | Promise<T>;

interface CreateChatHandlerEngineOptions<Ctx = undefined> {
  /** Pre-built Chat Engine created via `createChatEngine()` to share session locks across REST and tRPC. */
  engine: ChatEngine<Ctx>;
  /** Excluded in the engine variant: configure the Router on `createChatEngine()` instead. */
  router?: undefined;
  /** Resolves the request context; return `null` to reject with 401. Defaults to `undefined` ctx. */
  authorize?: (req: Request) => MaybePromise<Ctx | null>;
  /**
   * HTTP body size limit; configure `maxMessageChars` on `createChatEngine()` instead.
   * @default undefined — request bodies are capped at 1_000_000 bytes.
   */
  limits?: Pick<ChatHandlerLimits, "maxBodyBytes"> & {
    /** Not accepted with `engine`: passing it throws a `TypeError`; set it on `createChatEngine()`. */
    maxMessageChars?: never;
  };
  /**
   * SSE heartbeat comment interval in milliseconds; `0` disables heartbeats.
   * @default 15000
   */
  heartbeatMs?: number;
  /**
   * Called when `authorize` throws (with an `undefined` ctx) or on an unexpected handler failure.
   *
   * Turn setup and runtime errors go to the engine's own `onError`.
   */
  onError?: (err: unknown, ctx: Ctx) => void;
}

interface CreateChatHandlerRouterOptions<Ctx = undefined> {
  /** Excluded in the router variant: the handler creates its own Chat Engine. */
  engine?: undefined;
  /** Router that serves every model turn. */
  router: Router;
  /**
   * Declarative Agent Definition supplying the default system prompt, tools, guardrails, route and `maxToolSteps`.
   * @default undefined — no guardrails run; `system`, `tools` and `route` come from these options only.
   */
  agent?: AgentDefinition<Ctx>;
  /** Resolves the request context; return `null` to reject with 401. Defaults to `undefined` ctx. */
  authorize?: (req: Request) => MaybePromise<Ctx | null>;
  /**
   * Chat Session Store that persists sessions.
   *
   * When `authorize` returns a non-string context (e.g. an object), pass an explicit `store`
   * (such as `memorySessionStore({ principal: (ctx) => ctx.userId })`) so sessions stay isolated per user.
   * @default undefined — a per-handler `memorySessionStore()` is created.
   */
  store?: ChatSessionStore<Ctx>;
  /**
   * System prompt, or a function resolving it per request context.
   * @default undefined — the agent's system prompt when `agent` is set, otherwise none.
   */
  system?: string | ((ctx: Ctx) => MaybePromise<string | undefined>);
  /**
   * Tools the model may call, or a function resolving them per request context.
   * @default undefined — the agent's tools when `agent` is set, otherwise none.
   */
  tools?: readonly ChatToolLike<Ctx>[] | ((ctx: Ctx) => MaybePromise<readonly ChatToolLike<Ctx>[]>);
  /**
   * Synchronous {@link OnChatTurnStart} hook forwarded to the handler's Chat Engine.
   *
   * @default undefined — no host hook runs.
   */
  onTurnStart?: OnChatTurnStart<Ctx>;
  /**
   * Maximum Tool Loop rounds per request; must be a non-negative integer.
   * @default 8 — or `agent.maxToolSteps` when the agent sets it.
   */
  maxToolSteps?: number;
  /** Returns a Pinned Route for this request, or nothing to use the Router's ladder. */
  route?: (ctx: Ctx) => MaybePromise<Route | null | undefined>;
  /**
   * Usage Attribution recorded for every Router call in a turn, or a resolver called once per
   * turn after the session ID is known.
   * @default undefined — merges `agent.usageAttribution` with `{ sessionId }` when set, otherwise `{ scope: "chat", sessionId }`.
   */
  usageAttribution?:
    | UsageAttribution
    | ((ctx: Ctx, info: { sessionId: string }) => MaybePromise<UsageAttribution | undefined>);
  /**
   * Request body and message size limits.
   * @default undefined — bodies are capped at 1_000_000 bytes and messages at 32_000 characters.
   */
  limits?: ChatHandlerLimits;
  /** Router Stream Adapter seam for tests and custom routing; defaults to {@link defaultRouterStreamAdapter}. */
  streamAdapter?: RouterStreamAdapter;
  /**
   * Called to mint message ids; defaults to `crypto.randomUUID()` with a timestamp fallback.
   *
   * Session ids come from the Chat Session Store; configure them there (for example
   * `memorySessionStore({ idFactory })`).
   */
  idFactory?: () => string;
  /**
   * SSE heartbeat comment interval in milliseconds; `0` disables heartbeats.
   * @default 15000
   */
  heartbeatMs?: number;
  /** Custom mapping to client-safe errors; the result is still sanitized. */
  mapError?: (err: unknown) => SafeChatError;
  /**
   * Called with the original (unsanitized) error for server-side logging.
   *
   * Receives `authorize` failures (with an `undefined` ctx) and, because it is passed to the
   * handler's own Chat Engine, turn setup and runtime errors (for example Router failures).
   */
  onError?: (err: unknown, ctx: Ctx) => void;
  /** Clock used for message timestamps; defaults to `Date.now`. */
  now?: () => number;
}

/**
 * Options for {@link createChatHandler} and {@link createHonoChatRoute}.
 *
 * Pass either a pre-built `engine` (from {@link createChatEngine}, to share session locks with
 * other transports) or a `router` plus Chat Engine options; the two variants are mutually exclusive.
 *
 * @typeParam Ctx - Request context returned by `authorize`.
 */
export type CreateChatHandlerOptions<Ctx = undefined> =
  | CreateChatHandlerEngineOptions<Ctx>
  | CreateChatHandlerRouterOptions<Ctx>;

/** Fetch-standard Chat Handler: answers a POST `Request` with an SSE `Response` of Chat Events. */
export type ChatHandler = (req: Request) => Promise<Response>;

const DEFAULT_MAX_BODY_BYTES = 1_000_000;
const MAX_ID_CHARS = 200;
const MAX_ATTACHMENTS = 32;

const HTTP_MESSAGES = {
  method: "Method not allowed.",
  tooLarge: "Request body is too large.",
  invalidJson: "Request body must be valid JSON.",
  invalidRequest: "Invalid chat request.",
} as const;

function jsonError(status: number, error: SafeChatError, headers: HeadersInit = {}): Response {
  const h = new Headers(headers);
  h.set("content-type", "application/json; charset=utf-8");
  h.set("cache-control", "no-store");
  return new Response(JSON.stringify({ error }), { status, headers: h });
}

function badRequest(status: number, message: string, headers?: HeadersInit): Response {
  return jsonError(status, { code: "bad_request", message, retryable: false }, headers);
}

const TOO_LARGE = Symbol("too-large");

async function readBody(req: Request, maxBytes: number): Promise<string | typeof TOO_LARGE> {
  const declared = req.headers.get("content-length");
  if (declared !== null && /^\d+$/.test(declared.trim()) && Number(declared) > maxBytes) {
    await req.body?.cancel().catch(() => {});
    return TOO_LARGE;
  }
  if (req.body === null) {
    return "";
  }
  const reader = req.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let text = "";
  let complete = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        complete = true;
        break;
      }
      total += value.byteLength;
      if (total > maxBytes) {
        return TOO_LARGE;
      }
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    // Always release the body: cancel unfinished reads (oversize or read error), then drop the lock.
    if (!complete) {
      await reader.cancel().catch(() => {});
    }
    try {
      reader.releaseLock();
    } catch {
      // Lock already released.
    }
  }
  return text + decoder.decode();
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isOptionalId(v: unknown): boolean {
  return v === undefined || (typeof v === "string" && v.length > 0 && v.length <= MAX_ID_CHARS);
}

function isAttachment(v: unknown): v is ChatAttachmentRef {
  return (
    isRecord(v) &&
    typeof v.id === "string" &&
    typeof v.name === "string" &&
    typeof v.mimeType === "string" &&
    typeof v.size === "number" &&
    Number.isFinite(v.size) &&
    v.size >= 0 &&
    (v.url === undefined ||
      (typeof v.url === "string" && safeAttachmentUrl(v.url, v.mimeType) !== null))
  );
}

function parseChatRequest(v: unknown): ChatRequest | null {
  if (!isRecord(v) || !isRecord(v.message) || typeof v.message.content !== "string") {
    return null;
  }
  if (!isOptionalId(v.sessionId) || !isOptionalId(v.clientMessageId)) {
    return null;
  }
  if (v.regenerate !== undefined && typeof v.regenerate !== "boolean") {
    return null;
  }
  const attachments = v.message.attachments;
  if (
    attachments !== undefined &&
    (!Array.isArray(attachments) || attachments.length > MAX_ATTACHMENTS || !attachments.every(isAttachment))
  ) {
    return null;
  }
  const request: ChatRequest = {
    message: {
      content: v.message.content,
      ...(attachments !== undefined
        ? {
            attachments: (attachments as ChatAttachmentRef[]).map((a) => {
              const safeUrl =
                a.url !== undefined ? safeAttachmentUrl(a.url, a.mimeType) : null;
              return {
                id: a.id,
                name: a.name,
                mimeType: a.mimeType,
                size: a.size,
                ...(safeUrl !== null ? { url: safeUrl } : {}),
              };
            }),
          }
        : {}),
    },
  };
  if (typeof v.sessionId === "string") request.sessionId = v.sessionId;
  if (typeof v.clientMessageId === "string") request.clientMessageId = v.clientMessageId;
  if (v.regenerate === true) request.regenerate = true;
  return request;
}

function internalError(): SafeChatError {
  return { code: "internal", message: SAFE_CHAT_ERROR_MESSAGES.internal, retryable: false };
}

/**
 * Creates a Fetch-standard Chat Handler that streams Chat Events over SSE from a Router with a bounded Tool Loop.
 *
 * Configure `onTurnStart` here when passing a Router, or on the shared engine when
 * passing an `engine`. Host and tool Custom Parts use the same SSE stream as text.
 *
 * @typeParam Ctx - Request context returned by `authorize`.
 * @param opts - A pre-built `engine`, or a `router` plus Chat Engine options.
 * @returns A {@link ChatHandler} for `POST` chat requests.
 * @remarks Server-only. Throws a `TypeError` when `engine` was not created by
 * {@link createChatEngine} or is combined with `limits.maxMessageChars`, and (router variant, via
 * {@link createChatEngine}) a `RangeError` when the effective `maxToolSteps` is not a non-negative
 * integer. Before streaming, the
 * handler answers with JSON `{ error }` responses: `405` for non-POST, `401` when `authorize`
 * returns `null`, `500` when it throws or rejects, `413` for oversized bodies, `400` for invalid
 * requests, and the {@link ChatEngineError} status for refused turns. The engine signals runtime
 * failures with `error` events. Request aborts and body cancellation close the SSE stream and
 * signal the turn to stop, so the client may never receive a terminal event.
 * @example
 * ```ts
 * import { createChatHandler, memorySessionStore } from "@pelen/kit/chat/server";
 * import type { Router } from "@pelen/kit/ai";
 *
 * declare const router: Router;
 * declare function userIdFrom(req: Request): Promise<string | null>;
 *
 * export const POST = createChatHandler<{ userId: string }>({
 *   router,
 *   authorize: async (req) => {
 *     const userId = await userIdFrom(req);
 *     return userId === null ? null : { userId };
 *   },
 *   store: memorySessionStore({ principal: (ctx) => ctx.userId }),
 *   system: "You are a helpful assistant.",
 *   onTurnStart({ emitCustomPart }) {
 *     emitCustomPart({ type: "custom", id: "job", kind: "app.status", data: "Started" });
 *   },
 *   limits: { maxBodyBytes: 256_000, maxMessageChars: 8_000 },
 * });
 * ```
 */
export function createChatHandler<Ctx = undefined>(opts: CreateChatHandlerOptions<Ctx>): ChatHandler {
  const maxBodyBytes = opts.limits?.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  if (
    opts.engine !== undefined &&
    opts.limits !== undefined &&
    (opts.limits as ChatHandlerLimits).maxMessageChars !== undefined
  ) {
    throw new TypeError(
      "createChatHandler({ engine }) does not accept limits.maxMessageChars; configure maxMessageChars on createChatEngine() instead.",
    );
  }
  const engine =
    opts.engine !== undefined
      ? opts.engine
      : createChatEngine<Ctx>({
          router: opts.router,
          ...(opts.agent !== undefined ? { agent: opts.agent } : {}),
          ...(opts.store !== undefined ? { store: opts.store } : {}),
          ...(opts.system !== undefined ? { system: opts.system } : {}),
          ...(opts.tools !== undefined ? { tools: opts.tools } : {}),
          ...(opts.onTurnStart !== undefined ? { onTurnStart: opts.onTurnStart } : {}),
          ...(opts.maxToolSteps !== undefined ? { maxToolSteps: opts.maxToolSteps } : {}),
          ...(opts.route !== undefined ? { route: opts.route } : {}),
          ...(opts.usageAttribution !== undefined
            ? { usageAttribution: opts.usageAttribution }
            : {}),
          ...(opts.limits?.maxMessageChars !== undefined
            ? { maxMessageChars: opts.limits.maxMessageChars }
            : {}),
          ...(opts.streamAdapter !== undefined ? { streamAdapter: opts.streamAdapter } : {}),
          ...(opts.idFactory !== undefined ? { idFactory: opts.idFactory } : {}),
          ...(opts.mapError !== undefined ? { mapError: opts.mapError } : {}),
          ...(opts.onError !== undefined ? { onError: opts.onError } : {}),
          ...(opts.now !== undefined ? { now: opts.now } : {}),
        });
  const controls = chatEngineControls(engine);
  if (controls === undefined) {
    throw new TypeError(
      "createChatHandler({ engine }) requires an engine created by createChatEngine().",
    );
  }

  const reportError = (err: unknown, ctx: Ctx): void => {
    try {
      opts.onError?.(err, ctx);
    } catch {
      // A failing logger must never break the response.
    }
  };

  return async (req) => {
    if (req.method !== "POST") {
      return badRequest(405, HTTP_MESSAGES.method, { allow: "POST" });
    }

    let ctx: Ctx;
    if (opts.authorize !== undefined) {
      let authorized: Ctx | null;
      try {
        authorized = await opts.authorize(req);
      } catch (err) {
        reportError(err, undefined as Ctx);
        return jsonError(500, internalError());
      }
      if (authorized === null) {
        return jsonError(401, {
          code: "unauthorized",
          message: SAFE_CHAT_ERROR_MESSAGES.unauthorized,
          retryable: false,
        });
      }
      ctx = authorized;
    } else {
      ctx = undefined as Ctx;
    }

    let raw: string | typeof TOO_LARGE;
    try {
      raw = await readBody(req, maxBodyBytes);
    } catch {
      return badRequest(400, HTTP_MESSAGES.invalidRequest);
    }
    if (raw === TOO_LARGE) {
      return badRequest(413, HTTP_MESSAGES.tooLarge);
    }

    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      return badRequest(400, HTTP_MESSAGES.invalidJson);
    }
    const chatRequest = parseChatRequest(json);
    if (chatRequest === null) {
      return badRequest(400, HTTP_MESSAGES.invalidRequest);
    }

    let prepared: PreparedChatTurn;
    try {
      prepared = await controls.prepareTurn(ctx, chatRequest, req.signal);
    } catch (err) {
      if (err instanceof ChatEngineError) {
        return jsonError(err.status, err.safeError);
      }
      reportError(err, ctx);
      return jsonError(500, internalError());
    }

    const protocolHeaders = { [CHAT_PROTOCOL_HEADER]: String(CHAT_PROTOCOL_VERSION) };
    let streaming = false;
    try {
      const response = createSSEResponse({
        signal: req.signal,
        headers: protocolHeaders,
        ...(opts.heartbeatMs !== undefined ? { heartbeatMs: opts.heartbeatMs } : {}),
        async onStream(writer) {
          try {
            await prepared.run((event) => writer.send(event), writer.signal);
          } finally {
            // Release before closing so a client reacting to end-of-stream is never rejected with 409.
            prepared.release();
            writer.close();
          }
        },
      });
      streaming = true;
      return response;
    } finally {
      if (!streaming) {
        prepared.release();
      }
    }
  };
}

/** Minimal structural shape of a Hono context; avoids a runtime dependency on Hono. */
export interface HonoLikeContext {
  /** Hono request wrapper. */
  req: {
    /** Underlying Fetch-standard `Request`. */
    raw: Request;
  };
}

/**
 * Adapts {@link createChatHandler} to a Hono route handler.
 *
 * @typeParam Ctx - Request context returned by `authorize`.
 * @param opts - Same options as {@link createChatHandler}.
 * @returns A route handler that forwards `c.req.raw` to the Chat Handler.
 * @remarks Structural: Hono is not a dependency. Throws the same `TypeError` and `RangeError` as
 * {@link createChatHandler}.
 * @example
 * ```ts
 * import { createHonoChatRoute } from "@pelen/kit/chat/server";
 * import type { HonoLikeContext } from "@pelen/kit/chat/server";
 * import type { Router } from "@pelen/kit/ai";
 *
 * declare const router: Router;
 * declare const app: {
 *   post(path: string, handler: (c: HonoLikeContext) => Promise<Response>): void;
 * };
 *
 * app.post("/api/chat", createHonoChatRoute({ router, system: "You are a helpful assistant." }));
 * ```
 */
export function createHonoChatRoute<Ctx = undefined>(
  opts: CreateChatHandlerOptions<Ctx>,
): (c: HonoLikeContext) => Promise<Response> {
  const handler = createChatHandler(opts);
  return (c) => handler(c.req.raw);
}
