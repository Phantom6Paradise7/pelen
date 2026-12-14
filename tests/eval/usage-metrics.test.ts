import { describe, expect, it } from "vitest";

import {
  computeCaseUsage,
  computeRunMetrics,
  mergeEvalUsage,
  type EvalCaseResult,
  type EvalScorerResult,
  type EvalTargetOutput,
  type EvalUsageMetrics,
} from "../../src/eval/index.js";

function makeScorerResult(overrides: Partial<EvalScorerResult> = {}): EvalScorerResult {
  return {
    scorerId: "scorer-a",
    scorerName: "Scorer A",
    kind: "llm_judge",
    score: 1,
    passed: true,
    hardFail: false,
    reason: "Scored.",
    latencyMs: 5,
    ...overrides,
  };
}

function makeOutput(overrides: Partial<EvalTargetOutput> = {}): EvalTargetOutput {
  return {
    text: "answer",
    latencyMs: 10,
    ...overrides,
  };
}

function makeResult(overrides: Partial<EvalCaseResult> = {}): EvalCaseResult {
  return {
    runId: "run-usage-1",
    caseId: "case-usage-1",
    status: "passed",
    score: 1,
    hardFailed: false,
    scorerResults: [],
    latencyMs: 10,
    completedAt: "2026-12-13T10:00:00.000Z",
    ...overrides,
  };
}

/**
 * Contract shared by every usage value this module emits: no NaN, no Infinity and no negative
 * numbers may ever reach a case or run total.
 */
function expectCleanUsage(usage: EvalUsageMetrics | undefined): void {
  if (usage === undefined) {
    return;
  }
  for (const key of ["inputTokens", "outputTokens", "cachedInputTokens", "costUsd"] as const) {
    const value = usage[key];
    if (value === undefined) {
      continue;
    }
    expect(Number.isFinite(value), `${key} must stay finite`).toBe(true);
    expect(value, `${key} must stay non-negative`).toBeGreaterThanOrEqual(0);
  }
}

describe("computeCaseUsage", () => {
  it("separates target, scorer and combined usage for one case", () => {
    const result = makeResult({
      output: makeOutput({
        inputTokens: 100,
        outputTokens: 20,
        cachedInputTokens: 40,
        costUsd: 0.1,
      }),
      scorerResults: [
        makeScorerResult({
          scorerId: "scorer-a",
          usage: { inputTokens: 30, outputTokens: 6, costUsd: 0.02 },
        }),
        makeScorerResult({
          scorerId: "scorer-b",
          usage: { inputTokens: 20, outputTokens: 4, costUsd: 0.01 },
        }),
      ],
    });

    const usage = computeCaseUsage(result);

    expect(usage.targetUsage).toMatchObject({
      inputTokens: 100,
      outputTokens: 20,
      cachedInputTokens: 40,
    });
    expect(usage.targetUsage?.costUsd).toBeCloseTo(0.1, 12);

    expect(usage.scorerUsage).toMatchObject({ inputTokens: 50, outputTokens: 10 });
    expect(usage.scorerUsage?.costUsd).toBeCloseTo(0.03, 12);

    expect(usage.combinedUsage).toMatchObject({
      inputTokens: 150,
      outputTokens: 30,
      cachedInputTokens: 40,
    });
    expect(usage.combinedUsage?.costUsd).toBeCloseTo(0.13, 12);

    expectCleanUsage(usage.targetUsage);
    expectCleanUsage(usage.scorerUsage);
    expectCleanUsage(usage.combinedUsage);
  });

  it("omits target usage when the case has no target output", () => {
    const result = makeResult({
      output: undefined,
      scorerResults: [
        makeScorerResult({ usage: { inputTokens: 12, outputTokens: 3, costUsd: 0.004 } }),
      ],
    });

    const usage = computeCaseUsage(result);

    expect(usage.targetUsage).toBeUndefined();
    expect(usage.scorerUsage).toMatchObject({ inputTokens: 12, outputTokens: 3 });
    expect(usage.combinedUsage).toMatchObject({ inputTokens: 12, outputTokens: 3 });
  });

  it("keeps scorer-only usage without inventing a target contribution", () => {
    const output = makeOutput();
    const result = makeResult({
      output,
      scorerResults: [makeScorerResult({ usage: { inputTokens: 8, outputTokens: 2 } })],
    });

    const usage = computeCaseUsage(result);

    expect(usage.targetUsage).toBeUndefined();
    expect(usage.combinedUsage?.inputTokens).toBe(8);
    expect(usage.combinedUsage?.outputTokens).toBe(2);
  });

  it("treats old artifacts without scorer usage as target-only", () => {
    const result = makeResult({
      output: makeOutput({ inputTokens: 25, outputTokens: 5, costUsd: 0.02 }),
      scorerResults: [makeScorerResult({ scorerId: "legacy-det" })],
    });

    const usage = computeCaseUsage(result);

    expect(usage.scorerUsage).toBeUndefined();
    expect(usage.combinedUsage?.inputTokens).toBe(25);
    expect(usage.combinedUsage?.outputTokens).toBe(5);
    expect(usage.combinedUsage?.costUsd).toBeCloseTo(0.02, 12);
  });

  it("returns no usage at all for a case without any reported tokens", () => {
    const usage = computeCaseUsage(makeResult({ output: makeOutput() }));

    expect(usage.targetUsage).toBeUndefined();
    expect(usage.scorerUsage).toBeUndefined();
    expect(usage.combinedUsage).toBeUndefined();
  });

  it("drops non-finite and negative values instead of contaminating combined usage", () => {
    const result = makeResult({
      output: makeOutput({
        inputTokens: Number.NaN,
        outputTokens: Number.POSITIVE_INFINITY,
        cachedInputTokens: -4,
        costUsd: -1,
      }),
      scorerResults: [makeScorerResult({ usage: { inputTokens: -8, costUsd: 0.02 } })],
    });

    const usage = computeCaseUsage(result);

    expectCleanUsage(usage.targetUsage);
    expectCleanUsage(usage.scorerUsage);
    expectCleanUsage(usage.combinedUsage);
    expect(usage.scorerUsage?.costUsd).toBeCloseTo(0.02, 12);
  });

  it("marks combined cost as incomplete when only some sources reported a cost", () => {
    const result = makeResult({
      output: makeOutput({ inputTokens: 10, outputTokens: 4, costUsd: 0.05 }),
      scorerResults: [makeScorerResult({ usage: { inputTokens: 6, outputTokens: 2 } })],
    });

    const usage = computeCaseUsage(result);

    expect(usage.combinedUsage?.costIncomplete).toBe(true);
    expect(usage.combinedUsage?.costUsd).toBeCloseTo(0.05, 12);
  });
});

describe("mergeEvalUsage", () => {
  it("returns undefined when nothing is provided or nothing is usable", () => {
    expect(mergeEvalUsage()).toBeUndefined();
    expect(mergeEvalUsage(undefined, undefined)).toBeUndefined();
    expect(mergeEvalUsage({})).toBeUndefined();
  });

  it("sums every reported field", () => {
    const merged = mergeEvalUsage(
      { inputTokens: 100, outputTokens: 20, cachedInputTokens: 40, costUsd: 0.1 },
      { inputTokens: 50, outputTokens: 10, costUsd: 0.03 },
    );

    expect(merged).toMatchObject({
      inputTokens: 150,
      outputTokens: 30,
      cachedInputTokens: 40,
    });
    expect(merged?.costUsd).toBeCloseTo(0.13, 12);
  });

  it("preserves a known zero cost and an explicit zero cached count", () => {
    expect(mergeEvalUsage({ inputTokens: 3, outputTokens: 1, costUsd: 0 })?.costUsd).toBe(0);
    expect(mergeEvalUsage({ cachedInputTokens: 0 })).toMatchObject({ cachedInputTokens: 0 });
  });

  it("skips non-finite and negative contributions", () => {
    const merged = mergeEvalUsage(
      { inputTokens: Number.NaN, outputTokens: Number.POSITIVE_INFINITY, costUsd: -1 },
      { inputTokens: 10, outputTokens: 4, cachedInputTokens: -2, costUsd: 0.02 },
    );

    expect(merged).toMatchObject({ inputTokens: 10, outputTokens: 4 });
    expect(merged?.cachedInputTokens).toBeUndefined();
    expect(merged?.costUsd).toBeCloseTo(0.02, 12);
    expectCleanUsage(merged);
  });

  it("keeps totals finite when the sum overflows", () => {
    const merged = mergeEvalUsage(
      { inputTokens: Number.MAX_VALUE, costUsd: Number.MAX_VALUE },
      { inputTokens: Number.MAX_VALUE, costUsd: Number.MAX_VALUE },
    );

    expectCleanUsage(merged);
  });

  it("reports costIncomplete for mixed partial cost estimates", () => {
    const partial = mergeEvalUsage({ inputTokens: 10, costUsd: 0.01 }, { inputTokens: 5 });
    expect(partial?.costIncomplete).toBe(true);
    expect(partial?.costUsd).toBeCloseTo(0.01, 12);

    const complete = mergeEvalUsage(
      { inputTokens: 10, costUsd: 0.01 },
      { inputTokens: 5, costUsd: 0 },
    );
    expect(complete?.costIncomplete ?? false).toBe(false);
    expect(complete?.costUsd).toBeCloseTo(0.01, 12);
  });
});

describe("computeRunMetrics usage totals", () => {
  it("keeps legacy target-only tokens and cost while adding scorer and combined usage", () => {
    const result = makeResult({
      output: makeOutput({
        inputTokens: 100,
        outputTokens: 20,
        cachedInputTokens: 40,
        costUsd: 0.1,
      }),
      scorerResults: [
        makeScorerResult({ usage: { inputTokens: 30, outputTokens: 6, costUsd: 0.02 } }),
        makeScorerResult({ usage: { inputTokens: 20, outputTokens: 4, costUsd: 0.01 } }),
      ],
    });

    const metrics = computeRunMetrics([result]);

    expect(metrics.tokens).toEqual({ input: 100, output: 20, total: 120 });
    expect(metrics.costUsd).toBeCloseTo(0.1, 12);

    expect(metrics.scorerUsage).toMatchObject({ inputTokens: 50, outputTokens: 10 });
    expect(metrics.scorerUsage?.costUsd).toBeCloseTo(0.03, 12);

    expect(metrics.combinedUsage).toMatchObject({
      inputTokens: 150,
      outputTokens: 30,
      cachedInputTokens: 40,
    });
    expect(metrics.combinedUsage?.costUsd).toBeCloseTo(0.13, 12);

    expect(metrics.combinedUsage?.inputTokens).toBe(
      metrics.tokens.input + (metrics.scorerUsage?.inputTokens ?? 0),
    );

    expectCleanUsage(metrics.scorerUsage);
    expectCleanUsage(metrics.combinedUsage);
  });

  it("returns target-only totals for empty runs", () => {
    const metrics = computeRunMetrics([]);

    expect(metrics.tokens).toEqual({ input: 0, output: 0, total: 0 });
    expect(metrics.costUsd).toBe(0);
    expect(metrics.scorerUsage).toBeUndefined();
    expect(metrics.combinedUsage).toBeUndefined();
  });

  it("returns target-only combined usage for old artifacts without scorer usage", () => {
    const metrics = computeRunMetrics([
      makeResult({
        output: makeOutput({ inputTokens: 60, outputTokens: 12, costUsd: 0.04 }),
        scorerResults: [makeScorerResult({ scorerId: "legacy-det" })],
      }),
    ]);

    expect(metrics.scorerUsage).toBeUndefined();
    expect(metrics.combinedUsage?.inputTokens).toBe(60);
    expect(metrics.combinedUsage?.outputTokens).toBe(12);
    expect(metrics.combinedUsage?.costUsd).toBeCloseTo(0.04, 12);
  });

  it("keeps scorer-only usage for cases whose target reported no tokens", () => {
    const metrics = computeRunMetrics([
      makeResult({
        output: makeOutput(),
        scorerResults: [makeScorerResult({ usage: { inputTokens: 9, outputTokens: 3 } })],
      }),
      makeResult({
        output: undefined,
        scorerResults: [makeScorerResult({ usage: { inputTokens: 6, outputTokens: 1 } })],
      }),
    ]);

    expect(metrics.tokens).toEqual({ input: 0, output: 0, total: 0 });
    expect(metrics.costUsd).toBe(0);
    expect(metrics.scorerUsage).toMatchObject({ inputTokens: 15, outputTokens: 4 });
    expect(metrics.combinedUsage).toMatchObject({ inputTokens: 15, outputTokens: 4 });
  });

  it("never lets non-finite, negative or overflowing values contaminate run totals", () => {
    const poisoned = computeRunMetrics([
      makeResult({
        output: makeOutput({
          inputTokens: Number.NaN,
          outputTokens: -20,
          cachedInputTokens: Number.POSITIVE_INFINITY,
          costUsd: -0.5,
        }),
        scorerResults: [
          makeScorerResult({ usage: { inputTokens: Number.NaN, costUsd: -3 } }),
          makeScorerResult({ usage: { inputTokens: 4, outputTokens: 2, costUsd: 0.01 } }),
        ],
      }),
    ]);

    expect(Number.isFinite(poisoned.tokens.input)).toBe(true);
    expect(Number.isFinite(poisoned.tokens.output)).toBe(true);
    expect(Number.isFinite(poisoned.tokens.total)).toBe(true);
    expect(Number.isFinite(poisoned.costUsd)).toBe(true);
    expect(poisoned.tokens.input).toBeGreaterThanOrEqual(0);
    expect(poisoned.tokens.output).toBeGreaterThanOrEqual(0);
    expect(poisoned.costUsd).toBeGreaterThanOrEqual(0);
    expectCleanUsage(poisoned.scorerUsage);
    expectCleanUsage(poisoned.combinedUsage);
    expect(poisoned.scorerUsage).toMatchObject({ inputTokens: 4, outputTokens: 2 });

    const overflowing = computeRunMetrics([
      makeResult({
        output: makeOutput({ inputTokens: Number.MAX_VALUE, costUsd: Number.MAX_VALUE }),
        scorerResults: [
          makeScorerResult({ usage: { inputTokens: Number.MAX_VALUE, costUsd: Number.MAX_VALUE } }),
        ],
      }),
      makeResult({
        output: makeOutput({ inputTokens: Number.MAX_VALUE, costUsd: Number.MAX_VALUE }),
        scorerResults: [
          makeScorerResult({ usage: { inputTokens: Number.MAX_VALUE, costUsd: Number.MAX_VALUE } }),
        ],
      }),
    ]);

    expect(Number.isFinite(overflowing.tokens.input)).toBe(true);
    expect(Number.isFinite(overflowing.costUsd)).toBe(true);
    expectCleanUsage(overflowing.scorerUsage);
    expectCleanUsage(overflowing.combinedUsage);
  });
});
