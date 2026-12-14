/**
 * `createPelenServer`: the Pelen Server composer.
 *
 * Holds the request pipeline (match, method, Origin Guard, Content-Type, chat protocol, declared
 * length, authorize, handler, catch) and imports no feature code: each Pelen Feature carries its own
 * mount function, so unused features stay out of the bundle.
 *
 * @module
 */
import { PELEN_VERSION } from "../ai/providers/opencode-go.js";
import { CHAT_PROTOCOL_HEADER, CHAT_PROTOCOL_VERSION } from "../chat/protocol.js";
import { requestState, setRequestState, type RequestState } from "./context.js";
import {
  CHAT_PROTOCOL_GATE,
  isInternalFeature,
  MOUNT,
  type InternalRoute,
  type MountEnv,
  type MountResult,
} from "./internal.js";
import { createOriginGuard, isUnsafeMethod } from "./origin-guard.js";
import {
  cancelBody,
  contentTypeMessage,
  errorResponse,
  jsonResponse,
  mediaTypeOf,
  SERVER_MESSAGES,
  withNoStore,
} from "./responses.js";
import { compilePattern, normalizeBasePath, relativePath, type CompiledPattern } from "./route-pattern.js";
import type {
  PelenAuthorize,
  PelenErrorInfo,
  PelenFeatureName,
  PelenHealthOptions,
  PelenHealthPayload,
  PelenHttpMethod,
  PelenRoute,
  PelenRouteContext,
  PelenRouteManifestEntry,
  PelenServer,
  PelenServerOptions,
  PelenVersionPayload,
} from "./types.js";

/** Feature slots in construction order: settings first, so chat can pin the settings Model Override. */
const SLOT_ORDER = ["settings", "chat", "usage", "system", "eval"] as const;
/** Feature slots in match/report order. */
const ROUTE_SLOT_ORDER = ["chat", "settings", "usage", "system", "eval"] as const;
/** Canonical order of `health.features`. */
const CANONICAL: readonly PelenFeatureName[] = ["chat", "sessions", "settings", "usage", "system", "eval"];
const BODY_METHODS: ReadonlySet<string> = new Set(["POST", "PUT", "PATCH"]);
const VALID_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]);
const DEFAULT_MAX_BODY_BYTES = 1_048_576;
const DEFAULT_HEARTBEAT_MS = 15_000;
const DIGITS_RE = /^\d+$/;
const MEDIA_TYPE_RE = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/;

type Slot = (typeof SLOT_ORDER)[number];

/** A route ready for matching: the composer's own routes (health, Custom Routes) and feature routes. */
interface CompiledRoute extends Omit<InternalRoute, "feature"> {
  readonly compiled: CompiledPattern;
  readonly public: boolean;
  readonly manifestFeature: PelenRouteManifestEntry["feature"];
  readonly reportAs: PelenErrorInfo<unknown>["feature"];
}

const FACTORY_OF: Record<Slot, string> = {
  settings: "aiSettingsFeature",
  chat: "chatFeature",
  usage: "usageFeature",
  system: "systemFeature",
  eval: "evalFeature",
};

function configError(message: string): TypeError {
  return new TypeError(`createPelenServer: ${message}`);
}

function validateHeartbeat(value: unknown): number {
  if (value === undefined) return DEFAULT_HEARTBEAT_MS;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw configError("heartbeatMs must be a finite number >= 0.");
  }
  return value;
}

function validateHealth(value: unknown): false | PelenHealthOptions {
  if (value === undefined) return {};
  if (value === false) return false;
  if (typeof value !== "object" || value === null) throw configError("health must be false or an options object.");
  const details = (value as PelenHealthOptions).details;
  if (details !== undefined && typeof details !== "function") throw configError("health.details must be a function.");
  return value as PelenHealthOptions;
}

function routeMethods(method: unknown, path: string): readonly PelenHttpMethod[] {
  const list: readonly unknown[] = typeof method === "string" ? [method] : Array.isArray(method) ? method : [];
  if (list.length === 0) throw configError(`route ${JSON.stringify(path)} must declare at least one method.`);
  const out: PelenHttpMethod[] = [];
  for (const m of list) {
    if (typeof m !== "string" || !VALID_METHODS.has(m)) {
      throw configError(
        `route ${JSON.stringify(path)} has unsupported method ${JSON.stringify(m)} (expected GET, HEAD, POST, PUT, PATCH or DELETE).`,
      );
    }
    if (!out.includes(m as PelenHttpMethod)) out.push(m as PelenHttpMethod);
  }
  return Object.freeze(out);
}

function routeContentTypes(value: unknown, path: string): readonly string[] | undefined {
  if (value === undefined) return undefined;
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    !value.every((t) => typeof t === "string" && MEDIA_TYPE_RE.test(t))
  ) {
    throw configError(
      `route ${JSON.stringify(path)} contentTypes must be a non-empty array of lowercase media types such as "application/json".`,
    );
  }
  return Object.freeze([...(value as string[])]);
}

function routeMaxBodyBytes(value: unknown, path: string): number {
  if (value === undefined) return DEFAULT_MAX_BODY_BYTES;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw configError(`route ${JSON.stringify(path)} maxBodyBytes must be a positive integer.`);
  }
  return value;
}

function compileRoute(path: string): CompiledPattern {
  try {
    return compilePattern(path);
  } catch (err) {
    throw configError((err as Error).message);
  }
}

/** Adapts and validates one Custom Route. */
function customRoute<Ctx>(route: PelenRoute<Ctx>, index: number): CompiledRoute {
  if (typeof route !== "object" || route === null) throw configError(`routes[${index}] must be a route object.`);
  const path = route.path;
  const compiled = compileRoute(path);
  const methods = routeMethods(route.method, path);
  if (typeof route.handler !== "function") throw configError(`route ${JSON.stringify(path)} handler must be a function.`);
  const types = routeContentTypes(route.contentTypes, path);
  const maxBodyBytes = routeMaxBodyBytes(route.maxBodyBytes, path);
  const handler = route.handler;
  return {
    methods,
    pattern: path,
    ...(types !== undefined ? { contentTypes: () => types } : {}),
    chatProtocol:
      (route as unknown as Record<symbol, unknown>)[CHAT_PROTOCOL_GATE] === true ||
      (handler as unknown as Record<symbol, unknown>)[CHAT_PROTOCOL_GATE] === true,
    maxBodyBytes,
    // Called with the route as `this`, so class- or object-method handlers keep their receiver.
    handler: async (req, rc) => handler.call(route, req, rc as PelenRouteContext<Ctx>),
    compiled,
    public: route.public === true,
    manifestFeature: "route",
    reportAs: "route",
  };
}

/** Compiles a route contributed by a Pelen Feature. */
function featureRoute({ feature, ...route }: InternalRoute): CompiledRoute {
  return {
    ...route,
    methods: routeMethods(route.methods, route.pattern),
    compiled: compileRoute(route.pattern),
    public: false,
    manifestFeature: feature,
    reportAs: feature,
  };
}

function manifestPath(basePath: string, pattern: string): string {
  return `${basePath}${pattern === "/" ? "" : pattern}` || "/";
}

/**
 * Creates a Pelen Server: one Fetch-standard handler that serves the public Health Endpoint
 * (`GET {basePath}/health`, `GET {basePath}/version`), Custom Routes and the mounted Pelen Features
 * under one Base Path, behind one `authorize`, one `onError`, one error body and the built-in
 * Origin Guard. Omitting `authorize` runs an open server with `ctx: undefined`.
 *
 * Request pipeline (first failure wins): match (404 `not_found`; health, then Custom Routes in array
 * order, then features) → method (405 `bad_request` + `Allow`; a wrong method first falls through to
 * later matching routes) → Origin Guard on unsafe methods (403 `unauthorized`, public routes too) →
 * Content-Type (415) → chat protocol header (400, chat routes) → declared `Content-Length` (413) →
 * `authorize` if supplied (once, except for health and `public` routes). A `null` or `undefined` result
 * yields 401 `unauthorized`. A returned or thrown `Response` is sent with `cache-control: no-store`.
 * Otherwise the handler runs. A `Response` thrown by a Custom Route handler is returned as-is. Other
 * handler failures are reported to `onError` and answered with a sanitized 500 `internal`.
 *
 * Every composer-generated error body is `{ error: { code, message, retryable } }` with a fixed message,
 * `cache-control: no-store` and `x-content-type-options: nosniff`. Handlers receive the original
 * `Request` (abort signal and body stream intact).
 *
 * @typeParam Ctx - The principal type returned by `authorize`. `authorize` is required unless `Ctx`
 *   admits `undefined`.
 * @param options - Base Path, `authorize`, `onError`, Origin Guard, heartbeat, health, feature slots
 *   and Custom Routes. Defaults to `{}`.
 * @returns The Pelen Server; callable directly and via `.fetch`, with `.basePath` and a frozen
 *   `.routes` manifest.
 * @remarks Validates the configuration at construction and throws a `TypeError` in these cases.
 *
 * - The Base Path is not a canonical absolute pathname, contains empty inner segments,
 *   whitespace, `?`, `#`, malformed percent escapes or encoded path separators.
 * - The Origin Guard configuration is invalid. Each allowed origin must be an exact HTTP(S)
 *   origin without a path, wildcard or trailing slash.
 * - `heartbeatMs` is negative or non-finite, the health options are invalid, or a supplied
 *   `authorize`, `onError` or `health.details` callback is not a function.
 * - A feature occupies the wrong slot or cannot mount, for example when chat in Router mode,
 *   AI Settings or usage reporting has no Router (or no Router usage facade).
 * - A pattern is invalid or two routes share a method and pattern. For example, `/a/:x` and
 *   `/a/:y` conflict, but `/eval/copilot` may shadow part of `/eval/*`.
 * - `routes` is not an array of Custom Routes with supported methods and callable handlers.
 *   A supplied `maxBodyBytes` must be a positive safe integer and `contentTypes` must be a
 *   nonempty array of lowercase media types.
 *
 * @example
 * ```ts
 * // server.ts: share one Pelen Server across requests.
 * import { anthropic, pelen as createRouter } from "@pelen/kit/ai";
 * import { aiSettingsFeature, chatFeature, createPelenServer } from "@pelen/kit/server";
 *
 * // ANTHROPIC_API_KEY is read from the server environment at request time.
 * export const pelen = createPelenServer({
 *   router: createRouter({ providers: [anthropic({ defaultModel: "claude-sonnet-5-5" })] }),
 *   chat: chatFeature(),
 *   settings: aiSettingsFeature(),
 * });
 *
 * export default pelen;
 * // Bun's 10-second default idle timeout expires before the 15-second chat heartbeat.
 * // Bun:  Bun.serve({ port: 3000, idleTimeout: 30, fetch: pelen });
 * // Deno: Deno.serve({ port: 3000 }, pelen.fetch);
 * // Node: serve({ fetch: pelen.fetch, port: 3000 }) from "@hono/node-server"
 * // Hono: app.all("/api/*", (c) => pelen(c.req.raw));
 * ```
 */
export function createPelenServer<Ctx = undefined>(options?: PelenServerOptions<Ctx>): PelenServer {
  const opts = (options ?? {}) as PelenServerOptions<Ctx> & { authorize?: PelenAuthorize<Ctx> };
  const basePath = normalizeBasePath(opts.basePath);
  const heartbeatMs = validateHeartbeat(opts.heartbeatMs);
  const guard = createOriginGuard(opts.csrf);
  const health = validateHealth(opts.health);
  const authorize = opts.authorize;
  if (authorize !== undefined && typeof authorize !== "function") {
    throw configError("authorize must be a function.");
  }
  if (opts.onError !== undefined && typeof opts.onError !== "function") {
    throw configError("onError must be a function.");
  }
  if (opts.routes !== undefined && !Array.isArray(opts.routes)) throw configError("routes must be an array.");
  const onError = opts.onError;
  const report = (err: unknown, info: PelenErrorInfo<Ctx>): void => {
    try {
      // Called with the options object as `this`; an async logger's rejection is swallowed like a
      // sync throw, so a failing logger never surfaces as an unhandled rejection.
      const result: unknown = onError?.call(opts, err, info);
      if (typeof (result as PromiseLike<unknown> | null | undefined)?.then === "function") {
        (result as PromiseLike<unknown>).then(undefined, () => undefined);
      }
    } catch {
      // A failing logger must never break the response.
    }
  };
  const reportUnknown = report as RequestState["report"];

  // 1) Mount features: settings first so chat can pin the Model Override.
  const env: MountEnv = {
    basePath,
    router: opts.router,
    heartbeatMs,
    ctxOf: (req) => requestState(req).ctx,
    report: reportUnknown,
  };
  const mounted = new Map<Slot, MountResult>();
  for (const slot of SLOT_ORDER) {
    const feature: unknown = opts[slot];
    if (feature === undefined) continue;
    if (!isInternalFeature(feature) || feature.name !== slot) {
      throw configError(`the "${slot}" slot requires ${FACTORY_OF[slot]}().`);
    }
    const result = feature[MOUNT](env);
    mounted.set(slot, result);
    if (result.settings !== undefined) env.settings = result.settings;
  }
  const features = CANONICAL.filter((name) => [...mounted.values()].some((r) => r.features.includes(name)));

  // 2) Route table: health, Custom Routes, then feature routes in canonical order.
  const table: CompiledRoute[] = [];
  if (health !== false) {
    const details = health.details;
    const healthRoute = (pattern: string, build: (req: Request) => Promise<unknown>): CompiledRoute => ({
      methods: Object.freeze(["GET"] as PelenHttpMethod[]),
      pattern,
      maxBodyBytes: DEFAULT_MAX_BODY_BYTES,
      handler: async (req) => jsonResponse(200, await build(req)),
      compiled: compilePattern(pattern),
      public: true,
      manifestFeature: "health",
      reportAs: "server",
    });
    table.push(
      healthRoute("/health", async (req): Promise<PelenHealthPayload> => ({
        // Called with the health options as `this`, so an object-method `details` keeps its receiver.
        ...(details !== undefined ? await details.call(health, req) : {}),
        status: "ok",
        version: PELEN_VERSION,
        features,
      })),
      healthRoute("/version", async (): Promise<PelenVersionPayload> => ({ version: PELEN_VERSION })),
    );
  }
  (opts.routes ?? []).forEach((route, index) => table.push(customRoute(route, index)));
  for (const slot of ROUTE_SLOT_ORDER) {
    for (const route of mounted.get(slot)?.routes ?? []) table.push(featureRoute(route));
  }

  // Reject duplicates: same method + structural pattern key (param names erased).
  const seen = new Map<string, string>();
  for (const route of table) {
    for (const method of route.methods) {
      const key = `${method} ${route.compiled.key}`;
      const previous = seen.get(key);
      if (previous !== undefined) {
        throw configError(
          `route ${method} ${JSON.stringify(manifestPath(basePath, route.pattern))} conflicts with ${method} ${JSON.stringify(previous)}.`,
        );
      }
      seen.set(key, manifestPath(basePath, route.pattern));
    }
  }

  // 3) Frozen manifest.
  const manifest: readonly PelenRouteManifestEntry[] = Object.freeze(
    table.map((route) =>
      Object.freeze({
        feature: route.manifestFeature,
        methods: route.methods,
        path: manifestPath(basePath, route.pattern),
        public: route.public,
      }),
    ),
  );

  const handle = async (req: Request): Promise<Response> => {
    try {
      const rel = relativePath(new URL(req.url).pathname, basePath);
      if (rel === null) {
        cancelBody(req);
        return errorResponse(404, "not_found", SERVER_MESSAGES.notFound);
      }
      const method = req.method.toUpperCase();
      const allow: string[] = [];
      let hit: { route: CompiledRoute; params: Record<string, string> } | undefined;
      for (const route of table) {
        const params = route.compiled.match(rel);
        if (params === null) continue;
        if ((route.methods as readonly string[]).includes(method)) {
          hit = { route, params };
          break;
        }
        for (const m of route.methods) if (!allow.includes(m)) allow.push(m);
      }
      if (hit === undefined) {
        cancelBody(req);
        return allow.length > 0
          ? errorResponse(405, "bad_request", SERVER_MESSAGES.methodNotAllowed, { allow: allow.join(", ") })
          : errorResponse(404, "not_found", SERVER_MESSAGES.notFound);
      }
      const { route, params } = hit;

      if (isUnsafeMethod(method) && !guard(req)) {
        cancelBody(req);
        return errorResponse(403, "unauthorized", SERVER_MESSAGES.crossOrigin);
      }
      if (BODY_METHODS.has(method)) {
        const types = route.contentTypes?.(method as PelenHttpMethod, params);
        if (types !== undefined && !types.includes(mediaTypeOf(req))) {
          cancelBody(req);
          return errorResponse(415, "bad_request", contentTypeMessage(types));
        }
      }
      if (
        route.chatProtocol === true &&
        method === "POST" &&
        req.headers.get(CHAT_PROTOCOL_HEADER) !== String(CHAT_PROTOCOL_VERSION)
      ) {
        cancelBody(req);
        return errorResponse(400, "bad_request", SERVER_MESSAGES.protocol);
      }
      const declared = req.headers.get("content-length")?.trim();
      if (declared !== undefined && DIGITS_RE.test(declared) && Number(declared) > route.maxBodyBytes) {
        cancelBody(req);
        return errorResponse(413, "bad_request", SERVER_MESSAGES.tooLarge);
      }

      let ctx: Ctx | undefined;
      if (!route.public && authorize !== undefined) {
        let verdict: Ctx | null | undefined | Response;
        try {
          verdict = await authorize(req);
        } catch (err) {
          cancelBody(req);
          if (err instanceof Response) return withNoStore(err);
          report(err, { feature: "server", request: req });
          return errorResponse(500, "internal", SERVER_MESSAGES.internal);
        }
        if (verdict instanceof Response) {
          cancelBody(req);
          return withNoStore(verdict);
        }
        if (verdict === null || verdict === undefined) {
          cancelBody(req);
          return errorResponse(401, "unauthorized", SERVER_MESSAGES.unauthorized);
        }
        ctx = verdict;
      }
      // Public routes get an explicit `undefined` principal, so helpers such as chatRoute still find
      // the server's heartbeat and reporter.
      setRequestState(req, { ctx, heartbeatMs, report: reportUnknown });

      try {
        return await route.handler(req, { ctx, params });
      } catch (err) {
        if (route.manifestFeature === "route" && err instanceof Response) return err;
        report(err, { feature: route.reportAs, ...(route.public ? {} : { ctx }), request: req });
        return errorResponse(500, "internal", SERVER_MESSAGES.internal);
      }
    } catch (err) {
      report(err, { feature: "server", request: req });
      return errorResponse(500, "internal", SERVER_MESSAGES.internal);
    }
  };

  Object.defineProperties(handle, {
    fetch: { value: handle, enumerable: true },
    basePath: { value: basePath === "" ? "/" : basePath, enumerable: true },
    routes: { value: manifest, enumerable: true },
  });
  return handle as PelenServer;
}
