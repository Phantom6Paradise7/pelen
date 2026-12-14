import { describe, expect, it } from "vitest";

import { defineAgent } from "../../src/ai/agents/define-agent.js";
import type { ModelPricing } from "../../src/ai/usage/types.js";
import type { ChatEvent } from "../../src/chat/protocol.js";
import { createChatEngine } from "../../src/chat/server/chat-engine.js";
import type { RouterStreamAdapter } from "../../src/chat/server/router-adapter.js";
import { defaultRouterStreamAdapter } from "../../src/chat/server/router-adapter.js";
import { memorySessionStore } from "../../src/chat/server/stores/memory.js";
import type { ChatTool, StoredChatMessage } from "../../src/chat/server/types.js";
import {
  createTestRouter,
  reply,
  runChatTurn,
  scriptedModel,
  scriptedProvider,
} from "../../src/testing/index.js";
import { fakeRouter } from "./server/fakes.js";

const PRICING: Readonly<Record<string, ModelPricing>> = {
  "model-a": {
    inputPerMillionUsd: 2,
    outputPerMillionUsd: 8,
    cachedInputPerMillionUsd: 0.5,
  },
  "model-b": {
    inputPerMillionUsd: 10,
    outputPerMillionUsd: 40,
    cachedInputPerMillionUsd: 5,
  },
};

const lookupTool: ChatTool<undefined> = {
  name: "lookup",
  description: "Looks up one record.",
  parameters: { type: "object", properties: { q: { type: "string" } } },
  execute: () => ({ found: true }),
  summarize: () => "found",
};

async function drain(gen: AsyncGenerator<ChatEvent>): Promise<ChatEvent[]> {
  const events: ChatEvent[] = [];
  for await (const event of gen) {
    events.push(event);
  }
  return events;
}

function doneOf(events: readonly ChatEvent[]): Extract<ChatEvent, { type: "done" }> {
  const done = events.find(
    (event): event is Extract<ChatEvent, { type: "done" }> => event.type === "done",
  );
  expect(done, "expected a done event").toBeDefined();
  return done!;
}

function sessionIdOf(events: readonly ChatEvent[]): string {
  const session = events.find(
    (event): event is Extract<ChatEvent, { type: "session" }> => event.type === "session",
  );
  expect(session, "expected a session event").toBeDefined();
  return session!.sessionId;
}

/** Streams each model step through the real default adapter with a different pinned model. */
function steppedAdapter(models: readonly string[]): RouterStreamAdapter {
  let call = 0;
  return async (input) => {
    const model = models[Math.min(call, models.length - 1)]!;
    call += 1;
    return defaultRouterStreamAdapter({ ...input, route: { provider: "openai", model } });
  };
}

function twoStepProvider(firstModel: string, secondModel: string, secondPriced: boolean) {
  const secondUsage = {
    inputTokens: 1_000_000,
    outputTokens: 1_000_000,
    totalTokens: 2_000_000,
    ...(secondPriced ? { cachedInputTokens: 250_000 } : {}),
  };
  return scriptedProvider("openai", [], {
    models: [
      scriptedModel(firstModel, [
        reply.toolCalls([{ name: "lookup", arguments: { q: "pelen" } }], {
          usage: {
            inputTokens: 1_000_000,
            outputTokens: 1_000_000,
            totalTokens: 2_000_000,
            cachedInputTokens: 500_000,
          },
        }),
      ]),
      scriptedModel(secondModel, [reply.text("done", { usage: secondUsage })]),
    ],
  });
}

function singleStepRig() {
  return createTestRouter({
    providers: [
      scriptedProvider(
        "openai",
        [reply.text("hi", { usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } })],
        { defaultModel: "model-a" },
      ),
    ],
    pricing: PRICING,
  });
}

describe("Chat Engine multi-step usage accounting", () => {
  it("attributes both steps and sums per-step tokens, cached input and cost", async () => {
    const t = createTestRouter({
      providers: [twoStepProvider("model-a", "model-b", true)],
      pricing: PRICING,
    });
    const store = memorySessionStore();
    const engine = createChatEngine({
      router: t.router,
      store,
      tools: [lookupTool],
      streamAdapter: steppedAdapter(["model-a", "model-b"]),
    });

    const events = await drain(engine.streamTurn(undefined, { message: { content: "hi" } }));
    const done = doneOf(events);
    const sessionId = sessionIdOf(events);

    expect(done.usage).toMatchObject({
      inputTokens: 2_000_000,
      outputTokens: 2_000_000,
      totalTokens: 4_000_000,
      cachedInputTokens: 750_000,
      estimatedCostUsd: 58,
    });
    expect(done.usage?.costIncomplete).toBeUndefined();
    expect(done.route).toEqual({ provider: "openai", model: "model-b" });

    expect(t.usage.records).toHaveLength(2);
    expect(t.usage.records[0]?.attribution).toEqual({ scope: "chat", sessionId });
    expect(t.usage.records[1]?.attribution).toEqual({ scope: "chat", sessionId });

    const rows = (await store.load(undefined, sessionId)) as StoredChatMessage[];
    const firstAssistant = rows.findIndex((row) => row.role === "assistant");
    const accounted = rows.filter((row) => row.usage !== undefined);
    expect(accounted).toHaveLength(1);
    expect(rows[firstAssistant]?.usage).toMatchObject({
      inputTokens: 2_000_000,
      outputTokens: 2_000_000,
      totalTokens: 4_000_000,
      cachedInputTokens: 750_000,
      estimatedCostUsd: 58,
    });
    expect(rows[firstAssistant]?.route).toEqual({ provider: "openai", model: "model-b" });
  });

  it("attaches the turn usage to the display snapshot row when custom parts are emitted", async () => {
    const t = createTestRouter({
      providers: [twoStepProvider("model-a", "model-b", true)],
      pricing: PRICING,
    });
    const store = memorySessionStore();
    const engine = createChatEngine({
      router: t.router,
      store,
      tools: [lookupTool],
      streamAdapter: steppedAdapter(["model-a", "model-b"]),
      onTurnStart({ emitCustomPart }) {
        emitCustomPart({
          type: "custom",
          id: "job-1",
          kind: "demo.job_status",
          data: { state: "ready" },
        });
      },
    });

    const events = await drain(engine.streamTurn(undefined, { message: { content: "hi" } }));
    const done = doneOf(events);
    const sessionId = sessionIdOf(events);

    const rows = (await store.load(undefined, sessionId)) as StoredChatMessage[];
    const accounted = rows.filter((row) => row.usage !== undefined);
    expect(accounted).toHaveLength(1);
    expect(accounted[0]?.role).toBe("assistant");
    expect(accounted[0]?.usage).toEqual(done.usage);
    expect(accounted[0]?.route).toEqual({ provider: "openai", model: "model-b" });
    expect(accounted[0]?.displayParts?.some((part) => part.type === "custom")).toBe(true);

    const withDisplay = rows.filter((row) => row.displayParts !== undefined);
    expect(withDisplay).toHaveLength(1);
    expect(withDisplay[0]).toBe(accounted[0]);
  });

  it("keeps the priced step cost and marks the turn incomplete when a step is unpriced", async () => {
    const t = createTestRouter({
      providers: [twoStepProvider("model-a", "model-c", false)],
      pricing: PRICING,
    });
    const engine = createChatEngine({
      router: t.router,
      store: memorySessionStore(),
      tools: [lookupTool],
      streamAdapter: steppedAdapter(["model-a", "model-c"]),
    });

    const done = doneOf(await drain(engine.streamTurn(undefined, { message: { content: "hi" } })));

    expect(done.usage).toMatchObject({
      inputTokens: 2_000_000,
      outputTokens: 2_000_000,
      totalTokens: 4_000_000,
      costIncomplete: true,
    });
    expect(done.usage?.estimatedCostUsd).toBe(9.25);
  });
});

describe("Chat Engine usage attribution precedence", () => {
  it("defaults to chat scope with the session id", async () => {
    const t = singleStepRig();
    const engine = createChatEngine({ router: t.router });

    const events = await drain(engine.streamTurn(undefined, { message: { content: "hi" } }));
    const sessionId = sessionIdOf(events);

    expect(t.usage.records).toHaveLength(1);
    expect(t.usage.records[0]?.attribution).toEqual({ scope: "chat", sessionId });
  });

  it("prefers an explicit attribution object", async () => {
    const t = singleStepRig();
    const engine = createChatEngine({
      router: t.router,
      usageAttribution: { scope: "chat", tags: { feature: "billing" } },
    });

    await drain(engine.streamTurn(undefined, { message: { content: "hi" } }));

    expect(t.usage.records[0]?.attribution).toMatchObject({
      scope: "chat",
      tags: { feature: "billing" },
    });
  });

  it("resolves an async attribution callback with the session id", async () => {
    const t = singleStepRig();
    const engine = createChatEngine<{ tenant: string }>({
      router: t.router,
      store: memorySessionStore<{ tenant: string }>({ principal: (ctx) => ctx.tenant }),
      usageAttribution: async (ctx, info) => ({
        scope: "chat",
        sessionId: info.sessionId,
        tags: { tenant: ctx.tenant },
      }),
    });

    const events = await drain(
      engine.streamTurn({ tenant: "acme" }, { message: { content: "hi" } }),
    );
    const sessionId = sessionIdOf(events);

    expect(t.usage.records[0]?.attribution).toEqual({
      scope: "chat",
      sessionId,
      tags: { tenant: "acme" },
    });
  });

  it("merges agent attribution with the actual session id", async () => {
    const t = singleStepRig();
    const agent = defineAgent({
      name: "copilot",
      systemPrompt: "You are a helpful copilot.",
      usageAttribution: { scope: "eval", tags: { role: "copilot" } },
    });
    const engine = createChatEngine({ router: t.router, agent });

    const events = await drain(engine.streamTurn(undefined, { message: { content: "hi" } }));
    const sessionId = sessionIdOf(events);

    expect(t.usage.records[0]?.attribution).toEqual({
      scope: "eval",
      sessionId,
      tags: { role: "copilot" },
    });
  });

  it("forwards usageAttribution through createChatHandler", async () => {
    const t = singleStepRig();

    const turn = await runChatTurn(
      {
        router: t.router,
        usageAttribution: { scope: "chat", tags: { surface: "handler" } },
      },
      { message: { content: "hi" } },
    );

    expect(turn.status).toBe(200);
    expect(t.usage.records).toHaveLength(1);
    expect(t.usage.records[0]?.attribution).toMatchObject({
      scope: "chat",
      tags: { surface: "handler" },
    });
  });
});

describe("Chat Engine incomplete turns", () => {
  it("persists no completed usage when a turn is aborted", async () => {
    const store = memorySessionStore();
    const engine = createChatEngine({
      router: fakeRouter,
      store,
      streamAdapter: async (input) => {
        input.onText("partial answer");
        await new Promise<void>((resolve) => {
          if (input.signal.aborted) {
            resolve();
            return;
          }
          input.signal.addEventListener("abort", () => resolve(), { once: true });
        });
        throw new DOMException("Aborted", "AbortError");
      },
    });

    const generator = engine.streamTurn(undefined, { message: { content: "hi" } });
    const first = await generator.next();
    const sessionId = (first.value as Extract<ChatEvent, { type: "session" }>).sessionId;
    await generator.return(undefined);

    const rows = (await store.load(undefined, sessionId)) as StoredChatMessage[];
    expect(rows.some((row) => row.role === "assistant")).toBe(true);
    expect(rows.every((row) => row.usage === undefined)).toBe(true);
    expect(rows.every((row) => row.route === undefined)).toBe(true);
  });

  it("persists no completed usage when a later step fails", async () => {
    let call = 0;
    const store = memorySessionStore();
    const engine = createChatEngine({
      router: fakeRouter,
      store,
      tools: [lookupTool],
      streamAdapter: async () => {
        call += 1;
        if (call === 1) {
          return {
            text: "",
            reasoning: "",
            toolCalls: [{ id: "call-1", name: "lookup", args: { q: "pelen" } }],
            finish: "tool_calls",
            route: { provider: "openai", model: "model-a" },
            usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
          };
        }
        throw new Error("upstream exploded");
      },
    });

    const events = await drain(engine.streamTurn(undefined, { message: { content: "hi" } }));
    const sessionId = sessionIdOf(events);

    expect(events.some((event) => event.type === "done")).toBe(false);
    expect(events.some((event) => event.type === "error")).toBe(true);

    const rows = (await store.load(undefined, sessionId)) as StoredChatMessage[];
    expect(rows.filter((row) => row.role === "assistant")).toHaveLength(1);
    expect(rows.every((row) => row.usage === undefined)).toBe(true);
  });
});

describe("memorySessionStore usage accounting", () => {
  function firstTurn(): StoredChatMessage[] {
    return [
      { id: "u1", role: "user", content: "hi", createdAt: 1 },
      {
        id: "a1",
        role: "assistant",
        content: "hello",
        createdAt: 2,
        usage: {
          inputTokens: 100,
          outputTokens: 20,
          totalTokens: 120,
          cachedInputTokens: 40,
          estimatedCostUsd: 0.5,
        },
        route: { provider: "openai", model: "model-a" },
      },
    ];
  }

  function secondTurn(): StoredChatMessage[] {
    return [
      { id: "u2", role: "user", content: "more", createdAt: 3 },
      {
        id: "a2",
        role: "assistant",
        content: "again",
        createdAt: 4,
        usage: { inputTokens: 50, outputTokens: 10, totalTokens: 60, estimatedCostUsd: 0.25 },
        route: { provider: "openai", model: "model-b" },
      },
    ];
  }

  it("clones usage and route on append and load", async () => {
    const store = memorySessionStore();
    const { id } = await store.create(undefined);
    const usage = { inputTokens: 100, outputTokens: 20, totalTokens: 120 };
    const route = { provider: "openai", model: "model-a" };
    await store.append(undefined, id, [
      { id: "a1", role: "assistant", content: "hello", createdAt: 1, usage, route },
    ]);

    usage.inputTokens = 999;
    route.model = "mutated";

    const loaded = (await store.load(undefined, id)) as StoredChatMessage[];
    expect(loaded[0]?.usage).toEqual({ inputTokens: 100, outputTokens: 20, totalTokens: 120 });
    expect(loaded[0]?.route).toEqual({ provider: "openai", model: "model-a" });

    loaded[0]!.usage!.inputTokens = 1;
    loaded[0]!.route!.model = "changed-again";

    const reloaded = (await store.load(undefined, id)) as StoredChatMessage[];
    expect(reloaded[0]?.usage).toEqual({ inputTokens: 100, outputTokens: 20, totalTokens: 120 });
    expect(reloaded[0]?.route).toEqual({ provider: "openai", model: "model-a" });
  });

  it("aggregates session usage in list(), recomputes after truncate and preserves empty sessions", async () => {
    const store = memorySessionStore();
    const withUsage = (await store.create(undefined)).id;
    await store.append(undefined, withUsage, firstTurn());
    await store.append(undefined, withUsage, secondTurn());

    const plain = (await store.create(undefined)).id;
    await store.append(undefined, plain, [
      { id: "u9", role: "user", content: "no usage yet", createdAt: 5 },
    ]);

    let summaries = await store.list(undefined);
    const usedSummary = summaries.find((summary) => summary.id === withUsage);
    expect(usedSummary?.usage).toEqual({
      inputTokens: 150,
      outputTokens: 30,
      totalTokens: 180,
      cachedInputTokens: 40,
      estimatedCostUsd: 0.75,
    });
    const plainSummary = summaries.find((summary) => summary.id === plain);
    expect(plainSummary?.usage).toBeUndefined();

    await store.truncate(undefined, withUsage, 2);

    summaries = await store.list(undefined);
    expect(summaries.find((summary) => summary.id === withUsage)?.usage).toEqual({
      inputTokens: 100,
      outputTokens: 20,
      totalTokens: 120,
      cachedInputTokens: 40,
      estimatedCostUsd: 0.5,
    });
  });
});
