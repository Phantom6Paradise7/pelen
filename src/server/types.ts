/**
 * Public types of the `@pelen/kit/server` Entry Point (the Pelen Server composer).
 *
 * @module
 */
import type { Router } from "../ai/types.js";

type MaybePromise<T> = T | Promise<T>;

/**
 * Names of the built-in Pelen Features a Pelen Server can mount, in canonical order.
 *
 * @example
 * ```ts
 * import type { PelenFeatureName } from "@pelen/kit/server";
 *
 * const mounted: PelenFeatureName[] = ["chat", "sessions", "settings"];
 * ```
 */
export type PelenFeatureName = "chat" | "sessions" | "settings" | "usage" | "system" | "eval";

/**
 * HTTP methods a Pelen Server route can declare. `OPTIONS` is never routable (no CORS responder in
 * v1); it gets a 405 with `Allow` on known paths.
 *
 * @example
 * ```ts
 * import type { PelenHttpMethod } from "@pelen/kit/server";
 *
 * const methods: PelenHttpMethod[] = ["GET", "POST"];
 * ```
 */
export type PelenHttpMethod = "GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE";

/**
 * Resolves the principal once per non-public request that passes the server's preliminary checks.
 *
 * Receives the original incoming `req`. Return a principal to continue, synchronously or
 * via a promise. Both `null` and `undefined` yield a uniform 401 `unauthorized`,
 * so a lookup such as `sessions.get(token)` can return its result directly. Return or throw a
 * `Response` to send it with `cache-control: no-store`. Other errors go to `onError` with
 * `feature: "server"` and produce a sanitized 500.
 *
 * Omitting `authorize` runs an open server with `ctx: undefined` when `Ctx` admits `undefined`.
 *
 * @typeParam Ctx - The principal type.
 *
 * @example
 * ```ts
 * import type { PelenAuthorize } from "@pelen/kit/server";
 *
 * declare function verifySession(req: Request): Promise<{ userId: string } | null>;
 * const authorize: PelenAuthorize<{ userId: string }> = (req) => verifySession(req);
 * ```
 */
export type PelenAuthorize<Ctx> = (req: Request) => MaybePromise<Ctx | null | undefined | Response>;

/**
 * Context passed to a Pelen Server `onError` callback, describing where an error surfaced.
 *
 * @typeParam Ctx - The principal type resolved by `authorize`.
 *
 * @example
 * ```ts
 * import type { PelenErrorInfo } from "@pelen/kit/server";
 *
 * function logError(err: unknown, info: PelenErrorInfo<{ userId: string }>): void {
 *   console.error(`[pelen:${info.feature}]`, info.ctx?.userId ?? "anonymous", info.request?.url, err);
 * }
 * ```
 */
export interface PelenErrorInfo<Ctx> {
  /** Where the error surfaced. `"route"` = custom route, `"server"` = composer pipeline. */
  feature: PelenFeatureName | "route" | "server";
  /**
   * Principal, when known at the failure point.
   * @default undefined
   */
  ctx?: Ctx;
  /**
   * The request, when the composer itself caught the error.
   * @default undefined
   */
  request?: Request;
}

/**
 * Options for the Pelen Server Origin Guard (CSRF protection on unsafe methods).
 *
 * @example
 * ```ts
 * import type { PelenCsrfOptions } from "@pelen/kit/server";
 *
 * // Vite dev proxy with `changeOrigin: true` rewrites Host, so list the browser origin explicitly.
 * const csrf: PelenCsrfOptions = { allowedOrigins: ["https://example.com"] };
 * ```
 */
export interface PelenCsrfOptions {
  /**
   * Extra exact origins (scheme://host[:port]) allowed to send unsafe requests, e.g. a dev proxy
   * that rewrites Host, or a sibling app origin behind your own CORS layer. Validated at construction.
   * @default []
   */
  allowedOrigins?: readonly string[];
}

/**
 * Options for the public Health Endpoint (`GET {basePath}/health`).
 *
 * @example
 * ```ts
 * import type { PelenHealthOptions } from "@pelen/kit/server";
 *
 * const health: PelenHealthOptions = { details: () => ({ mode: "offline" }) };
 * ```
 */
export interface PelenHealthOptions {
  /**
   * Extra public fields merged into the health payload (never put secrets here). The reserved keys
   * `status`, `version` and `features` always win.
   * @default undefined
   */
  details?: (req: Request) => MaybePromise<Record<string, unknown>>;
}

/**
 * Body of `GET {basePath}/health`.
 *
 * @example
 * ```ts
 * import type { PelenHealthPayload } from "@pelen/kit/server";
 *
 * const payload: PelenHealthPayload = { status: "ok", version: "0.1.0", features: ["chat", "sessions"] };
 * ```
 */
export interface PelenHealthPayload {
  /** Always `"ok"` while the server answers. */
  status: "ok";
  /** The installed `@pelen/kit` version (`PELEN_VERSION`). */
  version: string;
  /** Mounted Pelen Features, in canonical order (`chat, sessions, settings, usage, system, eval`). */
  features: readonly PelenFeatureName[];
  /** Extra public fields from {@link PelenHealthOptions.details}. */
  [key: string]: unknown;
}

/**
 * Body of `GET {basePath}/version`.
 *
 * @example
 * ```ts
 * import type { PelenVersionPayload } from "@pelen/kit/server";
 *
 * const payload: PelenVersionPayload = { version: "0.1.0" };
 * ```
 */
export interface PelenVersionPayload {
  /** The installed `@pelen/kit` version (`PELEN_VERSION`). */
  version: string;
}

/**
 * Error codes the Pelen Server composer itself produces. Feature handlers may add their own codes
 * (e.g. `"rate_limited"`), so clients should treat `code` as an open string.
 *
 * @example
 * ```ts
 * import type { PelenServerErrorCode } from "@pelen/kit/server";
 *
 * const code: PelenServerErrorCode = "not_found";
 * ```
 */
export type PelenServerErrorCode = "bad_request" | "unauthorized" | "not_found" | "internal";

/**
 * JSON error body returned by the Pelen Server when a request fails a pipeline check.
 * Messages are fixed, client-safe strings and never echo upstream or error text.
 *
 * @example
 * ```ts
 * import type { PelenErrorBody } from "@pelen/kit/server";
 *
 * const body: PelenErrorBody = { error: { code: "not_found", message: "Not found.", retryable: false } };
 * ```
 */
export interface PelenErrorBody {
  /** The error details. */
  error: {
    /** Machine-readable code; one of {@link PelenServerErrorCode} or a feature-specific code. */
    code: PelenServerErrorCode | string;
    /** Fixed, client-safe message. */
    message: string;
    /** Whether retrying the same request may succeed. */
    retryable: boolean;
  };
}

declare const ctxVariance: unique symbol;

/**
 * Opaque Pelen Feature created by a `*Feature()` factory; mount it in the matching
 * `createPelenServer` slot (`chat`, `settings`, `usage`, `system` or `eval`). Invariant in `Ctx`, so a feature
 * built for one principal type cannot be mounted on a server with another.
 *
 * @typeParam Name - The slot the feature belongs to.
 * @typeParam Ctx - The principal type resolved by the server's `authorize`.
 *
 * @example
 * ```ts
 * import type { PelenFeature } from "@pelen/kit/server";
 *
 * function describe(feature: PelenFeature<"chat", { userId: string }>): string {
 *   return feature.name; // "chat"
 * }
 * ```
 */
export interface PelenFeature<Name extends PelenFeatureName, Ctx = undefined> {
  /** The slot this feature mounts in. */
  readonly name: Name;
  /** Type-only marker that makes the feature invariant in `Ctx`; never present at runtime. */
  readonly [ctxVariance]?: (ctx: Ctx) => Ctx;
}

/**
 * The second argument of a Custom Route handler.
 *
 * @typeParam Ctx - The principal type resolved by `authorize`.
 *
 * @example
 * ```ts
 * import type { PelenRouteContext } from "@pelen/kit/server";
 *
 * const handler = (_req: Request, { ctx, params }: PelenRouteContext<{ userId: string }>) =>
 *   Response.json({ user: ctx?.userId, id: params.id });
 * ```
 */
export interface PelenRouteContext<Ctx> {
  /** Principal from `authorize`; `undefined` on `public` routes. */
  ctx: Ctx | undefined;
  /**
   * Percent-decoded `:param` values and `*` (rest of path, segments joined by `/`) from the route
   * pattern. These are **untrusted client input**: validate them before use. A named segment never contains
   * `/` or `\` and is never `.` or `..` (such requests do not match).
   */
  params: Readonly<Record<string, string>>;
}

/**
 * A Custom Route mounted under `basePath` behind the same guards as the built-in features: method
 * check, Origin Guard (unsafe methods), Content-Type, declared length and `authorize` (unless
 * `public`). Custom Routes match before feature routes, so one can shadow part of a feature wildcard
 * (e.g. `POST /eval/copilot` inside `/eval/*`).
 *
 * @typeParam Ctx - The principal type resolved by `authorize`.
 *
 * @example
 * ```ts
 * import type { PelenRoute } from "@pelen/kit/server";
 *
 * const getItem: PelenRoute<{ userId: string }> = {
 *   method: "GET",
 *   path: "/items/:id",
 *   handler: (_req, { ctx, params }) => Response.json({ owner: ctx?.userId, id: params.id }),
 * };
 * ```
 */
export interface PelenRoute<Ctx = undefined> {
  /** Accepted method(s); a matching path with another method falls through, then answers 405. */
  method: PelenHttpMethod | readonly PelenHttpMethod[];
  /**
   * Pattern relative to `basePath`: literal segments, `:name` params and a trailing `/*`, in
   * canonical `URL.pathname` form (percent-encode non-ASCII). E.g. `"/trpc/*"`.
   */
  path: string;
  /**
   * Handles a matched, authorized request. A thrown `Response` is sent as-is; any other throw is
   * reported to `onError` with `feature: "route"` and answered with a sanitized 500.
   */
  handler: (req: Request, route: PelenRouteContext<Ctx>) => MaybePromise<Response>;
  /**
   * Skip `authorize` (the Origin Guard still applies to unsafe methods); the handler gets
   * `ctx: undefined`.
   * @default false
   */
  public?: boolean;
  /**
   * Accepted lowercase media types for POST/PUT/PATCH bodies; omitted = not checked.
   * @default undefined
   */
  contentTypes?: readonly string[];
  /**
   * Declared `Content-Length` cap in bytes (a positive integer); larger requests get 413. Streamed
   * bodies without a declared length are not capped by the composer.
   * @default 1_048_576
   */
  maxBodyBytes?: number;
}

/**
 * One entry of {@link PelenServer.routes}: a route the server answers, for docs, logging and tests.
 *
 * @example
 * ```ts
 * import type { PelenRouteManifestEntry } from "@pelen/kit/server";
 *
 * const entry: PelenRouteManifestEntry = { feature: "health", methods: ["GET"], path: "/api/health", public: true };
 * ```
 */
export interface PelenRouteManifestEntry {
  /** The owner: a Pelen Feature, the Health Endpoint or a Custom Route (`"route"`). */
  feature: PelenFeatureName | "health" | "route";
  /** Accepted methods. */
  methods: readonly PelenHttpMethod[];
  /** Full path pattern including `basePath`, e.g. `"/api/chat/sessions/:id"`. */
  path: string;
  /** Whether `authorize` is skipped. */
  public: boolean;
}

/**
 * Options shared by every {@link PelenServerOptions} variant.
 *
 * @typeParam Ctx - The principal type resolved by `authorize`.
 */
interface PelenServerBaseOptions<Ctx> {
  /**
   * Mount prefix for every route. Must start with `/`; trailing `/` stripped; `"/"` = root.
   * @default "/api"
   */
  basePath?: string;
  /**
   * Shared Router for `chatFeature`, `aiSettingsFeature` and `usageFeature` when they don't pass their own.
   * @default undefined
   */
  router?: Router;
  /**
   * Receives raw (unsanitized) errors from every feature and the pipeline, for server-side logging
   * only. Called with the options object as `this`. Sync throws and rejections of an async
   * callback are swallowed.
   * @default undefined — no error callback.
   */
  onError?: (err: unknown, info: PelenErrorInfo<Ctx>) => void;
  /**
   * Origin Guard for unsafe methods; `false` disables it (token-auth-only APIs).
   * @default {}
   */
  csrf?: false | PelenCsrfOptions;
  /**
   * SSE keep-alive comment interval in milliseconds for chat, system stream and eval SSE; `0`
   * disables it. Must be a finite number >= 0.
   * @default 15_000
   */
  heartbeatMs?: number;
  /**
   * Public `GET {basePath}/health` and `GET {basePath}/version`; `false` removes both.
   * @default {}
   */
  health?: false | PelenHealthOptions;
  /**
   * The chat Pelen Feature (`chatFeature()`).
   * @default undefined
   */
  chat?: PelenFeature<"chat", Ctx>;
  /**
   * The AI settings Pelen Feature (`aiSettingsFeature()`).
   * @default undefined
   */
  settings?: PelenFeature<"settings", Ctx>;
  /**
   * The read-only usage reporting Pelen Feature (`usageFeature()`).
   * @default undefined
   */
  usage?: PelenFeature<"usage", Ctx>;
  /**
   * The system telemetry Pelen Feature (`systemFeature()`).
   * @default undefined
   */
  system?: PelenFeature<"system", Ctx>;
  /**
   * The evaluation Pelen Feature (`evalFeature()`).
   * @default undefined
   */
  eval?: PelenFeature<"eval", Ctx>;
  /**
   * Custom Routes, matched before feature routes, in array order.
   * @default []
   */
  routes?: readonly PelenRoute<Ctx>[];
}

/**
 * Options for `createPelenServer`. Omit `authorize` only when `Ctx` admits `undefined` to run an open
 * server with `ctx: undefined`. A supplied callback returning `null` or `undefined` always yields
 * a uniform 401 `unauthorized`.
 *
 * @typeParam Ctx - The principal type resolved by `authorize`.
 *
 * @example
 * ```ts
 * import type { PelenServerOptions } from "@pelen/kit/server";
 *
 * declare function verifySession(req: Request): Promise<{ userId: string } | null>;
 * const options: PelenServerOptions<{ userId: string }> = {
 *   basePath: "/api",
 *   authorize: verifySession,
 * };
 * ```
 */
export type PelenServerOptions<Ctx = undefined> = PelenServerBaseOptions<Ctx> &
  (undefined extends Ctx
    ? {
        /**
         * Resolves the principal once per non-public request; see {@link PelenAuthorize}. Optional
         * when `Ctx` admits `undefined`. Omission leaves the server open with `ctx: undefined`.
         * @default undefined
         */
        authorize?: PelenAuthorize<Ctx>;
      }
    : {
        /** Resolves the principal once per non-public request; see {@link PelenAuthorize}. Required. */
        authorize: PelenAuthorize<Ctx>;
      });

/**
 * A Pelen Server: one Fetch-standard handler that serves every mounted feature and Custom Route.
 * Call it directly or pass its `fetch` method to a server adapter.
 *
 * @example
 * ```ts
 * import { createPelenServer, type PelenServer } from "@pelen/kit/server";
 *
 * const pelen: PelenServer = createPelenServer();
 * const res = await pelen.fetch(new Request("https://example.com/api/health"));
 * console.log(res.status, pelen.basePath, pelen.routes.length); // 200 "/api" 2
 * ```
 */
export interface PelenServer {
  /** Handles one request. Never rejects: every failure becomes a uniform JSON error response. */
  (req: Request): Promise<Response>;
  /**
   * Same handler for `export default pelen` or `Deno.serve(pelen.fetch)`.
   * Use `Bun.serve({ idleTimeout: 30, fetch: pelen.fetch })` because Bun's 10-second
   * default idle timeout expires before the 15-second chat heartbeat.
   */
  readonly fetch: (req: Request) => Promise<Response>;
  /** The normalized Base Path (`"/api"` by default, `"/"` at the root). */
  readonly basePath: string;
  /** Frozen manifest of every route, in match order (health, Custom Routes, features). */
  readonly routes: readonly PelenRouteManifestEntry[];
}
