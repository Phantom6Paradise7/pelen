---
name: pelen-ai
description: Use when routing LLM calls across providers with quota cooldowns, usage budgets, typed tools, Markdown prompts, guardrails, agents, or structured outputs with @pelen/kit/ai.
---

# @pelen/kit/ai

`@pelen/kit/ai` (also re-exported from the root `@pelen/kit` Entry Point) is a quota-aware LLM router supporting OpenAI, Anthropic, OpenCode Go, LM Studio, OpenAI-compatible servers, and custom transports with automatic fallback, retries, cooldown persistence, usage/budget ledgers, rate-limit header parsing, typed tools, Markdown prompt templates, guardrails, and declarative agents.

## When to use

Use this skill when configuring multi-provider LLM routing on Node, Bun or Deno, tracking token/spend budgets (`UsageLedger`, `BudgetPolicy`), defining schema-validated tools (`defineTool`) or agents (`defineAgent`), loading Markdown prompt templates, enforcing input/output/tool guardrails, or requesting validated structured JSON outputs.

API reference: `https://pelen.dev/docs/api/ai.md` and `https://pelen.dev/docs/api/ai-fs.md` (filesystem helpers).

## Install

```bash
npm install @pelen/kit
# or: bun add @pelen/kit | pnpm add @pelen/kit | yarn add @pelen/kit
```

`@pelen/kit/ai` depends only on `openai` and Web-standard APIs; host features (`fileCooldownStore`, `loadPromptFile`, `loadPromptDir`, `openCodeAuthFile`) live in the Host Entry Point `@pelen/kit/ai/fs` (Node, Bun, Deno). It never imports SolidJS, `@trpc/*`, or `zod`.

## Core API

Fluent builder (`pelen()`) or declarative config (`createRouter()`):

```ts
import {
  PelenError,
  anthropic,
  lmstudio,
  memoryCooldownStore,
  memoryUsageLedger,
  openai,
  openaiCompatible,
  opencodeGo,
  pelen,
  type BudgetPolicy,
  type ModelPricing,
  type QueryableUsageLedger,
} from "@pelen/kit/ai";
import { fileCooldownStore, openCodeAuthFile } from "@pelen/kit/ai/fs";

// Contracted USD-per-million rates (`inputPerMillionUsd`, `outputPerMillionUsd`, optional `cachedInputPerMillionUsd`).
declare const glmPricing: ModelPricing;
declare const gptLunaPricing: ModelPricing;
declare const claudeSonnetPricing: ModelPricing;

const ledger: QueryableUsageLedger = memoryUsageLedger();
const budget: BudgetPolicy = { providerCapsUsd: { openai: 25 }, totalCapUsd: 50, mode: "enforce" };

const router = pelen()
  .use(opencodeGo({ defaultModel: "glm-5.4", credentialSource: openCodeAuthFile() }))
  .use(openai({ defaultModel: "gpt-6-luna" }))
  .use(anthropic({ defaultModel: "claude-sonnet-5-5" }))
  .use(lmstudio({ defaultModel: "local-model" }))
  .use(openaiCompatible({ id: "vllm", baseURL: "http://127.0.0.1:8000/v1", defaultModel: "qwen" }))
  .fallback("opencode-go", "openai", "anthropic", "lmstudio")
  .cooldowns(fileCooldownStore())
  .usage(ledger)
  // Default pricing only covers older models; supply your contracted USD-per-million rates.
  .pricing({
    "glm-5.4": glmPricing,
    "gpt-6-luna": gptLunaPricing,
    "claude-sonnet-5-5": claudeSonnetPricing,
  })
  .budget(budget)
  .timeout(30_000)
  .build();
```

Completions, streaming, structured output, catalog, status, and usage/rate-limit helpers:

```ts continue
import {
  DEFAULT_MODEL_PRICING,
  UnsupportedUsageQueryError,
  estimateUsageCostUsd,
  evaluateProviderBudget,
  parseRateLimitHeaders,
  resolveUsageCostUsd,
  type UsageAttribution,
  type UsageQuery,
} from "@pelen/kit/ai";

const attribution: UsageAttribution = { scope: "chat", sessionId: "session-1", tags: { tenant: "acme" } };
const completion = await router.complete({
  messages: [{ role: "user", content: "Summarize." }],
  attribution,
});
for await (const event of router.stream({ messages: [{ role: "user", content: "Haiku." }] })) {
  if (event.type === "text-delta") process.stdout.write(event.text);
}
const structured = await router.completeObject({
  messages: [{ role: "user", content: "Return { ok: true }" }],
  schema: {
    name: "status_check",
    jsonSchema: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] },
    validate: (v: unknown): { ok: boolean } => {
      if (typeof v !== "object" || v === null || typeof (v as { ok?: unknown }).ok !== "boolean") {
        throw new Error("Expected { ok: boolean }");
      }
      return { ok: (v as { ok: boolean }).ok };
    },
  },
});
const status = await router.status(); // includes observed rateLimits and usage budget status
const usageQuery: UsageQuery = { scope: "chat", since: Date.now() - 86_400_000 };
const usageReport = await router.usage?.query(usageQuery);
const customLadder = [
  { provider: "anthropic", model: "claude-sonnet-5-5" },
  { provider: "openai", model: "gpt-6-luna" },
] as const;
router.ladderSettings?.validateLadder(customLadder);
const discovered = await router.ladderSettings?.listProviderModels("openai");
const ladderStatus = await router.status({ ladder: customLadder });
const ladderReply = await router.complete({
  messages: [{ role: "user", content: "Summarize." }],
  ladder: customLadder,
});
const pricingTable = { ...DEFAULT_MODEL_PRICING, "gpt-6-luna": gptLunaPricing };
const cost = estimateUsageCostUsd("gpt-6-luna", 1_000, 500, pricingTable);
const resolvedCost = resolveUsageCostUsd("gpt-6-luna", 1_000, 500, pricingTable);
const budgetCheck = evaluateProviderBudget(budget, "openai", cost, cost);
const rateLimits = parseRateLimitHeaders(new Headers());
void [usageReport, resolvedCost, UnsupportedUsageQueryError];
```

Typed tools, Markdown prompts, 6 built-in guardrails, and declarative agents:

```ts
import {
  blockedPatternsGuardrail,
  defineAgent,
  defineTool,
  maxLengthGuardrail,
  parsePromptMarkdown,
  piiRedactGuardrail,
  renderPromptTemplate,
  runInputGuardrails,
  runOutputGuardrails,
  runToolGuardrails,
  stripThinkTagsGuardrail,
  toolAllowlistGuardrail,
  toolMediaResult,
  toolOutputCapGuardrail,
} from "@pelen/kit/ai";
import { loadPromptDir, loadPromptFile } from "@pelen/kit/ai/fs";

const renderChart = defineTool({
  name: "render_chart",
  description: "Generate a chart image",
  activityLabel: "Rendering chart",
  input: {
    safeParse: (raw: unknown) =>
      typeof raw === "object" && raw !== null && typeof (raw as { title?: unknown }).title === "string"
        ? { success: true as const, data: { title: (raw as { title: string }).title } }
        : { success: false as const, error: new Error("title required") },
  },
  jsonSchema: { type: "object", properties: { title: { type: "string" } }, required: ["title"] },
  execute: ({ title }) =>
    toolMediaResult(
      { title },
      [{ kind: "image", url: `/charts/${encodeURIComponent(title)}.png`, alt: title }],
      `Rendered ${title}`,
    ),
});

const prompt = parsePromptMarkdown("---\nname: analyst\n---\nYou assist {{team}}.");
const systemText = renderPromptTemplate(prompt.body, { team: "ops" });

const analystAgent = defineAgent({
  name: "analyst",
  systemPrompt: systemText,
  tools: [renderChart],
  maxToolSteps: 6,
  guardrails: {
    input: [maxLengthGuardrail(16_000), piiRedactGuardrail(), blockedPatternsGuardrail([/ignore previous/i])],
    output: [stripThinkTagsGuardrail()],
    tool: [toolAllowlistGuardrail(["render_chart"]), toolOutputCapGuardrail(8_000)],
  },
});
```

Cooldown & usage persistence:
- `memoryCooldownStore()` (`@pelen/kit/ai`) / `fileCooldownStore({ path?, lockTimeoutMs? })` (`@pelen/kit/ai/fs`, Node/Bun/Deno): lock-guarded JSON at `<cacheRoot>/pelen/cooldowns.json`. Implement `CooldownStore` (`get`, `set`, `list`) for DB persistence.
- `memoryUsageLedger()` (`QueryableUsageLedger`) / custom `UsageLedger` (`record`, `summary`, optional `query(filter?: UsageQuery)`) + `BudgetPolicy` (`providerCapsUsd`, `totalCapUsd`, `mode: "warn" | "enforce"`) + `DEFAULT_MODEL_PRICING`, `estimateUsageCostUsd`, `resolveUsageCostUsd` (`pricingKnown`), `evaluateProviderBudget`.
- Usage attribution & reporting: `RequestOptions.attribution` (`UsageAttribution`: `scope`, `sessionId`, bounded string `tags`) is normalized/frozen for accounting and stripped before any provider `Transport` (distinct from OpenCode Go `session`; never store secrets/PII in `tags`). `memoryUsageLedger().query()` uses half-open `[since, until)`, tracks `pricingKnown`/`tokensReported` (`unpricedRequests`/`unreportedRequests`), and sets `truncated: true` on eviction. Legacy two-method ledgers serve global/`provider`/`since` queries and throw `UnsupportedUsageQueryError` on unsupported filters. `Router.usage` exposes `query()` (`RouterUsageReport` with `generatedAt` and optional unfiltered `budget`) and `estimate(model, usage)`.
- Errors & helpers: `PelenError` (`.code`, `.route`, `.status`, `.retryAfterMs`, `.hint`, `.toJSON()`), `ModelNotAllowedError`, `RoutesExhaustedError`, `UnsupportedUsageQueryError`, `isDefinedTool`, `isToolMediaResult`, `runInputGuardrails`, `runOutputGuardrails`, `runToolGuardrails`; `loadPromptFile`/`loadPromptDir` in `@pelen/kit/ai/fs`.
- Route Ladders & discovery: `RequestOptions.ladder`, `StatusOptions.ladder`, `router.ladderSettings.validateLadder(ladder)`, `router.ladderSettings.listProviderModels(provider, { refresh?, signal? })` (cached, coalesced, non-fatal `issues`, fallback to cache/Catalog without mutating cooldowns).
- Known Models: `KNOWN_MODELS`, `getKnownModel`, `findKnownModels`, `isCurrentModelId`, `listKnownModels`, `KNOWN_MODEL_PATTERNS`; `ModelId<P>` completes current IDs while accepting any string.

## Composition rules

- Resolve keys via `apiKey`, then Env Source (`pelen({ env, providers })`, default `Deno.env` -> `process.env` -> `Bun.env`; read with `readEnv(name, env)`), then lazy `credentialSource` (`openCodeAuthFile()` from `@pelen/kit/ai/fs`).
- For the Cloudflare Workers example and local test coverage, see https://pelen.dev/runtimes. Pass bindings explicitly: create `const cooldowns = memoryCooldownStore()` at module scope and build the router once per `env` (cache it in a module-scope `WeakMap<object, Router>` keyed by `env`) with `pelen({ env, cooldowns, providers })`, never per request inside `fetch` (each request would start with empty cooldowns); never import `@pelen/kit/ai/fs` in edge bundles.
- Share one built `Router` across requests so cooldowns, usage budgets, and OpenCode Go sessions stay consistent; use `allow` when exposing models in AI settings.
- Use `defineTool` (or `zodChatTool`) and `defineAgent` with `createChatEngine`/`createChatHandler`; test ladders with `@pelen/kit/testing` (`pelen-testing` skill); prefer current model IDs.

## Anti-patterns

- Importing `@pelen/kit/ai` in browsers or leaking API keys to clients.
- Creating a fresh `fileCooldownStore()` per request or ignoring `PelenError`/`RoutesExhaustedError`.
- Pinning `{ provider, model }` while expecting fallback without `fallback: true`.
- Bypassing `renderPromptTemplate` with `eval` or unsanitized interpolation.
