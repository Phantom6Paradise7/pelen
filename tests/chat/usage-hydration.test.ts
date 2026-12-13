import { describe, expect, it } from "vitest";

import {
  initialChatState,
  reduceChat,
  type ChatRouteInfo,
  type ChatUsage,
  type UiMessage,
} from "../../src/chat/index.js";
import { storedToUiMessages, type StoredChatMessage } from "../../src/chat/server/index.js";

const STORED_ROUTE: ChatRouteInfo = { provider: "anthropic", model: "claude-sonnet-4-5" };
const STORED_USAGE: ChatUsage = {
  inputTokens: 120,
  outputTokens: 30,
  totalTokens: 150,
  cachedInputTokens: 60,
  estimatedCostUsd: 0.25,
};

const CUSTOM_PART = {
  type: "custom" as const,
  id: "job",
  kind: "app.status",
  data: { state: "ready" },
};

function legacyRows(): StoredChatMessage[] {
  return [
    { id: "u1", role: "user", content: "Hi", createdAt: 1 },
    { id: "a1", role: "assistant", content: "Hello", createdAt: 2 },
  ];
}

function assistantWithUsage(): StoredChatMessage {
  return {
    id: "a1",
    role: "assistant",
    content: "Hello",
    createdAt: 2,
    usage: { ...STORED_USAGE },
    route: { ...STORED_ROUTE },
  };
}

describe("storedToUiMessages usage hydration", () => {
  it("round-trips legacy rows without usage or route", () => {
    const ui = storedToUiMessages(legacyRows());

    expect(ui).toEqual([
      {
        id: "u1",
        role: "user",
        parts: [{ type: "text", text: "Hi" }],
        status: "done",
        createdAt: 1,
      },
      {
        id: "a1",
        role: "assistant",
        parts: [{ type: "text", text: "Hello" }],
        status: "done",
        createdAt: 2,
      },
    ]);
    expect("usage" in ui[0]!).toBe(false);
    expect("route" in ui[0]!).toBe(false);
    expect("usage" in ui[1]!).toBe(false);
    expect("route" in ui[1]!).toBe(false);
  });

  it("preserves usage and route on a modern assistant row", () => {
    const ui = storedToUiMessages([
      { id: "u1", role: "user", content: "Hi", createdAt: 1 },
      assistantWithUsage(),
    ]);

    expect(ui).toHaveLength(2);
    expect(ui[1]?.usage).toEqual(STORED_USAGE);
    expect(ui[1]?.route).toEqual(STORED_ROUTE);
    expect("usage" in ui[0]!).toBe(false);
    expect("route" in ui[0]!).toBe(false);
  });

  it("keeps usage and route on the merged assistant across a tool round trip", () => {
    const ui = storedToUiMessages([
      { id: "u1", role: "user", content: "Hi", createdAt: 1 },
      {
        id: "a1",
        role: "assistant",
        content: "",
        createdAt: 2,
        toolCalls: [{ id: "tc1", name: "lookup", args: { q: "x" } }],
        usage: { ...STORED_USAGE },
        route: { ...STORED_ROUTE },
      },
      {
        id: "t1",
        role: "tool",
        content: "found",
        createdAt: 3,
        toolCallId: "tc1",
        toolName: "lookup",
        ok: true,
        usage: {
          inputTokens: 999,
          outputTokens: 999,
          totalTokens: 1998,
          estimatedCostUsd: 9,
        },
        route: { provider: "openai", model: "gpt-6.3-astra" },
      },
      { id: "a2", role: "assistant", content: "Done", createdAt: 4 },
    ]);

    expect(ui).toHaveLength(2);
    const assistant = ui[1]!;
    expect(assistant.parts).toEqual([
      { type: "tool", id: "tc1", name: "lookup", args: { q: "x" }, status: "done", summary: "found" },
      { type: "text", text: "Done" },
    ]);
    expect(assistant.usage).toEqual(STORED_USAGE);
    expect(assistant.route).toEqual(STORED_ROUTE);
    expect("usage" in ui[0]!).toBe(false);
  });

  it("keeps usage and route when the display snapshot supplies the parts", () => {
    const ui = storedToUiMessages([
      { id: "u1", role: "user", content: "Hi", createdAt: 1 },
      {
        id: "a1",
        role: "assistant",
        content: "content that the snapshot replaces",
        createdAt: 2,
        displayParts: [{ type: "text", text: "Intro" }, CUSTOM_PART],
        usage: { ...STORED_USAGE },
        route: { ...STORED_ROUTE },
      },
    ]);

    expect(ui).toHaveLength(2);
    const assistant = ui[1]!;
    expect(assistant.parts).toEqual([{ type: "text", text: "Intro" }, CUSTOM_PART]);
    expect(assistant.usage).toEqual(STORED_USAGE);
    expect(assistant.route).toEqual(STORED_ROUTE);
  });

  it("clones usage and route so stored mutations do not leak", () => {
    const usage: ChatUsage = { ...STORED_USAGE };
    const route: ChatRouteInfo = { ...STORED_ROUTE };
    const stored: StoredChatMessage[] = [
      { id: "u1", role: "user", content: "Hi", createdAt: 1 },
      { id: "a1", role: "assistant", content: "Hello", createdAt: 2, usage, route },
    ];

    const ui = storedToUiMessages(stored);
    const assistant = ui[1]!;
    expect(assistant.usage).not.toBe(usage);
    expect(assistant.route).not.toBe(route);

    usage.inputTokens = 9999;
    usage.estimatedCostUsd = 9999;
    route.provider = "openai";
    route.model = "gpt-6.3-astra";

    expect(assistant.usage).toEqual(STORED_USAGE);
    expect(assistant.route).toEqual(STORED_ROUTE);
  });

  it("never copies accounting metadata from user or tool rows", () => {
    const ui = storedToUiMessages([
      {
        id: "u1",
        role: "user",
        content: "Hi",
        createdAt: 1,
        usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2, estimatedCostUsd: 1 },
        route: { provider: "openai", model: "gpt-6.3-astra" },
      },
      {
        id: "a1",
        role: "assistant",
        content: "",
        createdAt: 2,
        toolCalls: [{ id: "tc1", name: "lookup", args: {} }],
      },
      {
        id: "t1",
        role: "tool",
        content: "found",
        createdAt: 3,
        toolCallId: "tc1",
        ok: true,
        usage: { inputTokens: 2, outputTokens: 2, totalTokens: 4, estimatedCostUsd: 2 },
        route: { provider: "openai", model: "gpt-6.3-astra" },
      },
      { id: "a2", role: "assistant", content: "Done", createdAt: 4 },
    ]);

    expect(ui).toHaveLength(2);
    expect("usage" in ui[0]!).toBe(false);
    expect("route" in ui[0]!).toBe(false);
    expect("usage" in ui[1]!).toBe(false);
    expect("route" in ui[1]!).toBe(false);
    expect(ui).toEqual([
      {
        id: "u1",
        role: "user",
        parts: [{ type: "text", text: "Hi" }],
        status: "done",
        createdAt: 1,
      },
      {
        id: "a1",
        role: "assistant",
        parts: [
          {
            type: "tool",
            id: "tc1",
            name: "lookup",
            args: {},
            status: "done",
            summary: "found",
          },
          { type: "text", text: "Done" },
        ],
        status: "done",
        createdAt: 2,
      },
    ]);
  });

  it("hydrates exact session usage when the mapped messages are loaded", () => {
    const secondUsage: ChatUsage = {
      inputTokens: 10,
      outputTokens: 4,
      totalTokens: 14,
      estimatedCostUsd: 0.125,
    };
    const rows: StoredChatMessage[] = [
      { id: "u1", role: "user", content: "Hi", createdAt: 1 },
      {
        id: "a1",
        role: "assistant",
        content: "",
        createdAt: 2,
        toolCalls: [{ id: "tc1", name: "lookup", args: { q: "x" } }],
        usage: { ...STORED_USAGE },
        route: { ...STORED_ROUTE },
      },
      { id: "t1", role: "tool", content: "found", createdAt: 3, toolCallId: "tc1", ok: true },
      { id: "a2", role: "assistant", content: "Done", createdAt: 4 },
      { id: "u2", role: "user", content: "Again", createdAt: 5 },
      {
        id: "a3",
        role: "assistant",
        content: "Sure",
        createdAt: 6,
        usage: secondUsage,
        route: { provider: "openai", model: "gpt-6.3-astra" },
      },
    ];

    const ui: UiMessage[] = storedToUiMessages(rows);
    expect(ui.map((message) => message.id)).toEqual(["u1", "a1", "u2", "a3"]);

    const state = reduceChat(initialChatState(), {
      type: "load",
      sessionId: "s1",
      messages: ui,
    });

    expect(state.messages.map((message) => message.id)).toEqual(["u1", "a1", "u2", "a3"]);
    expect(state.messages[1]?.usage).toEqual(STORED_USAGE);
    expect(state.messages[1]?.route).toEqual(STORED_ROUTE);
    expect(state.messages[3]?.usage).toEqual(secondUsage);
    expect(state.sessionUsage).toMatchObject({
      inputTokens: 130,
      outputTokens: 34,
      totalTokens: 164,
      cachedInputTokens: 60,
      estimatedCostUsd: 0.375,
    });
    expect(state.sessionUsage?.costIncomplete).not.toBe(true);
  });
});
