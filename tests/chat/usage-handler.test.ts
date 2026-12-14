import { describe, expect, it } from "vitest";

import { createRouter } from "../../src/ai/router/router.js";
import { memoryUsageLedger } from "../../src/ai/usage/memory-ledger.js";
import {
  createUsageHandler,
  createUsageService,
  UsageServiceError,
  type UsageService,
} from "../../src/chat/server/index.js";
import { isUsageSnapshot } from "../../src/chat/usage.js";
import { scriptedProvider } from "../../src/testing/index.js";

const USAGE_URL = "http://pelen.test/api/ai/usage";

async function seededService() {
  const ledger = memoryUsageLedger();
  await ledger.record({
    provider: "openai",
    model: "gpt-4.1",
    inputTokens: 100,
    outputTokens: 10,
    estimatedCostUsd: 0.5,
    timestamp: 1_000,
    attribution: { scope: "chat", sessionId: "session-a" },
  });
  await ledger.record({
    provider: "anthropic",
    model: "claude-sonnet-4-5",
    inputTokens: 300,
    outputTokens: 30,
    estimatedCostUsd: 1.5,
    timestamp: 2_000,
    attribution: { scope: "eval" },
  });
  return createUsageService({
    router: createRouter({ providers: [scriptedProvider("openai")], usage: ledger }),
  });
}

async function jsonOf(response: Response): Promise<Record<string, unknown>> {
  return (await response.json()) as Record<string, unknown>;
}

describe("createUsageHandler GET", () => {
  it("answers GET with a no-store Usage Snapshot", async () => {
    const captures: unknown[] = [];
    const service: UsageService<{ tenant: string }> = {
      async get(ctx, query) {
        captures.push([ctx, query]);
        return {
          generatedAt: 10_000,
          query: { scope: "chat" },
          totals: {
            requests: 1,
            inputTokens: 100,
            outputTokens: 10,
            totalTokens: 110,
            estimatedCostUsd: 0.5,
          },
        };
      },
    };
    const ctx = { tenant: "acme" };
    const handler = createUsageHandler<{ tenant: string }>({
      service,
      authorize: () => ctx,
    });

    const response = await handler(new Request(`${USAGE_URL}?scope=chat`));

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-type")).toContain("application/json");
    const body = await response.json();
    expect(isUsageSnapshot(body)).toBe(true);
    expect(captures).toEqual([[ctx, { scope: "chat" }]]);
  });

  it("serves a real service snapshot filtered by the public query", async () => {
    const handler = createUsageHandler({ service: await seededService() });
    const response = await handler(new Request(`${USAGE_URL}?scope=chat`));

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.json();
    expect(isUsageSnapshot(body)).toBe(true);
    expect(body.query).toEqual({ scope: "chat" });
    expect(body.totals).toMatchObject({
      requests: 1,
      inputTokens: 100,
      outputTokens: 10,
      totalTokens: 110,
    });
  });
});

describe("createUsageHandler methods", () => {
  it.each(["POST", "PUT", "DELETE", "PATCH"])("rejects %s with 405 and Allow: GET", async (method) => {
    const handler = createUsageHandler({ service: await seededService() });
    const response = await handler(new Request(USAGE_URL, { method }));

    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("GET");
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await jsonOf(response);
    expect(body).toMatchObject({ error: { code: "bad_request", retryable: false } });
  });
});

describe("createUsageHandler query strings", () => {
  it.each([
    "?provider=openai&provider=anthropic",
    "?model=gpt-4.1&model=claude-sonnet-4-5",
    "?since=1&since=2",
    "?sessionId=s1",
    "?tags=tenant-a",
    "?foo=bar",
    "?since=1.5",
    "?since=1e5",
    "?since=-1",
    "?since=NaN",
    "?since=9007199254740992",
    "?since=10&until=10",
    "?since=20&until=10",
    "?since=0&until=-1",
    "?since=",
    "?provider=",
    "?provider=%20%20",
    `?scope=${"x".repeat(65)}`,
    `?provider=${"x".repeat(257)}`,
    `?model=${"y".repeat(257)}`,
  ])("rejects %s as 400 bad_request", async (search) => {
    const handler = createUsageHandler({ service: await seededService() });
    const response = await handler(new Request(`${USAGE_URL}${search}`));

    expect(response.status).toBe(400);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-type")).toContain("application/json");
    const body = await jsonOf(response);
    expect(body).toEqual({
      error: {
        code: "bad_request",
        message: expect.any(String),
        retryable: false,
      },
    });
    const error = body.error as { message: string };
    expect(error.message.length).toBeGreaterThan(0);
    expect(error.message).not.toContain("Error:");
    expect(error.message).not.toContain("at ");
  });

  it("accepts a decimal integer window and echoes the validated query", async () => {
    const handler = createUsageHandler({ service: await seededService() });
    const response = await handler(new Request(`${USAGE_URL}?since=0&until=2000`));

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(isUsageSnapshot(body)).toBe(true);
    expect(body.query).toEqual({ since: 0, until: 2000 });
    expect(body.totals.requests).toBe(1);
  });
});

describe("createUsageHandler error mapping", () => {
  it("returns 401 unauthorized when authorize resolves null", async () => {
    let called = false;
    const handler = createUsageHandler({
      service: {
        async get() {
          called = true;
          throw new Error("must not be called");
        },
      },
      authorize: () => null,
    });

    const response = await handler(new Request(USAGE_URL));

    expect(called).toBe(false);
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await jsonOf(response)).toMatchObject({
      error: { code: "unauthorized", retryable: false },
    });
  });

  it.each([
    { code: "forbidden", status: 403 },
    { code: "unsupported_usage_query", status: 400 },
    { code: "usage_unavailable", status: 503 },
    { code: "bad_request", status: 400 },
  ] as const)("maps $code to $status", async ({ code, status }) => {
    const error = new UsageServiceError(code);
    const handler = createUsageHandler({
      service: {
        async get() {
          throw error;
        },
      },
      authorize: () => ({ tenant: "acme" }),
    });

    const response = await handler(new Request(USAGE_URL));

    expect(response.status).toBe(status);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await jsonOf(response);
    expect(body).toMatchObject({
      error: {
        code,
        message: expect.any(String),
        retryable: expect.any(Boolean),
      },
    });
    expect((body.error as { message: string }).message).not.toContain(error.stack ?? "never");
  });

  it("maps an unexpected exception to 500 internal without leaking it and forwards it to onError", async () => {
    const boom = new Error("ledger exploded: sk-live-SECRET");
    const seen: { err: unknown; ctx: unknown }[] = [];
    const ctx = { tenant: "acme" };
    const handler = createUsageHandler<{ tenant: string }>({
      service: {
        async get() {
          throw boom;
        },
      },
      authorize: () => ctx,
      onError: (err, reportedCtx) => {
        seen.push({ err, ctx: reportedCtx });
      },
    });

    const response = await handler(new Request(USAGE_URL));

    expect(response.status).toBe(500);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const text = await response.text();
    expect(text).not.toContain("SECRET");
    expect(text).not.toContain("ledger exploded");
    const body = JSON.parse(text) as { error: { code: string; retryable: boolean } };
    expect(body.error).toMatchObject({ code: "internal", retryable: false });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.err).toBe(boom);
    expect(seen[0]?.ctx).toBe(ctx);
  });

  it("isolates an onError callback that throws", async () => {
    const handler = createUsageHandler({
      service: {
        async get() {
          throw new Error("boom sk-live-SECRET");
        },
      },
      onError: () => {
        throw new Error("logger is down");
      },
    });

    const response = await handler(new Request(USAGE_URL));

    expect(response.status).toBe(500);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const text = await response.text();
    expect(text).not.toContain("SECRET");
    expect(JSON.parse(text)).toMatchObject({ error: { code: "internal" } });
  });

  it("reports a throwing authorize as 500 internal and forwards it with an undefined ctx", async () => {
    const failure = new Error("auth backend down: sk-live-SECRET");
    const seen: { err: unknown; ctx: unknown }[] = [];
    const handler = createUsageHandler({
      service: await seededService(),
      authorize: () => {
        throw failure;
      },
      onError: (err, reportedCtx) => {
        seen.push({ err, ctx: reportedCtx });
      },
    });

    const response = await handler(new Request(USAGE_URL));

    expect(response.status).toBe(500);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const text = await response.text();
    expect(text).not.toContain("SECRET");
    expect(JSON.parse(text)).toMatchObject({ error: { code: "internal" } });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.err).toBe(failure);
    expect(seen[0]?.ctx).toBeUndefined();
  });
});
