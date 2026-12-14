import { render, screen, waitFor } from "@solidjs/testing-library";
import { createRoot } from "solid-js";
import { describe, expect, it } from "vitest";
import {
  scriptedReply,
  scriptedTransport,
  type ChatEvent,
  type ChatUsage,
  type UiMessage,
} from "../../src/chat/index.js";
import { formatCostUsd, formatTokenCount } from "../../src/ui/ai/format-usage.js";
import { ChatMessage } from "../../src/ui/chat/chat-message.js";
import { ChatPanel } from "../../src/ui/chat/chat-panel.js";
import { ChatSidebar } from "../../src/ui/chat/chat-sidebar.js";
import { ChatThread } from "../../src/ui/chat/chat-thread.js";
import { createPelenChat, type PelenChat } from "../../src/ui/chat/create-pelen-chat.js";

const TURN_USAGE: ChatUsage = {
  inputTokens: 1_200,
  outputTokens: 300,
  totalTokens: 1_500,
  estimatedCostUsd: 0.025,
};

const SESSION_USAGE: ChatUsage = {
  inputTokens: 2_000,
  outputTokens: 500,
  totalTokens: 2_500,
  estimatedCostUsd: 0.05,
};

function message(overrides: Partial<UiMessage> = {}): UiMessage {
  return {
    id: "m1",
    role: "assistant",
    parts: [{ type: "text", text: "Done." }],
    status: "done",
    createdAt: 1,
    ...overrides,
  };
}

function stubChat(overrides: Partial<PelenChat> = {}): PelenChat {
  return {
    messages: () => [],
    status: () => "idle",
    statusLabel: () => undefined,
    sessionId: () => undefined,
    send: async () => undefined,
    stop: () => undefined,
    retry: async () => undefined,
    reset: () => undefined,
    loadSession: () => undefined,
    ...overrides,
  } as unknown as PelenChat;
}

/** The compact session summary is exposed through a `data-chat-session-usage` marker. */
function sessionSummary(container: HTMLElement): HTMLElement {
  const el = container.querySelector<HTMLElement>("[data-chat-session-usage]");
  if (el === null) {
    throw new Error("expected a compact Chat Session usage summary");
  }
  return el;
}

function costBadges(container: HTMLElement): Element[] {
  return Array.from(container.querySelectorAll('[aria-label*="Estimated cost"]'));
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Accepts compact (`2.5k`) and full (`2,500`) token rendering for one count. */
function tokenPattern(value: number): RegExp {
  const forms = [formatTokenCount(value), formatTokenCount(value, { compact: false })];
  return new RegExp(`(${forms.map(escapeRegExp).join("|")})\\s*(total\\s*)?(tok|tokens)?`, "i");
}

describe("ChatMessage usage visibility", () => {
  it("renders no cost badge without showUsage", () => {
    const { container } = render(() => (
      <ChatMessage message={message({ usage: TURN_USAGE, route: { provider: "openai", model: "gpt-6-luna" } })} />
    ));

    expect(costBadges(container)).toHaveLength(0);
    expect(container.textContent).not.toContain("gpt-6-luna");
  });

  it("renders a CostBadge and route model hint on a completed assistant message", () => {
    const { container } = render(() => (
      <ChatMessage
        message={message({ usage: TURN_USAGE, route: { provider: "openai", model: "gpt-6-luna" } })}
        showUsage
      />
    ));

    const badge = screen.getByLabelText(/Estimated cost/);
    const label = badge.getAttribute("aria-label") ?? "";
    expect(label).toContain(formatCostUsd(0.025));
    expect(label).toContain(`${formatTokenCount(1_500, { compact: false })} tokens`);
    expect(container.textContent).toContain("gpt-6-luna");
  });

  it("sums guarded input and output tokens when no total is reported", () => {
    const { container } = render(() => (
      <ChatMessage
        message={message({
          usage: { inputTokens: 1_200, outputTokens: 300, estimatedCostUsd: 0.01 },
        })}
        showUsage
      />
    ));

    const badge = screen.getByLabelText(/Estimated cost/);
    const label = badge.getAttribute("aria-label") ?? "";
    expect(label).toContain(formatCostUsd(0.01));
    expect(label).toContain(`${formatTokenCount(1_500, { compact: false })} tokens`);
    expect(container.textContent).not.toContain("NaN");
  });

  it("never renders usage for user, streaming, failed or aborted messages", () => {
    const { container } = render(() => (
      <div>
        <ChatMessage
          showUsage
          message={message({ id: "u1", role: "user", parts: [{ type: "text", text: "Hi" }], usage: TURN_USAGE })}
        />
        <ChatMessage showUsage message={message({ id: "s1", status: "streaming", usage: TURN_USAGE })} />
        <ChatMessage
          showUsage
          message={message({
            id: "e1",
            status: "error",
            usage: TURN_USAGE,
            error: { code: "internal", message: "Boom", retryable: false },
          })}
        />
        <ChatMessage showUsage message={message({ id: "a1", status: "aborted", usage: TURN_USAGE })} />
      </div>
    ));

    expect(costBadges(container)).toHaveLength(0);
    expect(container.querySelector("[data-chat-session-usage]")).toBeNull();
  });
});

describe("Chat renderer defaults and direct opt-in", () => {
  it("renders no usage on ChatThread, ChatPanel or ChatSidebar by default", () => {
    const thread = render(() => <ChatThread messages={[message({ usage: TURN_USAGE })]} />);
    expect(costBadges(thread.container)).toHaveLength(0);
    thread.unmount();

    const chat = stubChat({
      messages: () => [message({ usage: TURN_USAGE })],
      sessionUsage: () => SESSION_USAGE,
    });
    const panel = render(() => <ChatPanel chat={chat} title="Assistant" />);
    expect(costBadges(panel.container)).toHaveLength(0);
    expect(panel.container.querySelector("[data-chat-session-usage]")).toBeNull();
    panel.unmount();

    const sidebar = render(() => (
      <ChatSidebar open onClose={() => undefined} title="Assistant">
        <ChatMessage message={message({ usage: TURN_USAGE })} />
      </ChatSidebar>
    ));
    expect(costBadges(sidebar.container)).toHaveLength(0);
    sidebar.unmount();
  });

  it("supports direct opt-in on ChatThread", () => {
    const { container } = render(() => (
      <ChatThread messages={[message({ usage: TURN_USAGE })]} showUsage />
    ));

    expect(costBadges(container)).toHaveLength(1);
  });

  it("supports direct opt-in on ChatPanel with one compact session summary", () => {
    const chat = stubChat({
      messages: () => [message({ usage: TURN_USAGE })],
      sessionUsage: () => SESSION_USAGE,
    });
    const { container } = render(() => <ChatPanel chat={chat} title="Assistant" showUsage />);

    const summary = sessionSummary(container);
    expect(container.querySelectorAll("[data-chat-session-usage]")).toHaveLength(1);
    expect(summary.textContent).toContain(formatCostUsd(SESSION_USAGE.estimatedCostUsd));
    expect(summary.textContent).toMatch(tokenPattern(2_500));
    expect(costBadges(container).length).toBeGreaterThanOrEqual(1);
  });

  it("renders no session summary when session usage is absent", () => {
    const chat = stubChat({ messages: () => [message({ usage: TURN_USAGE })] });
    const { container } = render(() => <ChatPanel chat={chat} title="Assistant" showUsage />);

    expect(container.querySelector("[data-chat-session-usage]")).toBeNull();
    expect(costBadges(container).length).toBeGreaterThanOrEqual(1);
  });
});

describe("showUsage inheritance", () => {
  it("propagates from ChatSidebar to the nested panel, thread and messages with one summary", () => {
    const chat = stubChat({
      messages: () => [message({ usage: TURN_USAGE })],
      sessionUsage: () => SESSION_USAGE,
    });
    const { container } = render(() => (
      <ChatSidebar open onClose={() => undefined} title="Assistant" showUsage>
        <ChatPanel chat={chat} title="Assistant" variant="drawer" />
      </ChatSidebar>
    ));

    expect(container.querySelectorAll("[data-chat-session-usage]")).toHaveLength(1);
    const summary = sessionSummary(container);
    expect(summary.textContent).toContain(formatCostUsd(SESSION_USAGE.estimatedCostUsd));
    expect(summary.textContent).toMatch(tokenPattern(2_500));
    expect(costBadges(container).length).toBeGreaterThanOrEqual(1);
  });

  it("lets an explicit child showUsage false override inherited true", () => {
    const chat = stubChat({
      messages: () => [message({ usage: TURN_USAGE })],
      sessionUsage: () => SESSION_USAGE,
    });
    const panel = render(() => (
      <ChatSidebar open onClose={() => undefined} title="Assistant" showUsage>
        <ChatPanel chat={chat} title="Assistant" variant="drawer" showUsage={false} />
      </ChatSidebar>
    ));

    expect(panel.container.querySelector("[data-chat-session-usage]")).toBeNull();
    expect(costBadges(panel.container)).toHaveLength(0);
    panel.unmount();

    const messageScope = render(() => (
      <ChatSidebar open onClose={() => undefined} title="Assistant" showUsage>
        <ChatMessage message={message({ usage: TURN_USAGE })} showUsage={false} />
      </ChatSidebar>
    ));

    expect(costBadges(messageScope.container)).toHaveLength(0);
  });
});

describe("createPelenChat sessionUsage", () => {
  it("exposes a reactive sessionUsage accessor that starts empty", () => {
    let dispose!: () => void;
    const chat = createRoot((d) => {
      dispose = d;
      return createPelenChat({
        transport: scriptedTransport({ speed: 0, script: () => scriptedReply("Hello") }),
      });
    });

    expect(typeof chat.sessionUsage).toBe("function");
    expect(chat.sessionUsage?.()).toBeUndefined();
    dispose();
  });

  it("records completed turn usage and updates reactively", async () => {
    let dispose!: () => void;
    const chat = createRoot((d) => {
      dispose = d;
      return createPelenChat({
        transport: scriptedTransport({
          speed: 0,
          script: () => scriptedReply("Hello", { sessionId: "s1", messageId: "m1", usage: TURN_USAGE }),
        }),
      });
    });

    await chat.send("Hi");

    expect(chat.sessionUsage?.()).toEqual(TURN_USAGE);

    const { container } = render(() => <ChatPanel chat={chat} title="Assistant" showUsage />);
    const summary = sessionSummary(container);
    expect(summary.textContent).toContain(formatCostUsd(TURN_USAGE.estimatedCostUsd));
    expect(summary.textContent).toMatch(tokenPattern(1_500));
    dispose();
  });

  it("does not double count a multi-step tool turn when the terminal event repeats", async () => {
    let dispose!: () => void;
    const transport = async function* (): AsyncIterable<ChatEvent> {
      yield { type: "session", sessionId: "s1", messageId: "m1" };
      yield { type: "tool_call", id: "t1", name: "search", args: {} };
      yield { type: "tool_result", id: "t1", ok: true };
      yield { type: "delta", text: "Answer" };
      yield { type: "done", finishReason: "stop", usage: TURN_USAGE };
      yield { type: "done", finishReason: "stop", usage: TURN_USAGE };
    };
    const chat = createRoot((d) => {
      dispose = d;
      return createPelenChat({ transport });
    });

    await chat.send("Use a tool");

    expect(chat.sessionUsage?.()).toEqual(TURN_USAGE);
    dispose();
  });

  it("hydrates session usage from a loaded Chat Session", () => {
    let dispose!: () => void;
    const chat = createRoot((d) => {
      dispose = d;
      return createPelenChat({ transport: scriptedTransport({ speed: 0, script: () => [] }) });
    });

    chat.loadSession("s1", [
      message({ id: "u1", role: "user", parts: [{ type: "text", text: "Hi" }], usage: undefined }),
      message({ id: "m1", usage: TURN_USAGE }),
    ]);

    expect(chat.sessionUsage?.()).toEqual(TURN_USAGE);
    dispose();
  });

  it("recomputes session usage after regeneration truncates the previous reply", async () => {
    let dispose!: () => void;
    const firstUsage: ChatUsage = {
      inputTokens: 100,
      outputTokens: 50,
      totalTokens: 150,
      estimatedCostUsd: 0.005,
    };
    const secondUsage: ChatUsage = {
      inputTokens: 20,
      outputTokens: 10,
      totalTokens: 30,
      estimatedCostUsd: 0.001,
    };
    const replacementUsage: ChatUsage = {
      inputTokens: 300,
      outputTokens: 100,
      totalTokens: 400,
      estimatedCostUsd: 0.01,
    };
    const transport = async function* (): AsyncIterable<ChatEvent> {
      yield { type: "session", sessionId: "s1", messageId: "m3" };
      yield { type: "delta", text: "Replacement" };
      yield { type: "done", finishReason: "stop", usage: replacementUsage };
    };
    const chat = createRoot((d) => {
      dispose = d;
      return createPelenChat({ transport });
    });

    chat.loadSession("s1", [
      message({ id: "u1", role: "user", parts: [{ type: "text", text: "One" }], usage: undefined }),
      message({ id: "m1", usage: firstUsage }),
      message({ id: "u2", role: "user", parts: [{ type: "text", text: "Two" }], usage: undefined }),
      message({ id: "m2", usage: secondUsage }),
    ]);
    expect(chat.sessionUsage?.()?.totalTokens).toBe(180);

    await chat.retry("m2");

    expect(chat.sessionUsage?.()).toEqual({
      inputTokens: 400,
      outputTokens: 150,
      totalTokens: 550,
      estimatedCostUsd: 0.015,
    });
    dispose();
  });

  it("clears session usage on reset", async () => {
    let dispose!: () => void;
    const chat = createRoot((d) => {
      dispose = d;
      return createPelenChat({
        transport: scriptedTransport({
          speed: 0,
          script: () => scriptedReply("Hello", { sessionId: "s1", messageId: "m1", usage: TURN_USAGE }),
        }),
      });
    });

    await chat.send("Hi");
    expect(chat.sessionUsage?.()).toBeDefined();

    chat.reset();

    expect(chat.sessionUsage?.()).toBeUndefined();
    dispose();
  });

  it("updates the compact panel summary after a live completion", async () => {
    let dispose!: () => void;
    const chat = createRoot((d) => {
      dispose = d;
      return createPelenChat({
        transport: scriptedTransport({
          speed: 0,
          script: () => scriptedReply("Hello", { sessionId: "s1", messageId: "m1", usage: TURN_USAGE }),
        }),
      });
    });
    const { container } = render(() => <ChatPanel chat={chat} title="Assistant" showUsage />);

    expect(container.querySelector("[data-chat-session-usage]")).toBeNull();

    await chat.send("Hi");

    await waitFor(() => {
      expect(container.querySelector("[data-chat-session-usage]")).not.toBeNull();
    });
    const summary = sessionSummary(container);
    expect(summary.textContent).toContain(formatCostUsd(TURN_USAGE.estimatedCostUsd));
    expect(summary.textContent).toMatch(tokenPattern(1_500));
    dispose();
  });
});
