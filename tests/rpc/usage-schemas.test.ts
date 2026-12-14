import { describe, expect, it } from "vitest";

import { isUsageSnapshot } from "../../src/chat/index.js";
import {
  ChatEventSchema,
  ChatSessionSummarySchema,
  ChatUsageSchema,
  EvalCaseResultSchema,
  EvalEventSchema,
  EvalRunMetricsSchema,
  EvalScorerResultSchema,
  EvalTargetOutputSchema,
  StoredChatMessageSchema,
  UiMessageSchema,
  UsageSnapshotBudgetSchema,
  UsageSnapshotCapSchema,
  UsageSnapshotQuerySchema,
  UsageSnapshotRowSchema,
  UsageSnapshotSchema,
  UsageSnapshotTotalsSchema,
} from "../../src/rpc/index.js";

/** Loosely typed draft used to build payloads that the validators must classify. */
type Draft = Record<string, unknown>;

const GENERATED_AT = 1_766_000_000_000;
const STRING_256 = "p".repeat(256);
const STRING_257 = "p".repeat(257);
const STRING_64 = "s".repeat(64);
const STRING_65 = "s".repeat(65);
const ISO_NOW = "2026-12-08T00:00:00.000Z";

function totals(extra: Draft = {}): Draft {
  return {
    requests: 12,
    inputTokens: 1200,
    outputTokens: 300,
    totalTokens: 1500,
    cachedInputTokens: 400,
    estimatedCostUsd: 1.25,
    unpricedRequests: 1,
    unreportedRequests: 2,
    ...extra,
  };
}

function zeroTotals(): Draft {
  return {
    requests: 0,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    estimatedCostUsd: 0,
  };
}

function row(key: string | null, extra: Draft = {}): Draft {
  return { key, ...totals(extra) };
}

function cap(extra: Draft = {}): Draft {
  return {
    spentUsd: 1.25,
    capUsd: 5,
    utilization: 0.25,
    exceeded: false,
    blocked: false,
    ...extra,
  };
}

function snapshot(extra: Draft = {}): Draft {
  return {
    generatedAt: GENERATED_AT,
    query: {
      since: 1_700_000_000_000,
      until: 1_700_086_400_000,
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      scope: "chat",
    },
    totals: totals(),
    byProvider: [row("anthropic")],
    byModel: [row("claude-sonnet-4-5")],
    byScope: [row(null)],
    budget: {
      mode: "warn",
      total: cap({ spentUsd: 1.25, capUsd: 10, utilization: 0.125 }),
      providers: [{ provider: "anthropic", ...cap() }],
    },
    truncated: false,
    ...extra,
  };
}

const VALID_CASES: { name: string; payload: unknown }[] = [
  { name: "global snapshot with every optional section", payload: snapshot() },
  {
    name: "scoped snapshot with a null scope row",
    payload: {
      generatedAt: GENERATED_AT,
      query: { scope: "chat", provider: "openai" },
      totals: totals(),
      byScope: [row(null)],
    },
  },
  {
    name: "legacy snapshot without breakdowns or budget",
    payload: { generatedAt: 1, query: {}, totals: zeroTotals() },
  },
  {
    name: "zero-valued legacy snapshot with one breakdown row",
    payload: {
      generatedAt: 0,
      query: { since: 0, until: 1 },
      totals: zeroTotals(),
      byProvider: [{ key: "anthropic", ...zeroTotals() }],
      truncated: true,
    },
  },
  {
    name: "warn budget with a zero cap and no providers",
    payload: snapshot({
      budget: {
        mode: "warn",
        total: { spentUsd: 0, capUsd: 0, exceeded: false, blocked: false },
        providers: [],
      },
    }),
  },
  {
    name: "enforce budget with blocked provider caps",
    payload: snapshot({
      budget: {
        mode: "enforce",
        providers: [
          {
            provider: "anthropic",
            ...cap({ spentUsd: 5, capUsd: 5, utilization: 1, exceeded: true, blocked: true }),
          },
        ],
      },
    }),
  },
  {
    name: "fractional request counts",
    payload: snapshot({ totals: totals({ requests: 1.5 }) }),
  },
  {
    name: "query filter values at their maximum length",
    payload: snapshot({
      query: { provider: STRING_256, model: STRING_256, scope: STRING_64 },
    }),
  },
  {
    name: "empty query object",
    payload: { generatedAt: 1, query: {}, totals: totals() },
  },
  {
    name: "explicitly undefined optional sections",
    payload: {
      generatedAt: 1,
      query: {},
      totals: totals(),
      byProvider: undefined,
      byModel: undefined,
      byScope: undefined,
      budget: undefined,
      truncated: undefined,
    },
  },
];

const INVALID_CASES: { name: string; payload: unknown }[] = [
  { name: "null payload", payload: null },
  { name: "undefined payload", payload: undefined },
  { name: "array payload", payload: [] },
  { name: "string payload", payload: "snapshot" },
  { name: "number payload", payload: 42 },

  { name: "missing generatedAt", payload: { query: {}, totals: totals() } },
  { name: "negative generatedAt", payload: snapshot({ generatedAt: -1 }) },
  { name: "fractional generatedAt", payload: snapshot({ generatedAt: 1.5 }) },
  { name: "NaN generatedAt", payload: snapshot({ generatedAt: Number.NaN }) },
  { name: "infinite generatedAt", payload: snapshot({ generatedAt: Number.POSITIVE_INFINITY }) },
  { name: "unsafe generatedAt", payload: snapshot({ generatedAt: 2 ** 53 }) },
  { name: "string generatedAt", payload: snapshot({ generatedAt: "1766000000000" }) },
  { name: "missing query", payload: { generatedAt: 1, totals: totals() } },
  { name: "null query", payload: snapshot({ query: null }) },
  { name: "string query", payload: snapshot({ query: "scope=chat" }) },
  { name: "array query", payload: snapshot({ query: [] }) },
  { name: "private sessionId query key", payload: snapshot({ query: { sessionId: "s-1" } }) },
  { name: "private tags query key", payload: snapshot({ query: { tags: { team: "core" } } }) },
  { name: "unknown tenant query key", payload: snapshot({ query: { tenant: "acme" } }) },
  { name: "equal since and until", payload: snapshot({ query: { since: 20, until: 20 } }) },
  { name: "reversed since and until", payload: snapshot({ query: { since: 30, until: 20 } }) },
  { name: "fractional since", payload: snapshot({ query: { since: 1.5 } }) },
  { name: "negative since", payload: snapshot({ query: { since: -1 } }) },
  { name: "unsafe until", payload: snapshot({ query: { until: 2 ** 53 } }) },
  { name: "NaN until", payload: snapshot({ query: { until: Number.NaN } }) },
  { name: "string until", payload: snapshot({ query: { until: "20" } }) },
  { name: "empty provider filter", payload: snapshot({ query: { provider: "" } }) },
  { name: "blank provider filter", payload: snapshot({ query: { provider: "   " } }) },
  { name: "overlong provider filter", payload: snapshot({ query: { provider: STRING_257 } }) },
  { name: "numeric provider filter", payload: snapshot({ query: { provider: 5 } }) },
  { name: "overlong model filter", payload: snapshot({ query: { model: STRING_257 } }) },
  { name: "blank model filter", payload: snapshot({ query: { model: " " } }) },
  { name: "overlong scope filter", payload: snapshot({ query: { scope: STRING_65 } }) },
  { name: "empty scope filter", payload: snapshot({ query: { scope: "" } }) },
  { name: "missing totals", payload: { generatedAt: 1, query: {} } },
  { name: "null totals", payload: snapshot({ totals: null }) },
  { name: "string totals", payload: snapshot({ totals: "totals" }) },
  { name: "negative requests", payload: snapshot({ totals: totals({ requests: -1 }) }) },
  { name: "negative inputTokens", payload: snapshot({ totals: totals({ inputTokens: -1 }) }) },
  { name: "negative outputTokens", payload: snapshot({ totals: totals({ outputTokens: -1 }) }) },
  { name: "negative totalTokens", payload: snapshot({ totals: totals({ totalTokens: -1 }) }) },
  {
    name: "negative estimatedCostUsd",
    payload: snapshot({ totals: totals({ estimatedCostUsd: -0.01 }) }),
  },
  {
    name: "NaN estimatedCostUsd",
    payload: snapshot({ totals: totals({ estimatedCostUsd: Number.NaN }) }),
  },
  {
    name: "infinite inputTokens",
    payload: snapshot({ totals: totals({ inputTokens: Number.POSITIVE_INFINITY }) }),
  },
  {
    name: "string requests count",
    payload: snapshot({ totals: totals({ requests: "12" }) }),
  },
  {
    name: "negative cachedInputTokens",
    payload: snapshot({ totals: totals({ cachedInputTokens: -10 }) }),
  },
  {
    name: "null cachedInputTokens",
    payload: snapshot({ totals: totals({ cachedInputTokens: null }) }),
  },
  {
    name: "negative unpricedRequests",
    payload: snapshot({ totals: totals({ unpricedRequests: -1 }) }),
  },
  {
    name: "NaN unreportedRequests",
    payload: snapshot({ totals: totals({ unreportedRequests: Number.NaN }) }),
  },
  { name: "breakdown rows as an object", payload: snapshot({ byProvider: { key: "anthropic" } }) },
  {
    name: "mixed breakdown array",
    payload: snapshot({ byProvider: [row("anthropic"), "anthropic"] }),
  },
  { name: "breakdown row without key", payload: snapshot({ byProvider: [totals()] }) },
  { name: "numeric breakdown key", payload: snapshot({ byProvider: [{ ...row("a"), key: 3 }] }) },
  {
    name: "negative breakdown value",
    payload: snapshot({ byModel: [row("claude", { inputTokens: -1 })] }),
  },
  {
    name: "NaN breakdown cost",
    payload: snapshot({ byScope: [row(null, { estimatedCostUsd: Number.NaN })] }),
  },
  { name: "null budget", payload: snapshot({ budget: null }) },
  { name: "unknown budget mode", payload: snapshot({ budget: { mode: "block", providers: [] } }) },
  { name: "budget without providers", payload: snapshot({ budget: { mode: "warn" } }) },
  {
    name: "budget providers as an object",
    payload: snapshot({ budget: { mode: "warn", providers: {} } }),
  },
  {
    name: "provider cap without provider id",
    payload: snapshot({
      budget: {
        mode: "warn",
        providers: [{ spentUsd: 1, capUsd: 2, exceeded: false, blocked: false }],
      },
    }),
  },
  {
    name: "provider cap with blank provider id",
    payload: snapshot({ budget: { mode: "warn", providers: [{ provider: "", ...cap() }] } }),
  },
  {
    name: "provider cap with overlong provider id",
    payload: snapshot({
      budget: { mode: "warn", providers: [{ provider: STRING_257, ...cap() }] },
    }),
  },
  {
    name: "provider cap with string exceeded flag",
    payload: snapshot({
      budget: { mode: "warn", providers: [{ provider: "anthropic", ...cap({ exceeded: "no" }) }] },
    }),
  },
  {
    name: "provider cap without blocked flag",
    payload: snapshot({
      budget: {
        mode: "warn",
        providers: [{ provider: "anthropic", spentUsd: 1, capUsd: 2, exceeded: false }],
      },
    }),
  },
  {
    name: "provider cap with negative spend",
    payload: snapshot({
      budget: { mode: "warn", providers: [{ provider: "anthropic", ...cap({ spentUsd: -1 }) }] },
    }),
  },
  {
    name: "total cap with NaN cap",
    payload: snapshot({
      budget: { mode: "enforce", total: cap({ capUsd: Number.NaN }), providers: [] },
    }),
  },
  {
    name: "provider cap with negative utilization",
    payload: snapshot({
      budget: {
        mode: "warn",
        providers: [{ provider: "anthropic", ...cap({ utilization: -0.1 }) }],
      },
    }),
  },
  { name: "non-boolean truncated flag", payload: snapshot({ truncated: "yes" }) },
];

describe("UsageSnapshotSchema parity with isUsageSnapshot", () => {
  for (const { name, payload } of VALID_CASES) {
    it(`accepts and agrees with the native guard: ${name}`, () => {
      expect(isUsageSnapshot(payload)).toBe(true);
      expect(UsageSnapshotSchema.safeParse(payload).success).toBe(true);
    });
  }

  for (const { name, payload } of INVALID_CASES) {
    it(`rejects and agrees with the native guard: ${name}`, () => {
      expect(isUsageSnapshot(payload)).toBe(false);
      expect(UsageSnapshotSchema.safeParse(payload).success).toBe(false);
    });
  }

  it("agrees with the native guard across the whole corpus", () => {
    const disagreements = [...VALID_CASES, ...INVALID_CASES].filter(
      ({ payload }) => UsageSnapshotSchema.safeParse(payload).success !== isUsageSnapshot(payload),
    );

    expect(disagreements.map(({ name }) => name)).toEqual([]);
  });
});

describe("UsageSnapshotQuerySchema", () => {
  it("accepts an empty query and every public filter", () => {
    expect(UsageSnapshotQuerySchema.safeParse({}).success).toBe(true);
    expect(
      UsageSnapshotQuerySchema.safeParse({
        since: 0,
        until: 1,
        provider: STRING_256,
        model: STRING_256,
        scope: STRING_64,
      }).success,
    ).toBe(true);
  });

  it("rejects private, unknown and out-of-bounds filters", () => {
    expect(UsageSnapshotQuerySchema.safeParse({ sessionId: "s-1" }).success).toBe(false);
    expect(UsageSnapshotQuerySchema.safeParse({ tags: { team: "core" } }).success).toBe(false);
    expect(UsageSnapshotQuerySchema.safeParse({ tenant: "acme" }).success).toBe(false);
    expect(UsageSnapshotQuerySchema.safeParse({ since: 20, until: 20 }).success).toBe(false);
    expect(UsageSnapshotQuerySchema.safeParse({ provider: STRING_257 }).success).toBe(false);
    expect(UsageSnapshotQuerySchema.safeParse({ scope: STRING_65 }).success).toBe(false);
    expect(UsageSnapshotQuerySchema.safeParse({ provider: "   " }).success).toBe(false);
  });
});

describe("UsageSnapshot component schemas", () => {
  it("accepts a totals object and rejects malformed counts", () => {
    expect(UsageSnapshotTotalsSchema.safeParse(totals()).success).toBe(true);
    expect(UsageSnapshotTotalsSchema.safeParse(totals({ inputTokens: -1 })).success).toBe(false);
  });

  it("requires a nullable grouping key on rows", () => {
    expect(UsageSnapshotRowSchema.safeParse(row("anthropic")).success).toBe(true);
    expect(UsageSnapshotRowSchema.safeParse(row(null)).success).toBe(true);
    expect(UsageSnapshotRowSchema.safeParse(totals()).success).toBe(false);
  });

  it("validates cap booleans and finite amounts", () => {
    expect(UsageSnapshotCapSchema.safeParse(cap()).success).toBe(true);
    expect(UsageSnapshotCapSchema.safeParse(cap({ capUsd: -1 })).success).toBe(false);
    expect(UsageSnapshotCapSchema.safeParse(cap({ blocked: "no" })).success).toBe(false);
  });

  it("validates budget modes and provider caps", () => {
    expect(
      UsageSnapshotBudgetSchema.safeParse({
        mode: "warn",
        total: cap(),
        providers: [{ provider: "anthropic", ...cap() }],
      }).success,
    ).toBe(true);
    expect(UsageSnapshotBudgetSchema.safeParse({ mode: "block", providers: [] }).success).toBe(
      false,
    );
  });
});

const CHAT_USAGE: Draft = {
  inputTokens: 120,
  outputTokens: 30,
  totalTokens: 150,
  cachedInputTokens: 40,
  estimatedCostUsd: 0.0025,
  costIncomplete: false,
};

const CHAT_ROUTE: Draft = { provider: "anthropic", model: "claude-sonnet-4-5" };

describe("Chat usage schemas", () => {
  it("round-trips every ChatUsage field", () => {
    expect(ChatUsageSchema.parse(CHAT_USAGE)).toEqual(CHAT_USAGE);
    expect(ChatUsageSchema.safeParse({}).success).toBe(true);
  });

  it("rejects invalid ChatUsage fields", () => {
    expect(ChatUsageSchema.safeParse({ inputTokens: -1 }).success).toBe(false);
    expect(ChatUsageSchema.safeParse({ cachedInputTokens: -1 }).success).toBe(false);
    expect(ChatUsageSchema.safeParse({ estimatedCostUsd: Number.NaN }).success).toBe(false);
    expect(ChatUsageSchema.safeParse({ totalTokens: Number.POSITIVE_INFINITY }).success).toBe(false);
    expect(ChatUsageSchema.safeParse({ costIncomplete: "no" }).success).toBe(false);
  });

  it("retains usage and route on a modern done Chat Event", () => {
    const event = { type: "done", finishReason: "stop", usage: CHAT_USAGE, route: CHAT_ROUTE };

    expect(ChatEventSchema.parse(event)).toEqual(event);
  });

  it("keeps legacy done Chat Events without usage or route valid", () => {
    const event = { type: "done", finishReason: "length" };

    expect(ChatEventSchema.parse(event)).toEqual(event);
  });

  it("rejects a done Chat Event with invalid usage or route", () => {
    expect(
      ChatEventSchema.safeParse({ type: "done", finishReason: "stop", usage: { inputTokens: -1 } })
        .success,
    ).toBe(false);
    expect(
      ChatEventSchema.safeParse({
        type: "done",
        finishReason: "stop",
        route: { provider: "", model: "claude-sonnet-4-5" },
      }).success,
    ).toBe(false);
  });

  it("retains usage and route on a UiMessage", () => {
    const message = {
      id: "msg-1",
      role: "assistant",
      parts: [{ type: "text", text: "Hello" }],
      status: "done",
      createdAt: 1,
      usage: CHAT_USAGE,
      route: CHAT_ROUTE,
    };

    expect(UiMessageSchema.parse(message)).toEqual(message);
  });

  it("keeps legacy UiMessages without usage or route valid", () => {
    const legacy = {
      id: "msg-2",
      role: "user",
      parts: [{ type: "text", text: "Hi" }],
      status: "streaming",
      createdAt: 2,
    };

    expect(UiMessageSchema.parse(legacy)).toEqual(legacy);
  });

  it("rejects invalid UiMessage usage, role and status", () => {
    const base = {
      id: "msg-3",
      role: "assistant",
      parts: [],
      status: "done",
      createdAt: 3,
    };

    expect(UiMessageSchema.safeParse({ ...base, usage: { cachedInputTokens: -1 } }).success).toBe(
      false,
    );
    expect(UiMessageSchema.safeParse({ ...base, usage: { costIncomplete: "no" } }).success).toBe(
      false,
    );
    expect(UiMessageSchema.safeParse({ ...base, role: "system" }).success).toBe(false);
    expect(UiMessageSchema.safeParse({ ...base, status: "unknown" }).success).toBe(false);
  });

  it("retains usage and route on a StoredChatMessage", () => {
    const stored = {
      id: "msg-4",
      role: "assistant",
      content: "Stored answer",
      createdAt: 4,
      usage: CHAT_USAGE,
      route: CHAT_ROUTE,
    };

    expect(StoredChatMessageSchema.parse(stored)).toEqual(stored);
  });

  it("rejects invalid stored message usage", () => {
    const stored = {
      id: "msg-5",
      role: "assistant",
      content: "Stored answer",
      createdAt: 5,
    };

    expect(StoredChatMessageSchema.safeParse({ ...stored, usage: { inputTokens: -1 } }).success).toBe(
      false,
    );
    expect(
      StoredChatMessageSchema.safeParse({ ...stored, usage: { estimatedCostUsd: Number.NaN } })
        .success,
    ).toBe(false);
  });

  it("retains aggregated usage on a ChatSessionSummary", () => {
    const summary = { id: "session-1", title: "Costs", updatedAt: 6, messageCount: 4, usage: CHAT_USAGE };

    expect(ChatSessionSummarySchema.parse(summary)).toEqual(summary);
  });

  it("keeps legacy ChatSessionSummary payloads valid and rejects invalid usage", () => {
    const legacy = { id: "session-2", title: "Legacy", updatedAt: 7, messageCount: 0 };

    expect(ChatSessionSummarySchema.parse(legacy)).toEqual(legacy);
    expect(
      ChatSessionSummarySchema.safeParse({ ...legacy, usage: { cachedInputTokens: -1 } }).success,
    ).toBe(false);
  });
});

function evalUsage(extra: Draft = {}): Draft {
  return {
    inputTokens: 50,
    outputTokens: 10,
    cachedInputTokens: 5,
    costUsd: 0.002,
    costIncomplete: false,
    ...extra,
  };
}

function evalMetrics(extra: Draft = {}): Draft {
  return {
    totalCases: 2,
    passCount: 2,
    failCount: 0,
    errorCount: 0,
    passRate: 1,
    wilson95: { lower: 0.5, upper: 1 },
    averageScore: 1,
    latencyMs: { p50: 10, p95: 20, mean: 15 },
    tokens: { input: 100, output: 20, total: 120 },
    costUsd: 0.01,
    byScorer: {},
    ...extra,
  };
}

function evalScorerResult(extra: Draft = {}): Draft {
  return {
    scorerId: "judge-1",
    scorerName: "Judge",
    kind: "llm_judge",
    score: 0.9,
    passed: true,
    hardFail: false,
    reason: "Answer matches the rubric.",
    latencyMs: 12,
    ...extra,
  };
}

function evalTargetOutput(extra: Draft = {}): Draft {
  return {
    text: "Target answer",
    latencyMs: 10,
    inputTokens: 100,
    outputTokens: 20,
    cachedInputTokens: 40,
    costUsd: 0.01,
    ...extra,
  };
}

function evalCaseResult(extra: Draft = {}): Draft {
  return {
    runId: "run-1",
    caseId: "case-1",
    status: "passed",
    score: 1,
    hardFailed: false,
    output: evalTargetOutput(),
    scorerResults: [evalScorerResult({ usage: evalUsage() })],
    latencyMs: 20,
    completedAt: ISO_NOW,
    ...extra,
  };
}

describe("Eval usage schemas", () => {
  it("retains cachedInputTokens on EvalTargetOutput", () => {
    expect(EvalTargetOutputSchema.parse(evalTargetOutput())).toEqual(evalTargetOutput());
    expect(EvalTargetOutputSchema.parse({ latencyMs: 1 })).toEqual({ latencyMs: 1 });
  });

  it("rejects invalid EvalTargetOutput cached tokens and costs", () => {
    expect(
      EvalTargetOutputSchema.safeParse({ latencyMs: 1, cachedInputTokens: -1 }).success,
    ).toBe(false);
    expect(
      EvalTargetOutputSchema.safeParse({ latencyMs: 1, cachedInputTokens: Number.NaN }).success,
    ).toBe(false);
    expect(EvalTargetOutputSchema.safeParse({ latencyMs: -1 }).success).toBe(false);
  });

  it("retains scorer usage on EvalScorerResult", () => {
    const scorer = evalScorerResult({ usage: evalUsage() });

    expect(EvalScorerResultSchema.parse(scorer)).toEqual(scorer);
    expect(EvalScorerResultSchema.parse(evalScorerResult())).toEqual(evalScorerResult());
  });

  it("rejects invalid EvalScorerResult usage", () => {
    expect(
      EvalScorerResultSchema.safeParse(evalScorerResult({ usage: evalUsage({ inputTokens: -1 }) }))
        .success,
    ).toBe(false);
    expect(
      EvalScorerResultSchema.safeParse(evalScorerResult({ usage: evalUsage({ costUsd: Number.NaN }) }))
        .success,
    ).toBe(false);
    expect(
      EvalScorerResultSchema.safeParse(evalScorerResult({ usage: evalUsage({ costIncomplete: "no" }) }))
        .success,
    ).toBe(false);
  });

  it("retains scorerUsage and combinedUsage on EvalRunMetrics", () => {
    const modern = evalMetrics({
      scorerUsage: evalUsage(),
      combinedUsage: evalUsage({
        inputTokens: 150,
        outputTokens: 30,
        cachedInputTokens: 45,
        costUsd: 0.012,
        costIncomplete: true,
      }),
    });

    expect(EvalRunMetricsSchema.parse(modern)).toEqual(modern);
  });

  it("keeps legacy EvalRunMetrics payloads valid", () => {
    expect(EvalRunMetricsSchema.parse(evalMetrics())).toEqual(evalMetrics());
  });

  it("rejects invalid EvalRunMetrics usage", () => {
    expect(
      EvalRunMetricsSchema.safeParse(evalMetrics({ scorerUsage: evalUsage({ cachedInputTokens: -1 }) }))
        .success,
    ).toBe(false);
    expect(
      EvalRunMetricsSchema.safeParse(
        evalMetrics({ combinedUsage: evalUsage({ estimatedCostUsd: Number.NaN }) }),
      ).success,
    ).toBe(false);
  });

  it("retains output and scorer usage on EvalCaseResult", () => {
    const result = evalCaseResult();

    expect(EvalCaseResultSchema.parse(result)).toEqual(result);
  });

  it("retains usage on streamed Eval Events", () => {
    const caseResult = evalCaseResult();
    const scorerResult = evalScorerResult({ usage: evalUsage() });
    const caseEvent = { type: "case_result", runId: "run-1", result: caseResult };
    const scorerEvent = {
      type: "scorer_result",
      runId: "run-1",
      caseId: "case-1",
      result: scorerResult,
    };

    expect(EvalEventSchema.parse(caseEvent)).toEqual(caseEvent);
    expect(EvalEventSchema.parse(scorerEvent)).toEqual(scorerEvent);
  });

  it("keeps legacy Eval Event payloads valid", () => {
    const event = { type: "run_summary", runId: "run-1", metrics: evalMetrics() };

    expect(EvalEventSchema.parse(event)).toEqual(event);
  });

  it("rejects invalid usage inside Eval Events", () => {
    expect(
      EvalEventSchema.safeParse({
        type: "run_summary",
        runId: "run-1",
        metrics: evalMetrics({ scorerUsage: evalUsage({ costUsd: Number.NaN }) }),
      }).success,
    ).toBe(false);
    expect(
      EvalEventSchema.safeParse({
        type: "case_result",
        runId: "run-1",
        result: evalCaseResult({ output: evalTargetOutput({ cachedInputTokens: -1 }) }),
      }).success,
    ).toBe(false);
  });
});
