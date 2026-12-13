import { describe, expect, it } from "vitest";

import type { CompletionRequest, Router } from "../../src/ai/types.js";
import type { QueryableUsageLedger, RouterUsage, UsageRecord } from "../../src/ai/usage/types.js";
import { TEST_EPOCH_MS } from "../../src/testing/clock.js";
import { reply } from "../../src/testing/outcomes.js";
import { scriptedProvider } from "../../src/testing/provider.js";
import { createTestRouter } from "../../src/testing/rig.js";
import { recordingUsageLedger } from "../../src/testing/stores.js";
import { attemptRecorder, instrumentRouter } from "../../src/testing/trace.js";

const ask: CompletionRequest = { messages: [{ role: "user", content: "hi" }] };

function record(overrides: Partial<UsageRecord> & Pick<UsageRecord, "provider" | "model" | "inputTokens" | "outputTokens" | "estimatedCostUsd" | "timestamp">): UsageRecord {
  return overrides;
}

describe("recordingUsageLedger query support", () => {
  it("keeps records, forProvider and summary consistent with scoped queries", async () => {
    const usage = recordingUsageLedger({ maxEntries: 2 });
    expect(usage satisfies QueryableUsageLedger).toBe(usage);

    await usage.record(
      record({
        provider: "openai",
        model: "model-a",
        inputTokens: 10,
        outputTokens: 5,
        estimatedCostUsd: 1,
        timestamp: TEST_EPOCH_MS,
        attribution: { scope: "chat", sessionId: "sess-1", tags: { feature: "demo" } },
      }),
    );
    await usage.record(
      record({
        provider: "anthropic",
        model: "model-b",
        inputTokens: 20,
        outputTokens: 10,
        estimatedCostUsd: 2,
        timestamp: TEST_EPOCH_MS + 1_000,
        attribution: { scope: "eval", sessionId: "sess-2", tags: { feature: "suite" } },
      }),
    );

    expect(usage.records).toHaveLength(2);
    expect(usage.forProvider("openai").map((entry) => entry.inputTokens)).toEqual([10]);
    expect(usage.forProvider("nobody")).toEqual([]);

    const all = await usage.query();
    expect(all.totals).toMatchObject({ requests: 2, inputTokens: 30, outputTokens: 15, totalTokens: 45, estimatedCostUsd: 3 });
    expect(all.truncated).not.toBe(true);
    expect(all.byProvider?.map((row) => row.key).sort()).toEqual(["anthropic", "openai"]);
    expect(all.byModel?.map((row) => row.key).sort()).toEqual(["model-a", "model-b"]);
    expect(all.byScope?.map((row) => row.key).sort()).toEqual(["chat", "eval"]);

    const summary = await usage.summary();
    expect(summary).toMatchObject({
      requests: all.totals.requests,
      inputTokens: all.totals.inputTokens,
      outputTokens: all.totals.outputTokens,
      estimatedCostUsd: all.totals.estimatedCostUsd,
    });

    const anthropicSummary = await usage.summary({ provider: "anthropic" });
    const anthropicQuery = await usage.query({ provider: "anthropic" });
    expect(anthropicSummary).toMatchObject({
      requests: anthropicQuery.totals.requests,
      inputTokens: anthropicQuery.totals.inputTokens,
      outputTokens: anthropicQuery.totals.outputTokens,
      estimatedCostUsd: anthropicQuery.totals.estimatedCostUsd,
    });
    expect(anthropicQuery.byModel?.map((row) => row.key)).toEqual(["model-b"]);

    const scoped = await usage.query({ scope: "chat" });
    expect(scoped.totals).toMatchObject({ requests: 1, inputTokens: 10 });
    expect(scoped.byScope?.map((row) => row.key)).toEqual(["chat"]);

    expect((await usage.query({ sessionId: "sess-2" })).totals).toMatchObject({ requests: 1, inputTokens: 20 });
    expect((await usage.query({ tags: { feature: "demo" } })).totals).toMatchObject({ requests: 1, inputTokens: 10 });
    expect((await usage.query({ tags: { feature: "demo", extra: "x" } })).totals).toMatchObject({ requests: 0 });
    expect((await usage.query({ scope: "chat", sessionId: "sess-1", tags: { feature: "demo" } })).totals.requests).toBe(1);
    expect((await usage.query({ provider: "openai", scope: "eval" })).totals.requests).toBe(0);
    expect((await usage.query({ model: "model-a" })).totals.requests).toBe(1);
    expect((await usage.query({ since: TEST_EPOCH_MS + 1_000 })).totals).toMatchObject({ requests: 1, inputTokens: 20 });
    expect((await usage.query({ until: TEST_EPOCH_MS + 1_000 })).totals).toMatchObject({ requests: 1, inputTokens: 10 });
    expect((await usage.query({ since: TEST_EPOCH_MS, until: TEST_EPOCH_MS })).totals.requests).toBe(0);
  });

  it("flags reports as truncated once maxEntries evicts the oldest record", async () => {
    const usage = recordingUsageLedger({ maxEntries: 2 });
    await usage.record(record({ provider: "p", model: "m", inputTokens: 1, outputTokens: 0, estimatedCostUsd: 0, timestamp: TEST_EPOCH_MS }));
    await usage.record(record({ provider: "p", model: "m", inputTokens: 2, outputTokens: 0, estimatedCostUsd: 0, timestamp: TEST_EPOCH_MS + 1 }));

    expect((await usage.query()).truncated).not.toBe(true);

    await usage.record(record({ provider: "p", model: "m", inputTokens: 3, outputTokens: 0, estimatedCostUsd: 0, timestamp: TEST_EPOCH_MS + 2 }));

    expect(usage.records.map((entry) => entry.inputTokens)).toEqual([2, 3]);
    const truncated = await usage.query();
    expect(truncated.truncated).toBe(true);
    expect(truncated.totals).toMatchObject({ requests: 2, inputTokens: 5 });
  });

  it("keeps stored attribution isolated from later caller and reader mutations", async () => {
    const usage = recordingUsageLedger({ maxEntries: 2 });
    const tags: Record<string, string> = { feature: "demo" };
    const attribution: { scope: string; sessionId: string; tags: Record<string, string> } = {
      scope: "chat",
      sessionId: "sess-1",
      tags,
    };
    await usage.record(
      record({
        provider: "openai",
        model: "model-a",
        inputTokens: 1,
        outputTokens: 1,
        estimatedCostUsd: 0,
        timestamp: TEST_EPOCH_MS,
        attribution,
      }),
    );

    tags.feature = "mutated";
    attribution.scope = "eval";
    attribution.sessionId = "sess-9";

    expect(usage.records[0]?.attribution).toEqual({ scope: "chat", sessionId: "sess-1", tags: { feature: "demo" } });
    expect((await usage.query({ scope: "chat", sessionId: "sess-1", tags: { feature: "demo" } })).totals.requests).toBe(1);
    expect((await usage.query({ tags: { feature: "mutated" } })).totals.requests).toBe(0);

    const read = usage.records[0]!;
    const readAttribution = read.attribution as { scope?: string; tags?: Record<string, string> } | undefined;
    try {
      if (readAttribution?.tags !== undefined) readAttribution.tags.feature = "read-mutated";
      if (readAttribution !== undefined) readAttribution.scope = "read-scope";
    } catch {
      // Frozen records reject the write, which also proves stored history is detached.
    }

    const providerRead = usage.forProvider("openai")[0]!;
    const providerAttribution = providerRead.attribution as { scope?: string; tags?: Record<string, string> } | undefined;
    try {
      if (providerAttribution?.tags !== undefined) providerAttribution.tags.feature = "provider-mutated";
      if (providerAttribution !== undefined) providerAttribution.scope = "provider-scope";
    } catch {
      // Frozen records reject the write, which also proves stored history is detached.
    }

    expect(usage.records[0]?.attribution).toEqual({ scope: "chat", sessionId: "sess-1", tags: { feature: "demo" } });
    expect(usage.forProvider("openai")[0]?.attribution).toEqual({ scope: "chat", sessionId: "sess-1", tags: { feature: "demo" } });
    expect((await usage.query({ tags: { feature: "demo" } })).totals.requests).toBe(1);
    expect((await usage.query({ tags: { feature: "read-mutated" } })).totals.requests).toBe(0);
    expect((await usage.query({ tags: { feature: "provider-mutated" } })).totals.requests).toBe(0);
  });

  it("resets records, totals, breakdowns and truncation on clear()", async () => {
    const usage = recordingUsageLedger({ maxEntries: 2 });
    for (const inputTokens of [1, 2, 3]) {
      await usage.record(
        record({
          provider: "p",
          model: "m",
          inputTokens,
          outputTokens: 0,
          estimatedCostUsd: inputTokens,
          timestamp: TEST_EPOCH_MS + inputTokens,
          attribution: { scope: "chat" },
        }),
      );
    }
    expect((await usage.query()).truncated).toBe(true);

    usage.clear();

    expect(usage.records).toEqual([]);
    expect(usage.forProvider("p")).toEqual([]);
    await expect(usage.summary()).resolves.toEqual({ requests: 0, inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0 });

    const empty = await usage.query();
    expect(empty.totals).toMatchObject({ requests: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, estimatedCostUsd: 0 });
    expect(empty.byProvider).toEqual([]);
    expect(empty.byModel).toEqual([]);
    expect(empty.byScope).toEqual([]);
    expect(empty.truncated).not.toBe(true);

    await usage.record(
      record({
        provider: "backup",
        model: "m-2",
        inputTokens: 7,
        outputTokens: 3,
        estimatedCostUsd: 1,
        timestamp: TEST_EPOCH_MS + 10,
        attribution: { scope: "chat" },
      }),
    );

    expect(usage.records.map((entry) => entry.provider)).toEqual(["backup"]);
    const replacement = await usage.query({ scope: "chat" });
    expect(replacement.totals).toMatchObject({ requests: 1, inputTokens: 7, outputTokens: 3, estimatedCostUsd: 1 });
    expect(replacement.truncated).not.toBe(true);
    expect((await usage.summary({ provider: "p" })).requests).toBe(0);
  });
});

describe("createTestRouter usage forwarding", () => {
  it("exposes an empty provider usage block and a queryable router.usage by default (issue #95)", async () => {
    const t = createTestRouter({ providers: [scriptedProvider("openai", [])] });

    const status = await t.router.status();
    const openai = status.providers.find((entry) => entry.provider === "openai");
    expect(openai?.usage).toEqual({ requests: 0, inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0 });
    expect(t.usage.records).toEqual([]);
    expect(t.router.usage).toBeDefined();
    expect(typeof t.router.usage!.query).toBe("function");
    expect(typeof t.router.usage!.estimate).toBe("function");
    await expect(t.router.usage!.query()).resolves.toMatchObject({
      totals: { requests: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, estimatedCostUsd: 0 },
    });
    t.verify();
  });

  it("forwards router.usage through the instrumented Router without adding trace entries", async () => {
    const t = createTestRouter({
      providers: [scriptedProvider("openai", [reply.text("ok", { usage: { inputTokens: 1_000_000, outputTokens: 500_000 } })])],
      pricing: { "test-model": { inputPerMillionUsd: 2, outputPerMillionUsd: 8 } },
    });

    await t.router.complete({
      ...ask,
      attribution: { scope: "chat", sessionId: "sess-1", tags: { feature: "demo" } },
    });
    expect(t.trace.calls).toHaveLength(1);

    const direct = await t.usage.query({ scope: "chat" });
    const viaRouter = await t.router.usage!.query({ scope: "chat" });
    expect(viaRouter.totals).toEqual(direct.totals);
    expect(viaRouter.byProvider).toEqual(direct.byProvider);
    expect(viaRouter.byModel).toEqual(direct.byModel);
    expect(viaRouter.byScope).toEqual(direct.byScope);
    expect(viaRouter.totals).toMatchObject({ requests: 1, inputTokens: 1_000_000, outputTokens: 500_000, estimatedCostUsd: 6 });

    expect(t.router.usage!.estimate("test-model", { inputTokens: 1_000_000, outputTokens: 0 })).toBe(2);
    expect(t.router.usage!.estimate("unknown-model", { inputTokens: 1_000_000, outputTokens: 0 })).toBeUndefined();

    expect(t.trace.calls).toHaveLength(1);
    const trace = t.trace.last();
    expect(trace.method).toBe("complete");
    expect(trace.status).toBe("succeeded");
    expect(trace.attempts).toEqual([{ route: { provider: "openai", model: "test-model" }, outcome: "succeeded", attempt: 1 }]);
    expect(t.trace.unattributed).toEqual([]);
    t.verify();
  });

  it("preserves router.usage receiver semantics and omits usage when the underlying Router has none", async () => {
    class StatefulUsage implements RouterUsage {
      readonly #multiplier = 3;
      async query() {
        return {
          generatedAt: TEST_EPOCH_MS,
          totals: {
            requests: this.#multiplier,
            inputTokens: 0,
            outputTokens: 0,
            totalTokens: 0,
            estimatedCostUsd: 0,
          },
        };
      }
      estimate(_model: string, counts: { inputTokens?: number; outputTokens?: number }) {
        return ((counts.inputTokens ?? 0) + (counts.outputTokens ?? 0)) * this.#multiplier;
      }
    }

    const baseStub: Router = {
      complete: async () => {
        throw new Error("unused");
      },
      stream: () => ({
        [Symbol.asyncIterator]: () => ({
          next: async () => {
            throw new Error("unused");
          },
        }),
      }),
      completeObject: async () => {
        throw new Error("unused");
      },
      listModels: async () => ({ models: [] }),
      status: async () => ({ providers: [], cooldowns: [] }),
    };

    const recorder = attemptRecorder();
    const withoutUsage = instrumentRouter(baseStub, recorder);
    expect(withoutUsage.usage).toBeUndefined();
    expect("usage" in withoutUsage).toBe(false);

    const withUsage = instrumentRouter({ ...baseStub, usage: new StatefulUsage() }, recorder);
    expect(withUsage.usage).toBeDefined();
    const { query, estimate } = withUsage.usage!;
    await expect(query()).resolves.toMatchObject({ totals: { requests: 3 } });
    expect(estimate("gpt-6.2-sol", { inputTokens: 2, outputTokens: 4 })).toBe(18);
    expect(recorder.calls).toEqual([]);
  });
});
