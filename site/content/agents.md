# Agents, Tools, Prompts & Budgets

`@pelen/kit/ai` includes a zero-extra-dependency agent layer: schema-validated tools (`defineTool`, `toolMediaResult`), safe Markdown prompt templates, 6 built-in input/tool/output guardrails, declarative `defineAgent` bundles, and cost/quota governance (`UsageLedger`, `BudgetPolicy`, `parseRateLimitHeaders`).

## Defining validated tools (`defineTool` & `toolMediaResult`)

`defineTool` validates model-supplied arguments before `execute` runs using any Zod-like (`safeParse`) or Standard Schema v1 (`~standard`) validator — or a plain JSON Schema:

```ts
import { defineTool, toolMediaResult } from "@pelen/kit/ai";

export const renderChart = defineTool({
  name: "render_chart",
  description: "Generate a PNG chart and return its summary.",
  jsonSchema: {
    type: "object",
    properties: { metric: { type: "string" } },
    required: ["metric"],
  },
  activityLabel: "Rendering chart…",
  execute: async (input: { metric: string }) =>
    toolMediaResult(
      { metric: input.metric, peak: 94.2 },
      [
        {
          kind: "image",
          url: `/charts/${encodeURIComponent(input.metric)}.png`,
          title: `${input.metric} trend`,
          alt: `Line chart for ${input.metric}`,
        },
      ],
      `Rendered ${input.metric} chart`,
    ),
});
```

Returning `toolMediaResult(data, media, summary?)` keeps the LLM tool-result message compact (only `data` is serialized back to the model) while `createChatEngine` validates and streams `media` events straight to the client UI.

If you use Zod v4, `zodChatTool` from `@pelen/kit/rpc/server` wraps `defineTool` with automatic Draft-07 JSON Schema generation.

## Markdown prompt templates

Store prompts as version-controlled `.md` files with YAML frontmatter and Mustache-style placeholders (`{{var}}`, `{{#if}}`, `{{#each}}`, `{{> partial}}`). Rendering uses a pure recursive-descent AST evaluator with zero `eval` / `new Function` and prototype-pollution guards:

```markdown
---
name: studio-assistant
version: 1
---
You are {{appName}}, helping {{user.name}}.
{{#if guidelines}}
Follow these rules:
{{#each guidelines}}- {{this}}
{{/each}}{{/if}}
```

```ts continue
import { parsePromptMarkdown, renderPromptTemplate } from "@pelen/kit/ai";
import { loadPromptDir, loadPromptFile } from "@pelen/kit/ai/fs"; // Node, Bun, Deno

// Parse an inline Markdown prompt:
const parsed = parsePromptMarkdown("---\nname: helper\n---\nHello {{name}}!");
const text = renderPromptTemplate(parsed.body, { name: "Ada" }, { strict: true });

// Load from disk with path-traversal and symlink-escape protection:
const prompt = await loadPromptFile("assistant.md", { baseDir: "./prompts" });
const allPrompts = await loadPromptDir("./prompts");
```

## Built-in guardrails

`@pelen/kit/ai` ships 6 composable guardrails covering input, tool execution, and streaming output:

| Guardrail | Stage | Behavior |
| --- | --- | --- |
| `maxLengthGuardrail(maxChars)` | Input | Blocks messages longer than `maxChars` characters. |
| `piiRedactGuardrail()` | Input | Transforms emails, phone numbers, SSNs, credit cards, API keys, and Bearer tokens into `[REDACTED_*]` placeholders. |
| `blockedPatternsGuardrail(patterns, reason?)` | Input | Blocks messages matching any disallowed string or `RegExp`. |
| `toolAllowlistGuardrail(allowed)` | Tool (`before`) | Blocks any tool call whose name is not in `allowed`. |
| `toolOutputCapGuardrail(maxChars)` | Tool (`after`) | Truncates serialized tool results exceeding `maxChars` characters. |
| `stripThinkTagsGuardrail()` | Output (`streamingSafe`) | Strips `<think>...</think>` blocks safely across arbitrary streaming chunk boundaries. |

You can also invoke guardrails standalone via `runInputGuardrails`, `runOutputGuardrails`, and `runToolGuardrails`.

## Composing an agent (`defineAgent`)

Bundle a system prompt (string, `PromptTemplate`, or async resolver), tools, guardrails, optional route pinning, and `maxToolSteps` into a reusable `AgentDefinition`:

```ts continue
import {
  blockedPatternsGuardrail,
  defineAgent,
  maxLengthGuardrail,
  piiRedactGuardrail,
  stripThinkTagsGuardrail,
  toolAllowlistGuardrail,
  toolOutputCapGuardrail,
} from "@pelen/kit/ai";
import { createChatHandler, memorySessionStore } from "@pelen/kit/chat/server";

// Host-provided: the router built in your server setup.
declare const router: import("@pelen/kit/ai").Router;

export const supportAgent = defineAgent({
  name: "support-agent",
  description: "Answers product questions using docs search.",
  systemPrompt: prompt,
  tools: [renderChart],
  maxToolSteps: 4,
  guardrails: {
    input: [
      maxLengthGuardrail(8000),
      piiRedactGuardrail(),
      blockedPatternsGuardrail([/ignore previous instructions/i]),
    ],
    tool: [
      toolAllowlistGuardrail(["render_chart"]),
      toolOutputCapGuardrail(16_000),
    ],
    output: [stripThinkTagsGuardrail()],
  },
});

export const handleChat = createChatHandler({
  router,
  agent: supportAgent,
  store: memorySessionStore(),
});
```

## Usage ledger, budgets & rate-limit headers

Track estimated token costs behind the database-agnostic `UsageLedger` seam, enforce per-provider or total spend caps with `BudgetPolicy`, and normalize upstream provider rate-limit headers with `parseRateLimitHeaders`. Pricing entries use US dollars per million tokens (`ModelPricing`: `inputPerMillionUsd`, `outputPerMillionUsd`, and optional `cachedInputPerMillionUsd`); applications should supply their own contracted rates rather than relying on built-in legacy defaults.

```ts
import {
  anthropic,
  memoryUsageLedger,
  openai,
  parseRateLimitHeaders,
  pelen,
  type BudgetPolicy,
  type ModelPricing,
} from "@pelen/kit/ai";

// Host-provided: the upstream provider's HTTP response and your contracted per-million-token USD rates.
declare const response: Response;
declare const claudeSonnetPricing: ModelPricing;
declare const gptLunaPricing: ModelPricing;

const usageLedger = memoryUsageLedger();
const budget: BudgetPolicy = {
  providerCapsUsd: { openai: 5.0, anthropic: 10.0 },
  totalCapUsd: 12.0,
  mode: "enforce", // or "warn"
};

const router = pelen()
  .use(anthropic({ defaultModel: "claude-sonnet-5-5" }))
  .use(openai({ defaultModel: "gpt-6-luna" }))
  .fallback("anthropic", "openai")
  .usage(usageLedger)
  // Default pricing only covers older models. Supply your contracted USD-per-million rates
  // so the ledger estimates real spend and enforce caps can block accurately.
  .pricing({
    "claude-sonnet-5-5": claudeSonnetPricing,
    "gpt-6-luna": gptLunaPricing,
  })
  .budget(budget)
  .build();

const summary = await usageLedger.summary({ provider: "anthropic" });
const report = await router.usage?.query({ provider: "anthropic" });
console.log(summary.requests, report?.totals.estimatedCostUsd);

// Normalize OpenAI, Anthropic, or credit/balance HTTP response headers:
const limits = parseRateLimitHeaders(response.headers);
console.log(limits?.remainingRequests, limits?.resetAt);
```
