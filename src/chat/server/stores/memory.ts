import type { ChatSessionSummary } from "../../protocol.js";
import { aggregateMessagesUsage } from "../../usage-aggregation.js";
import { ChatSessionNotFoundError, type ChatSessionStore, type StoredChatMessage } from "../types.js";

/**
 * Options for {@link memorySessionStore}.
 *
 * @typeParam Ctx - Request context passed to the store.
 */
export interface MemorySessionStoreOptions<Ctx> {
  /**
   * Maps a request context to the principal that owns sessions. Defaults to an internal
   * anonymous sentinel for `undefined`/`null` (isolated from any string principal such as
   * `"anonymous"`) and the context itself for non-empty strings; throws `TypeError` for
   * empty strings or non-string contexts. Pass this whenever `Ctx` is an object (e.g.
   * `(ctx) => ctx.userId`) so sessions stay isolated per user.
   */
  principal?: (ctx: Ctx) => string;
  /** Called to mint new session ids; defaults to `crypto.randomUUID()` with a timestamp fallback. */
  idFactory?: () => string;
  /**
   * Maximum sessions kept per principal; least recently updated sessions are evicted (floored, minimum `1`).
   * @default 100
   */
  maxSessions?: number;
  /**
   * Time source for `updatedAt`, in Unix epoch milliseconds.
   * @default () => Date.now() — reads the current time on each call, including after fake timers are installed.
   */
  now?: () => number;
}

interface MemorySession {
  messages: StoredChatMessage[];
  updatedAt: number;
  /** Explicit title supplied at creation; when absent the title is derived from messages. */
  title?: string;
  /** Active turn pins bound to this exact session instance. */
  pins: number;
}

type PrincipalKey = string | symbol;

/** Opaque pin handle scoped to a specific `MemorySession` object instance. */
export interface MemorySessionPin {
  release(): void;
}

export type MemorySessionDeleteListener = (scope: PrincipalKey, id: string) => void;

/** Internal coordination seam; custom stores keep the public ChatSessionStore contract. */
interface MemorySessionControls {
  create(scope: PrincipalKey): string;
  pin(scope: PrincipalKey, id: string): MemorySessionPin | undefined;
  unpin(scope: PrincipalKey, id: string, pin?: MemorySessionPin): void;
  onDelete(listener: MemorySessionDeleteListener): () => void;
}
const controls = new WeakMap<object, MemorySessionControls>();

export function memorySessionControls(store: object): MemorySessionControls | undefined {
  return controls.get(store);
}

const ANONYMOUS_PRINCIPAL = Symbol("pelen.anonymous");
const DEFAULT_MAX_SESSIONS = 100;
const TITLE_MAX_CHARS = 60;
const EMPTY_TITLE = "New chat";

function defaultPrincipal(ctx: unknown): PrincipalKey {
  if (ctx === undefined || ctx === null) {
    return ANONYMOUS_PRINCIPAL;
  }
  if (typeof ctx === "string") {
    if (ctx.length === 0) {
      throw new TypeError("memorySessionStore requires a non-empty string principal");
    }
    return ctx;
  }
  throw new TypeError(
    "memorySessionStore requires an explicit principal function for non-string contexts",
  );
}

function defaultId(): string {
  const cryptoApi = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (cryptoApi?.randomUUID) {
    return cryptoApi.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function title(messages: readonly StoredChatMessage[]): string {
  const first = messages.find((m) => m.role === "user");
  const text = first?.content.trim().replace(/\s+/g, " ") ?? "";
  if (text.length === 0) {
    return EMPTY_TITLE;
  }
  return text.length > TITLE_MAX_CHARS ? `${text.slice(0, TITLE_MAX_CHARS - 1)}…` : text;
}

/**
 * Creates an in-memory {@link ChatSessionStore} for development, tests and single-process servers.
 *
 * Sessions are scoped per principal and evicted least-recently-updated first once
 * {@link MemorySessionStoreOptions.maxSessions} is exceeded; sessions with an active turn are
 * never evicted mid-stream.
 *
 * @typeParam Ctx - Request context passed to handlers.
 * @param opts - Principal mapping, id factory, retention limit and time source.
 * @returns A store for {@link createChatHandler}, {@link createChatEngine} and {@link createChatSessionsHandler}.
 * @remarks Sessions are lost on restart and are not shared between processes. Store operations
 * reject with a `TypeError` when `Ctx` is an object and no `principal` is given, or when a string
 * context is empty.
 * @example
 * ```ts
 * import { memorySessionStore } from "@pelen/kit/chat/server";
 *
 * const store = memorySessionStore<{ userId: string }>({
 *   principal: (ctx) => ctx.userId,
 *   maxSessions: 50,
 *   now: () => Date.UTC(2026, 0, 1),
 * });
 * ```
 */
export function memorySessionStore<Ctx = undefined>(
  opts: MemorySessionStoreOptions<Ctx> = {},
): ChatSessionStore<Ctx> {
  const principalOf: (ctx: Ctx) => PrincipalKey = opts.principal ?? defaultPrincipal;
  const newId = opts.idFactory ?? defaultId;
  const now = opts.now ?? ((): number => Date.now());
  const maxSessions = Math.max(1, Math.floor(opts.maxSessions ?? DEFAULT_MAX_SESSIONS));
  const principals = new Map<PrincipalKey, Map<string, MemorySession>>();
  const deleteListeners = new Set<MemorySessionDeleteListener>();

  function evictIfNeeded(sessions: Map<string, MemorySession>, limit: number): void {
    while (sessions.size > limit) {
      let oldestId: string | undefined;
      for (const [id, session] of sessions) {
        if (session.pins === 0) {
          oldestId = id;
          break;
        }
      }
      if (oldestId === undefined) break; // Temporarily exceed the limit rather than lose an active turn.
      sessions.delete(oldestId);
    }
  }

  function createSession(scope: PrincipalKey, init?: { title?: string }): string {
    let sessions = principals.get(scope);
    if (sessions === undefined) {
      sessions = new Map();
      principals.set(scope, sessions);
    }
    let id = newId();
    while (sessions.has(id)) id = newId() + defaultId();
    evictIfNeeded(sessions, maxSessions - 1);
    sessions.set(id, {
      messages: [],
      updatedAt: now(),
      pins: 0,
      ...(init?.title !== undefined ? { title: init.title } : {}),
    });
    return id;
  }

  function sessionsOf(ctx: Ctx): Map<string, MemorySession> | undefined {
    return principals.get(principalOf(ctx));
  }

  function touch(sessions: Map<string, MemorySession>, id: string, session: MemorySession): void {
    session.updatedAt = now();
    sessions.delete(id);
    sessions.set(id, session);
  }

  function requireSession(ctx: Ctx, id: string): { sessions: Map<string, MemorySession>; session: MemorySession } {
    const sessions = sessionsOf(ctx);
    const session = sessions?.get(id);
    if (sessions === undefined || session === undefined) {
      throw new ChatSessionNotFoundError();
    }
    return { sessions, session };
  }

  const store: ChatSessionStore<Ctx> = {
    principal: principalOf,
    async create(ctx, init) {
      return { id: createSession(principalOf(ctx), init) };
    },
    async load(ctx, id) {
      const session = sessionsOf(ctx)?.get(id);
      return session === undefined ? null : structuredClone(session.messages);
    },
    async append(ctx, id, messages) {
      const { sessions, session } = requireSession(ctx, id);
      session.messages.push(...structuredClone([...messages]));
      touch(sessions, id, session);
    },
    async truncate(ctx, id, keepCount) {
      const { sessions, session } = requireSession(ctx, id);
      session.messages.length = Math.min(session.messages.length, Math.max(0, Math.floor(keepCount)));
      touch(sessions, id, session);
    },
    async list(ctx) {
      const sessions = sessionsOf(ctx);
      if (sessions === undefined) {
        return [];
      }
      const summaries: ChatSessionSummary[] = [];
      for (const [id, session] of sessions) {
        const usage = aggregateMessagesUsage(session.messages);
        summaries.push({
          id,
          title: session.title ?? title(session.messages),
          messageCount: session.messages.length,
          updatedAt: session.updatedAt,
          ...(usage !== undefined ? { usage } : {}),
        });
      }
      return summaries.reverse();
    },
    async delete(ctx, id) {
      const scope = principalOf(ctx);
      const sessions = principals.get(scope);
      if (sessions === undefined || !sessions.has(id)) {
        return false;
      }
      sessions.delete(id);
      if (sessions.size === 0) {
        principals.delete(scope);
      }
      for (const listener of [...deleteListeners]) {
        try {
          listener(scope, id);
        } catch {
          // A failing listener must never break session deletion.
        }
      }
      return true;
    },
  };
  controls.set(store, {
    create: createSession,
    pin(scope, id) {
      const session = principals.get(scope)?.get(id);
      if (session === undefined) {
        return undefined;
      }
      session.pins += 1;
      let released = false;
      return {
        release() {
          if (released) return;
          released = true;
          if (session.pins > 0) {
            session.pins -= 1;
          }
          const sessions = principals.get(scope);
          if (sessions !== undefined) {
            evictIfNeeded(sessions, maxSessions);
          }
        },
      };
    },
    unpin(scope, id, pin) {
      if (pin !== undefined) {
        pin.release();
        return;
      }
      const sessions = principals.get(scope);
      const session = sessions?.get(id);
      if (session !== undefined && session.pins > 0) {
        session.pins -= 1;
      }
      if (sessions !== undefined) {
        evictIfNeeded(sessions, maxSessions);
      }
    },
    onDelete(listener) {
      deleteListeners.add(listener);
      return () => {
        deleteListeners.delete(listener);
      };
    },
  });
  return store;
}
