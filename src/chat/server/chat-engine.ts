import type { AgentDefinition } from "../../ai/agents/define-agent.js";
import { runInputGuardrails, type GuardrailVerdict } from "../../ai/agents/guardrails.js";
import type { Route, RouteLadder, Router } from "../../ai/types.js";
import type { UsageAttribution } from "../../ai/usage/types.js";
import { safeAttachmentUrl } from "../attachment-url.js";
import type {
  ChatEvent,
  ChatRequest,
  ChatSessionSummary,
  UiMessage,
} from "../protocol.js";
import { initialChatState, reduceChat } from "../reducer.js";
import { cloneChatRoute, mergeChatUsage } from "../usage-aggregation.js";
import {
  adaptChatTools,
  resolveAgentRoute,
  resolveAgentSystemPrompt,
  type ChatToolLike,
} from "./agent-adapter.js";
import type { AiChatRouting } from "./ai-settings-service.js";
import { createCustomPartEmitter } from "./custom-emitter.js";
import { SAFE_CHAT_ERROR_MESSAGES, sanitizeChatError, toChatError, type SafeChatError } from "./error-map.js";
import { storedToUiMessages } from "./message-mapper.js";
import type { RouterStreamAdapter } from "./router-adapter.js";
import {
  memorySessionControls,
  memorySessionStore,
  type MemorySessionPin,
} from "./stores/memory.js";
import { isAbortError, runToolLoopInternal } from "./tool-loop.js";
import {
  ChatSessionNotFoundError,
  type ChatSessionStore,
  type ChatTool,
  type OnChatTurnStart,
  type StoredChatMessage,
} from "./types.js";

type MaybePromise<T> = T | Promise<T>;

/**
 * Reason a {@link ChatEngine} refuses to start a chat turn.
 *
 * `"invalid_request"`, `"too_long"` and `"nothing_to_regenerate"` carry status `400`,
 * `"not_found"` `404`, `"busy"` and `"superseded"` `409`, and `"internal"` `500`.
 */
export type ChatEngineErrorCode =
  | "invalid_request"
  | "too_long"
  | "not_found"
  | "nothing_to_regenerate"
  | "busy"
  | "superseded"
  | "internal";

/**
 * Error a {@link ChatEngine} raises when a chat turn cannot start.
 *
 * @remarks {@link createChatHandler} turns it into a JSON `{ error }` response with
 * {@link ChatEngineError.status}; the message is always the client-safe
 * {@link ChatEngineError.safeError} message.
 */
export class ChatEngineError extends Error {
  /** Machine-readable reason the turn was refused. */
  readonly code: ChatEngineErrorCode;
  /** HTTP status a transport should answer with. */
  readonly status: 400 | 404 | 409 | 500;
  /** Client-safe error payload to send instead of the raw error. */
  readonly safeError: SafeChatError;

  /**
   * Creates the error for a refused chat turn.
   * @param code - Machine-readable refusal reason.
   * @param status - HTTP status for transports.
   * @param safeError - Client-safe payload; its message becomes the error message.
   */
  constructor(
    code: ChatEngineErrorCode,
    status: 400 | 404 | 409 | 500,
    safeError: SafeChatError,
  ) {
    super(safeError.message);
    this.name = "ChatEngineError";
    this.code = code;
    this.status = status;
    this.safeError = safeError;
  }
}

/**
 * Options for {@link createChatEngine}.
 *
 * @typeParam Ctx - Request context resolved by the transport (for example `{ userId }`).
 */
export interface CreateChatEngineOptions<Ctx = undefined> {
  /** Router that serves every model turn. */
  router: Router;
  /**
   * Declarative Agent Definition supplying the default system prompt, tools, guardrails, route and `maxToolSteps`.
   * @default undefined — no guardrails run; `system`, `tools` and `route` come from these options only.
   */
  agent?: AgentDefinition<Ctx>;
  /**
   * Chat Session Store that persists sessions.
   *
   * When `Ctx` is an object (e.g. `{ userId }`), pass an explicit `store` (such as
   * `memorySessionStore({ principal: (ctx) => ctx.userId })`) so sessions stay isolated per principal.
   * @default undefined — a per-engine `memorySessionStore()` is created.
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
   * Host hook for publishing Custom Parts after `session` and before the first `status`.
   * Return a synchronous cleanup callback to release resources at the end of the turn.
   *
   * @default undefined — no host hook runs.
   */
  onTurnStart?: OnChatTurnStart<Ctx>;
  /**
   * Maximum Tool Loop rounds per request; must be a non-negative integer.
   * @default 8 — or `agent.maxToolSteps` when the agent sets it.
   */
  maxToolSteps?: number;
  /** Returns a Pinned Route for this request, or nothing to continue to routing settings. */
  route?: (ctx: Ctx) => MaybePromise<Route | null | undefined>;
  /**
   * Resolves the principal's Model Override or Ladder Override once per turn when no Route is pinned.
   * @default undefined — turns without a pinned Route use the deployment Ladder.
   */
  resolveRouting?: (ctx: Ctx) => MaybePromise<AiChatRouting>;
  /**
   * Usage Attribution recorded for every Router call in a turn, or a resolver called once per
   * turn after the session ID is known.
   * @default undefined — merges `agent.usageAttribution` with `{ sessionId }` when set, otherwise `{ scope: "chat", sessionId }`.
   */
  usageAttribution?:
    | UsageAttribution
    | ((ctx: Ctx, info: { sessionId: string }) => MaybePromise<UsageAttribution | undefined>);
  /**
   * Maximum user message length in characters.
   * @default 32000
   */
  maxMessageChars?: number;
  /** Router Stream Adapter seam for tests and custom routing; defaults to {@link defaultRouterStreamAdapter}. */
  streamAdapter?: RouterStreamAdapter;
  /**
   * Called to mint message ids; defaults to `crypto.randomUUID()` with a timestamp fallback.
   *
   * Session ids come from the Chat Session Store; configure them there (for example
   * `memorySessionStore({ idFactory })`).
   */
  idFactory?: () => string;
  /** Custom mapping to client-safe errors; the result is still sanitized. */
  mapError?: (err: unknown) => SafeChatError;
  /** Receives the original (unsanitized) error for server-side logging. */
  onError?: (err: unknown, ctx: Ctx) => void;
  /** Clock used for message timestamps; defaults to `Date.now`. */
  now?: () => number;
}

/**
 * Transport-neutral Chat Engine shared by the Chat Handler and tRPC routers.
 *
 * Give {@link createChatSessionsHandler} the same `store` as the engine so session lists,
 * loads and deletes see the same Chat Sessions.
 *
 * @typeParam Ctx - Request context that scopes sessions to a principal.
 */
export interface ChatEngine<Ctx = undefined> {
  /**
   * Streams one chat turn as Chat Events, persisting the user message and the produced replies.
   *
   * The engine yields `error` for runtime failures and `aborted` when it detects cancellation
   * or session deletion. Closing the generator early requests cancellation and waits for the
   * running turn to settle.
   * @param ctx - Request context that scopes the Chat Session.
   * @param request - User message or regeneration request.
   * @param signal - Optional cancellation signal for the turn.
   * @returns An async generator yielding Chat Events, including host and tool Custom Parts.
   * @throws {@link ChatEngineError} Rejects on the first iteration, before any event, with `code`
   * `"invalid_request"` when a non-`regenerate` message is empty without attachments, or an attachment URL is unsafe,
   * `"too_long"` when the message exceeds `maxMessageChars`, `"nothing_to_regenerate"` when
   * `regenerate` is set without a `sessionId` or the session has no user message, `"not_found"` when
   * the session is unknown or foreign, `"busy"` when the session already streams a turn,
   * `"superseded"` when `regenerate` names a `clientMessageId` that is no longer the latest user
   * message, and `"internal"` when an input guardrail, the store or the prompt, tool or route
   * resolvers throw during setup (the original error goes to `onError`).
   * @remarks An input guardrail that blocks the message does not throw: the turn yields a single
   * `error` event instead.
   */
  streamTurn(
    ctx: Ctx,
    request: ChatRequest,
    signal?: AbortSignal,
  ): AsyncGenerator<ChatEvent, void, void>;
  /** Lists the principal's session summaries, most recently updated first. */
  listSessions(ctx: Ctx): Promise<ChatSessionSummary[]>;
  /**
   * Loads the transcript using {@link storedToUiMessages} to restore ordered display snapshots.
   * @param ctx - Request context that scopes the Chat Session.
   * @param id - Session ID to load.
   * @returns Resolves to the session ID and messages, or `null` for an unknown or foreign session.
   */
  getSession(ctx: Ctx, id: string): Promise<{ id: string; messages: UiMessage[] } | null>;
  /** Deletes a session and aborts its in-flight turn; resolves to `false` when it is unknown or foreign. */
  deleteSession(ctx: Ctx, id: string): Promise<boolean>;
}

/** Internal coordination seam allowing `createChatHandler` to return HTTP status codes before SSE starts. */
export interface PreparedChatTurn {
  run(emit: (event: ChatEvent) => void, signal: AbortSignal): Promise<void>;
  release(): void;
}

interface ChatEngineControls<Ctx> {
  prepareTurn(ctx: Ctx, request: ChatRequest, signal?: AbortSignal): Promise<PreparedChatTurn>;
}

interface ActiveTurnEntry {
  controller: AbortController;
  deleted: boolean;
  pin?: MemorySessionPin;
}

interface ActiveTurnLock {
  readonly scope: string | symbol;
  readonly sessionId: string;
  readonly entry: ActiveTurnEntry;
  release(): void;
}

interface ResolvedTurnConfig<Ctx> {
  ctx: Ctx;
  chatRequest: ChatRequest;
  sessionId: string;
  history: StoredChatMessage[];
  system: string | undefined;
  tools: readonly ChatTool<Ctx>[];
  route: Route | undefined;
  ladder?: RouteLadder;
  attribution: UsageAttribution;
  keepCount: number;
  reuseLatestUser: boolean;
  lock: ActiveTurnLock;
}

const engineControls = new WeakMap<object, ChatEngineControls<unknown>>();

export function chatEngineControls<Ctx>(
  engine: ChatEngine<Ctx>,
): ChatEngineControls<Ctx> | undefined {
  return engineControls.get(engine) as ChatEngineControls<Ctx> | undefined;
}

const DEFAULT_MAX_MESSAGE_CHARS = 32_000;
const DEFAULT_MAX_TOOL_STEPS = 8;
const DEFAULT_LOCK_SCOPE = Symbol("pelen.default-lock");
const SESSION_DELETED_REASON = new DOMException("Chat session deleted.", "AbortError");

const ENGINE_MESSAGES = {
  invalidRequest: "Invalid chat request.",
  tooLong: "Message is too long.",
  notFound: "Chat session not found.",
  nothingToRegenerate: "There is no message to regenerate.",
  busy: "A chat turn is already in progress for this session.",
  superseded: "Cannot regenerate a superseded message.",
} as const;

function defaultId(): string {
  const cryptoApi = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (cryptoApi?.randomUUID) {
    return cryptoApi.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function internalError(): SafeChatError {
  return { code: "internal", message: SAFE_CHAT_ERROR_MESSAGES.internal, retryable: false };
}

function findLastUserIndex(history: readonly StoredChatMessage[]): number {
  for (let i = history.length - 1; i >= 0; i -= 1) {
    if (history[i]?.role === "user") {
      return i;
    }
  }
  return -1;
}

function validateChatRequest(chatRequest: ChatRequest, maxMessageChars: number): void {
  const regenerate = chatRequest.regenerate === true;
  if (chatRequest.message.content.length > maxMessageChars) {
    throw new ChatEngineError("too_long", 400, {
      code: "bad_request",
      message: ENGINE_MESSAGES.tooLong,
      retryable: false,
    });
  }
  if (
    !regenerate &&
    chatRequest.message.content.trim().length === 0 &&
    (chatRequest.message.attachments ?? []).length === 0
  ) {
    throw new ChatEngineError("invalid_request", 400, {
      code: "bad_request",
      message: ENGINE_MESSAGES.invalidRequest,
      retryable: false,
    });
  }
  if (regenerate && chatRequest.sessionId === undefined) {
    throw new ChatEngineError("nothing_to_regenerate", 400, {
      code: "bad_request",
      message: ENGINE_MESSAGES.nothingToRegenerate,
      retryable: false,
    });
  }
  for (const attachment of chatRequest.message.attachments ?? []) {
    if (
      attachment.url !== undefined &&
      safeAttachmentUrl(attachment.url, attachment.mimeType) === null
    ) {
      throw new ChatEngineError("invalid_request", 400, {
        code: "bad_request",
        message: ENGINE_MESSAGES.invalidRequest,
        retryable: false,
      });
    }
  }
}

function resolveHistoryCursor(
  history: readonly StoredChatMessage[],
  chatRequest: ChatRequest,
): { keepCount: number; reuseLatestUser: boolean } {
  if (chatRequest.regenerate === true) {
    const lastUser = findLastUserIndex(history);
    if (lastUser === -1) {
      throw new ChatEngineError("nothing_to_regenerate", 400, {
        code: "bad_request",
        message: ENGINE_MESSAGES.nothingToRegenerate,
        retryable: false,
      });
    }
    const latestUser = history[lastUser]!;
    if (
      chatRequest.clientMessageId !== undefined &&
      latestUser.clientMessageId !== chatRequest.clientMessageId &&
      latestUser.id !== chatRequest.clientMessageId
    ) {
      throw new ChatEngineError("superseded", 409, {
        code: "bad_request",
        message: ENGINE_MESSAGES.superseded,
        retryable: false,
      });
    }
    return { keepCount: lastUser + 1, reuseLatestUser: false };
  }

  if (chatRequest.clientMessageId !== undefined) {
    const lastUser = findLastUserIndex(history);
    if (lastUser !== -1 && history[lastUser]?.clientMessageId === chatRequest.clientMessageId) {
      return { keepCount: lastUser + 1, reuseLatestUser: true };
    }
  }

  return { keepCount: history.length, reuseLatestUser: false };
}

function linkAbortSignals(
  a: AbortSignal,
  b: AbortSignal,
): { signal: AbortSignal; dispose(): void } {
  const controller = new AbortController();
  const forward = (source: AbortSignal): void => {
    if (!controller.signal.aborted) {
      controller.abort(source.reason);
    }
  };
  const onA = (): void => forward(a);
  const onB = (): void => forward(b);

  if (a.aborted) {
    onA();
  } else {
    a.addEventListener("abort", onA, { once: true });
  }
  if (b.aborted) {
    onB();
  } else {
    b.addEventListener("abort", onB, { once: true });
  }

  return {
    signal: controller.signal,
    dispose() {
      a.removeEventListener("abort", onA);
      b.removeEventListener("abort", onB);
    },
  };
}

/**
 * Creates a transport-neutral Chat Engine.
 *
 * The engine manages principal-scoped Chat Sessions, allows one active turn per session,
 * persists messages through the Chat Session Store and runs the bounded Tool Loop over a
 * Router. Share one engine between {@link createChatHandler} and tRPC routers so they share
 * session locks, and give {@link createChatSessionsHandler} the same `store` as the engine.
 *
 * For turns with Custom Parts, the engine saves the ordered display snapshot on the
 * first assistant row. On cancellation or failure it attempts to append available
 * partial rows or a Custom Part snapshot unless the session is gone or it already
 * attempted the final append. A blocked output or a throwing `onTurnStart` hook
 * ends the turn without saving assistant rows from that turn.
 *
 * @typeParam Ctx - Request context that scopes sessions to a principal.
 * @param opts - Router, store, prompt, tools and limits.
 * @returns A {@link ChatEngine}.
 * @remarks Server-only. Throws a `RangeError` when the effective `maxToolSteps` is not a
 * non-negative integer. The engine reports non-abort Router failures to `onError` and emits
 * a sanitized `error` event. A thrown or rejected `execute` becomes a `tool_result` with
 * `ok: false` and a fixed message. The loop can continue without reporting that exception
 * to `onError`. Custom error mappers and Guardrail reasons must supply client-safe text.
 * @example
 * ```ts
 * import { createChatEngine, memorySessionStore } from "@pelen/kit/chat/server";
 * import type { Router } from "@pelen/kit/ai";
 *
 * declare const router: Router;
 *
 * const engine = createChatEngine<{ userId: string }>({
 *   router,
 *   store: memorySessionStore({ principal: (ctx) => ctx.userId }),
 *   system: "You are a helpful assistant.",
 *   maxToolSteps: 4,
 *   onTurnStart({ emitCustomPart }) {
 *     emitCustomPart({ type: "custom", id: "job", kind: "app.status", data: "Started" });
 *   },
 * });
 *
 * const ctx = { userId: "user-1" };
 * for await (const event of engine.streamTurn(ctx, { message: { content: "Hello!" } })) {
 *   if (event.type === "delta") process.stdout.write(event.text);
 * }
 * ```
 */
export function createChatEngine<Ctx = undefined>(
  opts: CreateChatEngineOptions<Ctx>,
): ChatEngine<Ctx> {
  const store = opts.store ?? memorySessionStore<Ctx>();
  const memory = memorySessionControls(store);
  const newId = opts.idFactory ?? defaultId;
  const now = opts.now ?? Date.now;
  const maxMessageChars = opts.maxMessageChars ?? DEFAULT_MAX_MESSAGE_CHARS;
  const maxToolSteps = opts.maxToolSteps ?? opts.agent?.maxToolSteps ?? DEFAULT_MAX_TOOL_STEPS;
  if (!Number.isInteger(maxToolSteps) || maxToolSteps < 0) {
    throw new RangeError("maxToolSteps must be a non-negative integer");
  }

  /** Active turns keyed by principal scope and session ID; at most one turn mutates a session. */
  const activeSessions = new Map<string | symbol, Map<string, ActiveTurnEntry>>();
  let unsubscribeMemoryDelete: (() => void) | undefined;

  const lockScopeOf = (ctx: Ctx): string | symbol =>
    typeof store.principal === "function" ? store.principal(ctx) : DEFAULT_LOCK_SCOPE;

  const reportError = (err: unknown, ctx: Ctx): void => {
    try {
      opts.onError?.(err, ctx);
    } catch {
      // A failing logger must never break the turn.
    }
  };

  const safeError = (err: unknown): SafeChatError => {
    try {
      return sanitizeChatError((opts.mapError ?? toChatError)(err));
    } catch {
      return internalError();
    }
  };

  function detachActiveEntry(scope: string | symbol, id: string, entry: ActiveTurnEntry): void {
    const bucket = activeSessions.get(scope);
    if (bucket?.get(id) === entry) {
      bucket.delete(id);
      if (bucket.size === 0) {
        activeSessions.delete(scope);
      }
    }
    if (activeSessions.size === 0 && unsubscribeMemoryDelete !== undefined) {
      unsubscribeMemoryDelete();
      unsubscribeMemoryDelete = undefined;
    }
  }

  function abortActiveTurn(
    scope: string | symbol,
    id: string,
    expectedEntry?: ActiveTurnEntry,
  ): void {
    const entry = activeSessions.get(scope)?.get(id);
    if (entry === undefined || (expectedEntry !== undefined && entry !== expectedEntry)) {
      return;
    }
    entry.deleted = true;
    detachActiveEntry(scope, id, entry);
    if (!entry.controller.signal.aborted) {
      entry.controller.abort(SESSION_DELETED_REASON);
    }
  }

  function acquireSession(scope: string | symbol, id: string): ActiveTurnLock | null {
    let bucket = activeSessions.get(scope);
    if (bucket?.has(id)) {
      return null;
    }
    if (bucket === undefined) {
      bucket = new Map();
      activeSessions.set(scope, bucket);
    }
    const pin = memory?.pin(scope, id);
    const entry: ActiveTurnEntry = {
      controller: new AbortController(),
      deleted: false,
      ...(pin !== undefined ? { pin } : {}),
    };
    bucket.set(id, entry);
    if (unsubscribeMemoryDelete === undefined && memory !== undefined) {
      unsubscribeMemoryDelete = memory.onDelete((deletedScope, deletedId) => {
        abortActiveTurn(deletedScope, deletedId);
      });
    }

    let released = false;
    return {
      scope,
      sessionId: id,
      entry,
      release() {
        if (released) {
          return;
        }
        released = true;
        detachActiveEntry(scope, id, entry);
        if (entry.pin !== undefined) {
          memory?.unpin(scope, id, entry.pin);
        }
      },
    };
  }

  async function resolveSessionAndConfig(
    ctx: Ctx,
    chatRequest: ChatRequest,
  ): Promise<Omit<ResolvedTurnConfig<Ctx>, "keepCount" | "reuseLatestUser">> {
    let lock: ActiveTurnLock | undefined;
    try {
      let sessionId: string;
      let history: StoredChatMessage[];

      if (chatRequest.sessionId !== undefined) {
        const requestedId = chatRequest.sessionId;
        const scope = lockScopeOf(ctx);
        const acquired = acquireSession(scope, requestedId);
        if (acquired === null) {
          // Only reveal the in-flight turn to a principal that can see the session.
          const visible = await store.load(ctx, requestedId);
          if (visible === null) {
            throw new ChatEngineError("not_found", 404, {
              code: "bad_request",
              message: ENGINE_MESSAGES.notFound,
              retryable: false,
            });
          }
          throw new ChatEngineError("busy", 409, {
            code: "bad_request",
            message: ENGINE_MESSAGES.busy,
            retryable: true,
          });
        }
        lock = acquired;
        const loaded = await store.load(ctx, requestedId);
        if (loaded === null) {
          throw new ChatEngineError("not_found", 404, {
            code: "bad_request",
            message: ENGINE_MESSAGES.notFound,
            retryable: false,
          });
        }
        sessionId = requestedId;
        history = loaded;
      } else {
        const scope = lockScopeOf(ctx);
        // For the memory store, create and pin without an await between them.
        sessionId = memory?.create(scope) ?? (await store.create(ctx)).id;
        const acquired = acquireSession(scope, sessionId);
        if (acquired === null) {
          throw new ChatEngineError("busy", 409, {
            code: "bad_request",
            message: ENGINE_MESSAGES.busy,
            retryable: true,
          });
        }
        lock = acquired;
        history = [];
      }

      const system =
        opts.system !== undefined
          ? typeof opts.system === "function"
            ? await opts.system(ctx)
            : opts.system
          : opts.agent !== undefined
            ? await resolveAgentSystemPrompt(opts.agent, ctx)
            : undefined;
      const rawTools =
        opts.tools !== undefined
          ? typeof opts.tools === "function"
            ? await opts.tools(ctx)
            : opts.tools
          : (opts.agent?.tools ?? []);
      const tools = adaptChatTools(rawTools);
      let route =
        opts.route !== undefined
          ? (await opts.route(ctx)) ?? undefined
          : opts.agent !== undefined
            ? await resolveAgentRoute(opts.agent, ctx)
            : undefined;

      let ladder: RouteLadder | undefined;
      if (route === undefined && opts.resolveRouting !== undefined) {
        const routing = await opts.resolveRouting(ctx);
        route = routing.override;
        if (route === undefined) ladder = routing.ladder;
      }

      const explicitAttribution =
        opts.usageAttribution !== undefined
          ? typeof opts.usageAttribution === "function"
            ? await opts.usageAttribution(ctx, { sessionId })
            : opts.usageAttribution
          : undefined;
      const attribution: UsageAttribution =
        explicitAttribution !== undefined
          ? explicitAttribution
          : opts.agent?.usageAttribution !== undefined
            ? { ...opts.agent.usageAttribution, sessionId }
            : { scope: "chat", sessionId };

      return { ctx, chatRequest, sessionId, history, system, tools, route, ladder, attribution, lock };
    } catch (err) {
      lock?.release();
      if (err instanceof ChatEngineError) {
        throw err;
      }
      reportError(err, ctx);
      throw new ChatEngineError("internal", 500, internalError());
    }
  }

  async function executeTurn(
    turn: ResolvedTurnConfig<Ctx>,
    emit: (event: ChatEvent) => void,
    runSignal: AbortSignal,
  ): Promise<void> {
    const {
      ctx,
      chatRequest,
      sessionId,
      history,
      system,
      tools,
      route,
      ladder,
      attribution,
      keepCount,
      reuseLatestUser,
      lock,
    } = turn;
    const { entry } = lock;
    const linked = linkAbortSignals(runSignal, entry.controller.signal);
    const turnSignal = linked.signal;
    const produced: StoredChatMessage[] = [];
    let persistenceAttempted = false;
    let accepting = false;
    let sawCustom = false;
    let cleanup: (() => void) | undefined;
    let flushDisplay: () => void = () => {};
    let projection = initialChatState();

    function rowsForPersistence(
      terminal: ChatEvent,
      rows: readonly StoredChatMessage[],
    ): readonly StoredChatMessage[] {
      accepting = false;
      const completedUsage =
        terminal.type === "done" ? mergeChatUsage(undefined, terminal.usage) : undefined;
      const completedRoute =
        terminal.type === "done" ? cloneChatRoute(terminal.route) : undefined;
      const accounting = {
        ...(completedUsage !== undefined ? { usage: completedUsage } : {}),
        ...(completedRoute !== undefined ? { route: completedRoute } : {}),
      };
      const hasAccounting = completedUsage !== undefined || completedRoute !== undefined;

      if (!sawCustom) {
        if (!hasAccounting) {
          return rows;
        }
        const firstAssistant = rows.findIndex((row) => row.role === "assistant");
        if (firstAssistant === -1) {
          return rows;
        }
        const persisted = [...rows];
        persisted[firstAssistant] = { ...rows[firstAssistant]!, ...accounting };
        return persisted;
      }

      const assistant = reduceChat(projection, terminal).messages[0]!;
      const displayParts = assistant.parts;
      const firstAssistant = rows.findIndex((row) => row.role === "assistant");
      if (firstAssistant === -1) {
        return [
          ...rows,
          {
            id: assistant.id,
            role: "assistant",
            content: "",
            createdAt: now(),
            displayParts,
            ...accounting,
          },
        ];
      }
      const persisted = [...rows];
      persisted[firstAssistant] = {
        ...rows[firstAssistant]!,
        id: assistant.id,
        displayParts,
        ...accounting,
      };
      return persisted;
    }

    function emitLoopEvent(event: ChatEvent): void {
      switch (event.type) {
        case "delta":
        case "reasoning":
        case "tool_call":
        case "tool_result":
        case "media":
          projection = reduceChat(projection, event);
          break;
        case "error":
          // A blocked output ends the stream without persisting assistant rows.
          accepting = false;
          break;
      }
      emit(event);
    }

    try {
      if (entry.deleted || turnSignal.aborted) {
        // The client left or the session was deleted before anything was persisted.
        emit({ type: "aborted" });
        return;
      }

      const messageId = newId();
      let messages: StoredChatMessage[];
      if (chatRequest.regenerate === true || reuseLatestUser) {
        if (keepCount < history.length) {
          await store.truncate(ctx, sessionId, keepCount);
        }
        messages = history.slice(0, keepCount);
      } else {
        const userMessage: StoredChatMessage = {
          id: newId(),
          role: "user",
          content: chatRequest.message.content,
          createdAt: now(),
          ...(chatRequest.clientMessageId !== undefined
            ? { clientMessageId: chatRequest.clientMessageId }
            : {}),
          ...(chatRequest.message.attachments !== undefined
            ? { attachments: chatRequest.message.attachments }
            : {}),
        };
        await store.append(ctx, sessionId, [userMessage]);
        messages = [...history, userMessage];
      }

      if (entry.deleted || turnSignal.aborted) {
        emit({ type: "aborted" });
        return;
      }

      const sessionEvent: ChatEvent = { type: "session", sessionId, messageId };
      projection = reduceChat(projection, sessionEvent);
      accepting = true;
      const emitCustomPart = createCustomPartEmitter(
        () => accepting && !entry.deleted && !turnSignal.aborted,
        (event) => {
          projection = reduceChat(projection, event);
          sawCustom = true;
          emit(event);
        },
        () => flushDisplay(),
      );
      emit(sessionEvent);
      try {
        const maybeCleanup = opts.onTurnStart?.({
          ctx,
          request: chatRequest,
          sessionId,
          messageId,
          signal: turnSignal,
          emitCustomPart,
        });
        if (typeof maybeCleanup === "function") {
          cleanup = maybeCleanup;
        }
      } catch (err) {
        accepting = false;
        reportError(err, ctx);
        emit({ type: "error", ...internalError() });
        return;
      }
      turnSignal.throwIfAborted();
      emit({ type: "status", phase: "thinking", label: "Thinking…" });

      const toolGuardrails = opts.agent?.guardrails.tool;
      const outputGuardrails = opts.agent?.guardrails.output;
      const modelHistory = messages.filter(
        (row) =>
          !(
            row.role === "assistant" &&
            row.displayParts !== undefined &&
            !row.content &&
            !row.toolCalls?.length &&
            !row.media?.length
          ),
      );
      const result = await runToolLoopInternal<Ctx>(
        {
          router: opts.router,
          ...(opts.streamAdapter !== undefined ? { adapter: opts.streamAdapter } : {}),
          ctx,
          messages: modelHistory,
          ...(system !== undefined ? { system } : {}),
          tools,
          ...(toolGuardrails !== undefined && toolGuardrails.length > 0 ? { toolGuardrails } : {}),
          ...(outputGuardrails !== undefined && outputGuardrails.length > 0
            ? { outputGuardrails }
            : {}),
          ...(route !== undefined ? { route } : {}),
          ...(ladder !== undefined ? { ladder } : {}),
          attribution,
          maxToolSteps,
          signal: turnSignal,
          emit: emitLoopEvent,
          newId,
          now,
          assistantMessageId: messageId,
          produced,
        },
        {
          emitCustomPart,
          setDisplayFlush(flush) {
            flushDisplay = flush;
          },
        },
      );

      if (result.blocked === true) {
        return;
      }

      turnSignal.throwIfAborted();

      const done: ChatEvent = {
        type: "done",
        finishReason: result.finishReason,
        ...(result.route !== undefined ? { route: result.route } : {}),
        ...(result.usage !== undefined ? { usage: result.usage } : {}),
      };
      const rows = rowsForPersistence(done, result.produced);
      if (!entry.deleted && rows.length > 0) {
        persistenceAttempted = true;
        await store.append(ctx, sessionId, rows);
      }
      emit(entry.deleted ? { type: "aborted" } : done);
    } catch (err) {
      accepting = false;
      const deletedOrNotFound =
        entry.deleted || (!turnSignal.aborted && err instanceof ChatSessionNotFoundError);
      const terminal: ChatEvent =
        deletedOrNotFound || turnSignal.aborted || isAbortError(err)
          ? { type: "aborted" }
          : { type: "error", ...safeError(err) };
      if (!deletedOrNotFound && !persistenceAttempted) {
        try {
          const rows = rowsForPersistence(terminal, produced);
          if (!entry.deleted && rows.length > 0) {
            await store.append(ctx, sessionId, rows);
          }
        } catch (storeErr) {
          if (!entry.deleted && !(storeErr instanceof ChatSessionNotFoundError)) {
            reportError(storeErr, ctx);
          }
        }
      }
      if (entry.deleted || turnSignal.aborted) {
        emit({ type: "aborted" });
      } else {
        if (terminal.type === "error") {
          reportError(err, ctx);
        }
        emit(terminal);
      }
    } finally {
      accepting = false;
      try {
        cleanup?.();
      } catch {
        // A failing cleanup must never prevent session release.
      }
      linked.dispose();
      lock.release();
    }
  }

  async function prepareTurn(
    ctx: Ctx,
    chatRequest: ChatRequest,
    signal?: AbortSignal,
  ): Promise<PreparedChatTurn> {
    validateChatRequest(chatRequest, maxMessageChars);

    // An already-aborted turn must never touch persistence (no create, truncate, or append).
    if (signal?.aborted) {
      return {
        async run(emit) {
          emit({ type: "aborted" });
        },
        release() {},
      };
    }

    let effectiveRequest = chatRequest;
    const inputGuardrails = opts.agent?.guardrails.input ?? [];
    if (inputGuardrails.length > 0 && chatRequest.regenerate !== true) {
      let verdict: GuardrailVerdict<string>;
      try {
        verdict = await runInputGuardrails(inputGuardrails, chatRequest.message.content, ctx);
      } catch (err) {
        reportError(err, ctx);
        throw new ChatEngineError("internal", 500, internalError());
      }
      if (verdict.action === "block") {
        const safeErr = sanitizeChatError({
          code: "bad_request",
          message: verdict.reason,
          retryable: false,
        });
        return {
          async run(emit) {
            emit({ type: "error", ...safeErr });
          },
          release() {},
        };
      }
      if (verdict.action === "transform") {
        effectiveRequest = {
          ...chatRequest,
          message: { ...chatRequest.message, content: verdict.value },
        };
      }
    }

    const resolved = await resolveSessionAndConfig(ctx, effectiveRequest);
    let cursor: { keepCount: number; reuseLatestUser: boolean };
    try {
      cursor = resolveHistoryCursor(resolved.history, effectiveRequest);
    } catch (err) {
      resolved.lock.release();
      throw err;
    }

    const turnConfig: ResolvedTurnConfig<Ctx> = { ...resolved, ...cursor };
    return {
      release: resolved.lock.release,
      run: (emit, runSignal) => executeTurn(turnConfig, emit, runSignal),
    };
  }

  async function* streamTurn(
    ctx: Ctx,
    request: ChatRequest,
    signal?: AbortSignal,
  ): AsyncGenerator<ChatEvent, void, void> {
    const prepared = await prepareTurn(ctx, request, signal);
    const turnController = new AbortController();
    const onExternalAbort = (): void => {
      if (!turnController.signal.aborted) {
        turnController.abort(signal?.reason);
      }
    };
    if (signal !== undefined) {
      if (signal.aborted) {
        onExternalAbort();
      } else {
        signal.addEventListener("abort", onExternalAbort, { once: true });
      }
    }

    const queue: ChatEvent[] = [];
    let notify: (() => void) | null = null;
    let finished = false;

    const wake = (): void => {
      if (notify !== null) {
        const resolve = notify;
        notify = null;
        resolve();
      }
    };

    const push = (event: ChatEvent): void => {
      queue.push(event);
      wake();
    };

    const turnPromise = prepared
      .run(push, turnController.signal)
      .finally(() => {
        finished = true;
        wake();
      });

    try {
      while (true) {
        if (queue.length > 0) {
          yield queue.shift()!;
          continue;
        }
        if (finished) {
          break;
        }
        await new Promise<void>((resolve) => {
          notify = resolve;
        });
      }
    } finally {
      signal?.removeEventListener("abort", onExternalAbort);
      if (!finished && !turnController.signal.aborted) {
        turnController.abort();
      }
      await turnPromise;
      prepared.release();
    }
  }

  const engine: ChatEngine<Ctx> = {
    streamTurn,
    listSessions(ctx) {
      return store.list(ctx);
    },
    async getSession(ctx, id) {
      const stored = await store.load(ctx, id);
      if (stored === null) {
        return null;
      }
      return { id, messages: storedToUiMessages(stored) };
    },
    async deleteSession(ctx, id) {
      const scope = lockScopeOf(ctx);
      const entryBeforeDelete = activeSessions.get(scope)?.get(id);
      const deleted = await store.delete(ctx, id);
      if (deleted && memory === undefined && entryBeforeDelete !== undefined) {
        abortActiveTurn(scope, id, entryBeforeDelete);
      }
      return deleted;
    },
  };

  engineControls.set(engine, { prepareTurn } as ChatEngineControls<unknown>);
  return engine;
}
