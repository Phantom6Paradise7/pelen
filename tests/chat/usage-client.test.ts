import { describe, expect, it, vi } from "vitest";

import {
  chatEndpoints,
  createUsageClient,
  isUsageSnapshot,
  usageEndpoints,
  type UsageSnapshotQuery,
} from "../../src/chat/index.js";

/** Loosely typed draft used to build malformed payloads that the guard must reject. */
type Draft = Record<string, unknown>;

function validTotals(): Draft {
  return {
    requests: 12,
    inputTokens: 1200,
    outputTokens: 300,
    totalTokens: 1500,
    cachedInputTokens: 400,
    estimatedCostUsd: 1.25,
    unpricedRequests: 1,
    unreportedRequests: 2,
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

function validRow(key: string | null): Draft {
  return { key, ...validTotals() };
}

function validCap(extra: Draft = {}): Draft {
  return {
    spentUsd: 1.25,
    capUsd: 5,
    utilization: 0.25,
    exceeded: false,
    blocked: false,
    ...extra,
  };
}

function validSnapshot(): Draft {
  return {
    generatedAt: 1_766_000_000_000,
    query: {
      since: 1_700_000_000_000,
      until: 1_700_086_400_000,
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      scope: "chat",
    },
    totals: validTotals(),
    byProvider: [validRow("anthropic")],
    byModel: [validRow("claude-sonnet-4-5")],
    byScope: [validRow(null)],
    budget: {
      mode: "warn",
      total: validCap({ spentUsd: 1.25, capUsd: 10, utilization: 0.125 }),
      providers: [{ provider: "anthropic", ...validCap() }],
    },
    truncated: false,
  };
}

function draft(): Draft {
  return structuredClone(validSnapshot());
}

describe("usageEndpoints", () => {
  it("derives the usage endpoint from the API base", () => {
    expect(usageEndpoints()).toEqual({ usage: "/api/ai/usage" });
    expect(usageEndpoints("/api")).toEqual({ usage: "/api/ai/usage" });
    expect(usageEndpoints("/v2")).toEqual({ usage: "/v2/ai/usage" });
    expect(usageEndpoints("https://app.example.com/api")).toEqual({
      usage: "https://app.example.com/api/ai/usage",
    });
    expect(usageEndpoints("/")).toEqual({ usage: "/ai/usage" });
    expect(usageEndpoints("")).toEqual({ usage: "/ai/usage" });
    expect(usageEndpoints("/api/")).toEqual({ usage: "/api/ai/usage" });
    expect(usageEndpoints("/api///")).toEqual({ usage: "/api/ai/usage" });
  });

  it("rejects an API base with a query or fragment", () => {
    expect(usageEndpoints("/api")).toEqual({ usage: "/api/ai/usage" });
    expect(() => usageEndpoints("/api?x=1")).toThrow(TypeError);
    expect(() => usageEndpoints("/api#hash")).toThrow(TypeError);
  });

  it("keeps chatEndpoints limited to its original keys", () => {
    expect(Object.keys(chatEndpoints("/api")).sort()).toEqual(["aiSettings", "chat", "sessions"]);
  });
});

describe("isUsageSnapshot", () => {
  it("accepts a global snapshot with every optional section", () => {
    expect(isUsageSnapshot(validSnapshot())).toBe(true);
  });

  it("accepts a scoped snapshot with a null scope row and omitted breakdowns", () => {
    expect(
      isUsageSnapshot({
        generatedAt: 1_766_000_000_000,
        query: { scope: "chat", provider: "openai" },
        totals: validTotals(),
        byScope: [validRow(null)],
      }),
    ).toBe(true);
    expect(
      isUsageSnapshot({
        generatedAt: 1_766_000_000_000,
        query: {},
        totals: validTotals(),
      }),
    ).toBe(true);
  });

  it("accepts a legacy zero-valued snapshot without budget or breakdowns", () => {
    expect(
      isUsageSnapshot({
        generatedAt: 0,
        query: {},
        totals: zeroTotals(),
      }),
    ).toBe(true);
    expect(
      isUsageSnapshot({
        generatedAt: 1,
        query: { since: 0, until: 1 },
        totals: zeroTotals(),
        byProvider: [{ key: "anthropic", ...zeroTotals() }],
        truncated: true,
      }),
    ).toBe(true);
  });

  it("accepts both budget modes and caps without utilization", () => {
    expect(
      isUsageSnapshot({
        generatedAt: 1,
        query: {},
        totals: validTotals(),
        budget: {
          mode: "enforce",
          providers: [
            {
              provider: "anthropic",
              spentUsd: 5,
              capUsd: 5,
              exceeded: true,
              blocked: true,
            },
          ],
        },
      }),
    ).toBe(true);
    expect(
      isUsageSnapshot({
        generatedAt: 1,
        query: {},
        totals: validTotals(),
        budget: {
          mode: "warn",
          total: { spentUsd: 0, capUsd: 0, exceeded: false, blocked: false },
          providers: [],
        },
      }),
    ).toBe(true);
  });

  it("rejects non-object payloads", () => {
    for (const value of [null, undefined, [], "snapshot", 42, true]) {
      expect(isUsageSnapshot(value)).toBe(false);
    }
  });

  it("rejects missing or malformed top-level sections", () => {
    const missingTotals = draft();
    delete missingTotals.totals;
    expect(isUsageSnapshot(missingTotals)).toBe(false);

    const missingQuery = draft();
    delete missingQuery.query;
    expect(isUsageSnapshot(missingQuery)).toBe(false);

    const nullQuery = draft();
    nullQuery.query = null;
    expect(isUsageSnapshot(nullQuery)).toBe(false);

    const stringQuery = draft();
    stringQuery.query = "scope=chat";
    expect(isUsageSnapshot(stringQuery)).toBe(false);

    const missingGeneratedAt = draft();
    delete missingGeneratedAt.generatedAt;
    expect(isUsageSnapshot(missingGeneratedAt)).toBe(false);
  });

  it("rejects negative, non-finite and wrongly typed totals", () => {
    const patches: Draft[] = [
      { inputTokens: -1 },
      { outputTokens: -5 },
      { totalTokens: -2 },
      { requests: -1 },
      { cachedInputTokens: -10 },
      { estimatedCostUsd: -0.01 },
      { unpricedRequests: -1 },
      { unreportedRequests: -1 },
      { estimatedCostUsd: Number.NaN },
      { totalTokens: Number.POSITIVE_INFINITY },
      { inputTokens: Number.NEGATIVE_INFINITY },
      { requests: "12" },
      { estimatedCostUsd: "1.25" },
      { cachedInputTokens: null },
    ];
    for (const patch of patches) {
      const payload = draft();
      payload.totals = { ...validTotals(), ...patch };
      expect(isUsageSnapshot(payload)).toBe(false);
    }
  });

  it("rejects malformed breakdown rows", () => {
    const missingKey = draft();
    missingKey.byProvider = [validTotals()];
    expect(isUsageSnapshot(missingKey)).toBe(false);

    const numericKey = draft();
    numericKey.byProvider = [{ ...validRow("anthropic"), key: 3 }];
    expect(isUsageSnapshot(numericKey)).toBe(false);

    const negativeRow = draft();
    negativeRow.byModel = [{ ...validRow("claude"), inputTokens: -1 }];
    expect(isUsageSnapshot(negativeRow)).toBe(false);

    const nanRow = draft();
    nanRow.byScope = [{ ...validRow(null), estimatedCostUsd: Number.NaN }];
    expect(isUsageSnapshot(nanRow)).toBe(false);

    const notArray = draft();
    notArray.byProvider = { key: "anthropic" };
    expect(isUsageSnapshot(notArray)).toBe(false);

    const mixedArray = draft();
    mixedArray.byProvider = [validRow("anthropic"), "anthropic"];
    expect(isUsageSnapshot(mixedArray)).toBe(false);
  });

  it("rejects an invalid budget", () => {
    const badMode = draft();
    badMode.budget = { ...(badMode.budget as Draft), mode: "block" };
    expect(isUsageSnapshot(badMode)).toBe(false);

    const missingProviders = draft();
    missingProviders.budget = { mode: "warn" };
    expect(isUsageSnapshot(missingProviders)).toBe(false);

    const badProviders = draft();
    badProviders.budget = { mode: "warn", providers: {} };
    expect(isUsageSnapshot(badProviders)).toBe(false);

    const missingProviderId = draft();
    missingProviderId.budget = {
      mode: "warn",
      providers: [{ spentUsd: 1, capUsd: 2, exceeded: false, blocked: false }],
    };
    expect(isUsageSnapshot(missingProviderId)).toBe(false);

    const stringExceeded = draft();
    stringExceeded.budget = {
      mode: "warn",
      providers: [{ provider: "anthropic", ...validCap({ exceeded: "no" }) }],
    };
    expect(isUsageSnapshot(stringExceeded)).toBe(false);

    const missingBlocked = draft();
    missingBlocked.budget = {
      mode: "warn",
      providers: [{ provider: "anthropic", spentUsd: 1, capUsd: 2, exceeded: false }],
    };
    expect(isUsageSnapshot(missingBlocked)).toBe(false);

    const negativeSpent = draft();
    negativeSpent.budget = {
      mode: "warn",
      providers: [{ provider: "anthropic", ...validCap({ spentUsd: -1 }) }],
    };
    expect(isUsageSnapshot(negativeSpent)).toBe(false);

    const nanCap = draft();
    nanCap.budget = {
      mode: "enforce",
      total: validCap({ capUsd: Number.NaN }),
      providers: [],
    };
    expect(isUsageSnapshot(nanCap)).toBe(false);

    const nullBudget = draft();
    nullBudget.budget = null;
    expect(isUsageSnapshot(nullBudget)).toBe(false);
  });

  it("rejects non-boolean flags", () => {
    const badTruncated = draft();
    badTruncated.truncated = "yes";
    expect(isUsageSnapshot(badTruncated)).toBe(false);

    const missingExceeded = draft();
    missingExceeded.budget = {
      mode: "warn",
      providers: [{ provider: "anthropic", spentUsd: 1, capUsd: 2, blocked: false }],
    };
    expect(isUsageSnapshot(missingExceeded)).toBe(false);
  });

  it("rejects unsafe and non-integer timestamps", () => {
    const patches: unknown[] = [
      -1,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      2 ** 53,
      "1766000000000",
      null,
    ];
    for (const generatedAt of patches) {
      const payload = draft();
      payload.generatedAt = generatedAt;
      expect(isUsageSnapshot(payload)).toBe(false);
    }
  });

  it("rejects inverted, non-integer and wrongly typed query bounds", () => {
    const inverted = draft();
    inverted.query = { since: 20, until: 20 };
    expect(isUsageSnapshot(inverted)).toBe(false);

    const reversed = draft();
    reversed.query = { since: 30, until: 20 };
    expect(isUsageSnapshot(reversed)).toBe(false);

    const fractional = draft();
    fractional.query = { since: 1.5 };
    expect(isUsageSnapshot(fractional)).toBe(false);

    const negative = draft();
    negative.query = { since: -1 };
    expect(isUsageSnapshot(negative)).toBe(false);

    const stringBound = draft();
    stringBound.query = { until: "20" };
    expect(isUsageSnapshot(stringBound)).toBe(false);

    const badProvider = draft();
    badProvider.query = { provider: 5 };
    expect(isUsageSnapshot(badProvider)).toBe(false);
  });

  it("rejects private and unknown query keys", () => {
    for (const extra of [{ sessionId: "s1" }, { tags: { team: "core" } }, { tenant: "acme" }]) {
      const payload = draft();
      payload.query = { scope: "chat", ...extra };
      expect(isUsageSnapshot(payload)).toBe(false);
    }
  });
});

describe("createUsageClient", () => {
  function fakeFetch(payload: unknown, init?: ResponseInit) {
    const calls: { input: RequestInfo | URL; init?: RequestInit }[] = [];
    const impl = vi.fn(async (input: RequestInfo | URL, requestInit?: RequestInit) => {
      calls.push({ input, init: requestInit });
      const body = typeof payload === "string" ? payload : JSON.stringify(payload);
      return new Response(body, {
        status: 200,
        headers: { "content-type": "application/json" },
        ...init,
      });
    });
    return { impl: impl as unknown as typeof globalThis.fetch, calls };
  }

  it("GETs the default usage endpoint without a query string", async () => {
    const { impl, calls } = fakeFetch(validSnapshot());
    const client = createUsageClient({ fetch: impl });

    await expect(client.get()).resolves.toEqual(validSnapshot());

    expect(calls).toHaveLength(1);
    expect(calls[0]?.input).toBe("/api/ai/usage");
    expect(calls[0]?.init?.method).toBe("GET");
    expect(calls[0]?.init?.cache).toBe("no-store");
  });

  it("resolves an explicit endpoint before the API base", async () => {
    const { impl, calls } = fakeFetch(validSnapshot());
    const client = createUsageClient({
      endpoint: "https://app.example.com/usage",
      apiBase: "/v2",
      fetch: impl,
    });

    await client.get();

    expect(calls[0]?.input).toBe("https://app.example.com/usage");
  });

  it("derives the endpoint from the API base when no endpoint is given", async () => {
    const { impl, calls } = fakeFetch(validSnapshot());
    const client = createUsageClient({ apiBase: "/v2/", fetch: impl });

    await client.get();

    expect(calls[0]?.input).toBe("/v2/ai/usage");
  });

  it("encodes only the allowed defined query keys", async () => {
    const { impl, calls } = fakeFetch(validSnapshot());
    const client = createUsageClient({ fetch: impl });

    await client.get({
      since: 10,
      until: 20,
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      scope: "chat",
    });

    const url = new URL(String(calls[0]?.input), "https://app.example.com");
    expect(url.pathname).toBe("/api/ai/usage");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      since: "10",
      until: "20",
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      scope: "chat",
    });
    expect([...url.searchParams.keys()]).toHaveLength(5);
  });

  it("drops private and unknown query keys", async () => {
    const { impl, calls } = fakeFetch(validSnapshot());
    const client = createUsageClient({ fetch: impl });

    const query = {
      since: 10,
      sessionId: "session-1",
      tags: { team: "core" },
      tenant: "acme",
    } as unknown as UsageSnapshotQuery;
    await client.get(query);

    const url = new URL(String(calls[0]?.input), "https://app.example.com");
    expect(Object.fromEntries(url.searchParams)).toEqual({ since: "10" });
    expect([...url.searchParams.keys()]).toHaveLength(1);
  });

  it("omits undefined query values and the question mark entirely", async () => {
    const { impl, calls } = fakeFetch(validSnapshot());
    const client = createUsageClient({ fetch: impl });

    await client.get({ since: undefined, provider: undefined });

    expect(calls[0]?.input).toBe("/api/ai/usage");
  });

  it("encodes reserved characters in query values", async () => {
    const { impl, calls } = fakeFetch(validSnapshot());
    const client = createUsageClient({ fetch: impl });

    await client.get({ provider: "a b&c", scope: "chat/turn" });

    const url = new URL(String(calls[0]?.input), "https://app.example.com");
    expect(url.searchParams.get("provider")).toBe("a b&c");
    expect(url.searchParams.get("scope")).toBe("chat/turn");
  });

  it("forwards the signal, headers and credentials", async () => {
    const { impl, calls } = fakeFetch(validSnapshot());
    const client = createUsageClient({
      headers: { "x-api-key": "secret" },
      credentials: "include",
      fetch: impl,
    });
    const controller = new AbortController();

    await client.get({ scope: "chat" }, { signal: controller.signal });

    expect(calls[0]?.init?.signal).toBe(controller.signal);
    expect(calls[0]?.init?.credentials).toBe("include");
    expect(new Headers(calls[0]?.init?.headers).get("x-api-key")).toBe("secret");
  });

  it("rejects non-2xx responses without returning a snapshot", async () => {
    const { impl } = fakeFetch(validSnapshot(), { status: 503 });
    const client = createUsageClient({ fetch: impl });

    await expect(client.get()).rejects.toThrow(/503/);
  });

  it("rejects malformed JSON", async () => {
    const { impl } = fakeFetch("not json at all");
    const client = createUsageClient({ fetch: impl });

    await expect(client.get()).rejects.toThrow(Error);
  });

  it("rejects a successful payload that fails isUsageSnapshot", async () => {
    const { impl } = fakeFetch({ generatedAt: 1, query: {}, totals: { requests: -1 } });
    const client = createUsageClient({ fetch: impl });

    await expect(client.get()).rejects.toThrow(Error);
  });
});
