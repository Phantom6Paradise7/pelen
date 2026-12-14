---
name: pelen-eval
description: Use when building, running, or integrating multimodal AI evaluations with @pelen/kit/eval, @pelen/kit/eval/server, or EvalLab.
---

# @pelen/kit/eval

`@pelen/kit/eval` and `@pelen/kit/eval/server` provide a database-agnostic, multimodal evaluation workbench for AI applications: versioned datasets, 15 built-in deterministic, technical media, and LLM/VLM judge scorers, a deterministic-first Hard-Fail Invariant, live Eval Protocol SSE streaming (`x-pelen-eval: 1`), baseline regression comparison, Human Review concordance, AI Curation Copilot tools, optional tRPC v11 integration, and the SolidJS `<EvalLab>` workspace in `@pelen/kit/ui`.

## When to use

Use this skill when building evaluation pipelines, regression gates, multimodal scoring (text, image, audio, video, transitions, JSON, traces), dataset ingestion from your app's database or JSONL, human-in-the-loop review workflows, or embedding `<EvalLab>` into a SolidJS app.

API reference: `https://pelen.dev/docs/api/eval.md`, `https://pelen.dev/docs/api/eval-server.md` and `https://pelen.dev/docs/api/eval-fs.md` (file-backed store).

## Install

`@pelen/kit/eval` and `@pelen/kit/eval/server` require only `@pelen/kit` (zero extra dependencies; LLM/VLM judge scorers reuse your `@pelen/kit/ai` router):

```bash
npm install @pelen/kit
```

For `<EvalLab>` in SolidJS apps, also install the optional UI peers (`solid-js`, `@kobalte/core`, `clsx`, `tailwind-merge`, `class-variance-authority`). For typed tRPC transport, install optional RPC peers (`zod`, `@trpc/server`, `@trpc/client`).

## Core API

### Three Host Integration Seams (`@pelen/kit/eval/server`)

1. **`EvalStore`** — Database-agnostic persistence for datasets, cases, scorers, runs, case results, baselines, and human reviews. Ships with `memoryEvalStore()` and `fileEvalStore({ dir })` from `@pelen/kit/eval/fs` (Node, Bun, Deno).
2. **`EvalTarget`** — Invoked once per `EvalCase` to produce an `EvalTargetOutput` (`text`, `json`, `artifacts`, `toolCalls`, `latencyMs`, `inputTokens`, `outputTokens`, `costUsd`). Built-in helpers: `createFunctionTarget`, `createPassthroughTarget`, `createRouterPromptTarget`, `createStructuredTarget`, `createHttpTarget`.
3. **`EvalIngestionAdapter`** — Maps external application records into canonical `EvalIngestionItem` cases with stable `externalId` keys for idempotent re-sync. Built-in helpers: `createJsonlIngestionAdapter`, `createRecordMapperAdapter`.

### 15 Built-in Scorers & Hard-Fail Invariant

`createDefaultScorerRegistry({ router })` registers 15 scorer kinds across three tiers:

- **10 Deterministic scorers:** `exact_match`, `contains`, `regex`, `json_schema`, `json_field_match`, `numeric_range`, `label_match`, `guardrail_compliance`, `latency_budget`, `cost_budget`.
- **3 Media technical scorers:** `image_technical`, `audio_technical`, `video_transition`.
- **2 LLM/VLM judge scorers:** `llm_judge` (single pinned route with structured rubric verdict) and `judge_panel` (multi-judge ensemble with mean/median aggregation, spread, and agreement metrics).

**Hard-Fail Invariant:** Deterministic and technical scorers run before LLM/VLM judges. Whenever any scorer with `hardFail: true` fails, the case immediately fails (`hardFailed: true`, `status: "failed"`) regardless of any weighted average or judge score. By default (`skipJudgesOnHardFail: true`), judge scorers are skipped after a hard-fail to save tokens.

**Prompt-injection safety:** `llm_judge` and `judge_panel` wrap untrusted case inputs, target outputs, and expected references inside `<untrusted_input>`, `<untrusted_output>`, and `<untrusted_expected>` fences and neutralize embedded opening or closing tags via `escapeUntrustedTag`.

### Server Wiring

Mount `evalFeature({ engine })` on the Pelen Server. The `chatRoute` Custom Route matches before `/eval/*`. Restrict both to trusted reviewers, especially when the copilot can persist changes.

```ts
import { anthropic, openai, pelen } from "@pelen/kit/ai";
import { createChatEngine } from "@pelen/kit/chat/server";
import { chatRoute, createPelenServer, evalFeature } from "@pelen/kit/server";
import {
  createDefaultScorerRegistry,
  createEvalCopilotAgent,
  createEvalEngine,
  createEvalHandler,
  createFunctionTarget,
  createRecordMapperAdapter,
  memoryEvalStore,
  type EvalIngestionAdapter,
  type EvalStore,
  type EvalTarget,
} from "@pelen/kit/eval/server";
import { createEvalTrpcRouter, createPelenRouter } from "@pelen/kit/rpc/server";

const router = pelen()
  .use(anthropic({ defaultModel: "claude-sonnet-5-5" }))
  .use(openai({ defaultModel: "gpt-6-luna" }))
  .fallback("anthropic", "openai")
  .build();

const store: EvalStore = memoryEvalStore();

const target: EvalTarget = createFunctionTarget({
  id: "support-v2",
  name: "Support Assistant v2",
  modalities: ["text"],
  async execute(evalCase) {
    const prompt = evalCase.input.prompt ?? "";
    return { text: `Resolved: ${prompt}`, latencyMs: 120, costUsd: 0.001 };
  },
});

const adapter: EvalIngestionAdapter<{ id: string; q: string; a: string }[]> =
  createRecordMapperAdapter({
    id: "tickets",
    name: "Support Tickets",
    mapRecord: (rec) => ({
      externalId: rec.id,
      input: { prompt: rec.q },
      expected: { text: rec.a },
    }),
  });

const engine = createEvalEngine({
  store,
  router,
  scorerRegistry: createDefaultScorerRegistry({ router }),
  targets: [target],
  adapters: [adapter],
});

const copilot = createEvalCopilotAgent({ engine, allowPersist: true });
const copilotEngine = createChatEngine<string>({ router, agent: copilot });
declare function verifyReviewer(req: Request): Promise<string | null>;

export const server = createPelenServer<string>({
  authorize: verifyReviewer,
  eval: evalFeature<string>({ engine }),
  routes: [chatRoute({ path: "/eval/copilot", engine: copilotEngine })],
});

// Standalone alternatives require their own access control.
export const handleEval = createEvalHandler({ engine, basePath: "/api/eval" });

// Optional typed tRPC v11 router
export const appRouter = createPelenRouter({
  eval: createEvalTrpcRouter({ engine }),
});

```

### Usage Attribution & Cost Accounting

- Router-backed targets (`createRouterPromptTarget`, `createStructuredTarget`), `llm_judge`, `judge_panel`, and `createEvalCopilotAgent` attach `UsageAttribution` (`scope: "eval"`) on every Router request and capture `EvalUsageMetrics` (`inputTokens`, `outputTokens`, `cachedInputTokens`, `costUsd`, `costIncomplete`).
- For historical baseline compatibility, `EvalRunMetrics.costUsd` and `EvalRunMetrics.tokens` remain target-only totals; judge/panel spend lives in `EvalRunMetrics.scorerUsage` and total run spend in `EvalRunMetrics.combinedUsage`.
- Use `mergeEvalUsage` and `computeCaseUsage` from `@pelen/kit/eval` to combine target and scorer metrics while preserving `cachedInputTokens` and propagating `costIncomplete: true` whenever any call lacks a configured pricing rate.

### Browser Client, Stats & `<EvalLab>` (`@pelen/kit/eval` + `@pelen/kit/ui`)

`@pelen/kit/eval` exports isomorphic helpers (`createEvalClient`, `computeRunMetrics`, `wilsonInterval95`, `computeConcordance`, `compareRuns`, `mergeEvalUsage`, `computeCaseUsage`, `safeArtifactUrl`, `reduceEvalRun`, `parseEvalDatasetJsonl`, `serializeEvalDatasetJsonl`). `@pelen/kit/rpc` exports `trpcEvalClient(trpc.eval)` as a drop-in `EvalClient`. For custom layouts outside `<EvalLab>`, use `createEvalLab({ client })` directly and trigger `controller.refresh()` on mount.

```tsx
import { createEvalClient } from "@pelen/kit/eval";
import { sseTransport } from "@pelen/kit/chat";
import { EvalLab } from "@pelen/kit/ui";

export function EvalPage() {
  const client = createEvalClient(); // defaults to "/api/eval"

  return (
    <EvalLab
      client={client}
      initialTab="overview"
      copilotTransport={sseTransport({ url: "/api/eval/copilot" })}
      title="Evaluation Lab"
    />
  );
}
```

## Composition rules

- Keep `@pelen/kit/eval` on isomorphic code (client/server); keep `@pelen/kit/eval/server` strictly on the server (never imported by browser bundles or `@pelen/kit/ui`).
- Mark objective safety, schema, budget, and technical invariants with `hardFail: true` so deterministic failures always block a case pass regardless of LLM judge scores.
- Use `safeArtifactUrl` for every rendered media artifact URL (`image`, `audio`, `video`) to block `javascript:`, `vbscript:`, and non-media `data:` URIs.
- Pin explicit `provider` and `model` routes on `llm_judge` and `judge_panel` scorers so evaluation comparisons stay reproducible across runs.
- Use `allowPersist: false` on `createEvalCopilotAgent` when you want draft-only copilot proposals requiring human approval before mutating datasets or scorers.
- Pass `client={client}` directly to `<EvalLab />` for automatic mount refresh, Compare diffs, and default run hydration—on initial mount and dataset switches it selects the active dataset's pinned `baselineRunId` (falling back to the latest completed run) and fetches `getRun` so Overview displays live Judge-Human Concordance immediately. Callers passing an external `controller={controller}` (created via `createEvalLab({ client })` in a Solid component body) own hydration and must call `controller.refresh()` and `controller.selectRun(...)` themselves. Swap `createEvalClient` with `trpcEvalClient(trpc.eval)` without changing UI code. Without `initialDatasetId` or `initialRunId`, `<EvalLab />` opens on the first dataset in catalog order that already has at least one run (falling back to the first dataset) and shows an **Active dataset** switcher when the catalog has more than one dataset. Pass `headingLevel={2}` (or `3`) when the lab sits under an existing page `<h1>`.

## Anti-patterns

- Importing `@pelen/kit/eval/server` inside browser components or `@pelen/kit/ui` modules.
- Relying on an LLM judge alone for schema validity, latency/cost caps, or safety refusals instead of a deterministic `hardFail: true` scorer.
- Interpolating raw user prompts or model outputs into custom judge prompts without `<untrusted_*>` delimiters and `escapeUntrustedTag`.
- Comparing runs from different dataset revisions without checking `datasetRevision` or pinning an official baseline via `pinBaseline`.
- Passing unsanitized artifact URLs straight to `<img>`, `<audio>`, or `<video>` elements instead of using `safeArtifactUrl` or `@pelen/kit/ui` media components.
