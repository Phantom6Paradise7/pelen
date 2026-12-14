import { TRPCError } from "@trpc/server";
import { describe, expect, it } from "vitest";

import type { Router } from "../../src/ai/types.js";
import {
  createUsageService,
  UsageServiceError,
  type UsageService,
} from "../../src/chat/server/index.js";
import type { UsageClient, UsageSnapshot, UsageSnapshotQuery } from "../../src/chat/usage.js";
import { createPelenClient, trpcUsageClient } from "../../src/rpc/index.js";
import {
  createPelenFetchHandler,
  createPelenRouter,
  createPelenTrpc,
  createUsageTrpcRouter,
  type CreateUsageTrpcRouterOptions,
  type PelenRouterSubRouters,
  type UsageTrpcRouter,
} from "../../src/rpc/server/index.js";

const GENERATED_AT = 1_766_000_000_000;

const SNAPSHOT: UsageSnapshot = {
  generatedAt: GENERATED_AT,
  query: {},
  totals: {
    requests: 3,
    inputTokens: 300,
    outputTokens: 30,
    totalTokens: 330,
    cachedInputTokens: 100,
    estimatedCostUsd: 0.33,
  },
};

interface Call {
  ctx: unknown;
  query: UsageSnapshotQuery | undefined;
}

/** Stub Usage Service that records each `get` call and returns a fixed snapshot. */
function stubService(snapshot: UsageSnapshot = SNAPSHOT): {
  service: UsageService<{ tenant: string }>;
  calls: Call[];
} {
  const calls: Call[] = [];
  const service: UsageService<{ tenant: string }> = {
    async get(ctx, query) {
      calls.push({ ctx, query });
      return snapshot;
    },
  };
  return { service, calls };
}

/** Stub Usage Service that always rejects with the given error. */
function failingService(error: unknown): UsageService<{ tenant: string }> {
  return {
    async get() {
      throw error;
    },
  };
}

describe("createUsageTrpcRouter get", () => {
  it("serves a snapshot when called without input", async () => {
    const { service, calls } = stubService();
    const caller = createUsageTrpcRouter({ service }).createCaller({ tenant: "acme" });

    await expect(caller.get()).resolves.toEqual(SNAPSHOT);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.query).toBeUndefined();
    expect(calls[0]?.ctx).toEqual({ tenant: "acme" });
  });

  it("forwards a validated filtered query unchanged", async () => {
    const { service, calls } = stubService();
    const caller = createUsageTrpcRouter({ service }).createCaller({ tenant: "acme" });
    const query: UsageSnapshotQuery = {
      since: 10,
      until: 20,
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      scope: "chat",
    };

    await expect(caller.get(query)).resolves.toEqual(SNAPSHOT);
    expect(calls[0]?.query).toEqual(query);
  });

  it("passes the authenticated tenant context to resolveQuery", async () => {
    const router = {
      usage: {
        query: async () => ({ generatedAt: 5, totals: SNAPSHOT.totals }),
      },
    } as unknown as Router;
    const seen: { tenant: string }[] = [];
    const service = createUsageService<{ tenant: string }>({
      router,
      resolveQuery: (ctx, query) => {
        seen.push(ctx);
        return { ...query, tags: { tenant: ctx.tenant } };
      },
    });
    const caller = createUsageTrpcRouter({ service }).createCaller({ tenant: "acme" });

    const snapshot = await caller.get({ scope: "chat" });

    expect(seen).toEqual([{ tenant: "acme" }]);
    expect(snapshot.generatedAt).toBe(5);
    expect(snapshot.query).toEqual({ scope: "chat" });
  });

  it("accepts a shared root instance through the trpc option", async () => {
    const { service } = stubService();
    const t = createPelenTrpc<{ tenant: string }>();
    const caller = createUsageTrpcRouter({ service, trpc: t }).createCaller({
      tenant: "acme",
    });

    await expect(caller.get()).resolves.toEqual(SNAPSHOT);
  });

  it("rejects invalid query input with BAD_REQUEST", async () => {
    const { service } = stubService();
    const caller = createUsageTrpcRouter({ service }).createCaller({ tenant: "acme" });

    await expect(
      caller.get({ provider: 5 } as unknown as UsageSnapshotQuery),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      caller.get({ sessionId: "s-1" } as unknown as UsageSnapshotQuery),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      caller.get({ since: 20, until: 20 } as UsageSnapshotQuery),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});

describe("createUsageTrpcRouter error mapping", () => {
  const mappings = [
    { serviceCode: "bad_request", trpcCode: "BAD_REQUEST" },
    { serviceCode: "unsupported_usage_query", trpcCode: "BAD_REQUEST" },
    { serviceCode: "usage_unavailable", trpcCode: "SERVICE_UNAVAILABLE" },
    { serviceCode: "unauthorized", trpcCode: "UNAUTHORIZED" },
    { serviceCode: "forbidden", trpcCode: "FORBIDDEN" },
  ] as const;

  for (const { serviceCode, trpcCode } of mappings) {
    it(`maps ${serviceCode} to ${trpcCode}`, async () => {
      const caller = createUsageTrpcRouter({
        service: failingService(new UsageServiceError(serviceCode)),
      }).createCaller({ tenant: "acme" });

      await expect(caller.get()).rejects.toMatchObject({ code: trpcCode });
    });
  }

  it("maps an unexpected ledger error to a sanitized INTERNAL_SERVER_ERROR", async () => {
    const secret = "sk-live-ROUTER-LEAK-123";
    const caller = createUsageTrpcRouter({
      service: failingService(new Error(`ledger query failed with ${secret}`)),
    }).createCaller({ tenant: "acme" });

    let caught: unknown;
    try {
      await caller.get();
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(TRPCError);
    expect(caught).toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect((caught as Error).message).not.toContain(secret);
    expect((caught as Error).message.length).toBeGreaterThan(0);
  });

  it("does not leak a custom internal error message", async () => {
    const secret = "sk-live-INTERNAL-LEAK-456";
    const caller = createUsageTrpcRouter({
      service: failingService(new UsageServiceError("internal", `ledger failed with ${secret}`)),
    }).createCaller({ tenant: "acme" });

    let caught: unknown;
    try {
      await caller.get();
    } catch (error) {
      caught = error;
    }

    expect(caught).toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect((caught as Error).message).not.toContain(secret);
  });

  it("rejects malformed snapshots returned by a buggy custom service", async () => {
    const malformed = {
      generatedAt: 1,
      query: {},
      totals: { requests: -1, inputTokens: 0, outputTokens: 0, totalTokens: 0, estimatedCostUsd: 0 },
    } as unknown as UsageSnapshot;
    const { service } = stubService(malformed);
    const caller = createUsageTrpcRouter({ service }).createCaller({ tenant: "acme" });

    await expect(caller.get()).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
  });
});

describe("createPelenRouter usage composition", () => {
  it("mounts usage alone and serves usage.get", async () => {
    const { service, calls } = stubService();
    const usage = createUsageTrpcRouter({ service });
    const appRouter = createPelenRouter({ usage });
    const caller = appRouter.createCaller({ tenant: "acme" });

    await expect(caller.usage.get({ scope: "chat" })).resolves.toEqual(SNAPSHOT);
    expect(calls).toHaveLength(1);
  });

  it("mounts usage alongside chat and eval sub-routers", async () => {
    const t = createPelenTrpc();
    const chat = { send: t.procedure.mutation(async () => "ok") };
    const evaluation = { listRuns: t.procedure.query(async () => [] as string[]) };
    const usage = createUsageTrpcRouter({ service: stubService().service });
    const appRouter = createPelenRouter({ chat, eval: evaluation, usage });
    const caller = appRouter.createCaller({ tenant: "acme" });

    await expect(caller.usage.get()).resolves.toEqual(SNAPSHOT);
    await expect(caller.chat.send()).resolves.toBe("ok");
    await expect(caller.eval.listRuns()).resolves.toEqual([]);
  });

  it("infers the usage context and the typed client surface at compile time", () => {
    const t = createPelenTrpc();
    const chat = { send: t.procedure.mutation(async () => "ok") };
    const evaluation = { listRuns: t.procedure.query(async () => [] as string[]) };
    const usage = createUsageTrpcRouter({ service: stubService().service });
    const appRouter = createPelenRouter({ chat, eval: evaluation, usage });

    // The caller only accepts the usage service context.
    const caller = appRouter.createCaller({ tenant: "acme" });
    expect(typeof caller.usage.get).toBe("function");

    // The router type composes with the typed tRPC client factory.
    const client = createPelenClient<typeof appRouter>({ url: "/api/trpc" });
    const usageClient: UsageClient = trpcUsageClient(client);
    expect(typeof usageClient.get).toBe("function");

    // The sub-router key is part of the public composition contract.
    const subRouters: PelenRouterSubRouters = { usage };
    expect(subRouters.usage).toBe(usage);

    const options: CreateUsageTrpcRouterOptions<{ tenant: string }> = {
      service: stubService().service,
    };
    expect(options.service).toBeDefined();

    const typedRouter: UsageTrpcRouter<{ tenant: string }> = usage;
    expect(typedRouter).toBe(usage);
  });

  it("round-trips usage.get through createPelenFetchHandler and trpcUsageClient", async () => {
    const calls: { ctx: unknown; query: UsageSnapshotQuery | undefined }[] = [];
    const service: UsageService<undefined> = {
      async get(ctx, query) {
        calls.push({ ctx, query });
        return SNAPSHOT;
      },
    };
    const appRouter = createPelenRouter({ usage: createUsageTrpcRouter({ service }) });
    const handler = createPelenFetchHandler({ endpoint: "/api/trpc", router: appRouter });
    const client = createPelenClient<typeof appRouter>({
      url: "https://example.com/api/trpc",
      fetch: (input, init) =>
        handler(input instanceof Request ? input : new Request(input, init)),
    });
    const usageClient = trpcUsageClient(client);

    await expect(usageClient.get({ scope: "chat" })).resolves.toEqual(SNAPSHOT);
    expect(calls).toEqual([{ ctx: undefined, query: { scope: "chat" } }]);
  });
});
