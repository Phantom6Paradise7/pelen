import { describe, expect, it } from "vitest";

import type {
  StructuredCompletion,
  StructuredRequest,
  Usage,
} from "../../src/ai/index.js";
import type {
  EvalCase,
  EvalRunDetail,
  EvalScorerResult,
  EvalScorerSpec,
  EvalTargetOutput,
} from "../../src/eval/index.js";
import {
  createDefaultScorerRegistry,
  createEvalCopilotAgent,
  createEvalEngine,
  createPassthroughTarget,
  memoryEvalStore,
  type EvalEngine,
  type EvalJudgeRouter,
} from "../../src/eval/server/index.js";
import {
  createJudgePanelScorer,
  createLlmJudgeScorer,
} from "../../src/eval/server/scorers/llm-judge.js";
import type { EvalScorerContext } from "../../src/eval/server/scorers/types.js";

interface UsageEstimateArgs {
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
}

type UsageEstimate = (model: string, usage: UsageEstimateArgs) => number | undefined;

type JudgeAnswer =
  | { score: number; reason?: string; usage?: Usage }
  | { error: Error };

interface JudgeRouterStub {
  completeObject: EvalJudgeRouter["completeObject"];
  usage?: { estimate: UsageEstimate };
  readonly requests: readonly StructuredRequest<unknown>[];
}

function makeJudgeRouter(
  answer: (request: StructuredRequest<unknown>) => JudgeAnswer,
  estimate?: UsageEstimate,
): JudgeRouterStub {
  const requests: StructuredRequest<unknown>[] = [];
  const completeObject = async <T,>(
    request: StructuredRequest<T>,
  ): Promise<StructuredCompletion<T>> => {
    const raw = request as unknown as StructuredRequest<unknown>;
    requests.push(raw);
    const route = {
      provider: request.provider ?? "openai",
      model: request.model ?? "gpt-4o",
    };
    const outcome = answer(raw);
    if ("error" in outcome) {
      throw outcome.error;
    }
    const text = JSON.stringify({ score: outcome.score, reason: outcome.reason ?? "Judged." });
    const value = (await request.schema.validate(JSON.parse(text))) as T;
    return {
      value,
      mode: "json_schema",
      completion: {
        route,
        text,
        toolCalls: [],
        finishReason: "stop",
        ...(outcome.usage !== undefined ? { usage: outcome.usage } : {}),
      },
    };
  };

  return {
    completeObject: completeObject as unknown as EvalJudgeRouter["completeObject"],
    ...(estimate !== undefined ? { usage: { estimate } } : {}),
    requests,
  };
}

function makeCase(overrides: Partial<EvalCase> = {}): EvalCase {
  const now = "2026-12-13T10:00:00.000Z";
  return {
    id: "case-judge-usage",
    datasetId: "ds-judge-usage",
    input: { prompt: "Rate this answer." },
    expected: { text: "A rated answer." },
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeOutput(overrides: Partial<EvalTargetOutput> = {}): EvalTargetOutput {
  return { text: "candidate answer", latencyMs: 25, ...overrides };
}

function makeSpec(
  kind: "llm_judge" | "judge_panel",
  overrides: Partial<EvalScorerSpec> = {},
): EvalScorerSpec {
  return {
    id: `scorer-${kind}-usage`,
    name: kind === "llm_judge" ? "LLM Judge Usage" : "Judge Panel Usage",
    kind,
    weight: 1,
    threshold: 0.7,
    hardFail: false,
    enabled: true,
    config: {},
    ...overrides,
  };
}

function makeCtx(
  spec: EvalScorerSpec,
  overrides: Partial<Omit<EvalScorerContext, "spec">> = {},
): EvalScorerContext {
  return {
    evalCase: makeCase(),
    output: makeOutput(),
    spec,
    signal: new AbortController().signal,
    ...overrides,
  };
}

const PANEL_ROUTES = [
  { provider: "openai", model: "gpt-4o" },
  { provider: "anthropic", model: "claude-sonnet-4-5" },
  { provider: "google", model: "gemini-2-5-pro" },
] as const;

async function waitForRunCompletion(
  engine: EvalEngine,
  runId: string,
  timeoutMs = 5_000,
): Promise<EvalRunDetail> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const detail = await engine.getRun(runId);
    if (
      detail.run.status === "completed" ||
      detail.run.status === "failed" ||
      detail.run.status === "cancelled"
    ) {
      return detail;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`run ${runId} did not settle within ${timeoutMs}ms`);
}

describe("createLlmJudgeScorer usage accounting", () => {
  it("tags judge requests and captures input, output, cached and estimated cost usage", async () => {
    const router = makeJudgeRouter(
      () => ({
        score: 0.9,
        reason: "Strong answer.",
        usage: { inputTokens: 30, outputTokens: 10, cachedInputTokens: 5 },
      }),
      () => 0.012,
    );
    const scorer = createLlmJudgeScorer({ router });
    const spec = makeSpec("llm_judge", {
      config: { route: { provider: "openai", model: "gpt-4o" }, rubric: "Judge accuracy." },
    });

    const result: EvalScorerResult = await scorer(
      makeCtx(spec, { runId: "run-judge-usage-1" }),
    );

    expect(result.score).toBeCloseTo(0.9, 12);
    expect(router.requests).toHaveLength(1);
    expect(router.requests[0]?.attribution).toEqual({
      scope: "eval",
      tags: {
        role: "judge",
        runId: "run-judge-usage-1",
        caseId: "case-judge-usage",
        scorerId: spec.id,
      },
    });

    expect(result.usage).toMatchObject({
      inputTokens: 30,
      outputTokens: 10,
      cachedInputTokens: 5,
    });
    expect(result.usage?.costUsd).toBeCloseTo(0.012, 12);
  });

  it("omits runId for a scorer preview instead of serializing undefined", async () => {
    const router = makeJudgeRouter(() => ({ score: 0.8, usage: { inputTokens: 12, outputTokens: 3 } }));
    const scorer = createLlmJudgeScorer({ router });
    const spec = makeSpec("llm_judge");

    await scorer(makeCtx(spec));

    expect(router.requests).toHaveLength(1);
    const attribution = router.requests[0]?.attribution;
    expect(attribution?.scope).toBe("eval");
    expect(attribution?.tags).toMatchObject({ role: "judge", caseId: "case-judge-usage" });
    expect(attribution?.tags).not.toHaveProperty("runId");
    expect(JSON.stringify(attribution)).not.toContain("undefined");
  });

  it("estimates cost from DEFAULT_MODEL_PRICING when the router exposes no usage estimate", async () => {
    const router = makeJudgeRouter(() => ({
      score: 0.75,
      usage: { inputTokens: 1000, outputTokens: 500 },
    }));
    const scorer = createLlmJudgeScorer({ router });
    const spec = makeSpec("llm_judge", {
      config: { route: { provider: "openai", model: "gpt-4o" } },
    });

    const result = await scorer(makeCtx(spec));

    expect(result.usage?.inputTokens).toBe(1000);
    expect(result.usage?.outputTokens).toBe(500);
    // gpt-4o: 1000 input at $2.5/M plus 500 output at $10/M.
    expect(result.usage?.costUsd).toBeCloseTo(0.0075, 12);
  });

  it("leaves usage undefined when the judge completion reports no token usage", async () => {
    const router = makeJudgeRouter(() => ({ score: 0.6, reason: "No usage reported." }));
    const scorer = createLlmJudgeScorer({ router });

    const result = await scorer(makeCtx(makeSpec("llm_judge")));

    expect(result.usage).toBeUndefined();
  });

  it("captures no usage for a failed judge call", async () => {
    const router = makeJudgeRouter(() => ({ error: new Error("judge upstream exploded") }));
    const scorer = createLlmJudgeScorer({ router });

    const result = await scorer(makeCtx(makeSpec("llm_judge")));

    expect(result.passed).toBe(false);
    expect(result.usage).toBeUndefined();
  });
});

describe("createJudgePanelScorer usage accounting", () => {
  it("aggregates each successful panel member exactly once and tags every judge call", async () => {
    const router = makeJudgeRouter(
      (request) => {
        if (request.model === "gemini-2-5-pro") {
          return { error: new Error("panel judge exploded") };
        }
        return {
          score: 0.8,
          reason: "Good.",
          usage: { inputTokens: 10, outputTokens: 5, cachedInputTokens: 2 },
        };
      },
      () => 0.01,
    );
    const scorer = createJudgePanelScorer({ router });
    const spec = makeSpec("judge_panel", { config: { routes: [...PANEL_ROUTES] } });

    const result = await scorer(makeCtx(spec, { runId: "run-panel-usage-1" }));

    expect(result.panelVotes).toHaveLength(3);
    expect(router.requests).toHaveLength(3);
    for (const request of router.requests) {
      expect(request.attribution?.scope).toBe("eval");
      expect(request.attribution?.tags).toMatchObject({
        role: "judge",
        runId: "run-panel-usage-1",
        caseId: "case-judge-usage",
        scorerId: spec.id,
      });
    }

    expect(result.usage).toMatchObject({
      inputTokens: 20,
      outputTokens: 10,
      cachedInputTokens: 4,
    });
    // Two successful judges at $0.01 each; the failed judge contributes nothing.
    expect(result.usage?.costUsd).toBeCloseTo(0.02, 12);
  });

  it("keeps successful-panel usage on the insufficient-quorum failure path", async () => {
    const router = makeJudgeRouter(
      (request) => {
        if (request.model === "gemini-2-5-pro") {
          return { error: new Error("panel judge exploded") };
        }
        return {
          score: 0.8,
          usage: { inputTokens: 10, outputTokens: 5, cachedInputTokens: 2 },
        };
      },
      () => 0.01,
    );
    const scorer = createJudgePanelScorer({ router });
    const spec = makeSpec("judge_panel", {
      config: { routes: [...PANEL_ROUTES], minSuccessfulJudges: 3 },
    });

    const result = await scorer(makeCtx(spec));

    expect(result.passed).toBe(false);
    expect(result.score).toBe(0);
    expect(result.reason).toContain("minimum required: 3");
    expect(result.usage).toMatchObject({
      inputTokens: 20,
      outputTokens: 10,
      cachedInputTokens: 4,
    });
    expect(result.usage?.costUsd).toBeCloseTo(0.02, 12);
  });

  it("never fabricates usage for panel members that reported no tokens", async () => {
    const router = makeJudgeRouter(
      (request) =>
        request.model === "gpt-4o"
          ? { score: 0.9, usage: { inputTokens: 10, outputTokens: 5, cachedInputTokens: 2 } }
          : { score: 0.7 },
      () => 0.01,
    );
    const scorer = createJudgePanelScorer({ router });
    const spec = makeSpec("judge_panel", {
      config: { routes: [{ provider: "openai", model: "gpt-4o" }, { provider: "anthropic", model: "claude-sonnet-4-5" }] },
    });

    const result = await scorer(makeCtx(spec));

    expect(result.panelVotes).toHaveLength(2);
    expect(result.usage).toMatchObject({
      inputTokens: 10,
      outputTokens: 5,
      cachedInputTokens: 2,
    });
    expect(result.usage?.costUsd).toBeCloseTo(0.01, 12);
  });

  it("omits runId from panel judge tags during a preview", async () => {
    const router = makeJudgeRouter(() => ({ score: 0.8, usage: { inputTokens: 4, outputTokens: 1 } }));
    const scorer = createJudgePanelScorer({ router });
    const spec = makeSpec("judge_panel", { config: { routes: [...PANEL_ROUTES] } });

    await scorer(makeCtx(spec));

    for (const request of router.requests) {
      expect(request.attribution?.tags).not.toHaveProperty("runId");
      expect(JSON.stringify(request.attribution)).not.toContain("undefined");
    }
  });
});

describe("Eval Engine scorer context runId", () => {
  it("passes active.run.id into EvalScorerContext.runId during a real run", async () => {
    const seenRunIds: string[] = [];
    const scorerRegistry = createDefaultScorerRegistry({
      customScorers: {
        "usage-probe": (ctx) => {
          seenRunIds.push(ctx.runId ?? "<missing>");
          return {
            scorerId: ctx.spec.id,
            scorerName: ctx.spec.name,
            kind: ctx.spec.kind,
            score: 1,
            passed: true,
            hardFail: false,
            reason: "Probe ran.",
            latencyMs: 0,
            usage: { inputTokens: 7, outputTokens: 2, costUsd: 0 },
          };
        },
      },
    });

    const engine = createEvalEngine({
      store: memoryEvalStore(),
      targets: [createPassthroughTarget({ id: "probe-target", name: "Probe target" })],
      scorerRegistry,
    });

    const dataset = await engine.createDataset({ name: "Usage Probe" });
    await engine.upsertCases(dataset.id, [
      {
        externalId: "probe-1",
        input: { prompt: "hi", variables: { output: "hello" } },
        expected: { text: "hello" },
      },
    ]);
    await engine.saveScorer({
      id: "usage-probe",
      name: "Usage probe",
      kind: "custom",
      weight: 1,
      threshold: 0.5,
      hardFail: false,
      enabled: true,
      config: {},
    });

    const run = await engine.startRun({
      datasetId: dataset.id,
      targetId: "probe-target",
      scorerIds: ["usage-probe"],
    });
    const detail = await waitForRunCompletion(engine, run.id);

    expect(detail.run.status).toBe("completed");
    expect(seenRunIds).toEqual([run.id]);
    expect(detail.results[0]?.scorerResults[0]?.usage).toMatchObject({
      inputTokens: 7,
      outputTokens: 2,
    });
    expect(detail.run.metrics?.scorerUsage).toMatchObject({ inputTokens: 7, outputTokens: 2 });
  });

  it("omits runId during engine.previewScorer and preserves cachedInputTokens on preview output", async () => {
    const router = makeJudgeRouter(() => ({
      score: 0.85,
      usage: { inputTokens: 20, outputTokens: 5 },
    }));
    const engine = createEvalEngine({
      store: memoryEvalStore(),
      router,
    });

    const preview = await engine.previewScorer({
      scorer: makeSpec("llm_judge", {
        config: { route: { provider: "openai", model: "gpt-4o" } },
      }),
      caseDraft: { input: { prompt: "Summarize." } },
      output: { text: "Short.", latencyMs: 12, inputTokens: 10, outputTokens: 4, cachedInputTokens: 3 },
    });

    expect(preview.result.usage?.inputTokens).toBe(20);
    expect(router.requests).toHaveLength(1);
    expect(router.requests[0]?.attribution?.tags).not.toHaveProperty("runId");
    expect(JSON.stringify(router.requests[0]?.attribution)).not.toContain("undefined");
  });
});

describe("createEvalCopilotAgent usage attribution", () => {
  it("carries eval/copilot usage attribution on its AgentDefinition", () => {
    const engine = createEvalEngine({ store: memoryEvalStore() });

    const agent = createEvalCopilotAgent({ engine });

    expect(agent.usageAttribution).toEqual({
      scope: "eval",
      tags: { role: "copilot" },
    });
  });
});
