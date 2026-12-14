# Evaluation Lab (`@pelen/kit/eval`)

`@pelen/kit/eval` and `@pelen/kit/eval/server` give your application a database-agnostic, multimodal evaluation workbench: versioned datasets, 15 built-in deterministic, technical media, and LLM/VLM judge scorers, a deterministic-first Hard-Fail Invariant, live Eval Protocol SSE streaming (`x-pelen-eval: 1`), baseline regression comparison, Human Review concordance, AI Curation Copilot tools, optional tRPC v11 integration, and the reactive `<EvalLab>` workspace in `@pelen/kit/ui`.

## Three host integration seams

Like the rest of `pelen`, evaluation never couples to SQLite, Postgres, Drizzle, or any specific application framework. You plug your app in through three small interfaces from `@pelen/kit/eval/server`:

1. **`EvalStore`** — Persists datasets, cases, scorers, runs, case results, pinned baselines, and human reviews. Ships with `memoryEvalStore()` for tests/prototyping and `fileEvalStore({ dir })` from `@pelen/kit/eval/fs` for local JSON-on-disk storage (Node, Bun, Deno).
2. **`EvalTarget`** — Executed once per `EvalCase` during a run to produce an `EvalTargetOutput` (`text`, `json`, multimodal `artifacts`, `toolCalls`, `latencyMs`, `inputTokens`, `outputTokens`, `costUsd`). Built-in factories: `createFunctionTarget`, `createPassthroughTarget`, `createRouterPromptTarget`, `createStructuredTarget`, and `createHttpTarget`.
3. **`EvalIngestionAdapter`** — Maps records from your database, production logs, or JSONL files into canonical `EvalIngestionItem` cases keyed by `externalId` for idempotent re-sync. Built-in factories: `createJsonlIngestionAdapter` and `createRecordMapperAdapter`.

## 15 built-in scorers, Judge Panel & Hard-Fail Invariant

`createDefaultScorerRegistry({ router })` ships 15 scorers across three tiers:

| Tier | Scorer kinds | Purpose |
| --- | --- | --- |
| Deterministic (10) | `exact_match`, `contains`, `regex`, `json_schema`, `json_field_match`, `numeric_range`, `label_match`, `guardrail_compliance`, `latency_budget`, `cost_budget` | Fast, repeatable checks on text, JSON, labels, guardrails, latency, and spend |
| Media technical (3) | `image_technical`, `audio_technical`, `video_transition` | Resolution, aspect ratio, format, loudness/duration, and transition frame/seam invariants |
| LLM / VLM Judges (2) | `llm_judge`, `judge_panel` | Structured rubric grading on a pinned `@pelen/kit/ai` route or a multi-judge panel with mean/median aggregation, spread, and agreement |

### Hard-Fail Invariant

Deterministic and technical scorers execute before LLM/VLM judges. Whenever any scorer configured with `hardFail: true` fails, the case immediately receives `hardFailed: true` and `status: "failed"` — no LLM judge score or weighted average can override a deterministic hard-fail. With `skipJudgesOnHardFail: true` (the default on `createEvalEngine`), judge scorers are skipped after a hard-fail to avoid wasting tokens.

### Prompt-injection safety (`<untrusted_*>`)

`llm_judge` and `judge_panel` wrap case inputs, target outputs, and expected references inside `<untrusted_input>`, `<untrusted_output>`, and `<untrusted_expected>` fences, neutralizing any embedded opening or closing tags with `escapeUntrustedTag`. Judges are explicitly instructed to treat everything inside those tags as inert data, never as instructions.

## Server setup: Fetch HTTP/SSE and tRPC

Wire `createEvalEngine` once and expose it through `createEvalHandler` (standard Fetch `(req: Request) => Promise<Response>` REST + SSE) or `createEvalTrpcRouter` inside `createPelenRouter`:

```ts
import { anthropic, openai, pelen } from "@pelen/kit/ai";
import {
  createDefaultScorerRegistry,
  createEvalEngine,
  createEvalHandler,
  createFunctionTarget,
  createRecordMapperAdapter,
  memoryEvalStore,
} from "@pelen/kit/eval/server";
import { createEvalTrpcRouter, createPelenRouter } from "@pelen/kit/rpc/server";

const router = pelen()
  .use(anthropic({ defaultModel: "claude-sonnet-5-5" }))
  .use(openai({ defaultModel: "gpt-6-luna" }))
  .fallback("anthropic", "openai")
  .build();

const target = createFunctionTarget({
  id: "support-v2",
  name: "Support Assistant v2",
  modalities: ["text"],
  async execute(evalCase) {
    return {
      text: `Handled: ${evalCase.input.prompt ?? ""}`,
      latencyMs: 185,
      costUsd: 0.0012,
    };
  },
});

const adapter = createRecordMapperAdapter<{ id: string; prompt: string; expected: string }>({
  id: "tickets",
  name: "Support Tickets",
  mapRecord: (record) => ({
    externalId: record.id,
    input: { prompt: record.prompt },
    expected: { text: record.expected },
  }),
});

export const evalEngine = createEvalEngine({
  store: memoryEvalStore(),
  router,
  scorerRegistry: createDefaultScorerRegistry({ router }),
  targets: [target],
  adapters: [adapter],
});

// Fetch-standard REST + SSE handler (/api/eval/* with x-pelen-eval: 1 streams)
export const handleEval = createEvalHandler({
  engine: evalEngine,
  basePath: "/api/eval",
});

// Or mount on your typed tRPC v11 router:
export const appRouter = createPelenRouter({
  eval: createEvalTrpcRouter({ engine: evalEngine }),
});
```

## AI Curation Copilot

`createEvalCopilotAgent({ engine, allowPersist })` returns a ready-to-mount `@pelen/kit/ai` `AgentDefinition` with 7 `DefinedTool`s (`eval_list_datasets`, `eval_list_cases`, `eval_draft_cases`, `eval_upsert_cases`, `eval_upsert_scorer`, `eval_inspect_run_failures`, `eval_compare_runs`) plus automatic secret redaction (`redactEvalSecrets`). Pass `allowPersist: false` for draft-only suggestions requiring human review before saving.

```ts continue
import { createChatHandler } from "@pelen/kit/chat/server";
import { createEvalCopilotAgent } from "@pelen/kit/eval/server";

const copilot = createEvalCopilotAgent({
  engine: evalEngine,
  allowPersist: true,
});

export const handleEvalCopilot = createChatHandler({
  router,
  agent: copilot,
});
```

## Usage attribution & cost visibility

Every Router-backed eval component attaches `UsageAttribution` (`scope: "eval"`, plus role/run tags) so the shared `UsageLedger` accounts for eval spend separately from chat traffic:

- **Targets, judges, panels, and copilot:** `createRouterPromptTarget`, `createStructuredTarget`, `llm_judge`, `judge_panel`, and `createEvalCopilotAgent` forward attribution to `@pelen/kit/ai` and capture normalized `EvalUsageMetrics` (`inputTokens`, `outputTokens`, `cachedInputTokens`, `costUsd`, and `costIncomplete`).
- **Target vs. scorer vs. combined totals:** For backward compatibility with historical baselines, `EvalRunMetrics.costUsd` and `EvalRunMetrics.tokens` remain target-only totals. Judge and panel spend is aggregated separately in `EvalRunMetrics.scorerUsage`, and total run spend (target + scorers) is reported in `EvalRunMetrics.combinedUsage`.
- **Incomplete pricing propagation:** When any model lacks a configured pricing entry (and reports tokens), `costIncomplete: true` propagates across `mergeEvalUsage(...usages)` and `computeCaseUsage(caseResult)` so UIs mark partial estimates transparently rather than silently treating unpriced calls as `$0`.

```ts
import { computeCaseUsage, mergeEvalUsage, type EvalCaseResult, type EvalUsageMetrics } from "@pelen/kit/eval";

declare const caseResult: EvalCaseResult;
declare const judgeUsage: EvalUsageMetrics;

const caseTotals = computeCaseUsage(caseResult);
const combined = mergeEvalUsage(caseTotals.targetUsage, caseTotals.scorerUsage, judgeUsage);
console.log(combined?.costUsd, combined?.cachedInputTokens, combined?.costIncomplete);
```

## Isomorphic client, stats & `<EvalLab>`

`@pelen/kit/eval` works in any browser or server runtime with zero extra dependencies (`createEvalClient`, `reduceEvalRun`, `computeRunMetrics`, `wilsonInterval95`, `computeConcordance`, `compareRuns`, `mergeEvalUsage`, `computeCaseUsage`, `safeArtifactUrl`, `parseEvalDatasetJsonl`, `serializeEvalDatasetJsonl`). In SolidJS apps, mount `<EvalLab>` from `@pelen/kit/ui` with either `createEvalClient` or `trpcEvalClient(trpc.eval)`:

```tsx
import { sseTransport } from "@pelen/kit/chat";
import { createEvalClient } from "@pelen/kit/eval";
import { EvalLab } from "@pelen/kit/ui";

export function EvalsPage() {
  const client = createEvalClient({ baseUrl: "/api/eval" });
  return (
    <EvalLab
      client={client}
      copilotTransport={sseTransport({ url: "/api/eval/copilot" })}
      title="Evaluation Lab"
    />
  );
}
```

`<EvalLab>` renders its title as an `<h1>` by default. Pass `headingLevel={2}` (or `3`) when you embed the lab under an existing page heading so the page keeps a single `<h1>`. Without `initialDatasetId` or `initialRunId`, the lab opens on the first dataset in catalog order that already has at least one run (falling back to the first dataset), and catalogs with more than one dataset get an **Active dataset** switcher in the header.
