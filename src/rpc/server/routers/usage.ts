import { TRPCError } from "@trpc/server";
import { UsageServiceError, type UsageService } from "../../../chat/server/index.js";
import { UsageSnapshotQuerySchema, UsageSnapshotSchema } from "../../usage-schemas.js";
import {
  createPelenTrpc,
  resolveServiceContext,
  type PelenTrpcContext,
  type PelenTrpcInstance,
} from "../trpc.js";

/**
 * Options for {@link createUsageTrpcRouter}.
 *
 * @typeParam Ctx - Usage Service context type, or `undefined` for a context-free service.
 */
export interface CreateUsageTrpcRouterOptions<Ctx extends object | undefined = undefined> {
  /** Usage Service serving the `get` query procedure. */
  service: UsageService<Ctx>;
  /**
   * Shared root instance from {@link createPelenTrpc}.
   * @default undefined — a new instance is created.
   */
  trpc?: PelenTrpcInstance<PelenTrpcContext<Ctx>>;
}

const OptionalUsageSnapshotQuerySchema = UsageSnapshotQuerySchema.optional();
const INTERNAL_ERROR_MESSAGE = "Internal server error.";

function mapUsageServiceError(err: unknown): TRPCError {
  if (err instanceof TRPCError) {
    return err;
  }
  if (err instanceof UsageServiceError) {
    switch (err.code) {
      case "bad_request":
      case "unsupported_usage_query":
        return new TRPCError({ code: "BAD_REQUEST", message: err.message });
      case "usage_unavailable":
        return new TRPCError({ code: "SERVICE_UNAVAILABLE", message: err.message });
      case "unauthorized":
        return new TRPCError({ code: "UNAUTHORIZED", message: err.message });
      case "forbidden":
        return new TRPCError({ code: "FORBIDDEN", message: err.message });
      case "internal":
        return new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: INTERNAL_ERROR_MESSAGE,
        });
    }
  }
  return new TRPCError({
    code: "INTERNAL_SERVER_ERROR",
    message: INTERNAL_ERROR_MESSAGE,
    cause: err,
  });
}

/**
 * Creates a usage reporting RPC Router exposing the `get` query procedure backed by a
 * {@link UsageService}.
 *
 * Validates optional query input with {@link UsageSnapshotQuerySchema}, forwards the resolved
 * request context to the Usage Service, and validates the returned {@link UsageSnapshot} with
 * {@link UsageSnapshotSchema}.
 *
 * @typeParam Ctx - Usage Service context type.
 * @param options - Usage Service and optional shared root instance.
 * @returns The usage RPC Router, to mount as `usage` in {@link createPelenRouter}.
 * @remarks Server-only. Requires the Optional Peers `@trpc/server` and `zod`. Maps
 * `UsageServiceError` codes to client-safe tRPC errors (`bad_request` and
 * `unsupported_usage_query` to `BAD_REQUEST`, `usage_unavailable` to `SERVICE_UNAVAILABLE`,
 * `unauthorized` to `UNAUTHORIZED`, `forbidden` to `FORBIDDEN`, and `internal` or unexpected
 * errors to a sanitized `INTERNAL_SERVER_ERROR`).
 * @example
 * ```ts
 * import { anthropic, pelen } from "@pelen/kit/ai";
 * import { createUsageService } from "@pelen/kit/chat/server";
 * import { createPelenRouter, createUsageTrpcRouter } from "@pelen/kit/rpc/server";
 *
 * const router = pelen().use(anthropic({ defaultModel: "claude-sonnet-5-5" })).build();
 * const service = createUsageService({ router });
 *
 * export const appRouter = createPelenRouter({
 *   usage: createUsageTrpcRouter({ service }),
 * });
 * ```
 */
export function createUsageTrpcRouter<Ctx extends object | undefined = undefined>(
  options: CreateUsageTrpcRouterOptions<Ctx>,
) {
  const t = options.trpc ?? createPelenTrpc<PelenTrpcContext<Ctx>>();

  return t.router({
    get: t.procedure
      .input(OptionalUsageSnapshotQuerySchema)
      .output(UsageSnapshotSchema)
      .query(async ({ ctx, input }) => {
        try {
          return await options.service.get(resolveServiceContext<Ctx>(ctx), input);
        } catch (err) {
          throw mapUsageServiceError(err);
        }
      }),
  });
}

/**
 * Usage reporting RPC Router returned by {@link createUsageTrpcRouter}.
 *
 * @typeParam Ctx - Usage Service context type.
 */
export type UsageTrpcRouter<Ctx extends object | undefined = undefined> = ReturnType<
  typeof createUsageTrpcRouter<Ctx>
>;
