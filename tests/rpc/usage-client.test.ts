import { describe, expect, it } from "vitest";

import type { UsageSnapshot, UsageSnapshotQuery } from "../../src/chat/usage.js";
import {
  trpcUsageClient,
  type TrpcCallOptions,
  type UsageTrpcClientLike,
} from "../../src/rpc/index.js";

const GENERATED_AT = 1_766_000_000_000;

const ZERO_TOTALS = {
  requests: 0,
  inputTokens: 0,
  outputTokens: 0,
  totalTokens: 0,
  estimatedCostUsd: 0,
} as const;

const MINIMAL_SNAPSHOT: UsageSnapshot = {
  generatedAt: 0,
  query: {},
  totals: ZERO_TOTALS,
};

const FULL_SNAPSHOT: UsageSnapshot = {
  generatedAt: GENERATED_AT,
  query: {
    since: 1_700_000_000_000,
    until: 1_700_086_400_000,
    provider: "anthropic",
    model: "claude-sonnet-4-5",
    scope: "chat",
  },
  totals: {
    requests: 12,
    inputTokens: 1200,
    outputTokens: 300,
    totalTokens: 1500,
    cachedInputTokens: 400,
    estimatedCostUsd: 1.25,
    unpricedRequests: 1,
    unreportedRequests: 2,
  },
  byProvider: [
    {
      key: "anthropic",
      requests: 12,
      inputTokens: 1200,
      outputTokens: 300,
      totalTokens: 1500,
      estimatedCostUsd: 1.25,
    },
  ],
  byModel: [
    {
      key: "claude-sonnet-4-5",
      requests: 12,
      inputTokens: 1200,
      outputTokens: 300,
      totalTokens: 1500,
      estimatedCostUsd: 1.25,
    },
  ],
  byScope: [
    {
      key: null,
      requests: 12,
      inputTokens: 1200,
      outputTokens: 300,
      totalTokens: 1500,
      estimatedCostUsd: 1.25,
    },
  ],
  budget: {
    mode: "enforce",
    total: { spentUsd: 1.25, capUsd: 10, utilization: 0.125, exceeded: false, blocked: false },
    providers: [
      { provider: "anthropic", spentUsd: 1.25, capUsd: 5, utilization: 0.25, exceeded: false, blocked: false },
    ],
  },
  truncated: true,
};

interface RecordedCall {
  input: UsageSnapshotQuery | undefined;
  opts: TrpcCallOptions | undefined;
}

/** Fake tRPC client-like surface that records calls and returns whatever `respond` yields. */
function fakeClient(respond: (input: UsageSnapshotQuery | undefined) => unknown): {
  client: UsageTrpcClientLike;
  calls: RecordedCall[];
} {
  const calls: RecordedCall[] = [];
  const client: UsageTrpcClientLike = {
    usage: {
      get: {
        async query(input: UsageSnapshotQuery | undefined, opts?: TrpcCallOptions) {
          calls.push({ input, opts });
          return (await respond(input)) as UsageSnapshot;
        },
      },
    },
  };
  return { client, calls };
}

describe("trpcUsageClient", () => {
  it("forwards the query and abort signal and returns the snapshot", async () => {
    const controller = new AbortController();
    const { client, calls } = fakeClient(() => FULL_SNAPSHOT);
    const usage = trpcUsageClient(client);

    await expect(usage.get({ scope: "chat" }, { signal: controller.signal })).resolves.toEqual(
      FULL_SNAPSHOT,
    );

    expect(calls).toHaveLength(1);
    expect(calls[0]?.input).toEqual({ scope: "chat" });
    expect(calls[0]?.opts?.signal).toBe(controller.signal);
  });

  it("forwards an undefined query without requiring a signal", async () => {
    const { client, calls } = fakeClient(() => MINIMAL_SNAPSHOT);
    const usage = trpcUsageClient(client);

    await expect(usage.get()).resolves.toEqual(MINIMAL_SNAPSHOT);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.input).toBeUndefined();
    expect(calls[0]?.opts?.signal).toBeUndefined();
  });

  it("returns legacy snapshots that omit every breakdown and budget field", async () => {
    const { client } = fakeClient(() => MINIMAL_SNAPSHOT);

    await expect(trpcUsageClient(client).get({ provider: "openai" })).resolves.toEqual(
      MINIMAL_SNAPSHOT,
    );
  });

  it("returns snapshots with optional sections and a null scope row", async () => {
    const { client } = fakeClient(() => FULL_SNAPSHOT);

    const snapshot = await trpcUsageClient(client).get();

    expect(snapshot.byScope?.[0]?.key).toBeNull();
    expect(snapshot.budget?.mode).toBe("enforce");
    expect(snapshot.totals.cachedInputTokens).toBe(400);
  });

  it("rejects malformed snapshots returned by a misbehaving client", async () => {
    const malformed: unknown[] = [
      { generatedAt: 1, query: {}, totals: { requests: -1 } },
      { generatedAt: 1, query: {}, totals: ZERO_TOTALS, byProvider: "anthropic" },
      { generatedAt: 1, query: { sessionId: "s-1" }, totals: ZERO_TOTALS },
      { generatedAt: 1.5, query: {}, totals: ZERO_TOTALS },
      { generatedAt: 1, query: {}, totals: ZERO_TOTALS, truncated: "yes" },
      null,
      "snapshot",
    ];

    for (const payload of malformed) {
      const { client } = fakeClient(() => payload);
      await expect(trpcUsageClient(client).get()).rejects.toThrow(Error);
    }
  });

  it("propagates a rejection from the underlying tRPC call", async () => {
    const failure = new Error("rpc transport down");
    const { client } = fakeClient(() => {
      throw failure;
    });

    await expect(trpcUsageClient(client).get()).rejects.toBe(failure);
  });
});
