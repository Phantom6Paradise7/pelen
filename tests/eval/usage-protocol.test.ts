import { describe, expect, it } from "vitest";

import {
  createEvalSSEParser,
  encodeEvalSSE,
  isEvalEvent,
  type EvalCaseResult,
  type EvalEvent,
  type EvalRunMetrics,
  type EvalScorerResult,
  type EvalUsageMetrics,
} from "../../src/eval/index.js";

const SCORER_USAGE: EvalUsageMetrics = {
  inputTokens: 12,
  outputTokens: 3,
  cachedInputTokens: 2,
  costUsd: 0.0005,
};

function makeScorerResult(usage?: EvalUsageMetrics): EvalScorerResult {
  return {
    scorerId: "scorer-usage",
    scorerName: "Usage Scorer",
    kind: "llm_judge",
    score: 0.9,
    passed: true,
    hardFail: false,
    reason: "Judged.",
    latencyMs: 12,
    ...(usage !== undefined ? { usage } : {}),
  };
}

function makeCaseResult(): EvalCaseResult {
  return {
    runId: "run-proto-1",
    caseId: "case-proto-1",
    status: "passed",
    score: 0.9,
    hardFailed: false,
    output: {
      text: "ok",
      latencyMs: 25,
      inputTokens: 40,
      outputTokens: 8,
      cachedInputTokens: 4,
      costUsd: 0.002,
    },
    scorerResults: [makeScorerResult(SCORER_USAGE)],
    latencyMs: 40,
    completedAt: "2026-12-13T10:00:00.000Z",
  };
}

function makeMetrics(): EvalRunMetrics {
  return {
    totalCases: 1,
    passCount: 1,
    failCount: 0,
    errorCount: 0,
    passRate: 1,
    wilson95: { lower: 0.2, upper: 1 },
    averageScore: 0.9,
    latencyMs: { p50: 40, p95: 40, mean: 40 },
    tokens: { input: 40, output: 8, total: 48 },
    costUsd: 0.002,
    byScorer: {},
    scorerUsage: SCORER_USAGE,
    combinedUsage: {
      inputTokens: 52,
      outputTokens: 11,
      cachedInputTokens: 6,
      costUsd: 0.0025,
    },
  };
}

function makeCaseResultEvent(): Extract<EvalEvent, { type: "case_result" }> {
  return { type: "case_result", runId: "run-proto-1", result: makeCaseResult() };
}

function makeRunSummaryEvent(): Extract<EvalEvent, { type: "run_summary" }> {
  return { type: "run_summary", runId: "run-proto-1", metrics: makeMetrics() };
}

function collectFrames(frames: readonly string[]): {
  events: EvalEvent[];
  errors: Error[];
} {
  const events: EvalEvent[] = [];
  const errors: Error[] = [];
  const parser = createEvalSSEParser({
    onEvent: (event) => events.push(event),
    onError: (error) => errors.push(error),
  });
  for (const frame of frames) {
    parser.feed(frame);
  }
  parser.flush();
  return { events, errors };
}

describe("Eval Protocol usage round trips", () => {
  it("preserves cachedInputTokens, scorer usage and run usage through encode and parse", () => {
    const caseEvent = makeCaseResultEvent();
    const summaryEvent = makeRunSummaryEvent();

    const { events, errors } = collectFrames([
      encodeEvalSSE(caseEvent, 1),
      encodeEvalSSE(summaryEvent, 2),
    ]);

    expect(errors).toEqual([]);
    expect(events).toHaveLength(2);
    expect(events[0]).toEqual(caseEvent);
    expect(events[1]).toEqual(summaryEvent);

    const decodedCase = events[0];
    if (decodedCase?.type !== "case_result") {
      throw new Error("expected a case_result event");
    }
    expect(decodedCase.result.output?.cachedInputTokens).toBe(4);
    expect(decodedCase.result.scorerResults[0]?.usage).toEqual(SCORER_USAGE);

    const decodedSummary = events[1];
    if (decodedSummary?.type !== "run_summary") {
      throw new Error("expected a run_summary event");
    }
    expect(decodedSummary.metrics.scorerUsage).toEqual(SCORER_USAGE);
    expect(decodedSummary.metrics.combinedUsage?.cachedInputTokens).toBe(6);
  });

  it("preserves usage through run_done metrics", () => {
    const event: EvalEvent = {
      type: "run_done",
      runId: "run-proto-1",
      status: "completed",
      completedAt: "2026-12-13T10:00:00.000Z",
      metrics: makeMetrics(),
    };

    const { events, errors } = collectFrames([encodeEvalSSE(event)]);

    expect(errors).toEqual([]);
    expect(events[0]).toEqual(event);
  });

  it("accepts usage on scorer_result events and rejects malformed usage", () => {
    const valid = {
      type: "scorer_result",
      runId: "run-proto-1",
      caseId: "case-proto-1",
      result: makeScorerResult(SCORER_USAGE),
    } satisfies EvalEvent;

    expect(isEvalEvent(valid)).toBe(true);

    const negative = {
      ...valid,
      result: makeScorerResult({ inputTokens: -5 }),
    };
    expect(isEvalEvent(negative)).toBe(false);

    const notANumber = {
      ...valid,
      result: makeScorerResult({ costUsd: Number.NaN }),
    };
    expect(isEvalEvent(notANumber)).toBe(false);

    const infinite = {
      ...valid,
      result: makeScorerResult({ cachedInputTokens: Number.POSITIVE_INFINITY }),
    };
    expect(isEvalEvent(infinite)).toBe(false);

    const badFlag = {
      ...valid,
      result: makeScorerResult({ costIncomplete: "yes" as unknown as boolean }),
    };
    expect(isEvalEvent(badFlag)).toBe(false);
  });
});

describe("Eval Protocol usage validation", () => {
  it("accepts optional usage fields being absent for old artifacts", () => {
    expect(isEvalEvent(makeCaseResultEvent())).toBe(true);

    const legacyCase = makeCaseResult();
    const legacyEvent = {
      type: "case_result",
      runId: "run-proto-1",
      result: {
        ...legacyCase,
        output: { text: "ok", latencyMs: 5 },
        scorerResults: [makeScorerResult()],
      },
    } satisfies EvalEvent;
    expect(isEvalEvent(legacyEvent)).toBe(true);

    const legacyMetrics = makeMetrics();
    const legacySummary = {
      type: "run_summary",
      runId: "run-proto-1",
      metrics: {
        ...legacyMetrics,
        scorerUsage: undefined,
        combinedUsage: undefined,
      },
    } as EvalEvent;
    expect(isEvalEvent(legacySummary)).toBe(true);
  });

  it("rejects negative, non-finite and wrongly typed target usage fields", () => {
    const base = makeCaseResultEvent();

    const negativeCached = makeCaseResult();
    negativeCached.output = { ...negativeCached.output!, cachedInputTokens: -1 };
    expect(isEvalEvent({ ...base, result: negativeCached })).toBe(false);

    const nanInput = makeCaseResult();
    nanInput.output = { ...nanInput.output!, inputTokens: Number.NaN };
    expect(isEvalEvent({ ...base, result: nanInput })).toBe(false);

    const stringCost = makeCaseResult();
    stringCost.output = {
      ...stringCost.output!,
      costUsd: "0.5" as unknown as number,
    };
    expect(isEvalEvent({ ...base, result: stringCost })).toBe(false);
  });

  it("rejects malformed scorerUsage and combinedUsage on run metrics", () => {
    const base = makeRunSummaryEvent();

    const negativeScorerUsage = makeMetrics();
    negativeScorerUsage.scorerUsage = { inputTokens: -10 };
    expect(isEvalEvent({ ...base, metrics: negativeScorerUsage })).toBe(false);

    const nanCombined = makeMetrics();
    nanCombined.combinedUsage = { outputTokens: Number.NaN };
    expect(isEvalEvent({ ...base, metrics: nanCombined })).toBe(false);

    const infiniteCached = makeMetrics();
    infiniteCached.combinedUsage = { cachedInputTokens: Number.POSITIVE_INFINITY };
    expect(isEvalEvent({ ...base, metrics: infiniteCached })).toBe(false);

    const badIncomplete = makeMetrics();
    badIncomplete.combinedUsage = {
      costUsd: 0.01,
      costIncomplete: "no" as unknown as boolean,
    };
    expect(isEvalEvent({ ...base, metrics: badIncomplete })).toBe(false);

    const nonObjectUsage = makeMetrics();
    nonObjectUsage.scorerUsage = "tokens" as unknown as EvalUsageMetrics;
    expect(isEvalEvent({ ...base, metrics: nonObjectUsage })).toBe(false);
  });

  it("reports invalid usage payloads through the parser error channel and never emits them", () => {
    const badCase = makeCaseResult();
    badCase.output = { ...badCase.output!, cachedInputTokens: -3 };

    const { events, errors } = collectFrames([
      encodeEvalSSE({ type: "case_result", runId: "run-proto-1", result: badCase }),
    ]);

    expect(events).toEqual([]);
    expect(errors).toHaveLength(1);
    expect(errors[0]?.message).toContain("Invalid EvalEvent payload");
  });
});
