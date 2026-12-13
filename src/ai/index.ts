/**
 * Quota-aware LLM Router with Providers, Fallback Ladders, Cooldowns, Usage Ledgers and Budget
 * Policies, plus Eligible Model discovery, Defined Tools, Prompt Templates, Guardrails and Agent Definitions.
 *
 * @remarks Server-only. The only runtime dependency is `openai`; persistence sits behind
 * {@link CooldownStore} and {@link UsageLedger}.
 *
 * @packageDocumentation
 */

import { createBuilder } from "./builder.js";
import { createRouter } from "./router/router.js";
import type { Router, RouterBuilder, RouterConfig } from "./types.js";

/**
 * Starts a fluent {@link RouterBuilder} that collects Providers, the Ladder, policy and stores
 * before {@link RouterBuilder.build} creates the Router; `pelen(config)` instead creates a Router
 * directly from a {@link RouterConfig}.
 *
 * @returns An empty builder from `pelen()`, or a ready {@link Router} from `pelen(config)`.
 * @remarks Providers resolve credentials at request time using the configured sources. The config is
 * validated when {@link RouterBuilder.build} runs.
 * @example Web-standard Router
 * ```ts
 * import { openai, pelen } from "@pelen/kit/ai";
 *
 * const router = pelen().use(openai({ defaultModel: "gpt-6-luna" })).build();
 * ```
 * @example Fluent builder with file-backed Cooldowns on Node, Bun or Deno
 * ```ts
 * import { anthropic, openai, pelen } from "@pelen/kit/ai";
 * import { fileCooldownStore } from "@pelen/kit/ai/fs";
 *
 * const router = pelen()
 *   .use(anthropic({ defaultModel: "claude-sonnet-5-5" }))
 *   .use(openai({ defaultModel: "gpt-6.2-sol" }))
 *   .fallback("anthropic", "openai")
 *   .cooldowns(fileCooldownStore())
 *   .policy({ retry: { maxRetries: 2, baseDelayMs: 250, maxDelayMs: 2_000 } })
 *   .timeout(60_000)
 *   .build();
 *
 * const { text } = await router.complete({
 *   messages: [{ role: "user", content: "Summarize the release notes." }],
 * });
 * ```
 * @see {@link createRouter}
 */
export function pelen(): RouterBuilder;
/**
 * Creates a Router directly from a {@link RouterConfig}.
 *
 * @param config - Providers, Ladder, routing policy, stores and optional `env` and `clock` overrides.
 * @returns A ready {@link Router}.
 * @throws {@link PelenError} with `code` `"configuration"` when `config` is invalid: no Providers,
 * duplicate Provider IDs, a default Model outside its Allowlist, an unknown or repeated Ladder
 * entry, or out-of-range policy, timeout, pricing or budget values.
 * @remarks Providers resolve credentials at request time using the configured sources.
 * @example
 * ```ts
 * import { anthropic, openai, pelen } from "@pelen/kit/ai";
 *
 * const router = pelen({
 *   providers: [
 *     anthropic({ defaultModel: "claude-sonnet-5-5" }),
 *     openai({ defaultModel: "gpt-6.2-sol" }),
 *   ],
 *   fallback: ["anthropic", "openai"],
 *   policy: { defaultCooldownMs: 30_000 },
 * });
 * ```
 * @see {@link createRouter}
 */
export function pelen(config: RouterConfig): Router;
export function pelen(config?: RouterConfig): RouterBuilder | Router {
  return config === undefined ? createBuilder(createRouter) : createRouter(config);
}

export { createRouter };
export { opencodeGo, openai, anthropic, openaiCompatible, lmstudio, custom } from "./providers/index.js";
export { PELEN_VERSION, PELEN_USER_AGENT } from "./providers/opencode-go.js";
export { memoryCooldownStore } from "./cooldowns/index.js";
export type { MemoryCooldownStoreOptions } from "./cooldowns/index.js";
export { parseRateLimitHeaders } from "./transports/rate-limits.js";
export type { ProviderRateLimits, RateLimitHeadersInput } from "./transports/rate-limits.js";
export {
  DEFAULT_MODEL_PRICING,
  UnsupportedUsageQueryError,
  estimateUsageCostUsd,
  evaluateProviderBudget,
  memoryUsageLedger,
  resolveUsageCostUsd,
} from "./usage/index.js";
export type {
  BudgetEvaluation,
  BudgetMode,
  BudgetPolicy,
  MemoryUsageLedgerOptions,
  ModelPricing,
  ProviderPricingTable,
  ProviderUsageStatus,
  QueryableUsageLedger,
  RouterUsage,
  RouterUsageReport,
  UsageAttribution,
  UsageBreakdownRow,
  UsageBudgetSnapshot,
  UsageBudgetStatus,
  UsageLedger,
  UsageQuery,
  UsageRecord,
  UsageReport,
  UsageScope,
  UsageSummary,
  UsageSummaryFilter,
  UsageTotals,
  UsageWindow,
} from "./usage/index.js";
export { PelenError, ModelNotAllowedError, RoutesExhaustedError } from "./errors.js";
export type { PelenErrorOptions } from "./errors.js";
export { readEnv } from "./env.js";
export type { CredentialSource, CredentialSourceContext, EnvSource } from "./env.js";
export {
  defineTool,
  isDefinedTool,
  isToolMediaResult,
  toolMediaResult,
} from "./tools/index.js";
export type {
  DefinedTool,
  DefineToolOptions,
  InferToolInput,
  StandardSchemaIssue,
  StandardSchemaV1,
  ToolInputSchema,
  ToolMediaItem,
  ToolMediaKind,
  ToolMediaResult,
  ZodLikeSchema,
} from "./tools/index.js";
export {
  parsePromptMarkdown,
  renderPromptTemplate,
} from "./prompts/index.js";
export type {
  ParsedPromptMarkdown,
  PromptFrontmatterValue,
  PromptMeta,
  PromptScalar,
  PromptTemplate,
  RenderPromptTemplateOptions,
} from "./prompts/index.js";
export {
  blockedPatternsGuardrail,
  defineAgent,
  maxLengthGuardrail,
  piiRedactGuardrail,
  runInputGuardrails,
  runOutputGuardrails,
  runToolGuardrails,
  stripThinkTagsGuardrail,
  toolAllowlistGuardrail,
  toolOutputCapGuardrail,
} from "./agents/index.js";
export type {
  AgentDefinition,
  AgentDefinitionOptions,
  AgentGuardrails,
  AgentRouteSelector,
  AgentSystemPrompt,
  GuardrailVerdict,
  InputGuardrail,
  OutputGuardrail,
  StreamingTextTransform,
  ToolGuardrail,
  ToolGuardrailInput,
} from "./agents/index.js";
export type * from "./types.js";
export {
  KNOWN_MODELS,
  KNOWN_MODEL_PATTERNS,
  findKnownModels,
  getKnownModel,
  isCurrentModelId,
  listKnownModels,
} from "./models.js";
export type {
  AnthropicKnownModels,
  CurrentModelId,
  KnownModel,
  KnownModelEntry,
  KnownModelId,
  KnownModelProvider,
  KnownModelsTable,
  ModelId,
  ModelLifecycle,
  OpenAIKnownModels,
  OpenCodeGoKnownModels,
} from "./models.js";
