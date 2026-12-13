import { describe, expect, it } from "vitest";

import { memoryUsageLedger } from "../../src/ai/index.js";
import type { UsageBreakdownRow } from "../../src/ai/index.js";

const T0 = Date.UTC(2026, 0, 1);
const at = (index: number): number => T0 + index * 1_000;

function rowOf(
  rows: readonly UsageBreakdownRow[] | undefined,
  key: string | null,
): UsageBreakdownRow | undefined {
  return rows?.find((row) => row.key === key);
}

// Two Providers, three Models, scoped and unscoped records, reported cached zeros, known free
// pricing, unknown pricing and unreported usage. Timestamps are fixed so window edges are exact.
async function fixtureLedger() {
  const ledger = memoryUsageLedger();
  await ledger.record({
    provider: "openai",
    model: "gpt-4o-mini",
    inputTokens: 100,
    outputTokens: 50,
    cachedInputTokens: 20,
    estimatedCostUsd: 0.1,
    timestamp: at(1),
    pricingKnown: true,
    attribution: { scope: "chat", sessionId: "s1", tags: { feature: "a" } },
  });
  await ledger.record({
    provider: "openai",
    model: "gpt-4o-mini",
    inputTokens: 200,
    outputTokens: 100,
    cachedInputTokens: 0,
    estimatedCostUsd: 0.2,
    timestamp: at(2),
    pricingKnown: true,
    attribution: { scope: "chat", sessionId: "s2", tags: { feature: "b" } },
  });
  await ledger.record({
    provider: "openai",
    model: "gpt-4o",
    inputTokens: 300,
    outputTokens: 150,
    estimatedCostUsd: 0.3,
    timestamp: at(3),
    pricingKnown: true,
    attribution: { scope: "eval", sessionId: "s1", tags: { feature: "a", run: "r1" } },
  });
  await ledger.record({
    provider: "anthropic",
    model: "claude-sonnet-4-5",
    inputTokens: 400,
    outputTokens: 200,
    estimatedCostUsd: 0.4,
    timestamp: at(4),
    pricingKnown: true,
  });
  await ledger.record({
    provider: "anthropic",
    model: "claude-haiku-4-5",
    inputTokens: 500,
    outputTokens: 250,
    estimatedCostUsd: 0.5,
    timestamp: at(5),
    pricingKnown: false,
    attribution: { scope: "chat", sessionId: "s3", tags: { feature: "c" } },
  });
  await ledger.record({
    provider: "anthropic",
    model: "claude-haiku-4-5",
    inputTokens: 600,
    outputTokens: 300,
    estimatedCostUsd: 0,
    timestamp: at(6),
    pricingKnown: true,
    tokensReported: false,
  });
  return ledger;
}

describe("memoryUsageLedger query filters", () => {
  it("combines provider, model, scope, session and tag filters with logical AND", async () => {
    const ledger = await fixtureLedger();

    expect((await ledger.query({ provider: "openai" })).totals.requests).toBe(3);
    expect((await ledger.query({ model: "gpt-4o-mini" })).totals.requests).toBe(2);
    expect((await ledger.query({ scope: "chat" })).totals.requests).toBe(3);
    expect((await ledger.query({ sessionId: "s1" })).totals.requests).toBe(2);
    expect((await ledger.query({ tags: { feature: "a" } })).totals.requests).toBe(2);
    expect((await ledger.query({ tags: { feature: "a", run: "r1" } })).totals.requests).toBe(1);

    const combined = await ledger.query({
      provider: "openai",
      model: "gpt-4o",
      scope: "eval",
      sessionId: "s1",
      tags: { run: "r1" },
    });

    expect(combined.totals.requests).toBe(1);
    expect(combined.totals.inputTokens).toBe(300);
    expect(combined.totals.outputTokens).toBe(150);
    expect(combined.totals.totalTokens).toBe(450);
    expect(combined.totals.estimatedCostUsd).toBeCloseTo(0.3, 10);
  });

  it("matches Model IDs exactly instead of by prefix", async () => {
    const ledger = await fixtureLedger();

    expect((await ledger.query({ model: "gpt-4o" })).totals.requests).toBe(1);
    expect((await ledger.query({ model: "gpt-4" })).totals.requests).toBe(0);
    expect((await ledger.query({ model: "gpt-4o-mini-extra" })).totals.requests).toBe(0);
  });

  it("applies a half-open time window with inclusive since and exclusive until", async () => {
    const ledger = await fixtureLedger();

    expect((await ledger.query({ since: at(2) })).totals.requests).toBe(5);
    expect((await ledger.query({ until: at(2) })).totals.requests).toBe(1);
    expect((await ledger.query({ since: at(1), until: at(3) })).totals.requests).toBe(2);
    expect((await ledger.query({ since: at(3), until: at(3) })).totals.requests).toBe(0);
    expect((await ledger.query({ since: at(3) })).totals.requests).toBe(4);
  });

  it("returns zero totals and empty breakdowns for empty results while an empty tag filter matches everything", async () => {
    const ledger = await fixtureLedger();

    const empty = await ledger.query({ provider: "unknown-provider" });

    expect(empty.totals.requests).toBe(0);
    expect(empty.totals.inputTokens).toBe(0);
    expect(empty.totals.outputTokens).toBe(0);
    expect(empty.totals.totalTokens).toBe(0);
    expect(empty.totals.estimatedCostUsd).toBe(0);
    expect(empty.byProvider).toStrictEqual([]);
    expect(empty.byModel).toStrictEqual([]);
    expect(empty.byScope).toStrictEqual([]);

    expect((await ledger.query({ tags: {} })).totals.requests).toBe(6);
  });

  it("groups records without attribution under a null scope row", async () => {
    const ledger = await fixtureLedger();

    const anthropic = await ledger.query({ provider: "anthropic" });
    const unscoped = rowOf(anthropic.byScope, null);

    expect(anthropic.totals.requests).toBe(3);
    expect(unscoped).toMatchObject({
      key: null,
      requests: 2,
      inputTokens: 1_000,
      outputTokens: 500,
      totalTokens: 1_500,
      unpricedRequests: 0,
      unreportedRequests: 1,
    });
    expect(anthropic.byScope?.some((row) => row.key === "")).toBe(false);
  });
});

describe("memoryUsageLedger query totals and breakdowns", () => {
  it("sums totals and breakdowns with cached input counted once in totalTokens", async () => {
    const ledger = await fixtureLedger();

    const report = await ledger.query();

    expect(report.totals.requests).toBe(6);
    expect(report.totals.inputTokens).toBe(2_100);
    expect(report.totals.outputTokens).toBe(1_050);
    expect(report.totals.cachedInputTokens).toBe(20);
    expect(report.totals.totalTokens).toBe(3_150);
    expect(report.totals.estimatedCostUsd).toBeCloseTo(1.5, 10);
    expect(report.totals.unpricedRequests).toBe(1);
    expect(report.totals.unreportedRequests).toBe(1);
    expect(report.truncated).not.toBe(true);

    expect(report.byProvider?.map((row) => row.key)).toStrictEqual(["anthropic", "openai"]);

    const openai = rowOf(report.byProvider, "openai");
    expect(openai).toMatchObject({
      requests: 3,
      inputTokens: 600,
      outputTokens: 300,
      cachedInputTokens: 20,
      totalTokens: 900,
      unpricedRequests: 0,
      unreportedRequests: 0,
    });
    expect(openai?.estimatedCostUsd).toBeCloseTo(0.6, 10);

    const anthropic = rowOf(report.byProvider, "anthropic");
    expect(anthropic).toMatchObject({
      requests: 3,
      inputTokens: 1_500,
      outputTokens: 750,
      totalTokens: 2_250,
      unpricedRequests: 1,
      unreportedRequests: 1,
    });
    expect(anthropic?.estimatedCostUsd).toBeCloseTo(0.9, 10);

    expect(report.byModel?.map((row) => row.key)).toStrictEqual([
      "claude-haiku-4-5",
      "claude-sonnet-4-5",
      "gpt-4o-mini",
      "gpt-4o",
    ]);

    const haiku = rowOf(report.byModel, "claude-haiku-4-5");
    expect(haiku).toMatchObject({
      requests: 2,
      inputTokens: 1_100,
      outputTokens: 550,
      totalTokens: 1_650,
      unpricedRequests: 1,
      unreportedRequests: 1,
    });
    expect(haiku?.estimatedCostUsd).toBeCloseTo(0.5, 10);

    expect(report.byScope?.map((row) => row.key)).toStrictEqual(["chat", null, "eval"]);

    const chat = rowOf(report.byScope, "chat");
    expect(chat).toMatchObject({
      requests: 3,
      inputTokens: 800,
      outputTokens: 400,
      cachedInputTokens: 20,
      totalTokens: 1_200,
      unpricedRequests: 1,
      unreportedRequests: 0,
    });
    expect(chat?.estimatedCostUsd).toBeCloseTo(0.8, 10);

    const evaluation = rowOf(report.byScope, "eval");
    expect(evaluation).toMatchObject({
      requests: 1,
      inputTokens: 300,
      outputTokens: 150,
      totalTokens: 450,
      unpricedRequests: 0,
      unreportedRequests: 0,
    });
    expect(evaluation?.estimatedCostUsd).toBeCloseTo(0.3, 10);

    const unscoped = rowOf(report.byScope, null);
    expect(unscoped).toMatchObject({
      requests: 2,
      inputTokens: 1_000,
      outputTokens: 500,
      totalTokens: 1_500,
      unpricedRequests: 0,
      unreportedRequests: 1,
    });
    expect(unscoped?.estimatedCostUsd).toBeCloseTo(0.4, 10);

    // Reported cachedInputTokens: 0 is preserved instead of dropped as undefined.
    const zeroCached = await ledger.query({ sessionId: "s2" });
    expect(zeroCached.totals.cachedInputTokens).toBe(0);
  });

  it("sorts equal-cost rows by descending requests, then ascending key with null last", async () => {
    const ledger = memoryUsageLedger();
    await ledger.record({
      provider: "p1",
      model: "model-1",
      inputTokens: 1,
      outputTokens: 1,
      estimatedCostUsd: 1,
      timestamp: at(1),
      attribution: { scope: "zeta" },
    });
    await ledger.record({
      provider: "p2",
      model: "model-1",
      inputTokens: 1,
      outputTokens: 1,
      estimatedCostUsd: 1,
      timestamp: at(2),
      attribution: { scope: "alpha" },
    });
    await ledger.record({
      provider: "p3",
      model: "model-1",
      inputTokens: 1,
      outputTokens: 1,
      estimatedCostUsd: 1,
      timestamp: at(3),
    });
    await ledger.record({
      provider: "p4",
      model: "model-1",
      inputTokens: 1,
      outputTokens: 1,
      estimatedCostUsd: 1,
      timestamp: at(4),
      attribution: { scope: "alpha" },
    });

    const report = await ledger.query();

    expect(report.byScope?.map((row) => row.key)).toStrictEqual(["alpha", "zeta", null]);
  });
});

describe("memoryUsageLedger eviction and truncation", () => {
  it("retains the latest entries and marks every later report truncated", async () => {
    const ledger = memoryUsageLedger({ maxEntries: 2 });
    for (const index of [1, 2, 3]) {
      await ledger.record({
        provider: "openai",
        model: "gpt-4o-mini",
        inputTokens: index * 100,
        outputTokens: index * 10,
        estimatedCostUsd: index,
        timestamp: at(index),
      });
    }

    const report = await ledger.query();
    expect(report.totals.requests).toBe(2);
    expect(report.totals.inputTokens).toBe(500);
    expect(report.totals.outputTokens).toBe(50);
    expect(report.totals.estimatedCostUsd).toBe(5);
    expect(report.truncated).toBe(true);

    const filtered = await ledger.query({ provider: "openai" });
    expect(filtered.truncated).toBe(true);
    expect(filtered.totals.requests).toBe(2);

    const empty = await ledger.query({ provider: "anthropic" });
    expect(empty.truncated).toBe(true);
    expect(empty.totals.requests).toBe(0);

    // The pre-existing summary() shape stays intact for backward compatibility.
    expect(await ledger.summary()).toStrictEqual({
      requests: 2,
      inputTokens: 500,
      outputTokens: 50,
      estimatedCostUsd: 5,
    });
  });

  it("does not mark reports truncated while no eviction has occurred", async () => {
    const ledger = memoryUsageLedger({ maxEntries: 2 });
    await ledger.record({
      provider: "openai",
      model: "gpt-4o-mini",
      inputTokens: 100,
      outputTokens: 50,
      estimatedCostUsd: 1,
      timestamp: at(1),
    });

    expect((await ledger.query()).truncated).not.toBe(true);
  });
});
