/**
 * Server-side RPC: tRPC v11 RPC Router factories for chat, AI Settings, usage reporting, system
 * telemetry and Eval, the RPC Fetch Handler with a Hono wrapper, and `zodChatTool`.
 *
 * @remarks Server-only. Requires the Optional Peers `zod` and `@trpc/server`.
 *
 * @packageDocumentation
 */

export {
  createPelenTrpc,
  type PelenTrpcContext,
  type PelenTrpcErrorData,
  type PelenTrpcInstance,
  type SanitizedZodError,
  type SanitizedZodIssue,
} from "./trpc.js";
export { zodChatTool, type ZodChatToolOptions } from "./zod-tool.js";
export {
  createChatTrpcRouter,
  type ChatTrpcRouter,
  type CreateChatTrpcRouterOptions,
} from "./routers/chat.js";
export {
  createAiSettingsTrpcRouter,
  type AiSettingsTrpcRouter,
  type CreateAiSettingsTrpcRouterOptions,
} from "./routers/ai-settings.js";
export {
  createSystemTrpcRouter,
  type CreateSystemTrpcRouterOptions,
  type SystemTrpcRouter,
} from "./routers/system.js";
export {
  createEvalTrpcRouter,
  type CreateEvalTrpcRouterOptions,
  type EvalTrpcAction,
  type EvalTrpcRouter,
} from "./routers/eval.js";
export {
  createUsageTrpcRouter,
  type CreateUsageTrpcRouterOptions,
  type UsageTrpcRouter,
} from "./routers/usage.js";
export { createPelenRouter, type PelenRouterSubRouters } from "./router.js";
export {
  createHonoTrpcRoute,
  createPelenFetchHandler,
  type CreatePelenFetchHandlerOptions,
  type HonoTrpcLikeContext,
  type PelenFetchErrorInfo,
  type PelenFetchHandler,
} from "./adapters.js";
