import { describe, expect, it } from "vitest";

import {
  initialChatState,
  isChatEvent,
  isChatUsage,
  reduceChat,
  type ChatRouteInfo,
  type ChatState,
  type ChatUsage,
  type UiMessage,
} from "../../src/chat/index.js";

const ROUTE: ChatRouteInfo = { provider: "anthropic", model: "claude-sonnet-4-5" };

interface TurnOptions {
  messageId: string;
  usage?: ChatUsage;
  route?: ChatRouteInfo;
}

function completeTurn(state: ChatState, options: TurnOptions): ChatState {
  let next = reduceChat(state, {
    type: "session",
    sessionId: "s1",
    messageId: options.messageId,
  });
  next = reduceChat(next, { type: "delta", text: "answer" });
  return reduceChat(next, {
    type: "done",
    finishReason: "stop",
    ...(options.usage !== undefined ? { usage: options.usage } : {}),
    ...(options.route !== undefined ? { route: options.route } : {}),
  });
}

function lastAssistant(state: ChatState): UiMessage {
  const message = state.messages.at(-1);
  if (message === undefined) {
    throw new Error("expected a message");
  }
  return message;
}

describe("ChatUsage validation", () => {
  const validUsage = {
    inputTokens: 100,
    outputTokens: 20,
    totalTokens: 120,
    cachedInputTokens: 40,
    estimatedCostUsd: 0.25,
    costIncomplete: true,
  };

  it("accepts the additive usage fields", () => {
    expect(isChatUsage(validUsage)).toBe(true);
    expect(isChatUsage({})).toBe(true);
    expect(isChatUsage({ cachedInputTokens: 0, estimatedCostUsd: 0, costIncomplete: false })).toBe(
      true,
    );
    expect(
      isChatEvent({
        type: "done",
        finishReason: "stop",
        usage: validUsage,
        route: ROUTE,
      }),
    ).toBe(true);
  });

  it("rejects invalid cached tokens and cost values", () => {
    for (const invalid of [
      { cachedInputTokens: -1 },
      { cachedInputTokens: Number.NaN },
      { cachedInputTokens: Number.POSITIVE_INFINITY },
      { cachedInputTokens: "40" },
      { estimatedCostUsd: -0.01 },
      { estimatedCostUsd: Number.NaN },
      { estimatedCostUsd: Number.NEGATIVE_INFINITY },
      { estimatedCostUsd: null },
      { inputTokens: -1 },
      { totalTokens: Number.NaN },
    ]) {
      expect(isChatUsage({ ...validUsage, ...invalid })).toBe(false);
      expect(
        isChatEvent({ type: "done", finishReason: "stop", usage: { ...validUsage, ...invalid } }),
      ).toBe(false);
    }
  });

  it("rejects a non-boolean costIncomplete flag", () => {
    for (const costIncomplete of ["true", 1, null]) {
      expect(isChatUsage({ ...validUsage, costIncomplete })).toBe(false);
      expect(
        isChatEvent({
          type: "done",
          finishReason: "stop",
          usage: { ...validUsage, costIncomplete },
        }),
      ).toBe(false);
    }
  });

  it("rejects non-record usage values", () => {
    for (const value of [null, undefined, [], "usage", 5]) {
      expect(isChatUsage(value)).toBe(false);
    }
  });
});

describe("reduceChat session usage", () => {
  const firstUsage: ChatUsage = {
    inputTokens: 100,
    outputTokens: 20,
    totalTokens: 120,
    cachedInputTokens: 40,
    estimatedCostUsd: 0.25,
  };

  it("attaches cloned usage and route and records the first turn", () => {
    let state = reduceChat(initialChatState(), {
      type: "user_message",
      id: "u1",
      content: "hi",
      createdAt: 1,
    });
    state = reduceChat(state, { type: "session", sessionId: "s1", messageId: "a1" });
    state = reduceChat(state, { type: "delta", text: "hello" });

    const usage: ChatUsage = { ...firstUsage };
    const route: ChatRouteInfo = { ...ROUTE };
    state = reduceChat(state, { type: "done", finishReason: "stop", usage, route });

    const completed = lastAssistant(state);
    expect(completed.id).toBe("a1");
    expect(completed.role).toBe("assistant");
    expect(completed.status).toBe("done");
    expect(completed.usage).toEqual(firstUsage);
    expect(completed.route).toEqual(ROUTE);

    // Cloned, not shared with the event payload.
    usage.inputTokens = 999;
    usage.cachedInputTokens = 999;
    route.provider = "openai";
    expect(completed.usage).toEqual(firstUsage);
    expect(completed.route).toEqual(ROUTE);

    expect(state.usage).toEqual(firstUsage);
    expect(state.route).toEqual(ROUTE);
    expect(state.sessionUsage).toMatchObject(firstUsage);
    expect(state.sessionUsage?.costIncomplete).not.toBe(true);
  });

  it("does not double count or overwrite when a duplicate done arrives", () => {
    let state = completeTurn(
      reduceChat(initialChatState(), { type: "user_message", id: "u1", content: "hi" }),
      { messageId: "a1", usage: firstUsage, route: ROUTE },
    );

    state = reduceChat(state, {
      type: "done",
      finishReason: "stop",
      usage: {
        inputTokens: 1000,
        outputTokens: 1000,
        totalTokens: 2000,
        estimatedCostUsd: 9,
      },
      route: { provider: "openai", model: "gpt-6.3-astra" },
    });

    expect(state.messages).toHaveLength(2);
    const completed = state.messages[1]!;
    expect(completed.usage).toEqual(firstUsage);
    expect(completed.route).toEqual(ROUTE);
    expect(state.sessionUsage).toMatchObject(firstUsage);
    expect(state.sessionUsage?.costIncomplete).not.toBe(true);
  });

  it("accumulates consecutive completed turns without double counting cached tokens", () => {
    let state = reduceChat(initialChatState(), { type: "user_message", id: "u1", content: "one" });
    state = completeTurn(state, { messageId: "a1", usage: firstUsage, route: ROUTE });

    const secondUsage: ChatUsage = {
      inputTokens: 50,
      outputTokens: 5,
      totalTokens: 55,
      cachedInputTokens: 10,
      estimatedCostUsd: 0.5,
    };
    state = reduceChat(state, { type: "user_message", id: "u2", content: "two" });
    expect(state.sessionUsage).toMatchObject(firstUsage);
    state = completeTurn(state, { messageId: "a2", usage: secondUsage, route: ROUTE });

    expect(state.sessionUsage).toMatchObject({
      inputTokens: 150,
      outputTokens: 25,
      totalTokens: 175,
      cachedInputTokens: 50,
      estimatedCostUsd: 0.75,
    });
    expect(state.sessionUsage?.totalTokens).toBe(175);
    expect(state.sessionUsage?.totalTokens).not.toBe(225);
    expect(state.sessionUsage?.costIncomplete).not.toBe(true);

    const thirdUsage: ChatUsage = {
      inputTokens: 10,
      outputTokens: 10,
      totalTokens: 20,
      estimatedCostUsd: 0.125,
      costIncomplete: true,
    };
    state = reduceChat(state, { type: "user_message", id: "u3", content: "three" });
    state = completeTurn(state, { messageId: "a3", usage: thirdUsage });

    expect(state.sessionUsage).toMatchObject({
      inputTokens: 160,
      outputTokens: 35,
      totalTokens: 195,
      cachedInputTokens: 50,
      estimatedCostUsd: 0.875,
    });
    expect(state.sessionUsage?.costIncomplete).toBe(true);
  });

  it("leaves usage absent when a completed turn reports none", () => {
    let state = reduceChat(initialChatState(), { type: "user_message", id: "u1", content: "hi" });
    expect(state.sessionUsage).toBeUndefined();
    state = completeTurn(state, { messageId: "a1" });

    const completed = lastAssistant(state);
    expect(completed.status).toBe("done");
    expect("usage" in completed).toBe(false);
    expect("route" in completed).toBe(false);
    expect(state.usage).toBeUndefined();
    expect(state.sessionUsage).toBeUndefined();
  });

  it("does not fabricate usage for a user message", () => {
    const state = reduceChat(initialChatState(), { type: "user_message", id: "u1", content: "hi" });
    expect(state.messages).toHaveLength(1);
    expect("usage" in state.messages[0]!).toBe(false);
    expect(state.sessionUsage).toBeUndefined();
  });

  it("keeps the earlier completed total across an aborted turn", () => {
    let state = reduceChat(initialChatState(), { type: "user_message", id: "u1", content: "one" });
    state = completeTurn(state, { messageId: "a1", usage: firstUsage, route: ROUTE });

    state = reduceChat(state, { type: "user_message", id: "u2", content: "two" });
    state = reduceChat(state, { type: "session", sessionId: "s1", messageId: "a2" });
    state = reduceChat(state, { type: "delta", text: "partial" });
    state = reduceChat(state, { type: "aborted" });

    const aborted = lastAssistant(state);
    expect(aborted.id).toBe("a2");
    expect(aborted.status).toBe("aborted");
    expect("usage" in aborted).toBe(false);
    expect("route" in aborted).toBe(false);
    expect(state.sessionUsage).toMatchObject(firstUsage);
    expect(state.sessionUsage?.costIncomplete).not.toBe(true);
  });

  it("keeps the earlier completed total across a failed turn", () => {
    let state = reduceChat(initialChatState(), { type: "user_message", id: "u1", content: "one" });
    state = completeTurn(state, { messageId: "a1", usage: firstUsage, route: ROUTE });

    state = reduceChat(state, { type: "user_message", id: "u2", content: "two" });
    state = reduceChat(state, { type: "session", sessionId: "s1", messageId: "a2" });
    state = reduceChat(state, { type: "delta", text: "partial" });
    state = reduceChat(state, {
      type: "error",
      code: "unavailable",
      message: "try later",
      retryable: true,
    });

    const failed = lastAssistant(state);
    expect(failed.id).toBe("a2");
    expect(failed.status).toBe("error");
    expect("usage" in failed).toBe(false);
    expect("route" in failed).toBe(false);
    expect(state.sessionUsage).toMatchObject(firstUsage);
  });

  it("clears session usage on reset", () => {
    let state = reduceChat(initialChatState(), { type: "user_message", id: "u1", content: "one" });
    state = completeTurn(state, { messageId: "a1", usage: firstUsage, route: ROUTE });
    expect(state.sessionUsage).toBeDefined();

    state = reduceChat(state, { type: "reset" });
    expect(state.messages).toEqual([]);
    expect(state.status).toBe("idle");
    expect(state.sessionUsage).toBeUndefined();
  });

  it("recomputes session usage after truncate_from", () => {
    let state = reduceChat(initialChatState(), { type: "user_message", id: "u1", content: "one" });
    state = completeTurn(state, { messageId: "a1", usage: firstUsage, route: ROUTE });
    state = reduceChat(state, { type: "user_message", id: "u2", content: "two" });
    state = completeTurn(state, {
      messageId: "a2",
      usage: {
        inputTokens: 50,
        outputTokens: 5,
        totalTokens: 55,
        cachedInputTokens: 10,
        estimatedCostUsd: 0.5,
      },
      route: ROUTE,
    });
    expect(state.sessionUsage).toMatchObject({ totalTokens: 175 });

    const unknown = reduceChat(state, { type: "truncate_from", messageId: "missing" });
    expect(unknown).toBe(state);
    expect(unknown.sessionUsage).toMatchObject({ totalTokens: 175 });

    const trimmed = reduceChat(state, { type: "truncate_from", messageId: "u2" });
    expect(trimmed.messages.map((message) => message.id)).toEqual(["u1", "a1"]);
    expect(trimmed.sessionUsage).toMatchObject(firstUsage);
    expect(trimmed.sessionUsage?.totalTokens).toBe(120);
    expect(trimmed.sessionUsage?.costIncomplete).not.toBe(true);

    const emptied = reduceChat(state, { type: "truncate_from", messageId: "u1" });
    expect(emptied.messages).toEqual([]);
    expect(emptied.sessionUsage).toBeUndefined();
  });

  it("hydrates session usage from loaded messages and clones nested metadata", () => {
    const loadedRoute: ChatRouteInfo = { ...ROUTE };
    const loadedFirst: ChatUsage = { ...firstUsage };
    const loadedSecond: ChatUsage = {
      inputTokens: 20,
      outputTokens: 10,
      totalTokens: 30,
      estimatedCostUsd: 0.5,
    };
    const messages: UiMessage[] = [
      { id: "u1", role: "user", parts: [{ type: "text", text: "one" }], status: "done", createdAt: 1 },
      {
        id: "a1",
        role: "assistant",
        parts: [{ type: "text", text: "first" }],
        status: "done",
        createdAt: 2,
        usage: loadedFirst,
        route: loadedRoute,
      },
      { id: "u2", role: "user", parts: [{ type: "text", text: "two" }], status: "done", createdAt: 3 },
      {
        id: "a2",
        role: "assistant",
        parts: [{ type: "text", text: "second" }],
        status: "done",
        createdAt: 4,
        usage: loadedSecond,
      },
    ];

    const state = reduceChat(initialChatState(), {
      type: "load",
      sessionId: "s1",
      messages,
    });

    expect(state.sessionId).toBe("s1");
    expect(state.sessionUsage).toMatchObject({
      inputTokens: 120,
      outputTokens: 30,
      totalTokens: 150,
      cachedInputTokens: 40,
      estimatedCostUsd: 0.75,
    });
    expect(state.sessionUsage?.costIncomplete).not.toBe(true);
    expect(state.messages[1]?.usage).toEqual(firstUsage);
    expect(state.messages[1]?.route).toEqual(ROUTE);
    expect(state.messages[3]?.usage).toEqual(loadedSecond);

    loadedFirst.inputTokens = 9999;
    loadedRoute.provider = "openai";
    messages[3]!.usage!.estimatedCostUsd = 9999;
    expect(state.messages[1]?.usage).toEqual(firstUsage);
    expect(state.messages[1]?.route).toEqual(ROUTE);
    expect(state.messages[3]?.usage?.estimatedCostUsd).toBe(0.5);
    expect(state.sessionUsage?.inputTokens).toBe(120);
    expect(state.sessionUsage?.estimatedCostUsd).toBe(0.75);
  });

  it("leaves session usage absent when loaded messages carry none", () => {
    const state = reduceChat(initialChatState(), {
      type: "load",
      sessionId: "s1",
      messages: [
        {
          id: "u1",
          role: "user",
          parts: [{ type: "text", text: "hi" }],
          status: "done",
          createdAt: 1,
        },
        {
          id: "a1",
          role: "assistant",
          parts: [{ type: "text", text: "hello" }],
          status: "done",
          createdAt: 2,
        },
      ],
    });

    expect(state.messages).toHaveLength(2);
    expect(state.sessionUsage).toBeUndefined();
  });

  it("derives and clones session usage when initial state is seeded", () => {
    const usage: ChatUsage = { ...firstUsage };
    const route: ChatRouteInfo = { ...ROUTE };
    const state = initialChatState({
      sessionId: "s1",
      messages: [
        {
          id: "a1",
          role: "assistant",
          parts: [{ type: "text", text: "hello" }],
          status: "done",
          createdAt: 1,
          usage,
          route,
        },
      ],
    });

    expect(state.sessionUsage).toMatchObject(firstUsage);
    expect(state.sessionUsage?.costIncomplete).not.toBe(true);
    expect(state.messages[0]?.usage).toEqual(firstUsage);
    expect(state.messages[0]?.usage).not.toBe(usage);
    expect(state.messages[0]?.route).not.toBe(route);

    usage.inputTokens = 9999;
    route.model = "other";
    expect(state.messages[0]?.usage).toEqual(firstUsage);
    expect(state.messages[0]?.route).toEqual(ROUTE);
    expect(state.sessionUsage?.inputTokens).toBe(100);
  });
});
