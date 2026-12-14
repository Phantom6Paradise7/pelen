import type { AnyTRPCRouter, TRPCRouterRecord, inferRouterContext } from "@trpc/server";
import { createPelenTrpc, type PelenTrpcContext, type PelenTrpcInstance } from "./trpc.js";

/** Sub-routers mounted by {@link createPelenRouter}; omitted keys are not mounted. */
export interface PelenRouterSubRouters {
  /** Chat RPC Router mounted at `chat`, usually from {@link createChatTrpcRouter}. */
  chat?: AnyTRPCRouter | TRPCRouterRecord;
  /** AI Settings RPC Router mounted at `aiSettings`, usually from {@link createAiSettingsTrpcRouter}. */
  aiSettings?: AnyTRPCRouter | TRPCRouterRecord;
  /** System telemetry RPC Router mounted at `system`, usually from {@link createSystemTrpcRouter}. */
  system?: AnyTRPCRouter | TRPCRouterRecord;
  /** Eval RPC Router mounted at `eval`, usually from {@link createEvalTrpcRouter}. */
  eval?: AnyTRPCRouter | TRPCRouterRecord;
  /** Usage reporting RPC Router mounted at `usage`, usually from {@link createUsageTrpcRouter}. */
  usage?: AnyTRPCRouter | TRPCRouterRecord;
}

type IsGenericRecord<T> = Record<string, unknown> extends T ? true : false;

type SubRouterContext<T> = T extends AnyTRPCRouter
  ? inferRouterContext<T> extends object
    ? inferRouterContext<T>
    : Record<string, unknown>
  : Record<string, unknown>;

type NarrowContext<A, B> = IsGenericRecord<A> extends true
  ? B
  : IsGenericRecord<B> extends true
    ? A
    : A & B;

type InferPelenContext<T extends PelenRouterSubRouters> = PelenTrpcContext<
  NarrowContext<
    NarrowContext<
      NarrowContext<
        NarrowContext<SubRouterContext<T["chat"]>, SubRouterContext<T["aiSettings"]>>,
        SubRouterContext<T["system"]>
      >,
      SubRouterContext<T["eval"]>
    >,
    SubRouterContext<T["usage"]>
  >
>;

type PresentSubRouters<T extends PelenRouterSubRouters> = {
  [K in keyof T as undefined extends T[K] ? never : K]: NonNullable<T[K]>;
};

/**
 * Composes optional `chat`, `aiSettings`, `system`, `eval` and `usage` sub-routers into one root
 * RPC Router with pelen's sanitized error formatter.
 *
 * The request context type is inferred from the sub-routers' contexts.
 *
 * @typeParam TRouters - Sub-routers to mount.
 * @param routers - Sub-routers keyed by mount point.
 * @param trpc - Root instance from {@link createPelenTrpc}; a new one is created when omitted.
 * @returns The root RPC Router; export its type for {@link createPelenClient}.
 * @remarks Server-only. Requires the Optional Peers `@trpc/server` and `zod`.
 * @example
 * ```ts
 * import { anthropic, pelen } from "@pelen/kit/ai";
 * import { createChatEngine } from "@pelen/kit/chat/server";
 * import { createNativeSystemSampler } from "@pelen/kit/system/native";
 * import {
 *   createChatTrpcRouter,
 *   createPelenRouter,
 *   createSystemTrpcRouter,
 * } from "@pelen/kit/rpc/server";
 *
 * const router = pelen().use(anthropic({ defaultModel: "claude-sonnet-5-5" })).build();
 * const engine = createChatEngine({ router });
 *
 * export const appRouter = createPelenRouter({
 *   chat: createChatTrpcRouter({ engine }),
 *   system: createSystemTrpcRouter({ sampler: createNativeSystemSampler() }),
 * });
 * export type AppRouter = typeof appRouter;
 * ```
 */
export function createPelenRouter<TRouters extends PelenRouterSubRouters>(
  routers: TRouters,
  trpc?: PelenTrpcInstance<InferPelenContext<TRouters>>,
) {
  const t = trpc ?? createPelenTrpc<InferPelenContext<TRouters>>();
  const record: Record<string, AnyTRPCRouter | TRPCRouterRecord> = {};

  if (routers.chat !== undefined) {
    record.chat = routers.chat;
  }
  if (routers.aiSettings !== undefined) {
    record.aiSettings = routers.aiSettings;
  }
  if (routers.system !== undefined) {
    record.system = routers.system;
  }
  if (routers.eval !== undefined) {
    record.eval = routers.eval;
  }
  if (routers.usage !== undefined) {
    record.usage = routers.usage;
  }

  return t.router(record as PresentSubRouters<TRouters>);
}
