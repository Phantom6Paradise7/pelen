import { isUsageSnapshot, usageEndpoints, type UsageSnapshot } from "@pelen/kit/chat";
import { createPelenClient, trpcUsageClient } from "@pelen/kit/rpc";
import { describe, expect, it } from "vitest";
import { createApp, type DemoPelenRouter } from "./app.js";

/** The Usage Snapshot endpoint the demo app exposes under its API base. */
const USAGE_PATH = usageEndpoints("/api").usage;

type DemoApp = ReturnType<typeof createApp>;

async function readSnapshot(response: Response): Promise<UsageSnapshot> {
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const body: unknown = await response.json();
  expect(isUsageSnapshot(body), "usage response must be a valid Usage Snapshot").toBe(true);
  return body as UsageSnapshot;
}

/** Runs one complete mock-mode chat turn so the Router records attributed usage. */
async function runMockChat(app: DemoApp, content = "hi"): Promise<void> {
  const response = await app.request("/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json", "x-pelen-chat": "1" },
    body: JSON.stringify({ message: { content } }),
  });
  expect(response.status).toBe(200);
  expect(await response.text()).toContain('"type":"done"');
}

/** Adapts the demo tRPC endpoint to a Usage Client through the public RPC surface. */
function demoUsageClient(app: DemoApp) {
  const client = createPelenClient<DemoPelenRouter>({
    url: "http://localhost/api/trpc",
    fetch: (input, init) => {
      const req = input instanceof Request ? input : new Request(input, init);
      return Promise.resolve(app.request(req));
    },
  });
  return trpcUsageClient(client);
}

describe("demo usage reporting", () => {
  it("serves an empty Usage Snapshot before any requests", async () => {
    const snapshot = await readSnapshot(await createApp({}).request(USAGE_PATH));

    expect(snapshot.totals.requests).toBe(0);
    expect(snapshot.totals.totalTokens).toBe(0);
    expect(snapshot.totals.estimatedCostUsd).toBe(0);
    expect(snapshot.query.scope).toBeUndefined();
  });

  it("mounts the usage feature on the demo Pelen Server", async () => {
    const response = await createApp({}).request(USAGE_PATH, { method: "POST" });

    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("GET");
  });

  it("reports accumulated chat usage over HTTP and tRPC with agreeing totals", async () => {
    const app = createApp({});
    await runMockChat(app, "Generate a demo asset and TypeScript snippet");

    const global = await readSnapshot(await app.request(USAGE_PATH));
    expect(global.totals.requests).toBeGreaterThanOrEqual(1);
    expect(global.totals.totalTokens).toBeGreaterThan(0);
    expect(global.byScope?.some(row => row.key === "chat")).toBe(true);
    expect(global.query.scope).toBeUndefined();

    const scoped = await readSnapshot(await app.request(`${USAGE_PATH}?scope=chat`));
    expect(scoped.query.scope).toBe("chat");
    expect(scoped.totals.requests).toBe(global.totals.requests);
    expect(scoped.totals.totalTokens).toBe(global.totals.totalTokens);

    const usage = demoUsageClient(app);
    const trpcGlobal = await usage.get();
    expect(trpcGlobal.totals.requests).toBe(global.totals.requests);
    expect(trpcGlobal.totals.totalTokens).toBe(global.totals.totalTokens);
    expect(trpcGlobal.byScope?.some(row => row.key === "chat")).toBe(true);

    const trpcScoped = await usage.get({ scope: "chat" });
    expect(trpcScoped.totals.requests).toBe(scoped.totals.requests);
  });

  it("rejects private sessionId and tags filters with 400 bad_request", async () => {
    const app = createApp({});
    await runMockChat(app);

    for (const query of ["sessionId=leaked-session", "tags=tenant%3Aacme", "sessionId=leaked&tags=tenant%3Aacme"]) {
      const response = await app.request(`${USAGE_PATH}?${query}`);
      expect(response.status, `${query} must be rejected`).toBe(400);
      expect(await response.json()).toEqual({
        error: { code: "bad_request", message: "Invalid usage query.", retryable: false },
      });
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
  });

  it("keeps accumulated usage after a windowed since query", async () => {
    const app = createApp({});
    await runMockChat(app);

    const before = await readSnapshot(await app.request(USAGE_PATH));
    expect(before.totals.requests).toBeGreaterThanOrEqual(1);

    const windowed = await readSnapshot(
      await app.request(`${USAGE_PATH}?since=${Date.now() + 60_000}`),
    );
    expect(windowed.totals.requests).toBe(0);

    const after = await readSnapshot(await app.request(USAGE_PATH));
    expect(after.totals.requests).toBe(before.totals.requests);
    expect(after.totals.totalTokens).toBe(before.totals.totalTokens);
  });
});
