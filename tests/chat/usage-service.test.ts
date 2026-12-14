import { describe, expect, it } from "vitest";

import { createRouter } from "../../src/ai/router/router.js";
import type { Router } from "../../src/ai/types.js";
import { memoryUsageLedger } from "../../src/ai/usage/memory-ledger.js";
import type {
  QueryableUsageLedger,
  UsageLedger,
  UsageQuery,
  UsageReport,
} from "../../src/ai/usage/types.js";
import {
  createUsageService,
  UsageServiceError,
  type UsageServiceErrorCode,
} from "../../src/chat/server/index.js";
import type { UsageSnapshot, UsageSnapshotQuery } from "../../src/chat/usage.js";
import { scriptedProvider } from "../../src/testing/index.js";

function usageRouter(usage: UsageLedger): Router {
  return createRouter({ providers: [scriptedProvider("openai")], usage });
}

async function expectUsageError(
  promise: Promise<unknown>,
  ...codes: readonly UsageServiceErrorCode[]
): Promise<UsageServiceError> {
  let caught: unknown;
  try {
    await promise;
  } catch (err) {
    caught = err;
  }
  expect(caught, "expected the call to reject with a UsageServiceError").toBeInstanceOf(
    UsageServiceError,
  );
  const error = caught as UsageServiceError;
  expect(codes).toContain(error.code);
  expect(typeof error.message).toBe("string");
  expect(error.message.length).toBeGreaterThan(0);
  return error;
}

async function seededLedger(): Promise<QueryableUsageLedger> {
  const ledger = memoryUsageLedger();
  await ledger.record({
    provider: "openai",
    model: "gpt-4.1",
    inputTokens: 100,
    outputTokens: 10,
    estimatedCostUsd: 0.5,
    timestamp: 1_000,
    attribution: { scope: "chat", sessionId: "session-a", tags: { tenant: "a" } },
  });
  await ledger.record({
    provider: "anthropic",
    model: "claude-sonnet-4-5",
    inputTokens: 300,
    outputTokens: 30,
    estimatedCostUsd: 1.5,
    timestamp: 2_000,
    attribution: { scope: "chat", sessionId: "session-b", tags: { tenant: "b" } },
  });
  await ledger.record({
    provider: "openai",
    model: "gpt-4.1",
    inputTokens: 900,
    outputTokens: 90,
    estimatedCostUsd: 9,
    timestamp: 3_000,
    attribution: { scope: "eval" },
  });
  return ledger;
}

describe("createUsageService query validation", () => {
  it("rejects invalid times, blank strings, overlong fields and private keys as bad_request", async () => {
    const service = createUsageService({ router: usageRouter(memoryUsageLedger()) });
    const invalidQueries: readonly unknown[] = [
      { since: Number.NaN },
      { until: Number.NaN },
      { since: -1 },
      { until: -1 },
      { since: 1.5 },
      { until: 2.5 },
      { since: Number.MAX_SAFE_INTEGER + 2 },
      { since: Infinity },
      { since: 10, until: 10 },
      { since: 20, until: 10 },
      { provider: "" },
      { provider: "   " },
      { model: " " },
      { scope: "\t" },
      { provider: "x".repeat(257) },
      { model: "y".repeat(257) },
      { scope: "z".repeat(65) },
      { sessionId: "s1" },
      { tags: { tenant: "a" } },
      { tenant: "a" },
      { foo: "bar" },
    ];

    for (const query of invalidQueries) {
      await expectUsageError(
        service.get(undefined, query as UsageSnapshotQuery),
        "bad_request",
      );
    }
  });

  it("keeps private query values out of the client-safe error message", async () => {
    const service = createUsageService({ router: usageRouter(memoryUsageLedger()) });
    const error = await expectUsageError(
      service.get(undefined, { sessionId: "s-secret" } as unknown as UsageSnapshotQuery),
      "bad_request",
    );
    expect(error.message).not.toContain("s-secret");
  });

  it("trims accepted strings and echoes only the validated public query", async () => {
    const service = createUsageService({ router: usageRouter(memoryUsageLedger()) });
    const snapshot = await service.get(undefined, {
      provider: "  openai  ",
      scope: " chat ",
    });
    expect(snapshot.query).toEqual({ provider: "openai", scope: "chat" });
    expect(snapshot.totals.requests).toBe(0);
  });
});

describe("createUsageService tenant scoping through resolveQuery", () => {
  it("applies synchronous tenant tags and never echoes private filters", async () => {
    const ledger = await seededLedger();
    const router = usageRouter(ledger);
    const service = createUsageService<{ tenant: string }>({
      router,
      resolveQuery: (ctx) => ({ scope: "chat", tags: { tenant: ctx.tenant } }),
    });

    const tenantA = await service.get({ tenant: "a" });
    expect(tenantA.totals).toMatchObject({
      requests: 1,
      inputTokens: 100,
      outputTokens: 10,
      totalTokens: 110,
    });
    expect(tenantA.totals.estimatedCostUsd).toBeCloseTo(0.5, 10);
    expect(tenantA.byProvider?.map((row) => row.key)).toEqual(["openai"]);
    expect(tenantA.byModel?.map((row) => row.key)).toEqual(["gpt-4.1"]);
    expect(tenantA.byScope?.map((row) => row.key)).toEqual(["chat"]);
    expect(tenantA.query).toEqual({});
    expect("sessionId" in tenantA.query).toBe(false);
    expect("tags" in tenantA.query).toBe(false);

    const tenantB = await service.get({ tenant: "b" });
    expect(tenantB.totals).toMatchObject({
      requests: 1,
      inputTokens: 300,
      outputTokens: 30,
      totalTokens: 330,
    });
    expect(tenantB.totals.estimatedCostUsd).toBeCloseTo(1.5, 10);
    expect(tenantB.byProvider?.map((row) => row.key)).toEqual(["anthropic"]);
    expect(tenantB.byScope?.map((row) => row.key)).toEqual(["chat"]);
    expect(tenantB.query).toEqual({});
  });

  it("applies an async resolver that scopes by the authenticated session", async () => {
    const ledger = await seededLedger();
    const router = usageRouter(ledger);
    const service = createUsageService<{ tenant: string; sessionId: string }>({
      router,
      resolveQuery: async (ctx, query): Promise<UsageQuery> => ({
        ...query,
        sessionId: ctx.sessionId,
        tags: { tenant: ctx.tenant },
      }),
    });

    const own = await service.get(
      { tenant: "a", sessionId: "session-a" },
      { scope: "chat" },
    );
    expect(own.totals).toMatchObject({ requests: 1, totalTokens: 110 });
    expect(own.query).toEqual({ scope: "chat" });
    expect("sessionId" in own.query).toBe(false);
    expect("tags" in own.query).toBe(false);

    const crossed = await service.get(
      { tenant: "b", sessionId: "session-a" },
      { scope: "chat" },
    );
    expect(crossed.totals).toMatchObject({ requests: 0, inputTokens: 0, outputTokens: 0 });
  });

  it("rejects an invalid effective filter instead of silently dropping it", async () => {
    const ledger = await seededLedger();
    const router = usageRouter(ledger);

    const negativeSince = createUsageService({
      router,
      resolveQuery: () => ({ since: -1 }),
    });
    await expectUsageError(negativeSince.get(undefined), "bad_request", "internal");

    const overlongProvider = createUsageService({
      router,
      resolveQuery: () => ({ provider: "p".repeat(300) }),
    });
    await expectUsageError(
      overlongProvider.get(undefined),
      "bad_request",
      "internal",
    );
  });
});

describe("createUsageService snapshot projection", () => {
  it("strips private fields injected by a custom ledger report", async () => {
    const leakyLedger: QueryableUsageLedger = {
      async record() {},
      async summary() {
        return { requests: 0, inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0 };
      },
      async query(): Promise<UsageReport> {
        return {
          totals: {
            requests: 1,
            inputTokens: 10,
            outputTokens: 5,
            totalTokens: 15,
            estimatedCostUsd: 0.25,
            tenant: "a",
            sessionId: "s-secret",
          },
          byProvider: [
            {
              key: "openai",
              requests: 1,
              inputTokens: 10,
              outputTokens: 5,
              totalTokens: 15,
              estimatedCostUsd: 0.25,
              attribution: { tags: { tenant: "a" } },
            },
          ],
          byModel: [],
          byScope: [
            {
              key: "chat",
              requests: 1,
              inputTokens: 10,
              outputTokens: 5,
              totalTokens: 15,
              estimatedCostUsd: 0.25,
            },
          ],
          internal: "do-not-expose",
        } as unknown as UsageReport;
      },
    };

    const service = createUsageService({ router: usageRouter(leakyLedger) });
    const snapshot = await service.get(undefined);

    expect(snapshot.totals).not.toHaveProperty("tenant");
    expect(snapshot.totals).not.toHaveProperty("sessionId");
    expect(snapshot.byProvider?.[0]).not.toHaveProperty("attribution");
    expect(snapshot).not.toHaveProperty("internal");
    expect(snapshot.totals).toMatchObject({
      requests: 1,
      inputTokens: 10,
      outputTokens: 5,
      totalTokens: 15,
    });
  });
});

describe("createUsageService budget disclosure", () => {
  async function budgetRouter(): Promise<Router> {
    const ledger = memoryUsageLedger();
    await ledger.record({
      provider: "openai",
      model: "gpt-4.1",
      inputTokens: 1_000,
      outputTokens: 100,
      estimatedCostUsd: 2,
      timestamp: 5_000,
      attribution: { scope: "chat", sessionId: "s-1" },
    });
    return createRouter({
      providers: [scriptedProvider("openai")],
      usage: ledger,
      budget: { totalCapUsd: 10, mode: "warn" },
    });
  }

  it("includes the budget when resolveQuery is omitted", async () => {
    const service = createUsageService({ router: await budgetRouter() });
    const snapshot = await service.get(undefined);
    expect(snapshot.budget).toMatchObject({ mode: "warn" });
    expect(snapshot.budget?.total).toMatchObject({ capUsd: 10, spentUsd: 2 });
  });

  it("hides the budget by default when resolveQuery is provided", async () => {
    const service = createUsageService({
      router: await budgetRouter(),
      resolveQuery: () => ({ scope: "chat" }),
    });
    const snapshot = await service.get(undefined);
    expect(snapshot.budget).toBeUndefined();
    expect("budget" in snapshot).toBe(false);
  });

  it("includes the budget when resolveQuery and includeBudget are both set", async () => {
    const service = createUsageService({
      router: await budgetRouter(),
      resolveQuery: () => ({ scope: "chat" }),
      includeBudget: true,
    });
    const snapshot: UsageSnapshot = await service.get(undefined);
    expect(snapshot.budget).toMatchObject({ mode: "warn" });
  });
});

describe("createUsageService error mapping", () => {
  it("maps a missing router.usage to usage_unavailable", async () => {
    const service = createUsageService({ router: {} as Router });
    await expectUsageError(service.get(undefined), "usage_unavailable");
  });

  it("maps a legacy ledger refusal to unsupported_usage_query", async () => {
    const legacy: UsageLedger = {
      async record() {},
      async summary() {
        return { requests: 0, inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0 };
      },
    };
    const service = createUsageService({ router: usageRouter(legacy) });
    await expectUsageError(
      service.get(undefined, { scope: "chat" }),
      "unsupported_usage_query",
    );
  });

  it("rejects a malformed custom ledger report as internal", async () => {
    const malformed: QueryableUsageLedger = {
      async record() {},
      async summary() {
        return { requests: 0, inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0 };
      },
      async query() {
        return {
          totals: { requests: "many", inputTokens: 0, outputTokens: 0, totalTokens: 0 },
        } as unknown as UsageReport;
      },
    };
    const service = createUsageService({ router: usageRouter(malformed) });
    await expectUsageError(service.get(undefined), "internal");
  });
});
