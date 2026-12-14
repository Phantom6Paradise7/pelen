import type {
  CompletionRequest,
  FinishReason,
  Message,
  Route,
  RouteLadder,
  Router,
  ToolCall,
  ToolDefinition,
} from "../../ai/types.js";
import type { UsageAttribution } from "../../ai/usage/types.js";
import type { ChatUsage } from "../protocol.js";
import type { ChatToolDefinition, StoredChatMessage, StoredToolCall } from "./types.js";

/** The assembled result of one streamed model turn. */
export interface ChatModelTurn {
  /** Full assistant text streamed during the turn. */
  text: string;
  /** Full reasoning text streamed during the turn. */
  reasoning: string;
  /** Tool calls the model requested; arguments are parsed JSON, or the raw string when malformed. */
  toolCalls: StoredToolCall[];
  /** Provider finish reason reported for the turn. */
  finish: FinishReason;
  /** Route that served the turn. */
  route?: Route;
  /** Token usage reported for the turn. */
  usage?: ChatUsage;
}

/** Input to a {@link RouterStreamAdapter} for one model turn. */
export interface RouterStreamInput {
  /** Router that serves the turn. */
  router: Router;
  /** Conversation history to send, including earlier tool calls and tool results. */
  messages: readonly StoredChatMessage[];
  /** System prompt sent ahead of the history. */
  system?: string;
  /** Tool definitions offered to the model; empty when no tools are available. */
  tools: readonly ChatToolDefinition[];
  /** Pinned Route: when set, the request targets exactly this provider/model. */
  route?: Route;
  /** Route Ladder used for automatic routing for this request. */
  ladder?: RouteLadder;
  /** Usage Attribution forwarded to the Router's Usage Ledger for this model call. */
  attribution?: UsageAttribution;
  /** Aborts the model stream when it fires. */
  signal: AbortSignal;
  /** Called with each non-empty assistant text chunk as it streams. */
  onText(text: string): void;
  /** Called with each non-empty reasoning chunk as it streams. */
  onReasoning(text: string): void;
}

/**
 * Router Stream Adapter: the seam through which the Tool Loop streams one model turn from a Router.
 *
 * @remarks Replace it (via {@link RunToolLoopOptions.adapter}) to test the Tool Loop without a
 * provider or to customize how history is sent; {@link defaultRouterStreamAdapter} is the default.
 */
export type RouterStreamAdapter = (input: RouterStreamInput) => Promise<ChatModelTurn>;

function serializeArgs(args: unknown): string {
  if (args === undefined) return "{}";
  try {
    const value = typeof args === "object" && args !== null && !Array.isArray(args)
      ? args
      : { _raw: args };
    const serialized = JSON.stringify(value);
    return serialized?.startsWith("{") ? serialized : "{}";
  } catch {
    return "{}";
  }
}

function parseArgs(raw: string): unknown {
  if (raw.trim().length === 0) {
    return {};
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    // Keep malformed arguments verbatim so the tool can reject them and history round-trips.
    return raw;
  }
}

function toMessages(stored: readonly StoredChatMessage[], system?: string): Message[] {
  const out: Message[] = [];
  if (system !== undefined && system.length > 0) {
    out.push({ role: "system", content: system });
  }
  for (const m of stored) {
    if (m.role === "user") {
      const summary = m.attachments?.length
        ? `[Attachments: ${m.attachments.map((a) => `${a.name} (${a.mimeType}, ${a.size} B)`).join(", ")}]`
        : undefined;
      const content = summary === undefined
        ? m.content
        : m.content.trim().length > 0 ? `${m.content}\n\n${summary}` : summary;
      out.push({ role: "user", content });
    } else if (m.role === "tool") {
      out.push({
        role: "tool",
        toolCallId: m.toolCallId ?? "",
        content: m.content,
        ...(m.ok === false ? { isError: true } : {}),
      });
    } else {
      const toolCalls: ToolCall[] = (m.toolCalls ?? []).map((c) => ({
        id: c.id,
        name: c.name,
        arguments: serializeArgs(c.args),
      }));
      if (m.content.length === 0 && toolCalls.length === 0) {
        continue;
      }
      out.push({
        role: "assistant",
        ...(m.content.length > 0 ? { content: m.content } : {}),
        ...(toolCalls.length > 0 ? { toolCalls } : {}),
      });
    }
  }
  return out;
}

function toToolDefinitions(tools: readonly ChatToolDefinition[]): ToolDefinition[] {
  return tools.map((t) => ({
    name: t.name,
    ...(t.description !== undefined ? { description: t.description } : {}),
    inputSchema: t.parameters,
  }));
}

/**
 * Default Router Stream Adapter: the sole coupling point between the chat server and `Router.stream()`.
 *
 * @param input - Router, history, tools and streaming callbacks for the turn.
 * @returns Resolves to the assembled turn once the Router stream finishes.
 * @remarks Server-only. User attachments are described to the model as an `[Attachments: …]`
 * text line, tool-call arguments are re-serialized as JSON objects, and empty assistant messages
 * are skipped. Router errors (for example {@link RoutesExhaustedError}) propagate unchanged.
 * @example
 * ```ts
 * import { defaultRouterStreamAdapter } from "@pelen/kit/chat/server";
 * import type { Router } from "@pelen/kit/ai";
 *
 * declare const router: Router;
 *
 * const turn = await defaultRouterStreamAdapter({
 *   router,
 *   messages: [{ id: "m1", role: "user", content: "Hello!", createdAt: Date.now() }],
 *   system: "You are a concise assistant.",
 *   tools: [],
 *   signal: AbortSignal.timeout(60_000),
 *   onText: (text) => process.stdout.write(text),
 *   onReasoning: () => {},
 * });
 * console.log(turn.finish, turn.usage?.totalTokens);
 * ```
 */
export const defaultRouterStreamAdapter: RouterStreamAdapter = async (input) => {
  const request: CompletionRequest = {
    messages: toMessages(input.messages, input.system),
    signal: input.signal,
    ...(input.tools.length > 0 ? { tools: toToolDefinitions(input.tools) } : {}),
    ...(input.route !== undefined
      ? { provider: input.route.provider, model: input.route.model }
      : {}),
    ...(input.ladder !== undefined ? { ladder: input.ladder } : {}),
    ...(input.attribution !== undefined ? { attribution: input.attribution } : {}),
  };

  const turn: ChatModelTurn = { text: "", reasoning: "", toolCalls: [], finish: "stop" };
  for await (const event of input.router.stream(request)) {
    switch (event.type) {
      case "start":
        turn.route = { provider: event.route.provider, model: event.route.model };
        break;
      case "text-delta":
        if (event.text.length > 0) {
          turn.text += event.text;
          input.onText(event.text);
        }
        break;
      case "reasoning-delta":
        if (event.text.length > 0) {
          turn.reasoning += event.text;
          input.onReasoning(event.text);
        }
        break;
      case "tool-call":
        turn.toolCalls.push({
          id: event.toolCall.id,
          name: event.toolCall.name,
          args: parseArgs(event.toolCall.arguments),
        });
        break;
      case "finish":
        turn.finish = event.reason;
        turn.route = { provider: event.route.provider, model: event.route.model };
        if (event.usage !== undefined) {
          const usage: ChatUsage = {};
          if (event.usage.inputTokens !== undefined) usage.inputTokens = event.usage.inputTokens;
          if (event.usage.outputTokens !== undefined) usage.outputTokens = event.usage.outputTokens;
          if (event.usage.totalTokens !== undefined) usage.totalTokens = event.usage.totalTokens;
          if (event.usage.cachedInputTokens !== undefined) {
            usage.cachedInputTokens = event.usage.cachedInputTokens;
          }
          const hasTokens =
            event.usage.inputTokens !== undefined || event.usage.outputTokens !== undefined;
          if (hasTokens && typeof input.router.usage?.estimate === "function") {
            const estimated = input.router.usage.estimate(event.route.model, event.usage);
            if (estimated !== undefined) {
              usage.estimatedCostUsd = estimated;
            } else {
              usage.costIncomplete = true;
            }
          }
          turn.usage = usage;
        }
        break;
      default:
        break;
    }
  }
  return turn;
};
