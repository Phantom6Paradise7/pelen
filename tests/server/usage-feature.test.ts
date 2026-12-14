import { describe, expect, it, vi } from "vitest";

import { createRouter } from "../../src/ai/router/router.js";
import type { Router } from "../../src/ai/types.js";
import { memoryUsageLedger } from "../../src/ai/usage/memory-ledger.js";
import type { RouterUsage, UsageLedger } from "../../src/ai/usage/types.js";
import type { UsageService } from "../../src/chat/server/usage-service.js";
import { isUsageSnapshot, type UsageSnapshot, type UsageSnapshotQuery } from "../../src/chat/usage.js";
import {
  aiSettingsFeature,
  chatFeature,
  createPelenServer,
  evalFeature,
  systemFeature,
  usageFeature,
} from "../../src/server/index.js";
import type { PelenFeatureName, UsageFeatureOptions } from "../../src/server/index.js";
import { scriptedProvider } from "../../src/testing/index.js";
import { fakeEvalEngine } from "./feature-helpers.js";
import { fakeSampler, url } from "./helpers.js";

/** The slot name the usage feature reports; also proves "usage" is a Pelen Feature name. */
const USAGE_FEATURE_NAME: PelenFeatureName = "usage";

const USAGE_PATH = "/api/ai/usage";
const SECRET = "sk-test-usage-SECRET";

const EMPTY_SNAPSHOT: UsageSnapshot = {
  generatedAt: 1_000,
  query: {},
  totals: { requests: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, estimatedCostUsd: 0 },
};

/** A stub Usage Service that records its calls and returns a fixed snapshot. */
function stubService(snapshot: UsageSnapshot = EMPTY_SNAPSHOT): {
  service: UsageService<undefined>;
  calls: { ctx: undefined; query: UsageSnapshotQuery | undefined }[];
} {
  const calls: { ctx: undefined; query: UsageSnapshotQuery | undefined }[] = [];
  const service: UsageService<undefined> = {
    async get(ctx, query) {
      calls.push({ ctx, query });
      return snapshot;
    },
  };
  return { service, calls };
}

const SERVICE_ONLY_OPTIONS = { service: stubService().service } satisfies UsageFeatureOptions<undefined>;

/** A real Router whose Usage Ledger is queryable; seeds `requests` unscoped records. */
async function seededRouter(requests: number): Promise<Router> {
  const ledger = memoryUsageLedger();
  for (let index = 0; index < requests; index += 1) {
    await ledger.record({
      provider: "openai",
      model: "gpt-4o-mini",
      inputTokens: 10,
      outputTokens: 1,
      estimatedCostUsd: 0.01,
      timestamp: 1_000 + index,
    });
  }
  return createRouter({ providers: [scriptedProvider("openai")], usage: ledger });
}

/** Replaces a Router's usage facade (or removes it with `undefined`). */
function withUsage(router: Router, usage: RouterUsage | undefined): Router {
  return { ...router, usage };
}

/** Parses the uniform `{ error: { code, message, retryable } }` envelope. */
async function errorOf(res: Response): Promise<{ code: string; message: string; retryable: boolean }> {
  const body = (await res.json()) as { error: { code: string; message: string; retryable: boolean } };
  return body.error;
}

async function snapshotOf(res: Response): Promise<UsageSnapshot> {
  return (await res.json()) as UsageSnapshot;
}

describe("usageFeature composition", () => {
  it("reports usage from the shared router", async () => {
    const router = await seededRouter(2);
    const pelen = createPelenServer({ router, usage: usageFeature() });

    const res = await pelen(new Request(url(USAGE_PATH)));

    expect(res.status).toBe(200);
    const body = await snapshotOf(res);
    expect(isUsageSnapshot(body)).toBe(true);
    expect(body.totals.requests).toBe(2);
  });

  it("prefers an explicitly overridden feature router over the shared router", async () => {
    const routerA = await seededRouter(1);
    const routerB = await seededRouter(4);
    const pelen = createPelenServer({ router: routerA, usage: usageFeature({ router: routerB }) });

    const body = await snapshotOf(await pelen(new Request(url(USAGE_PATH))));

    expect(body.totals.requests).toBe(4);
  });

  it("mounts a service-only server without a top-level router", async () => {
    const snapshot: UsageSnapshot = {
      ...EMPTY_SNAPSHOT,
      totals: { requests: 7, inputTokens: 70, outputTokens: 7, totalTokens: 77, estimatedCostUsd: 0.7 },
    };
    const { service, calls } = stubService(snapshot);
    const pelen = createPelenServer({ usage: usageFeature({ service }) });

    const res = await pelen(new Request(url(USAGE_PATH)));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(snapshot);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.ctx).toBeUndefined();
  });

  it("accepts the service-only options union variant", () => {
    expect(typeof SERVICE_ONLY_OPTIONS.service.get).toBe("function");
  });

  const capable = createRouter({ providers: [scriptedProvider("openai")], usage: memoryUsageLedger() });
  const withoutReporting = withUsage(capable, undefined);
  const unusedService = stubService().service;

  const invalidCompositions: ReadonlyArray<readonly [string, () => unknown]> = [
    ["no service and no router", () => createPelenServer({ usage: usageFeature() })],
    [
      "a feature router without usage reporting",
      () => createPelenServer({ usage: usageFeature({ router: withoutReporting }) }),
    ],
    [
      "a shared router without usage reporting",
      () => createPelenServer({ router: withoutReporting, usage: usageFeature() }),
    ],
    [
      "service combined with router",
      () => createPelenServer({ usage: usageFeature<undefined>({ service: unusedService, router: capable } as never) }),
    ],
    [
      "service combined with resolveQuery",
      () =>
        createPelenServer({
          usage: usageFeature<undefined>({ service: unusedService, resolveQuery: () => ({}) } as never),
        }),
    ],
    [
      "service combined with includeBudget",
      () =>
        createPelenServer({
          usage: usageFeature<undefined>({ service: unusedService, includeBudget: true } as never),
        }),
    ],
  ];

  it.each(invalidCompositions)("fails composition with TypeError for %s", (_name, run) => {
    expect(run).toThrow(TypeError);
  });
});

describe("usageFeature routes, base paths and health", () => {
  it("mounts GET /api/ai/usage in the route manifest", async () => {
    const router = await seededRouter(0);
    const pelen = createPelenServer({ router, usage: usageFeature() });

    expect(pelen.routes.filter((route) => route.feature === "usage")).toEqual([
      { feature: "usage", methods: ["GET"], path: "/api/ai/usage", public: false },
    ]);
    expect((await pelen(new Request(url("/api/ai/usage")))).status).toBe(200);
  });

  it.each([
    ["/v2", "/v2/ai/usage"],
    ["/", "/ai/usage"],
  ])("mounts the configured base path %s as %s", async (basePath, expectedPath) => {
    const { service } = stubService();
    const pelen = createPelenServer({ basePath, usage: usageFeature({ service }) });

    expect(pelen.routes.find((route) => route.feature === "usage")?.path).toBe(expectedPath);
    expect((await pelen(new Request(url(expectedPath)))).status).toBe(200);
  });

  it("reports usage in canonical health order and omits it without the slot", async () => {
    const router = await seededRouter(0);
    const mounted = createPelenServer({
      router,
      chat: chatFeature(),
      settings: aiSettingsFeature(),
      usage: usageFeature(),
      system: systemFeature({ sampler: fakeSampler() }),
      eval: evalFeature({ engine: fakeEvalEngine().engine }),
    });

    const health = (await (await mounted(new Request(url("/api/health")))).json()) as {
      features: PelenFeatureName[];
    };
    expect(health.features).toEqual(["chat", "sessions", "settings", "usage", "system", "eval"]);
    expect(health.features).toContain(USAGE_FEATURE_NAME);

    const absent = createPelenServer({ router, chat: chatFeature(), settings: aiSettingsFeature() });
    const plain = (await (await absent(new Request(url("/api/health")))).json()) as {
      features: PelenFeatureName[];
    };
    expect(plain.features).toEqual(["chat", "sessions", "settings"]);
    expect(plain.features).not.toContain(USAGE_FEATURE_NAME);
    expect(absent.routes.some((route) => route.feature === "usage")).toBe(false);
    expect((await absent(new Request(url(USAGE_PATH)))).status).toBe(404);
  });

  it("throws when a Custom Route conflicts with GET /ai/usage", () => {
    const { service } = stubService();
    expect(() =>
      createPelenServer({
        usage: usageFeature({ service }),
        routes: [{ method: "GET", path: "/ai/usage", handler: () => new Response("custom") }],
      }),
    ).toThrow(/conflicts with/);
  });
});

describe("usageFeature authorization and query handling", () => {
  it("authorizes once and passes the principal into resolveQuery", async () => {
    const ledger = memoryUsageLedger();
    for (const tenant of ["a", "a", "b"]) {
      await ledger.record({
        provider: "openai",
        model: "gpt-4o-mini",
        inputTokens: 10,
        outputTokens: 1,
        estimatedCostUsd: 0.01,
        timestamp: 1_000,
        attribution: { scope: "chat", tags: { tenant } },
      });
    }
    const router = createRouter({ providers: [scriptedProvider("openai")], usage: ledger });
    const authorize = vi.fn(() => ({ tenant: "a" }));
    const resolveQuery = vi.fn((ctx: { tenant: string }, query: UsageSnapshotQuery) => ({
      ...query,
      tags: { tenant: ctx.tenant },
    }));
    const pelen = createPelenServer({
      router,
      authorize,
      usage: usageFeature({ resolveQuery }),
    });

    const res = await pelen(new Request(url("/api/ai/usage?scope=chat")));

    expect(res.status).toBe(200);
    expect((await snapshotOf(res)).totals.requests).toBe(2);
    expect(authorize).toHaveBeenCalledTimes(1);
    expect(resolveQuery).toHaveBeenCalledTimes(1);
    expect(resolveQuery).toHaveBeenCalledWith({ tenant: "a" }, { scope: "chat" });
  });

  it("denies with 401 without touching resolveQuery or the ledger", async () => {
    const base = await seededRouter(1);
    const query = vi.fn(async () => {
      throw new Error("the ledger must not be queried for a denied request");
    });
    const router = withUsage(base, { ...(base.usage as RouterUsage), query });
    const authorize = vi.fn(() => null);
    const resolveQuery = vi.fn((_ctx: { userId: string }, filter: UsageSnapshotQuery) => filter);
    const pelen = createPelenServer<{ userId: string }>({
      router,
      authorize,
      usage: usageFeature<{ userId: string }>({ resolveQuery }),
    });

    const res = await pelen(new Request(url(USAGE_PATH)));

    expect(res.status).toBe(401);
    expect(await errorOf(res)).toMatchObject({ code: "unauthorized", retryable: false });
    expect(authorize).toHaveBeenCalledTimes(1);
    expect(resolveQuery).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
  });

  it.each(["?foo=bar", "?since=abc", "?since=200&until=100", "?scope=chat&scope=eval", "?provider="])(
    "rejects the invalid query %s with 400 bad_request",
    async (search) => {
      const router = await seededRouter(0);
      const pelen = createPelenServer({ router, usage: usageFeature() });

      const res = await pelen(new Request(url(`${USAGE_PATH}${search}`)));

      expect(res.status).toBe(400);
      expect(await errorOf(res)).toMatchObject({ code: "bad_request", retryable: false });
    },
  );

  it("maps an unsupported legacy ledger filter to 400 unsupported_usage_query", async () => {
    const legacy: UsageLedger = {
      async record() {
        // no-op
      },
      async summary() {
        return { requests: 0, inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0 };
      },
    };
    const router = createRouter({ providers: [scriptedProvider("openai")], usage: legacy });
    const pelen = createPelenServer({ router, usage: usageFeature() });

    const res = await pelen(new Request(url(`${USAGE_PATH}?scope=chat`)));

    expect(res.status).toBe(400);
    expect(await errorOf(res)).toMatchObject({ code: "unsupported_usage_query", retryable: false });
  });

  it("sanitizes unexpected ledger failures and reports feature usage to onError", async () => {
    const onError = vi.fn();
    const base = await seededRouter(0);
    const router = withUsage(base, {
      ...(base.usage as RouterUsage),
      query: async () => {
        throw new Error(`ledger exploded ${SECRET}`);
      },
    });
    const pelen = createPelenServer<{ userId: string }>({
      router,
      authorize: () => ({ userId: "u1" }),
      onError,
      usage: usageFeature<{ userId: string }>(),
    });

    const res = await pelen(new Request(url(USAGE_PATH)));

    expect(res.status).toBe(500);
    const text = await res.text();
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain("ledger exploded");
    const body = JSON.parse(text) as { error: Record<string, unknown> };
    expect(Object.keys(body.error).sort()).toEqual(["code", "message", "retryable"]);
    expect(body.error).toMatchObject({ code: "internal", retryable: false });
    expect(onError).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ feature: "usage" }));
  });
});

describe("usageFeature HTTP methods and Origin Guard", () => {
  it("serves GET with cache-control no-store and safe-method Origin Guard semantics", async () => {
    const router = await seededRouter(0);
    const pelen = createPelenServer({ router, usage: usageFeature() });

    const res = await pelen(
      new Request(url(USAGE_PATH), {
        headers: { origin: "https://evil.example", "sec-fetch-site": "cross-site" },
      }),
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("content-type")).toContain("application/json");
  });

  it.each(["POST", "DELETE"])("rejects %s with 405 and Allow: GET", async (method) => {
    const router = await seededRouter(0);
    const pelen = createPelenServer({ router, usage: usageFeature() });

    const res = await pelen(new Request(url(USAGE_PATH), { method }));

    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe("GET");
    expect(await errorOf(res)).toMatchObject({ code: "bad_request", retryable: false });
  });

  it("keeps the Origin Guard on existing unsafe chat and settings routes", async () => {
    const router = await seededRouter(0);
    const pelen = createPelenServer({
      router,
      chat: chatFeature(),
      settings: aiSettingsFeature(),
      usage: usageFeature(),
    });
    const headers = { origin: "https://evil.example", "content-type": "application/json" };

    const chat = await pelen(new Request(url("/api/chat"), { method: "POST", headers, body: "{}" }));
    expect(chat.status).toBe(403);
    const settings = await pelen(new Request(url("/api/ai/settings"), { method: "PUT", headers, body: "{}" }));
    expect(settings.status).toBe(403);
    expect((await pelen(new Request(url(USAGE_PATH)))).status).toBe(200);
  });
});
