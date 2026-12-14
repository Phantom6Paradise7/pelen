/**
 * `usageFeature`: the read-only usage reporting Pelen Feature (`GET {basePath}/ai/usage`).
 *
 * @module
 */
import type { Router } from "../../ai/types.js";
import { createUsageHandler } from "../../chat/server/usage-handler.js";
import {
  createUsageService,
  type CreateUsageServiceOptions,
  type UsageService,
} from "../../chat/server/usage-service.js";
import { usageEndpoints } from "../../chat/usage.js";
import { MOUNT, type InternalFeature, type InternalRoute } from "../internal.js";
import type { PelenFeature } from "../types.js";

const USAGE_PATH = usageEndpoints("").usage;
const USAGE_MAX_BODY_BYTES = 1_048_576;

/** Service mode: reuse a pre-built Usage Service (for example one shared with another transport). */
interface UsageFeatureServiceOptions<Ctx> {
  /** The Usage Service (from `createUsageService` in `@pelen/kit/chat/server`) serving usage snapshots. */
  service: UsageService<Ctx>;
  /** Not used in service mode. */
  router?: never;
  /** Not used in service mode. */
  resolveQuery?: never;
  /** Not used in service mode. */
  includeBudget?: never;
}

/** Router mode: the feature builds a Usage Service from a Router, optional principal scoping and budget disclosure. */
interface UsageFeatureRouterOptions<Ctx> {
  /** Not used in router mode. */
  service?: never;
  /**
   * The Router whose `usage` facade supplies reports; falls back to `createPelenServer({ router })`.
   * @default undefined — uses the Pelen Server's Router.
   */
  router?: Router;
  /**
   * Resolves the effective server-side `UsageQuery` from the authorized principal and validated
   * public query, for example adding tenant `tags` or `sessionId` scoping.
   * @default undefined — queries the Router's Usage Ledger with the validated public filters as-is.
   */
  resolveQuery?: CreateUsageServiceOptions<Ctx>["resolveQuery"];
  /**
   * Whether to include the Router's unfiltered, deployment-wide Budget Policy state on returned
   * snapshots.
   * @default undefined — `true` when `resolveQuery` is omitted, `false` when `resolveQuery` is provided.
   */
  includeBudget?: boolean;
}

/**
 * Options for {@link usageFeature}: service mode (`{ service }`) or router mode (`router`,
 * `resolveQuery` and `includeBudget`). The two modes are mutually exclusive.
 *
 * @typeParam Ctx - The principal type resolved by the Pelen Server's `authorize`.
 *
 * @example
 * ```ts
 * import type { UsageFeatureOptions } from "@pelen/kit/server";
 *
 * const options: UsageFeatureOptions<{ tenantId: string }> = {
 *   resolveQuery: (ctx, query) => ({
 *     ...query,
 *     tags: { tenant: ctx.tenantId },
 *   }),
 * };
 * ```
 */
export type UsageFeatureOptions<Ctx = undefined> =
  | UsageFeatureServiceOptions<Ctx>
  | UsageFeatureRouterOptions<Ctx>;

/**
 * Creates the read-only usage reporting Pelen Feature for the `usage` slot of `createPelenServer`.
 * It mounts `GET {basePath}/ai/usage` behind the server's `authorize`, serving validated,
 * client-safe Usage Snapshots with `cache-control: no-store`. Unsupported methods receive `405`
 * with `Allow: GET`, and the server's Origin Guard remains active on unsafe routes.
 *
 * Mounting usage as an independent Pelen Feature keeps access control separate from `chatFeature`
 * and `aiSettingsFeature`: omit the `usage` slot when callers should not read spend metrics, or
 * mount it on an admin server with its own `authorize` callback.
 *
 * Two modes (mutually exclusive):
 * - **Router mode** (default): builds one Usage Service per mount from the feature's or server's
 *   `router` (`router.usage`), with optional `resolveQuery` principal scoping and `includeBudget`.
 * - **Service mode** (`{ service }`): reuses a pre-built Usage Service (for example one shared with
 *   a custom transport).
 *
 * **Deployment-wide budgets:** Router Budget Policy evaluations reflect unfiltered, deployment-wide
 * spend across all principals. When `resolveQuery` is provided, `includeBudget` defaults to `false`
 * so deployment-wide budgets are not disclosed to scoped tenants unless `includeBudget: true` is
 * set explicitly.
 *
 * Unexpected ledger or service failures are sanitized and reported to the server `onError` with
 * `feature: "usage"` and the authorized principal.
 *
 * @typeParam Ctx - The principal type resolved by the Pelen Server's `authorize`.
 * @param options - Service mode or router mode options. Defaults to `{}`.
 * @returns A Pelen Feature for `createPelenServer({ usage })`.
 * @remarks Throws a `TypeError` when `options` is not an object, when `service` is missing a `get()`
 * function or combined with `router`, `resolveQuery` or `includeBudget`, or when `resolveQuery` or
 * `includeBudget` has an invalid type. {@link createPelenServer} throws a `TypeError` at mount time
 * when neither `service` nor a Router with usage reporting (`router.usage`) is available.
 *
 * @example
 * ```ts
 * import { anthropic, memoryUsageLedger, pelen as createRouter } from "@pelen/kit/ai";
 * import { createPelenServer, usageFeature } from "@pelen/kit/server";
 *
 * type User = { tenantId: string };
 * declare function verifySession(req: Request): Promise<User | null>;
 *
 * // ANTHROPIC_API_KEY is read from the server environment at request time.
 * export const server = createPelenServer<User>({
 *   router: createRouter({
 *     providers: [anthropic({ defaultModel: "claude-sonnet-5-5" })],
 *     usage: memoryUsageLedger(),
 *   }),
 *   authorize: verifySession,
 *   usage: usageFeature<User>({
 *     resolveQuery: (ctx, query) => ({
 *       ...query,
 *       tags: { tenant: ctx.tenantId },
 *     }),
 *   }),
 * });
 * ```
 */
export function usageFeature<Ctx = undefined>(
  options?: UsageFeatureOptions<Ctx>,
): PelenFeature<"usage", Ctx> {
  if (options !== undefined && options !== null && typeof options !== "object") {
    throw new TypeError("usageFeature: options must be an object.");
  }
  const opts = (options ?? {}) as Partial<{
    service: UsageService<Ctx>;
    router: Router;
    resolveQuery: CreateUsageServiceOptions<Ctx>["resolveQuery"];
    includeBudget: boolean;
  }>;

  if (opts.service !== undefined) {
    if (
      typeof opts.service !== "object" ||
      opts.service === null ||
      typeof opts.service.get !== "function"
    ) {
      throw new TypeError("usageFeature({ service }) requires a Usage Service with a get() function.");
    }
    if (
      opts.router !== undefined ||
      opts.resolveQuery !== undefined ||
      opts.includeBudget !== undefined
    ) {
      throw new TypeError(
        "usageFeature: pass either service or router/resolveQuery/includeBudget, not both.",
      );
    }
  } else {
    if (opts.router !== undefined && (typeof opts.router !== "object" || opts.router === null)) {
      throw new TypeError("usageFeature: router must be a Router object.");
    }
    if (opts.resolveQuery !== undefined && typeof opts.resolveQuery !== "function") {
      throw new TypeError("usageFeature: resolveQuery must be a function.");
    }
    if (opts.includeBudget !== undefined && typeof opts.includeBudget !== "boolean") {
      throw new TypeError("usageFeature: includeBudget must be a boolean.");
    }
  }

  const feature: InternalFeature = {
    name: "usage",
    [MOUNT]: (env) => {
      let service: UsageService<Ctx>;
      if (opts.service !== undefined) {
        service = opts.service;
      } else {
        const router = opts.router ?? env.router;
        if (router === undefined) {
          throw new TypeError(
            "usageFeature() needs a router or service: pass createPelenServer({ router }), usageFeature({ router }), or usageFeature({ service }).",
          );
        }
        if (typeof router.usage?.query !== "function") {
          throw new TypeError(
            "usageFeature() requires a router with usage reporting enabled (router.usage.query).",
          );
        }
        service = createUsageService<Ctx>({
          router,
          ...(opts.resolveQuery !== undefined ? { resolveQuery: opts.resolveQuery } : {}),
          ...(opts.includeBudget !== undefined ? { includeBudget: opts.includeBudget } : {}),
        });
      }

      const authorize = (req: Request): Ctx => env.ctxOf(req) as Ctx;
      const onError = (err: unknown, ctx: Ctx | undefined): void =>
        env.report(err, { feature: "usage", ctx });
      const handler = createUsageHandler<Ctx>({
        service,
        authorize,
        onError,
      });

      const routes: InternalRoute[] = [
        {
          feature: "usage",
          methods: ["GET"],
          pattern: USAGE_PATH,
          maxBodyBytes: USAGE_MAX_BODY_BYTES,
          handler: (req) => handler(req),
        },
      ];

      return {
        routes,
        features: ["usage"],
      };
    },
  };

  return feature as unknown as PelenFeature<"usage", Ctx>;
}
