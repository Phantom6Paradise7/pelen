import { render } from "@solidjs/testing-library";
import { createRoot } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  chatEndpoints,
  type UsageClient,
  type UsageSnapshot,
  type UsageSnapshotQuery,
} from "../../src/chat/index.js";
import { createUsageCost, type UsageCostController } from "../../src/ui/ai/create-usage-cost.js";
import { PelenApiProvider, pelenEndpoints } from "../../src/ui/api/pelen-api.js";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 14, 12, 0, 0);

function makeSnapshot(overrides: Partial<UsageSnapshot> = {}): UsageSnapshot {
  return {
    generatedAt: NOW,
    query: {},
    totals: {
      requests: 1,
      inputTokens: 10,
      outputTokens: 20,
      totalTokens: 30,
      estimatedCostUsd: 0.5,
    },
    ...overrides,
  };
}

interface DeferredCall {
  query?: UsageSnapshotQuery;
  signal?: AbortSignal;
}

function createDeferredClient() {
  const calls: DeferredCall[] = [];
  const pending: Array<{
    resolve: (snapshot: UsageSnapshot) => void;
    reject: (reason?: unknown) => void;
  }> = [];
  const client: UsageClient = {
    get(query, options) {
      calls.push({ query, signal: options?.signal });
      let resolve!: (snapshot: UsageSnapshot) => void;
      let reject!: (reason?: unknown) => void;
      const promise = new Promise<UsageSnapshot>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      pending.push({ resolve, reject });
      return promise;
    },
  };
  return { client, calls, pending };
}

function makeController(build: () => UsageCostController): {
  controller: UsageCostController;
  dispose: () => void;
} {
  let dispose!: () => void;
  const controller = createRoot((d) => {
    dispose = d;
    return build();
  });
  return { controller, dispose };
}

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

function jsonResponse(snapshot: UsageSnapshot): Response {
  return new Response(JSON.stringify(snapshot), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function stubFetch(snapshot: UsageSnapshot) {
  const spy = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(
    async () => jsonResponse(snapshot),
  );
  vi.stubGlobal("fetch", spy);
  return spy;
}

function calledUrls(spy: ReturnType<typeof stubFetch>): string[] {
  return spy.mock.calls.map((call) => String(call[0]));
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  vi.setSystemTime(new Date(NOW));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("createUsageCost ranges", () => {
  it("starts at 7d and only requests when refreshed", async () => {
    const fake = createDeferredClient();
    const { controller, dispose } = makeController(() => createUsageCost({ client: fake.client }));

    expect(controller.range()).toBe("7d");
    expect(controller.snapshot()).toBeUndefined();
    expect(fake.calls).toHaveLength(0);

    const pending = controller.refresh();
    await flush();

    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]!.query).toEqual({ since: NOW - 7 * DAY });
    expect(fake.calls[0]!.query).not.toHaveProperty("until");
    expect(controller.loading()).toBe(true);
    expect(controller.refreshing()).toBe(false);

    fake.pending[0]!.resolve(makeSnapshot());
    await pending;

    expect(controller.snapshot()?.generatedAt).toBe(NOW);
    expect(controller.loading()).toBe(false);
    expect(controller.error()).toBeUndefined();
    dispose();
  });

  it("computes each preset since at request time and never sends until", async () => {
    const fake = createDeferredClient();
    const { controller, dispose } = makeController(() => createUsageCost({ client: fake.client }));

    void controller.refresh();
    await flush();
    fake.pending[0]!.resolve(makeSnapshot());
    await flush();

    const presets: Array<{ range: "24h" | "30d"; offset: number }> = [
      { range: "24h", offset: DAY },
      { range: "30d", offset: 30 * DAY },
    ];
    for (const [index, preset] of presets.entries()) {
      controller.setRange(preset.range);
      await flush();
      expect(controller.range()).toBe(preset.range);
      expect(fake.calls[index + 1]!.query).toEqual({ since: NOW - preset.offset });
      fake.pending[index + 1]!.resolve(makeSnapshot());
      await flush();
    }

    controller.setRange("all");
    await flush();
    expect(controller.range()).toBe("all");
    expect(fake.calls[3]!.query).toEqual({});
    fake.pending[3]!.resolve(makeSnapshot());
    await flush();

    expect(fake.calls).toHaveLength(4);
    for (const call of fake.calls) {
      expect(call.query ?? {}).not.toHaveProperty("until");
    }
    dispose();
  });

  it("preserves the prior snapshot while refreshing the same range", async () => {
    const fake = createDeferredClient();
    const { controller, dispose } = makeController(() => createUsageCost({ client: fake.client }));
    const first = makeSnapshot({ generatedAt: NOW });

    void controller.refresh();
    await flush();
    fake.pending[0]!.resolve(first);
    await flush();
    expect(controller.snapshot()).toBe(first);

    const pending = controller.refresh();
    await flush();
    expect(controller.snapshot()).toBe(first);
    expect(controller.refreshing()).toBe(true);
    expect(controller.loading()).toBe(false);

    const second = makeSnapshot({ generatedAt: NOW + 1_000 });
    fake.pending[1]!.resolve(second);
    await pending;

    expect(controller.snapshot()).toBe(second);
    expect(controller.refreshing()).toBe(false);
    dispose();
  });
});

describe("createUsageCost failures and races", () => {
  it("surfaces an initial load error without a snapshot", async () => {
    const fake = createDeferredClient();
    const { controller, dispose } = makeController(() => createUsageCost({ client: fake.client }));

    const pending = controller.refresh();
    await flush();
    fake.pending[0]!.reject(new Error("offline"));
    await pending.catch(() => undefined);

    expect(controller.snapshot()).toBeUndefined();
    expect(controller.error()).toBeInstanceOf(Error);
    expect(controller.error()?.message).toBe("offline");
    expect(controller.loading()).toBe(false);
    expect(controller.refreshing()).toBe(false);
    dispose();
  });

  it("keeps the prior snapshot when a same-range refresh fails", async () => {
    const fake = createDeferredClient();
    const { controller, dispose } = makeController(() => createUsageCost({ client: fake.client }));
    const loaded = makeSnapshot({ generatedAt: NOW });

    void controller.refresh();
    await flush();
    fake.pending[0]!.resolve(loaded);
    await flush();

    const pending = controller.refresh();
    await flush();
    fake.pending[1]!.reject(new Error("offline"));
    await pending.catch(() => undefined);

    expect(controller.snapshot()).toBe(loaded);
    expect(controller.error()?.message).toBe("offline");
    expect(controller.refreshing()).toBe(false);
    dispose();
  });

  it("clears stale range data when a range switch fails", async () => {
    const fake = createDeferredClient();
    const { controller, dispose } = makeController(() => createUsageCost({ client: fake.client }));
    const stale = makeSnapshot({ generatedAt: NOW });

    void controller.refresh();
    await flush();
    fake.pending[0]!.resolve(stale);
    await flush();

    controller.setRange("24h");
    await flush();
    expect(controller.snapshot()).toBeUndefined();

    fake.pending[1]!.reject(new Error("offline"));
    await flush();

    expect(controller.snapshot()).toBeUndefined();
    expect(controller.error()?.message).toBe("offline");
    dispose();
  });

  it("ignores a stale out-of-order response", async () => {
    const fake = createDeferredClient();
    const { controller, dispose } = makeController(() => createUsageCost({ client: fake.client }));
    const stale = makeSnapshot({ generatedAt: NOW });
    const current = makeSnapshot({ generatedAt: NOW + 5_000 });

    const first = controller.refresh();
    await flush();
    controller.setRange("24h");
    await flush();

    fake.pending[1]!.resolve(current);
    await flush();
    expect(controller.snapshot()).toBe(current);

    fake.pending[0]!.resolve(stale);
    await flush();
    expect(controller.snapshot()).toBe(current);
    await first.catch(() => undefined);
    dispose();
  });

  it("aborts a superseded in-flight request", async () => {
    const fake = createDeferredClient();
    const { controller, dispose } = makeController(() => createUsageCost({ client: fake.client }));

    void controller.refresh();
    await flush();
    const superseded = fake.calls[0]!.signal;
    expect(superseded).toBeInstanceOf(AbortSignal);
    expect(superseded?.aborted).toBe(false);

    controller.setRange("24h");
    await flush();
    expect(superseded?.aborted).toBe(true);
    expect(fake.calls[1]!.signal?.aborted).toBe(false);
    dispose();
  });

  it("aborts the active request when the Solid owner is disposed", async () => {
    const fake = createDeferredClient();
    const { controller, dispose } = makeController(() => createUsageCost({ client: fake.client }));

    void controller.refresh();
    await flush();
    const active = fake.calls[0]!.signal;
    expect(active?.aborted).toBe(false);

    dispose();
    expect(active?.aborted).toBe(true);

    await controller.refresh().catch(() => undefined);
    await flush();
    expect(fake.calls).toHaveLength(1);
  });
});

describe("createUsageCost target precedence", () => {
  it("prefers an explicit client over endpoint, apiBase and fetch", async () => {
    const fetchSpy = vi.fn(async () => jsonResponse(makeSnapshot()));
    vi.stubGlobal("fetch", fetchSpy);
    const fake = createDeferredClient();
    const { controller, dispose } = makeController(() =>
      createUsageCost({ client: fake.client, endpoint: "/x/usage", apiBase: "/b" }),
    );

    void controller.refresh();
    await flush();

    expect(fake.calls).toHaveLength(1);
    expect(fetchSpy).not.toHaveBeenCalled();
    dispose();
  });

  it("prefers endpoint over apiBase", async () => {
    const fetchSpy = stubFetch(makeSnapshot());
    const { controller, dispose } = makeController(() =>
      createUsageCost({ endpoint: "/custom/usage", apiBase: "/api" }),
    );

    await controller.refresh();

    const urls = calledUrls(fetchSpy);
    expect(urls).toHaveLength(1);
    expect(urls[0]!.startsWith("/custom/usage?since=")).toBe(true);
    dispose();
  });

  it("prefers an explicit apiBase over the Pelen API Context", async () => {
    const fetchSpy = stubFetch(makeSnapshot());
    let explicit!: UsageCostController;
    const Probe = () => {
      explicit = createUsageCost({ apiBase: "/explicit" });
      return null;
    };
    render(() => (
      <PelenApiProvider apiBase="/provider">
        <Probe />
      </PelenApiProvider>
    ));

    await explicit.refresh();

    expect(calledUrls(fetchSpy)[0]!.startsWith("/explicit/ai/usage?since=")).toBe(true);
  });

  it("uses the Pelen API Context when nothing is explicit", async () => {
    const fetchSpy = stubFetch(makeSnapshot());
    let fromContext!: UsageCostController;
    const Probe = () => {
      fromContext = createUsageCost();
      return null;
    };
    render(() => (
      <PelenApiProvider apiBase="/provider">
        <Probe />
      </PelenApiProvider>
    ));

    await fromContext.refresh();

    expect(calledUrls(fetchSpy)[0]!.startsWith("/provider/ai/usage?since=")).toBe(true);
  });

  it("falls back to the default usage endpoint outside a provider", async () => {
    const fetchSpy = stubFetch(makeSnapshot());
    const { controller, dispose } = makeController(() => createUsageCost());

    await controller.refresh();

    expect(calledUrls(fetchSpy)[0]!.startsWith("/api/ai/usage?since=")).toBe(true);
    dispose();
  });

  it("adds usage to pelenEndpoints while chatEndpoints keeps exactly three keys", () => {
    expect(pelenEndpoints("/api").usage).toBe("/api/ai/usage");
    expect(pelenEndpoints("/v1/").usage).toBe("/v1/ai/usage");

    expect(chatEndpoints("/api")).toEqual({
      chat: "/api/chat",
      sessions: "/api/chat/sessions",
      aiSettings: "/api/ai/settings",
    });
    expect(Object.keys(chatEndpoints("/api"))).toHaveLength(3);
  });
});
