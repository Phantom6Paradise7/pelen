---
name: pelen-ai
description: Use when routing LLM calls across providers with quota cooldowns, usage budgets, typed tools, Markdown prompts, guardrails, agents, or structured outputs with @pelen/kit/ai.
---

# @pelen/kit/ai

`@pelen/kit/ai` (also re-exported from the root `@pelen/kit` Entry Point) is a quota-aware LLM router supporting OpenAI, Anthropic, Google Gemini, OpenCode Go, LM Studio, OpenAI-compatible servers, and custom transports with automatic fallback, retries, cooldown persistence, usage/budget ledgers, rate-limit header parsing, typed tools, Markdown prompt templates, guardrails, and declarative agents.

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
  gemini,
  lmstudio,
  memoryCooldownStore,
  memoryUsageLedger,
  openai,
  openaiCompatible,
  opencodeGo,
  pelen,
  type BudgetPolicy,
  type UsageLedger,
} from "@pelen/kit/ai";
import { fileCooldownStore, openCodeAuthFile } from "@pelen/kit/ai/fs";

const ledger: UsageLedger = memoryUsageLedger();
const budget: BudgetPolicy = {
  providerCapsUsd: { openai: 25 },
  totalCapUsd: 50,
  mode: "enforce",
};

const router = pelen()
  .use(opencodeGo({ defaultModel: "glm-5.4", credentialSource: openCodeAuthFile() }))
  .use(openai({ defaultModel: "gpt-6-luna" }))
  .use(anthropic({ defaultModel: "claude-sonnet-5-5" }))
  .use(gemini({ defaultModel: "gemini-4-hydrogen" }))
  .use(lmstudio({ defaultModel: "local-model" }))
  .use(openaiCompatible({ id: "vllm", baseURL: "http://127.0.0.1:8000/v1", defaultModel: "qwen" }))
  .fallback("opencode-go", "openai", "anthropic", "gemini", "lmstudio")
  .cooldowns(fileCooldownStore())
  .usage(ledger)
  // Override DEFAULT_MODEL_PRICING with contracted USD/1M-token rates for budget enforcement.
  .pricing({
    "glm-5.4": { inputPerMillionUsd: 0.6, outputPerMillionUsd: 2.2 },
    "gpt-6-luna": { inputPerMillionUsd: 0.4, outputPerMillionUsd: 1.6 },
    "claude-sonnet-5-5": { inputPerMillionUsd: 3, outputPerMillionUsd: 15, cachedInputPerMillionUsd: 0.3 },
  })
  .budget(budget)
  .timeout(30_000)
  .build();
```

Completions, streaming, structured output, catalog, status, and usage/rate-limit helpers:

```ts continue
import {
  DEFAULT_MODEL_PRICING,
  estimateUsageCostUsd,
  evaluateProviderBudget,
  parseRateLimitHeaders,
  type ModelPricing,
} from "@pelen/kit/ai";

declare const yourContractPricing: ModelPricing; // your negotiated per-million-token rates

const completion = await router.complete({ messages: [{ role: "user", content: "Summarize." }] });
for await (const event of router.stream({ messages: [{ role: "user", content: "Haiku." }] })) {
  if (event.type === "text-delta") process.stdout.write(event.text);
}
const structured = await router.completeObject({
  messages: [{ role: "user", content: "Return { ok: true }" }],
  schema: {
    name: "status_check",
    jsonSchema: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] },
    validate: (v: unknown): { ok: boolean } => {
      if (typeof v !== "object" || v === null || typeof (v as { ok?: unknown }).ok !== "boolean") throw new Error("Expected { ok: boolean }");
      return { ok: (v as { ok: boolean }).ok };
    },
  },
});
const status = await router.status(); // includes observed rateLimits and usage budget status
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
const cost = estimateUsageCostUsd("gpt-6-luna", 1_000, 500, { ...DEFAULT_MODEL_PRICING, "gpt-6-luna": yourContractPricing });
const budgetCheck = evaluateProviderBudget(budget, "openai", cost, cost);
const rateLimits = parseRateLimitHeaders(new Headers());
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
- `memoryCooldownStore()` (`@pelen/kit/ai`) / `fileCooldownStore({ path?, lockTimeoutMs? })` (`@pelen/kit/ai/fs`, Node/Bun/Deno) — atomic lock-guarded JSON defaulting to `<cacheRoot>/pelen/cooldowns.json` (`$XDG_CACHE_HOME` or `~/.cache`). Implement `CooldownStore` (`get`, `set`, `list`) for DB-backed persistence.
- `memoryUsageLedger()` / custom `UsageLedger` (`record`, `summary`) + `BudgetPolicy` (`providerCapsUsd`, `totalCapUsd`, `mode: "warn" | "enforce"`) + `DEFAULT_MODEL_PRICING`, `estimateUsageCostUsd`, `evaluateProviderBudget`.
- Error classes: `PelenError` (`.code`, `.route`, `.status`, `.retryAfterMs`, `.hint`, `.toJSON()`; `hint` names the checked key sources, never values), `ModelNotAllowedError`, `RoutesExhaustedError`.
- Helper exports: `isDefinedTool`, `isToolMediaResult`, `runInputGuardrails`, `runOutputGuardrails`, `runToolGuardrails`; `loadPromptFile`/`loadPromptDir` live in `@pelen/kit/ai/fs`.
- Route Ladders & discovery: pass `RequestOptions.ladder` (`complete`/`stream`/`completeObject`) or `StatusOptions.ladder`. Use `router.ladderSettings.validateLadder(ladder)` for allowlist checks and `router.ladderSettings.listProviderModels(provider, { refresh?, signal? })` for cached, coalesced Eligible Models with non-fatal `issues` (`"unconfigured" | "unsupported" | "unauthorized" | "rate_limited" | "timeout" | "unavailable"`) and stale/Catalog fallback without mutating cooldowns.
- Google Gemini (`gemini()`, default id `"gemini"`, custom `id`, `"google-gemini"` protocol): native Developer API `v1beta` (`DEFAULT_GEMINI_BASE_URL`) with header-only `x-goog-api-key` auth (never query params; reserved/stripped from custom headers). Keys resolve `apiKey` -> `GEMINI_API_KEY` -> `GOOGLE_API_KEY` -> `credentialSource` (provider `env`, including `{}`, overrides `RouterConfig.env`; unconfigured skips on ladders, pinned throws `auth`). Maps base64 to `inlineData` and URLs to `fileData` without downloading (PDF/audio/video via `file` MIME types), tools to `functionDeclarations` (`parametersJsonSchema`) with `toolChoice` and server-side in-turn `thoughtSignature` replay, and structured output via `responseJsonSchema` / `json_object` / prompt fallback. `thoughtsTokenCount` is included in billable `outputTokens` (`reasoning: "preserve" | "strip"`). Live `listModels()` filters `generateContent`, falls back to `KNOWN_MODELS.gemini` only on `DEFAULT_GEMINI_BASE_URL` (isolated on custom proxies). `DEFAULT_MODEL_PRICING` has standard paid-tier rates; override via `RouterConfig.pricing`. Vertex AI and Files API uploads are out of scope.
- Known Models: `KNOWN_MODELS`, `getKnownModel`, `findKnownModels`, `isCurrentModelId`, `listKnownModels`, `KNOWN_MODEL_PATTERNS`; `ModelId<P>` completes only current IDs while any string compiles.

## Composition rules

- Supply keys via the runtime environment or an explicit Env Source: keys resolve as `apiKey`, then the Env Source (`pelen({ env, providers })`, `pelen().env(env)` or provider `env`; default `Deno.env`, then `process.env`, then `Bun.env`), then `credentialSource`. An Env Source is a record (`process.env`, Workers bindings), an object with `.get(name)` (`Deno.env`, `Map`) or a function; read one with `readEnv(name, env)`.
- Add `credentialSource` (a lazy `CredentialSource`, e.g. `openCodeAuthFile()` from `@pelen/kit/ai/fs`) for file-based or rotated keys; `opencodeGo({ authFile })` was removed.
- Cloudflare Workers (https://pelen.dev/runtimes): create `const cooldowns = memoryCooldownStore()` at module scope and build the router once per `env` (module-scope `WeakMap<object, Router>`) with `pelen({ env, cooldowns, providers })`, never per request; never import `@pelen/kit/ai/fs` in edge bundles.
- Share one built `Router` instance across requests so cooldowns, usage budgets, and OpenCode Go default sessions stay consistent.
- Use `defineTool` (or `zodChatTool` from `@pelen/kit/rpc/server`) and `defineAgent` to share tools, Markdown prompts, and guardrails directly with `createChatEngine` / `createChatHandler`.
- Use `allow` on providers when exposing user-selectable models through `createAiSettingsHandler`.
- Test ladders, cooldowns and retries with `@pelen/kit/testing` (`createTestRouter`, `scriptedProvider`, `testClock`, `expectRoutes`; see the `pelen-testing` skill) instead of hand-written transports.
- Prefer current model IDs; check `getKnownModel(provider, id)?.lifecycle` and use its `replacement` when it is not `"current"`.

## Anti-patterns

- Importing `@pelen/kit/ai` in browser bundles or passing API keys through client code.
- Creating a fresh `fileCooldownStore()` per request with conflicting lock files or ignoring `PelenError` codes.
- Pinning a route (`{ provider, model }`) while expecting automatic fallback unless `fallback: true` is explicitly set.
- Bypassing `renderPromptTemplate` with `eval` or unsanitized string interpolation for user-authored templates.
- Ignoring `RoutesExhaustedError` or swallowing `PelenError.code` instead of handling rate limits, auth failures, and budget blocks explicitly.
