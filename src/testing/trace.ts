import { PelenError, RoutesExhaustedError } from "../ai/errors.js";
import type {
  AttemptFailure,
  CatalogOptions,
  CompletionRequest,
  Cooldown,
  ErrorCode,
  FallbackEvent,
  Route,
  Router,
  RouterEvent,
  RouterHooks,
  StatusOptions,
  StreamEvent,
  StructuredRequest,
  ToolCall,
  Usage,
} from "../ai/types.js";
import type { RouterUsage, UsageQuery } from "../ai/usage/types.js";
import { PelenAssertionError, type PelenScriptError } from "./errors.js";

/** Why the Router skipped a route without calling its Transport. */
export type SkipReason = "unconfigured" | "cooldown" | "budget";

/** One entry of an Attempt Trace. `attempt` is the Router's 1-based attempt counter for the call. */
export type AttemptRecord =
  | {
      /** Route that completed the call. */
      readonly route: Route;
      readonly outcome: "succeeded";
      /** One-based attempt number, including Retries. */
      readonly attempt: number;
    }
  | {
      /** Route whose attempt failed. */
      readonly route: Route;
      readonly outcome: "failed";
      /** Error code for this attempt, before any Retry or Fallback. */
      readonly code: ErrorCode;
      /** One-based attempt number, or zero if the recorder missed the start event. */
      readonly attempt: number;
    }
  | {
      /** Route the Router bypassed without calling its Transport. */
      readonly route: Route;
      readonly outcome: "skipped";
      /** Reason the Route was unavailable. */
      readonly reason: SkipReason;
    };

/** Router method a trace belongs to. */
export type TracedMethod = "complete" | "stream" | "completeObject";

/** The Attempt Trace of one Router call. Every array getter returns a frozen copy. */
export interface CallTrace {
  /** 1-based id, unique per Attempt Recorder (0 for traces built from attempt lists). */
  readonly id: number;
  /** Router method. */
  readonly method: TracedMethod;
  /** Attempts, skips and the final success in order. */
  readonly attempts: readonly AttemptRecord[];
  /** Cooldowns the call set. */
  readonly cooldowns: readonly Cooldown[];
  /** Fallback hops the Router announced. */
  readonly fallbacks: readonly FallbackEvent[];
  /** Every Router event attributed to the call (including `cooldown-store-error`). */
  readonly events: readonly RouterEvent[];
  /** Recorder clock time when the call started. */
  readonly startedAt: number;
  /** `pending` until the call resolves, rejects, or its stream ends. */
  readonly status: "pending" | "succeeded" | "failed";
  /** Error code of a failed call. */
  readonly error?: {
    /** Final error code for the whole call, or `"internal"` for an unclassified error. */
    readonly code: ErrorCode;
  };
  /** `true` when the call overlapped another traced call, so events could not be attributed. */
  readonly concurrent: boolean;
}

/** Options for {@link attemptRecorder}. */
export interface AttemptRecorderOptions {
  /** User hooks to chain; they receive every event after the recorder. @default undefined */
  readonly hooks?: RouterHooks;
  /** Time source for `startedAt` and cooldown durations; pass the Test Clock's `now`. @default () => Date.now() */
  readonly now?: () => number;
}

/** Collects Router events into per-call Attempt Traces. */
export interface AttemptRecorder {
  /** Hooks to pass as `RouterConfig.hooks` (chains `options.hooks`). */
  readonly hooks: RouterHooks;
  /** Traces of every traced call, oldest first (a copy). */
  readonly calls: readonly CallTrace[];
  /** Events that arrived while zero or several traced calls were in flight (a copy). */
  readonly unattributed: readonly RouterEvent[];
  /**
   * Returns the most recent trace.
   * @returns The newest Call Trace.
   * @throws {@link PelenAssertionError} When no traced call has started yet.
   */
  last(): CallTrace;
  /** Forgets every trace and unattributed event. */
  clear(): void;
}

/** Everything a stream emitted, as returned by {@link collectStream}. */
export interface CollectedStream {
  /** Every event in order. */
  readonly events: readonly StreamEvent[];
  /** Concatenated `text-delta` text. */
  readonly text: string;
  /** Concatenated `reasoning-delta` text. */
  readonly reasoning: string;
  /** Every `tool-call` event's call. */
  readonly toolCalls: readonly ToolCall[];
  /** Route from the last `start` or `finish` event. */
  readonly route?: Route;
  /** The `finish` event, when the stream finished. */
  readonly finish?: Extract<StreamEvent, { type: "finish" }>;
  /** What the stream threw; present only when it failed. */
  readonly error?: unknown;
}

interface TraceState {
  readonly id: number;
  readonly method: TracedMethod;
  readonly startedAt: number;
  readonly synthetic: boolean;
  readonly attempts: AttemptRecord[];
  readonly cooldowns: Cooldown[];
  readonly cooldownSetAt: (number | undefined)[];
  readonly fallbacks: FallbackEvent[];
  readonly events: RouterEvent[];
  status: CallTrace["status"];
  error?: { readonly code: ErrorCode };
  concurrent: boolean;
  readonly overlaps: Set<TraceState>;
  pending?: { readonly route: Route; readonly attempt: number };
  view?: CallTrace;
}

interface RecorderInternals {
  readonly now: () => number;
  readonly calls: TraceState[];
  readonly unattributed: RouterEvent[];
  readonly inFlight: Set<TraceState>;
  nextId: number;
}

const states = new WeakMap<object, TraceState>();
const registry = new WeakMap<object, CallTrace>();
const recorders = new WeakMap<object, RecorderInternals>();

function copyRoute(route: Route): Route {
  return Object.freeze({ provider: route.provider, model: route.model });
}

function viewOf(state: TraceState): CallTrace {
  if (state.view !== undefined) return state.view;
  const view: CallTrace = Object.freeze({
    get id() {
      return state.id;
    },
    get method() {
      return state.method;
    },
    get attempts() {
      return Object.freeze([...state.attempts]);
    },
    get cooldowns() {
      return Object.freeze(state.cooldowns.map((cooldown) => ({ ...cooldown })));
    },
    get fallbacks() {
      return Object.freeze(state.fallbacks.map((event) => ({ ...event })));
    },
    get events() {
      return Object.freeze([...state.events]);
    },
    get startedAt() {
      return state.startedAt;
    },
    get status() {
      return state.status;
    },
    get error() {
      return state.error;
    },
    get concurrent() {
      return state.concurrent;
    },
  });
  states.set(view, state);
  state.view = view;
  return view;
}

function newState(id: number, method: TracedMethod, startedAt: number, synthetic: boolean): TraceState {
  return {
    id,
    method,
    startedAt,
    synthetic,
    attempts: [],
    cooldowns: [],
    cooldownSetAt: [],
    fallbacks: [],
    events: [],
    status: "pending",
    concurrent: false,
    overlaps: new Set(),
  };
}

function apply(state: TraceState, event: RouterEvent, at: number): void {
  state.events.push(event);
  switch (event.type) {
    case "attempt-start":
      state.pending = { route: copyRoute(event.route), attempt: event.attempt };
      return;
    case "attempt-failed":
      state.attempts.push(
        Object.freeze({ route: copyRoute(event.route), outcome: "failed", code: event.code, attempt: state.pending?.attempt ?? 0 }),
      );
      delete state.pending;
      return;
    case "route-skipped":
      state.attempts.push(Object.freeze({ route: copyRoute(event.route), outcome: "skipped", reason: event.reason }));
      return;
    case "cooldown-set":
      state.cooldowns.push(Object.freeze({ ...event.cooldown }));
      state.cooldownSetAt.push(at);
      return;
    case "fallback":
      state.fallbacks.push(Object.freeze({ ...event.event }));
      return;
    case "cooldown-store-error":
      return;
  }
}

function internalsOf(recorder: AttemptRecorder): RecorderInternals {
  const internals = typeof recorder === "object" && recorder !== null ? recorders.get(recorder) : undefined;
  if (internals === undefined) throw new TypeError("expected an AttemptRecorder created by attemptRecorder()");
  return internals;
}

function open(internals: RecorderInternals, method: TracedMethod): TraceState {
  const state = newState(internals.nextId++, method, internals.now(), false);
  internals.calls.push(state);
  viewOf(state);
  return state;
}

function enter(internals: RecorderInternals, state: TraceState): void {
  // Link only the entering call against those already in flight: each pair is linked exactly once.
  for (const other of internals.inFlight) {
    other.concurrent = state.concurrent = true;
    other.overlaps.add(state);
    state.overlaps.add(other);
  }
  internals.inFlight.add(state);
}

function succeed(internals: RecorderInternals, state: TraceState): void {
  if (state.status !== "pending") return;
  if (state.pending !== undefined) {
    state.attempts.push(Object.freeze({ route: state.pending.route, outcome: "succeeded", attempt: state.pending.attempt }));
    delete state.pending;
  }
  state.status = "succeeded";
  internals.inFlight.delete(state);
}

function failWith(internals: RecorderInternals, state: TraceState, error: unknown): void {
  if (state.status !== "pending") return;
  const code: ErrorCode = error instanceof PelenError ? error.code : "internal";
  if (state.pending !== undefined) {
    if (code !== "routes_exhausted") {
      state.attempts.push(Object.freeze({ route: state.pending.route, outcome: "failed", code, attempt: state.pending.attempt }));
    }
    delete state.pending;
  }
  state.status = "failed";
  state.error = Object.freeze({ code });
  internals.inFlight.delete(state);
}

/**
 * Associates a value with a trace so `expectRoutes(value)` can find it (internal).
 * @param value - A result, event, iterable or thrown error; primitives are ignored.
 * @param trace - The Call Trace.
 */
export function registerTrace(value: unknown, trace: CallTrace): void {
  if ((typeof value === "object" && value !== null) || typeof value === "function") registry.set(value, trace);
}

/**
 * Whether `value` is a Call Trace view (internal).
 * @param value - Any value.
 * @returns `true` for Call Traces.
 */
export function isCallTrace(value: unknown): value is CallTrace {
  return typeof value === "object" && value !== null && states.has(value);
}

/**
 * Looks up the trace registered for a value (internal).
 * @param value - Any value.
 * @returns The trace, the value itself when it is a trace, else `undefined`.
 */
export function traceOf(value: unknown): CallTrace | undefined {
  if ((typeof value !== "object" || value === null) && typeof value !== "function") return undefined;
  return registry.get(value) ?? (isCallTrace(value) ? value : undefined);
}

/**
 * Whether a trace was built from an attempt list rather than recorded (internal).
 * @param trace - Call Trace.
 * @returns `true` for synthetic traces.
 */
export function isSyntheticTrace(trace: CallTrace): boolean {
  return states.get(trace)?.synthetic ?? false;
}

/** A traced call that overlapped another, as reported by {@link overlappingCalls}. */
export interface OverlappingCall {
  /** Call id. */
  readonly id: number;
  /** Router method. */
  readonly method: TracedMethod;
  /** Current status; `pending` means the call (typically an undrained stream) is still open. */
  readonly status: CallTrace["status"];
}

/**
 * The calls that were in flight at the same time as `trace` (internal).
 * @param trace - Call Trace.
 * @returns Overlapping calls ordered by id; empty for synthetic or sequential traces.
 */
export function overlappingCalls(trace: CallTrace): readonly OverlappingCall[] {
  const state = states.get(trace);
  if (state === undefined) return [];
  return Object.freeze(
    [...state.overlaps]
      .sort((a, b) => a.id - b.id)
      .map((other) => Object.freeze({ id: other.id, method: other.method, status: other.status })),
  );
}

/**
 * Cooldown durations (`until` minus the recorder time when the cooldown was set), parallel to `trace.cooldowns` (internal).
 * @param trace - Call Trace.
 * @returns Milliseconds per cooldown, `undefined` when unknown.
 */
export function cooldownDurations(trace: CallTrace): readonly (number | undefined)[] {
  const state = states.get(trace);
  if (state === undefined) return [];
  return state.cooldowns.map((cooldown, index) => {
    const setAt = state.cooldownSetAt[index];
    return setAt === undefined ? undefined : cooldown.until - setAt;
  });
}

function isRoute(value: unknown): value is Route {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as Route).provider === "string" &&
    typeof (value as Route).model === "string"
  );
}

/** Options for {@link syntheticTrace}. */
export interface SyntheticTraceOptions {
  /**
   * Whether the list came from a `RoutesExhaustedError`, so a list without a success means the call
   * failed with `routes_exhausted`. A plain array carries no call outcome, so its failure has no error code.
   * @default true
   */
  readonly exhausted?: boolean;
}

/**
 * Builds a trace from `RoutesExhaustedError.attempts` or an `AttemptRecord` array (internal).
 * Failed entries without an attempt number are numbered sequentially.
 * @param entries - Attempt list.
 * @param options - Whether the list is a `RoutesExhaustedError`'s attempts.
 * @returns A synthetic trace, or `undefined` when an entry is malformed.
 */
export function syntheticTrace(
  entries: readonly (AttemptRecord | AttemptFailure)[],
  options: SyntheticTraceOptions = {},
): CallTrace | undefined {
  const state = newState(0, "complete", 0, true);
  let counter = 0;
  for (const entry of entries as readonly unknown[]) {
    if (typeof entry !== "object" || entry === null || !isRoute((entry as { route?: unknown }).route)) return undefined;
    const record = entry as Record<string, unknown> & { route: Route };
    if (record.outcome === "skipped" && typeof record.reason === "string") {
      state.attempts.push(Object.freeze({ route: copyRoute(record.route), outcome: "skipped", reason: record.reason as SkipReason }));
    } else if (record.outcome === "failed" && typeof record.code === "string") {
      counter = typeof record.attempt === "number" ? record.attempt : counter + 1;
      state.attempts.push(Object.freeze({ route: copyRoute(record.route), outcome: "failed", code: record.code as ErrorCode, attempt: counter }));
    } else if (record.outcome === "succeeded") {
      counter = typeof record.attempt === "number" ? record.attempt : counter + 1;
      state.attempts.push(Object.freeze({ route: copyRoute(record.route), outcome: "succeeded", attempt: counter }));
    } else {
      return undefined;
    }
  }
  if (state.attempts.some((attempt) => attempt.outcome === "succeeded")) {
    state.status = "succeeded";
  } else {
    state.status = "failed";
    if (options.exhausted ?? true) state.error = Object.freeze({ code: "routes_exhausted" });
  }
  return viewOf(state);
}

/**
 * Creates an Attempt Recorder. Pass `recorder.hooks` as `RouterConfig.hooks`, then wrap the Router
 * with {@link traceRouter} so each call gets its own Attempt Trace.
 *
 * @param options - User hooks to chain and the time source.
 * @returns A new Attempt Recorder.
 * @example
 * ```ts
 * import { createRouter } from "@pelen/kit";
 * import { attemptRecorder, reply, scriptedProvider, traceRouter } from "@pelen/kit/testing";
 *
 * const recorder = attemptRecorder({ hooks: { onFallback: (event) => console.log(event.reason) } });
 * const router = traceRouter(createRouter({ providers: [scriptedProvider("openai", [reply.text("hi")])], hooks: recorder.hooks }), recorder);
 * await router.complete({ messages: [{ role: "user", content: "hi" }] });
 * console.log(recorder.last().attempts.length); // 1
 * ```
 */
export function attemptRecorder(options: AttemptRecorderOptions = {}): AttemptRecorder {
  const user = options.hooks;
  const internals: RecorderInternals = {
    now: options.now ?? ((): number => Date.now()),
    calls: [],
    unattributed: [],
    inFlight: new Set(),
    nextId: 1,
  };
  const record = (event: RouterEvent): void => {
    const only = internals.inFlight.size === 1 ? internals.inFlight.values().next().value : undefined;
    if (only !== undefined) apply(only, event, internals.now());
    else internals.unattributed.push(event);
  };
  const hooks: RouterHooks = Object.freeze({
    onEvent(event: RouterEvent) {
      record(event);
      return user?.onEvent?.(event);
    },
    onFallback(event: FallbackEvent) {
      return user?.onFallback?.(event);
    },
  });
  const recorder: AttemptRecorder = {
    hooks,
    get calls() {
      return Object.freeze(internals.calls.map(viewOf));
    },
    get unattributed() {
      return Object.freeze([...internals.unattributed]);
    },
    last() {
      const state = internals.calls.at(-1);
      if (state === undefined) {
        throw new PelenAssertionError({
          message: "no traced router call has been recorded yet",
          operator: "last",
          actual: 0,
          expected: "at least one traced call",
        });
      }
      return viewOf(state);
    },
    clear() {
      internals.calls.length = 0;
      internals.unattributed.length = 0;
      internals.inFlight.clear();
    },
  };
  recorders.set(recorder, internals);
  return recorder;
}

/** Options for {@link instrumentRouter}. */
export interface InstrumentOptions {
  /**
   * Script violations source. When a call throws an error the Router masked (an `internal`
   * `PelenError`, or `routes_exhausted` with a failed `internal` attempt), the first violation that
   * is new since the call started, not yet surfaced, and raised on one of those masked routes
   * replaces the thrown error. Other errors are rethrown unchanged.
   * @default undefined
   */
  readonly violations?: () => readonly PelenScriptError[];
}

/** The route as the Router's errors expose it (URL-like ids sanitized), so raw and reported routes compare equal. */
function reported(route: Route): Route {
  return new PelenError("internal", { route }).route ?? route;
}

function sameRoute(a: Route, b: Route): boolean {
  const left = reported(a);
  const right = reported(b);
  return left.provider === right.provider && left.model === right.model;
}

function sameProvider(providerId: string, route: Route): boolean {
  return reported({ provider: providerId, model: "" }).provider === reported(route).provider;
}

/** Routes whose failure the Router masked as `internal` in `error`, or `[]` when `error` is not masked. */
function maskedRoutes(error: unknown, state: TraceState): readonly Route[] {
  if (error instanceof RoutesExhaustedError) {
    return error.attempts.flatMap((attempt) => (attempt.outcome === "failed" && attempt.code === "internal" ? [attempt.route] : []));
  }
  if (error instanceof PelenError && error.code === "internal") {
    if (error.route !== undefined) return [error.route];
    return state.attempts.flatMap((attempt) => (attempt.outcome === "failed" && attempt.code === "internal" ? [attempt.route] : []));
  }
  return [];
}

/**
 * Wraps a Router so every call is traced and registered; optionally resurfaces script violations (internal).
 * @param router - Router built with `recorder.hooks`.
 * @param recorder - Attempt Recorder.
 * @param options - Violation source for strict mode.
 * @returns The traced Router.
 * @remarks Throws a `TypeError` when `recorder` was not created by `attemptRecorder()`.
 */
export function instrumentRouter(router: Router, recorder: AttemptRecorder, options: InstrumentOptions = {}): Router {
  const internals = internalsOf(recorder);
  const surfaced = new WeakSet<PelenScriptError>();
  const snapshotViolations = (): ReadonlySet<PelenScriptError> => new Set(options.violations?.() ?? []);
  const surface = (error: unknown, before: ReadonlySet<PelenScriptError>, state: TraceState): unknown => {
    if (options.violations === undefined) return error;
    const routes = maskedRoutes(error, state);
    if (routes.length === 0) return error;
    const violation = options.violations().find(
      (candidate) =>
        !before.has(candidate) &&
        !surfaced.has(candidate) &&
        routes.some((route) => (candidate.route !== undefined ? sameRoute(candidate.route, route) : sameProvider(candidate.providerId, route))),
    );
    if (violation === undefined) return error;
    surfaced.add(violation);
    return violation;
  };
  const rejectWith = (state: TraceState, error: unknown, before: ReadonlySet<PelenScriptError>): unknown => {
    failWith(internals, state, error);
    const view = viewOf(state);
    registerTrace(error, view);
    const thrown = surface(error, before, state);
    registerTrace(thrown, view);
    return thrown;
  };
  async function run<T>(method: TracedMethod, call: () => Promise<T>, register: (value: T, trace: CallTrace) => void): Promise<T> {
    const state = open(internals, method);
    enter(internals, state);
    const before = snapshotViolations();
    try {
      const value = await call();
      succeed(internals, state);
      register(value, viewOf(state));
      return value;
    } catch (error) {
      throw rejectWith(state, error, before);
    }
  }
  const traceStream = (request: CompletionRequest): AsyncIterable<StreamEvent> => {
    const state = open(internals, "stream");
    const view = viewOf(state);
    const source = router.stream(request);
    let iterated = false;
    const iterable: AsyncIterable<StreamEvent> = {
      [Symbol.asyncIterator]() {
        if (iterated) throw new TypeError("a traced stream can only be iterated once");
        iterated = true;
        enter(internals, state);
        const before = snapshotViolations();
        const iterator = source[Symbol.asyncIterator]();
        return {
          async next() {
            try {
              const result = await iterator.next();
              if (result.done === true) {
                succeed(internals, state);
              } else if (result.value.type === "finish") {
                succeed(internals, state);
                registerTrace(result.value, view);
              }
              return result;
            } catch (error) {
              throw rejectWith(state, error, before);
            }
          },
          async return(value?: unknown) {
            // Let the Router finish first (a pending next() settles before return() runs) so its
            // remaining events stay attributed to this call; only then mark an unfinished call aborted.
            try {
              const result = await iterator.return?.(value);
              return result ?? { done: true as const, value };
            } finally {
              if (state.status === "pending") failWith(internals, state, new PelenError("aborted"));
            }
          },
        };
      },
    };
    registerTrace(iterable, view);
    return iterable;
  };
  const routerUsage = router.usage;
  const usage: RouterUsage | undefined =
    routerUsage !== undefined
      ? Object.freeze({
          query(filter?: UsageQuery) {
            return routerUsage.query(filter);
          },
          estimate(model: string, counts: Pick<Usage, "inputTokens" | "outputTokens" | "cachedInputTokens">) {
            return routerUsage.estimate(model, counts);
          },
        })
      : undefined;
  return {
    complete(request: CompletionRequest) {
      return run("complete", () => router.complete(request), registerTrace);
    },
    stream: traceStream,
    completeObject<T>(request: StructuredRequest<T>) {
      return run("completeObject", () => router.completeObject(request), (value, trace) => {
        registerTrace(value, trace);
        registerTrace(value.completion, trace);
      });
    },
    listModels(catalogOptions?: CatalogOptions) {
      return router.listModels(catalogOptions);
    },
    ...(usage !== undefined ? { usage } : {}),
    status(statusOptions?: StatusOptions) {
      return router.status(statusOptions);
    },
  };
}

/**
 * Wraps a Router built with `recorder.hooks` so every `complete`, `stream` and `completeObject`
 * call records its own Attempt Trace and registers its results for {@link expectRoutes}.
 *
 * @param router - Router whose `hooks` are `recorder.hooks`.
 * @param recorder - The Attempt Recorder.
 * @returns A Router with the same behavior plus tracing.
 * @remarks Throws a `TypeError` when `recorder` was not created by `attemptRecorder()`.
 * @example
 * ```ts
 * import { createRouter } from "@pelen/kit";
 * import { attemptRecorder, expectRoutes, fail, reply, scriptedProvider, traceRouter } from "@pelen/kit/testing";
 *
 * const recorder = attemptRecorder();
 * const router = traceRouter(
 *   createRouter({ providers: [scriptedProvider("openai", [fail.timeout()]), scriptedProvider("anthropic", [reply.text("ok")])], hooks: recorder.hooks }),
 *   recorder,
 * );
 * expectRoutes(await router.complete({ messages: [{ role: "user", content: "hi" }] })).toHaveSucceededOn("anthropic");
 * ```
 */
export function traceRouter(router: Router, recorder: AttemptRecorder): Router {
  return instrumentRouter(router, recorder);
}

/**
 * Drains a stream into one result and never rejects: a failure is returned as `error`. The result
 * is registered with the stream's trace, so `expectRoutes(collected)` works.
 *
 * @param stream - Any Router stream (traced or not).
 * @returns Everything the stream emitted.
 * @example
 * ```ts
 * import { collectStream, createTestRouter, expectRoutes, fail, reply, scriptedProvider } from "@pelen/kit/testing";
 *
 * const t = createTestRouter({ providers: [scriptedProvider("openai", [fail.streamCut("Hel")]), scriptedProvider("anthropic", [reply.text("unused")])] });
 * const collected = await collectStream(t.router.stream({ messages: [{ role: "user", content: "hi" }] }));
 * console.log(collected.text, collected.error !== undefined); // "Hel" true
 * expectRoutes(collected).toHaveFailedWith("openai", "provider_unavailable").not.toHaveAttempted(["openai", "anthropic"]);
 * ```
 */
export async function collectStream(stream: AsyncIterable<StreamEvent>): Promise<CollectedStream> {
  const events: StreamEvent[] = [];
  const toolCalls: ToolCall[] = [];
  let text = "";
  let reasoning = "";
  let route: Route | undefined;
  let finish: Extract<StreamEvent, { type: "finish" }> | undefined;
  let failed = false;
  let error: unknown;
  try {
    for await (const event of stream) {
      events.push(event);
      if (event.type === "start") route = event.route;
      else if (event.type === "text-delta") text += event.text;
      else if (event.type === "reasoning-delta") reasoning += event.text;
      else if (event.type === "tool-call") toolCalls.push(event.toolCall);
      else if (event.type === "finish") {
        finish = event;
        route = event.route;
      }
    }
  } catch (caught) {
    failed = true;
    error = caught;
  }
  const result: CollectedStream = Object.freeze({
    events: Object.freeze(events),
    text,
    reasoning,
    toolCalls: Object.freeze(toolCalls),
    ...(route !== undefined ? { route } : {}),
    ...(finish !== undefined ? { finish } : {}),
    ...(failed ? { error } : {}),
  });
  const trace = traceOf(stream);
  if (trace !== undefined) registerTrace(result, trace);
  return result;
}
