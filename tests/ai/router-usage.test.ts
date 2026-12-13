import { describe, expect, it } from "vitest";

import {
  createRouter,
  custom,
  memoryUsageLedger,
  resolveUsageCostUsd,
  UnsupportedUsageQueryError,
} from "../../src/ai/index.js";
import type {
  BudgetPolicy,
  ProviderPricingTable,
  UsageLedger,
  UsageQuery,
  UsageRecord,
  UsageSummary,
  UsageSummaryFilter,
} from "../../src/ai/index.js";
import { fakeTransport } from "./helpers/fake-transport.js";

const T0 = Date.UTC(2026, 0, 1);
const at = (index: number): number => T0 + index * 1_000;
const NOW = at(60);

const REQUEST = { messages: [{ role: "user" as const, content: "hello" }] };

const PRICING: ProviderPricingTable = {
  "free-model": { inputPerMillionUsd: 0, outputPerMillionUsd: 0 },
  "discount-model": {
    inputPerMillionUsd: 10,
    outputPerMillionUsd: 20,
    cachedInputPerMillionUsd: 2,
  },
};

function routerWith(
  usage: UsageLedger,
  budget?: BudgetPolicy,
  pricing?: ProviderPricingTable,
) {
  return createRouter({
    providers: [
      custom({ id: "openai", defaultModel: "gpt-4o-mini", transport: fakeTransport() }),
      custom({ id: "anthropic", defaultModel: "claude-haiku-4-5", transport: fakeTransport() }),
    ],
    usage,
    ...(budget !== undefined ? { budget } : {}),
    ...(pricing !== undefined ? { pricing } : {}),
    clock: { now: () => NOW },
  });
}

function legacyLedger(records: UsageRecord[]): UsageLedger {
  return {
    async record(entry: UsageRecord): Promise<void> {
      records.push(entry);
    },
    async summary(filter?: UsageSummaryFilter): Promise<UsageSummary> {
      const matching = records.filter(
        (entry) =>
          (filter?.provider === undefined || entry.provider === filter.provider) &&
          (filter?.since === undefined || entry.timestamp >= filter.since),
      );
      return {
        requests: matching.length,
        inputTokens: matching.reduce((total, entry) => total + entry.inputTokens, 0),
        outputTokens: matching.reduce((total, entry) => total + entry.outputTokens, 0),
        estimatedCostUsd: matching.reduce((total, entry) => total + entry.estimatedCostUsd, 0),
      };
    },
  };
}

async function capture(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }

  throw new Error("expected the promise to reject");
}

describe("resolveUsageCostUsd", () => {
  it("distinguishes a known zero rate from an unknown Model", () => {
    expect(resolveUsageCostUsd("free-model", 1_000_000, 1_000_000, PRICING)).toStrictEqual({
      costUsd: 0,
      pricingKnown: true,
    });

    expect(resolveUsageCostUsd("unknown-model", 1_000, 1_000, PRICING)).toStrictEqual({
      costUsd: 0,
      pricingKnown: false,
    });
  });

  it("applies cached input discounts and defaults to the built-in pricing table", () => {
    const full = resolveUsageCostUsd("discount-model", 1_000_000, 500_000, PRICING);
    expect(full.pricingKnown).toBe(true);
    expect(full.costUsd).toBeCloseTo(20, 6);

    const discounted = resolveUsageCostUsd("discount-model", 1_000_000, 500_000, PRICING, 500_000);
    expect(discounted.pricingKnown).toBe(true);
    expect(discounted.costUsd).toBeLessThan(full.costUsd);
    expect(discounted.costUsd).toBeCloseTo(16, 6);

    const knownDefault = resolveUsageCostUsd("gpt-4o-mini", 1_000_000, 0);
    expect(knownDefault.pricingKnown).toBe(true);
    expect(knownDefault.costUsd).toBeCloseTo(0.15, 6);
  });
});

describe("router.usage.estimate", () => {
  it("returns a numeric estimate for priced Models, including a valid zero", () => {
    const router = routerWith(memoryUsageLedger(), undefined, PRICING);

    expect(
      router.usage!.estimate("discount-model", { inputTokens: 1_000_000, outputTokens: 500_000 }),
    ).toBeCloseTo(20, 6);
    expect(
      router.usage!.estimate("discount-model", {
        inputTokens: 1_000_000,
        outputTokens: 500_000,
        cachedInputTokens: 500_000,
      }),
    ).toBeCloseTo(16, 6);
    expect(router.usage!.estimate("free-model", { inputTokens: 10, outputTokens: 5 })).toBe(0);
    expect(router.usage!.estimate("free-model", { inputTokens: 0, outputTokens: 0 })).toBe(0);
  });

  it("returns undefined for unknown pricing and invalid token inputs", () => {
    const router = routerWith(memoryUsageLedger(), undefined, PRICING);

    expect(router.usage!.estimate("unknown-model", { inputTokens: 10, outputTokens: 5 })).toBeUndefined();
    expect(router.usage!.estimate("discount-model", {})).toBeUndefined();
    expect(
      router.usage!.estimate("discount-model", { inputTokens: -1, outputTokens: 5 }),
    ).toBeUndefined();
    expect(
      router.usage!.estimate("discount-model", { inputTokens: 10, outputTokens: Number.NaN }),
    ).toBeUndefined();
    expect(
      router.usage!.estimate("discount-model", {
        inputTokens: 10,
        outputTokens: 5,
        cachedInputTokens: -2,
      }),
    ).toBeUndefined();
  });
});

describe("router.usage.query with a queryable ledger", () => {
  it("reports Router clock time, totals and breakdowns from recorded calls", async () => {
    const ledger = memoryUsageLedger();
    const priced = fakeTransport({
      completions: [
        { text: "priced", usage: { inputTokens: 1_000, outputTokens: 500, cachedInputTokens: 400 } },
      ],
    });
    const unpriced = fakeTransport({
      completions: [
        { text: "unpriced", usage: { inputTokens: 100, outputTokens: 50 } },
        { text: "no-usage" },
      ],
    });
    const router = createRouter({
      providers: [
        custom({ id: "openai", defaultModel: "gpt-4o-mini", transport: priced }),
        custom({ id: "mystery", defaultModel: "mystery-model", transport: unpriced }),
      ],
      usage: ledger,
      clock: { now: () => NOW },
    });

    await router.complete({ ...REQUEST, provider: "openai" });
    await router.complete({ ...REQUEST, provider: "mystery" });
    await router.complete({ ...REQUEST, provider: "mystery" });

    const report = await router.usage!.query();

    expect(report.generatedAt).toBe(NOW);
    expect(report.totals.requests).toBe(3);
    expect(report.totals.inputTokens).toBe(1_100);
    expect(report.totals.outputTokens).toBe(550);
    expect(report.totals.cachedInputTokens).toBe(400);
    expect(report.totals.totalTokens).toBe(1_650);
    expect(report.totals.unpricedRequests).toBe(2);
    expect(report.totals.unreportedRequests).toBe(1);

    expect(report.byProvider?.map((row) => row.key)).toStrictEqual(["openai", "mystery"]);
    expect(report.byModel?.map((row) => row.key)).toStrictEqual(["gpt-4o-mini", "mystery-model"]);
    expect(report.byScope?.map((row) => row.key)).toStrictEqual([null]);

    const filtered = await router.usage!.query({ provider: "openai" });
    expect(filtered.totals.requests).toBe(1);
    expect(filtered.totals.unpricedRequests).toBe(0);
    expect(filtered.totals.unreportedRequests).toBe(0);
    expect(filtered.totals.estimatedCostUsd).toBeGreaterThan(0);
  });
});

describe("router.usage.query with a legacy two-method ledger", () => {
  function seededRouter(): { router: ReturnType<typeof routerWith> } {
    const records: UsageRecord[] = [
      {
        provider: "openai",
        model: "gpt-4o-mini",
        inputTokens: 1_000,
        outputTokens: 500,
        estimatedCostUsd: 1,
        timestamp: at(1),
      },
      {
        provider: "openai",
        model: "gpt-4o-mini",
        inputTokens: 200,
        outputTokens: 100,
        estimatedCostUsd: 0.5,
        timestamp: at(2),
      },
      {
        provider: "anthropic",
        model: "claude-haiku-4-5",
        inputTokens: 400,
        outputTokens: 200,
        estimatedCostUsd: 2,
        timestamp: at(3),
      },
    ];
    return { router: routerWith(legacyLedger(records)) };
  }

  it("derives totals from summary() and omits unsupported breakdowns", async () => {
    const { router } = seededRouter();

    const report = await router.usage!.query();

    expect(report.generatedAt).toBe(NOW);
    expect(report.totals.requests).toBe(3);
    expect(report.totals.inputTokens).toBe(1_600);
    expect(report.totals.outputTokens).toBe(800);
    expect(report.totals.totalTokens).toBe(2_400);
    expect(report.totals.estimatedCostUsd).toBeCloseTo(3.5, 10);
    expect(report.byProvider).toBeUndefined();
    expect(report.byModel).toBeUndefined();
    expect(report.byScope).toBeUndefined();
  });

  it("supports provider and since filters plus empty tags", async () => {
    const { router } = seededRouter();

    const filtered = await router.usage!.query({ provider: "openai", since: at(2) });
    expect(filtered.totals.requests).toBe(1);
    expect(filtered.totals.inputTokens).toBe(200);
    expect(filtered.totals.totalTokens).toBe(300);

    await expect(router.usage!.query({ tags: {} })).resolves.toMatchObject({
      totals: { requests: 3 },
    });
  });

  it("rejects every unsupported filter with UnsupportedUsageQueryError before calling summary()", async () => {
    let summaryCalls = 0;
    const spyLedger: UsageLedger = {
      async record(): Promise<void> {
        // Intentionally empty.
      },
      async summary(): Promise<UsageSummary> {
        summaryCalls += 1;
        return { requests: 0, inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0 };
      },
    };
    const router = routerWith(spyLedger, { totalCapUsd: 10 });
    const unsupported: UsageQuery[] = [
      { until: at(3) },
      { model: "gpt-4o-mini" },
      { scope: "chat" },
      { sessionId: "session-1" },
      { tags: { role: "judge" } },
      { provider: "openai", until: at(3) },
    ];

    for (const filter of unsupported) {
      const error = await capture(router.usage!.query(filter));
      expect(error).toBeInstanceOf(UnsupportedUsageQueryError);
      expect((error as UnsupportedUsageQueryError).code).toBe("unsupported_usage_query");
    }
    expect(summaryCalls).toBe(0);
  });
});

describe("router.usage.query budget reporting", () => {
  async function seededLedger(): Promise<UsageLedger> {
    const ledger = memoryUsageLedger();
    await ledger.record({
      provider: "openai",
      model: "gpt-4o-mini",
      inputTokens: 1_000,
      outputTokens: 500,
      estimatedCostUsd: 6,
      timestamp: at(1),
    });
    await ledger.record({
      provider: "anthropic",
      model: "claude-haiku-4-5",
      inputTokens: 500,
      outputTokens: 250,
      estimatedCostUsd: 3,
      timestamp: at(1),
    });
    return ledger;
  }

  it("reports total spend from the unfiltered ledger even outside the requested window", async () => {
    const router = routerWith(await seededLedger(), { totalCapUsd: 5 });

    const report = await router.usage!.query({ since: NOW });

    expect(report.totals.requests).toBe(0);
    expect(report.budget?.mode).toBe("warn");
    expect(report.budget?.total).toMatchObject({
      spentUsd: 9,
      capUsd: 5,
      exceeded: true,
      blocked: false,
    });
    expect(report.budget?.providers).toStrictEqual([]);
  });

  it("reports provider caps and respects enforce mode", async () => {
    const router = routerWith(await seededLedger(), {
      providerCapsUsd: { openai: 5, anthropic: 0 },
      mode: "enforce",
    });

    const report = await router.usage!.query();

    expect(report.budget?.mode).toBe("enforce");
    expect(report.budget?.total).toBeUndefined();
    expect(report.budget?.providers).toHaveLength(2);

    const openai = report.budget?.providers.find((entry) => entry.provider === "openai");
    expect(openai).toMatchObject({ spentUsd: 6, capUsd: 5, exceeded: true, blocked: true });

    const anthropic = report.budget?.providers.find((entry) => entry.provider === "anthropic");
    expect(anthropic).toMatchObject({ spentUsd: 3, capUsd: 0, exceeded: true, blocked: true });
  });

  it("never blocks in warn mode and honours a zero cap with no spend", async () => {
    const router = routerWith(await seededLedger(), { providerCapsUsd: { ghost: 0 } });

    const report = await router.usage!.query();

    expect(report.budget?.mode).toBe("warn");
    expect(report.budget?.providers).toHaveLength(1);
    expect(report.budget?.providers[0]).toMatchObject({
      provider: "ghost",
      spentUsd: 0,
      capUsd: 0,
      exceeded: true,
      blocked: false,
    });
  });

  it("omits the budget snapshot when no Budget Policy is configured", async () => {
    const router = routerWith(await seededLedger());

    const report = await router.usage!.query();

    expect(report.budget).toBeUndefined();
    expect(report.totals.requests).toBe(2);
  });
});

describe("router.usage error isolation", () => {
  it("keeps completions working when the ledger record() fails", async () => {
    const recordFailure: UsageLedger = {
      async record(): Promise<void> {
        throw new Error("write failed");
      },
      async summary(): Promise<UsageSummary> {
        return { requests: 0, inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0 };
      },
    };
    const transport = fakeTransport({
      completions: [{ text: "still-works", usage: { inputTokens: 10, outputTokens: 5 } }],
    });
    const router = createRouter({
      providers: [custom({ id: "openai", defaultModel: "gpt-4o-mini", transport })],
      usage: recordFailure,
    });

    const completion = await router.complete(REQUEST);
    expect(completion.text).toBe("still-works");
  });

  it("rejects cleanly when the ledger query() fails", async () => {
    const queryFailure: UsageLedger = {
      async record(): Promise<void> {
        // Intentionally empty: this ledger records nothing.
      },
      async summary(): Promise<UsageSummary> {
        return { requests: 0, inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0 };
      },
      async query(): Promise<never> {
        throw new Error("query failed");
      },
    };
    const router = createRouter({
      providers: [custom({ id: "openai", defaultModel: "gpt-4o-mini", transport: fakeTransport() })],
      usage: queryFailure,
    });

    const error = await capture(router.usage!.query());
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe("query failed");
  });
});
