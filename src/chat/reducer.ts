import { MAX_CUSTOM_PARTS_PER_MESSAGE, parseCustomPart } from "./custom-part.js";
import type {
  ChatAttachmentRef,
  ChatErrorCode,
  ChatEvent,
  ChatFinishReason,
  ChatRouteInfo,
  ChatUsage,
  MediaPart,
  UiMessage,
  UiMessagePart,
} from "./protocol.js";
import {
  aggregateMessagesUsage,
  cloneChatRoute,
  cloneChatUsage,
  mergeChatUsage,
} from "./usage-aggregation.js";

/** Overall state of a chat: idle, streaming a turn, or stopped by an error. */
export type ChatStatus = "idle" | "streaming" | "error";

/** Client-side chat state produced by {@link reduceChat}. */
export interface ChatState {
  /** Current Chat Session ID, set by the `session` Chat Event or a `load` action. */
  sessionId?: string;
  /** Messages in display order. */
  messages: UiMessage[];
  /** Overall chat status. */
  status: ChatStatus;
  /** Id of the assistant message currently being streamed; cleared on terminal events. */
  activeMessageId?: string;
  /** Latest `status` Chat Event label (or phase); cleared on terminal events. */
  statusLabel?: string;
  /** Current Activity Indicator text from `status` and `tool_call` events; cleared when text streams or the turn ends. */
  activityLabel?: string;
  /** Route that answered the last completed turn. */
  route?: ChatRouteInfo;
  /** Token usage of the last completed turn. */
  usage?: ChatUsage;
  /** Aggregated token usage and estimated cost across completed assistant messages in this state. */
  sessionUsage?: ChatUsage;
  /** Finish reason of the last completed turn. */
  finishReason?: ChatFinishReason;
  /** Error of the last failed turn; cleared by the next user message or `session` event. */
  error?: {
    /** Client-safe error category. */
    code: ChatErrorCode;
    /** Sanitized human-readable message. */
    message: string;
    /** Whether resending may succeed. */
    retryable: boolean;
  };
}

/**
 * Local UI action that {@link reduceChat} applies alongside Chat Events.
 *
 * @remarks
 * `user_message` appends a user message and enters `"streaming"`; `abort` marks the streaming
 * assistant message as aborted; `reset` returns to the initial state; `truncate_from` drops a
 * message and everything after it (for edits and regeneration); `load` replaces the messages
 * with a stored Chat Session.
 */
export type ChatAction =
  | {
      type: "user_message";
      /** ID of the new user message. */
      id: string;
      /** Message text. */
      content: string;
      /** Files attached to the message. */
      attachments?: ChatAttachmentRef[];
      /** Creation time in epoch milliseconds; falls back to `now`, then `Date.now()`. */
      createdAt?: number;
    }
  | { type: "abort" }
  | { type: "reset" }
  | {
      type: "truncate_from";
      /** ID of the first message to remove; unknown IDs leave the state unchanged. */
      messageId: string;
    }
  | {
      type: "load";
      /** Chat Session ID of the loaded messages. */
      sessionId?: string;
      /**
       * Messages to load. Each message, its parts, attachments, error and media `meta` are
       * shallow-copied. Tool `args` and `result` are shared by reference. Custom Parts
       * are validated and deep-copied as in {@link initialChatState}.
       */
      messages: UiMessage[];
    };

function cloneMediaPart(part: MediaPart): MediaPart {
  return {
    ...part,
    ...(part.meta !== undefined ? { meta: { ...part.meta } } : {}),
  };
}

function cloneParts(parts: readonly UiMessagePart[]): UiMessagePart[] {
  const cloned: UiMessagePart[] = [];
  const customSlots = new Map<string, number>();
  for (const part of parts) {
    if (part.type === "custom") {
      const parsed = parseCustomPart(part);
      if (parsed === null) {
        continue;
      }
      const slot = customSlots.get(parsed.id);
      if (slot !== undefined) {
        const existing = cloned[slot];
        if (existing?.type === "custom" && existing.kind === parsed.kind) {
          cloned[slot] = parsed;
        }
        continue;
      }
      if (customSlots.size >= MAX_CUSTOM_PARTS_PER_MESSAGE) {
        continue;
      }
      customSlots.set(parsed.id, cloned.length);
      cloned.push(parsed);
      continue;
    }
    if (part.type === "media") {
      cloned.push(cloneMediaPart(part));
      continue;
    }
    cloned.push({ ...part });
  }
  return cloned;
}

function cloneMessage(message: UiMessage): UiMessage {
  const copy: UiMessage = {
    id: message.id,
    role: message.role,
    parts: cloneParts(message.parts),
    ...(message.attachments !== undefined
      ? { attachments: message.attachments.map((attachment) => ({ ...attachment })) }
      : {}),
    status: message.status,
    ...(message.error !== undefined ? { error: { ...message.error } } : {}),
    createdAt: message.createdAt,
  };
  const usage = cloneChatUsage(message.usage);
  if (usage !== undefined) {
    copy.usage = usage;
  }
  const route = cloneChatRoute(message.route);
  if (route !== undefined) {
    copy.route = route;
  }
  return copy;
}

function applySessionUsage(state: ChatState): ChatState {
  const sessionUsage = aggregateMessagesUsage(state.messages);
  if (sessionUsage !== undefined) {
    state.sessionUsage = sessionUsage;
  } else {
    delete state.sessionUsage;
  }
  return state;
}

/**
 * Creates an idle chat state, optionally seeded with existing values.
 *
 * @param init - Fields to start from; `status` defaults to `"idle"`. Each message, its parts,
 *   attachments, error, usage, route and media `meta` are copied; tool part `args` and `result`
 *   are shared by reference. Custom Parts are validated and deep-copied. Each message
 *   keeps the first 64 distinct valid IDs, updating each slot with the last valid
 *   snapshot of the original kind. `sessionUsage` is derived from completed assistant messages.
 * @returns A new {@link ChatState}.
 * @example
 * ```ts
 * import { initialChatState } from "@pelen/kit/chat";
 *
 * const empty = initialChatState();
 * const resumed = initialChatState({ sessionId: "session-1", messages: [] });
 * ```
 */
export function initialChatState(init?: Partial<ChatState>): ChatState {
  if (!init) {
    return { messages: [], status: "idle" };
  }
  const messages = init.messages ? init.messages.map(cloneMessage) : [];
  const next: ChatState = {
    ...init,
    messages,
    status: init.status ?? "idle",
  };
  const usage = cloneChatUsage(init.usage);
  if (usage !== undefined) {
    next.usage = usage;
  } else {
    delete next.usage;
  }
  const route = cloneChatRoute(init.route);
  if (route !== undefined) {
    next.route = route;
  } else {
    delete next.route;
  }
  const derivedSessionUsage = aggregateMessagesUsage(messages);
  if (derivedSessionUsage !== undefined) {
    next.sessionUsage = derivedSessionUsage;
  } else {
    const initSessionUsage = mergeChatUsage(undefined, init.sessionUsage);
    if (initSessionUsage !== undefined) {
      next.sessionUsage = initSessionUsage;
    } else {
      delete next.sessionUsage;
    }
  }
  return next;
}

function failRunningTools(parts: readonly UiMessagePart[]): UiMessagePart[] {
  return parts.map((part) =>
    part.type === "tool" && part.status === "running"
      ? { ...part, status: "failed" as const }
      : part,
  );
}

function ensureStreamingAssistant(
  messages: readonly UiMessage[],
  now?: number,
): {
  messages: UiMessage[];
  target: UiMessage;
  index: number;
} {
  const lastIndex = messages.length - 1;
  const last = lastIndex >= 0 ? messages[lastIndex] : undefined;
  if (last && last.role === "assistant" && last.status === "streaming") {
    return {
      messages: messages.slice(),
      target: last,
      index: lastIndex,
    };
  }
  const synthesized: UiMessage = {
    id: `assistant-${messages.length}`,
    role: "assistant",
    parts: [],
    status: "streaming",
    createdAt: now ?? Date.now(),
  };
  return {
    messages: [...messages, synthesized],
    target: synthesized,
    index: messages.length,
  };
}

function appendStreamPart(
  state: ChatState,
  kind: "text" | "reasoning",
  text: string,
  now?: number,
): ChatState {
  const { messages, target, index } = ensureStreamingAssistant(state.messages, now);
  const lastPart = target.parts[target.parts.length - 1];
  const nextParts: UiMessagePart[] =
    lastPart && lastPart.type === kind
      ? [...target.parts.slice(0, -1), { type: kind, text: lastPart.text + text }]
      : [...target.parts, { type: kind, text }];
  messages[index] = {
    ...target,
    parts: nextParts,
  };
  const next: ChatState = {
    ...state,
    messages,
    status: "streaming",
    activeMessageId: target.id,
  };
  if (kind === "text") {
    delete next.activityLabel;
  }
  return next;
}

function withoutActive(state: ChatState): ChatState {
  const next = { ...state };
  delete next.activeMessageId;
  return next;
}

function resolveTerminalTargetIndex(state: ChatState): number {
  if (state.activeMessageId !== undefined) {
    return state.messages.findIndex((msg) => msg.id === state.activeMessageId);
  }
  return state.messages.length - 1;
}

function replaceMessageAt(
  messages: readonly UiMessage[],
  index: number,
  updated: UiMessage,
): UiMessage[] {
  return [...messages.slice(0, index), updated, ...messages.slice(index + 1)];
}

function abortCurrent(state: ChatState): ChatState {
  const targetIndex = resolveTerminalTargetIndex(state);
  const target = targetIndex >= 0 ? state.messages[targetIndex] : undefined;
  const messages =
    target && target.role === "assistant" && target.status === "streaming"
      ? replaceMessageAt(state.messages, targetIndex, {
          ...target,
          status: "aborted",
          parts: failRunningTools(target.parts),
        })
      : state.messages;
  const next: ChatState = {
    ...withoutActive(state),
    messages,
    status: "idle",
    statusLabel: undefined,
  };
  delete next.activityLabel;
  return next;
}

/**
 * Applies one Chat Event or UI action to the chat state and returns the next state.
 *
 * Pure and isomorphic: safe in browsers, servers and tests.
 *
 * @param state - Current chat state.
 * @param input - Chat Event from the stream or a local {@link ChatAction}.
 * @param now - Clock value in epoch milliseconds used for new message timestamps; defaults to `Date.now()`.
 * @returns The next chat state without mutating `state`. A rejected `custom` event returns `state` unchanged.
 * @remarks
 * A `custom` event is accepted only while streaming. The first valid snapshot for an ID
 * takes the next position. Later snapshots of the same kind replace it there. Invalid
 * parts, kind changes and new IDs beyond {@link MAX_CUSTOM_PARTS_PER_MESSAGE} are ignored.
 * The `load` action applies the same validation and replacement rules per message.
 *
 * Streamed `delta` and `reasoning` text is appended to the streaming assistant message, which is
 * created on demand when no `session` event arrived first. Terminal events (`done`, `aborted`,
 * `error`) end that message, mark still-running tool parts as `"failed"` and clear
 * `activeMessageId` and the status labels. `done` and `aborted` return to `"idle"`; `error`
 * sets `status` to `"error"`. A turn that fails before streaming (a lone `error` with no
 * `session`, such as an input Guardrail block) looks only at the last message in `messages`: it
 * attaches the error to that message when it is an assistant message whose status is not
 * `"done"`, otherwise it appends an empty assistant message carrying the error (earlier assistant
 * messages are never touched); a lone `aborted` only returns to `"idle"`.
 * @example
 * ```ts
 * import { initialChatState, messageText, reduceChat } from "@pelen/kit/chat";
 *
 * let state = initialChatState();
 * state = reduceChat(state, { type: "user_message", id: "u1", content: "Hi" });
 * state = reduceChat(state, { type: "session", sessionId: "s1", messageId: "a1" });
 * state = reduceChat(state, {
 *   type: "custom", part: { type: "custom", id: "job", kind: "app.status", data: "Ready" },
 * });
 * state = reduceChat(state, { type: "delta", text: "Hello!" });
 * state = reduceChat(state, { type: "done", finishReason: "stop" });
 *
 * const answer = state.messages.at(-1);
 * console.log(state.status, answer && messageText(answer)); // "idle" "Hello!"
 * ```
 */
export function reduceChat(
  state: ChatState,
  input: ChatEvent | ChatAction,
  now?: number,
): ChatState {
  switch (input.type) {
    case "user_message": {
      const userMessage: UiMessage = {
        id: input.id,
        role: "user",
        parts: [{ type: "text", text: input.content }],
        ...(input.attachments !== undefined
          ? { attachments: input.attachments.map((attachment) => ({ ...attachment })) }
          : {}),
        status: "done",
        createdAt: input.createdAt ?? now ?? Date.now(),
      };
      const next: ChatState = {
        ...state,
        messages: [...state.messages, userMessage],
        status: "streaming",
      };
      delete next.statusLabel;
      delete next.activityLabel;
      delete next.error;
      delete next.route;
      delete next.usage;
      delete next.finishReason;
      return next;
    }

    case "session": {
      const lastIndex = state.messages.length - 1;
      const last = lastIndex >= 0 ? state.messages[lastIndex] : undefined;
      const messages =
        last && last.role === "assistant" && last.status === "streaming"
          ? [...state.messages.slice(0, lastIndex), { ...last, id: input.messageId }]
          : [
              ...state.messages,
              {
                id: input.messageId,
                role: "assistant" as const,
                parts: [],
                status: "streaming" as const,
                createdAt: now ?? Date.now(),
              },
            ];
      const next: ChatState = {
        ...state,
        sessionId: input.sessionId,
        messages,
        status: "streaming",
        activeMessageId: input.messageId,
      };
      delete next.error;
      return next;
    }

    case "delta":
      return appendStreamPart(state, "text", input.text, now);

    case "reasoning":
      return appendStreamPart(state, "reasoning", input.text, now);

    case "tool_call": {
      const { messages, target, index } = ensureStreamingAssistant(state.messages, now);
      messages[index] = {
        ...target,
        parts: [
          ...target.parts,
          {
            type: "tool",
            id: input.id,
            name: input.name,
            args: input.args,
            ...(input.activityLabel !== undefined ? { activityLabel: input.activityLabel } : {}),
            status: "running",
          },
        ],
      };
      const next: ChatState = {
        ...state,
        messages,
        status: "streaming",
        activeMessageId: target.id,
      };
      if (input.activityLabel !== undefined) {
        next.activityLabel = input.activityLabel;
      } else {
        delete next.activityLabel;
      }
      return next;
    }

    case "media": {
      const { messages, target, index } = ensureStreamingAssistant(state.messages, now);
      messages[index] = {
        ...target,
        parts: [...target.parts, cloneMediaPart(input.media)],
      };
      return {
        ...state,
        messages,
        status: "streaming",
        activeMessageId: target.id,
      };
    }

    case "custom": {
      if (state.status !== "streaming") {
        return state;
      }
      const part = parseCustomPart(input.part);
      if (part === null) {
        return state;
      }
      const { messages, target, index } = ensureStreamingAssistant(state.messages, now);
      const slot = target.parts.findIndex(
        (entry) => entry.type === "custom" && entry.id === part.id,
      );
      let parts: UiMessagePart[];
      if (slot >= 0) {
        const previous = target.parts[slot];
        if (!previous || previous.type !== "custom" || previous.kind !== part.kind) {
          return state;
        }
        parts = target.parts.slice();
        parts[slot] = part;
      } else {
        let customCount = 0;
        for (const entry of target.parts) {
          if (entry.type === "custom") {
            customCount += 1;
          }
        }
        if (customCount >= MAX_CUSTOM_PARTS_PER_MESSAGE) {
          return state;
        }
        parts = [...target.parts, part];
      }
      messages[index] = {
        ...target,
        parts,
      };
      return {
        ...state,
        messages,
        activeMessageId: target.id,
      };
    }

    case "tool_result": {
      for (let i = state.messages.length - 1; i >= 0; i -= 1) {
        const msg = state.messages[i];
        if (!msg || msg.role !== "assistant") {
          continue;
        }
        const partIndex = msg.parts.findIndex(
          (part) => part.type === "tool" && part.id === input.id,
        );
        if (partIndex === -1) {
          continue;
        }
        const existing = msg.parts[partIndex];
        if (!existing || existing.type !== "tool") {
          continue;
        }
        const updatedPart: UiMessagePart = {
          ...existing,
          status: input.ok ? "done" : "failed",
          ...(input.summary !== undefined ? { summary: input.summary } : {}),
          ...(input.result !== undefined ? { result: input.result } : {}),
        };
        const nextParts = [
          ...msg.parts.slice(0, partIndex),
          updatedPart,
          ...msg.parts.slice(partIndex + 1),
        ];
        const nextMessages = [
          ...state.messages.slice(0, i),
          { ...msg, parts: nextParts },
          ...state.messages.slice(i + 1),
        ];
        let nextActivityLabel: string | undefined;
        for (let p = nextParts.length - 1; p >= 0; p -= 1) {
          const part = nextParts[p];
          if (part && part.type === "tool" && part.status === "running") {
            nextActivityLabel = part.activityLabel;
            break;
          }
        }
        const next: ChatState = {
          ...state,
          messages: nextMessages,
        };
        if (nextActivityLabel !== undefined) {
          next.activityLabel = nextActivityLabel;
        } else {
          delete next.activityLabel;
        }
        return next;
      }
      return state;
    }

    case "status": {
      const label = input.label ?? input.phase;
      return {
        ...state,
        statusLabel: label,
        activityLabel: label,
      };
    }

    case "done": {
      const targetIndex = resolveTerminalTargetIndex(state);
      const target = targetIndex >= 0 ? state.messages[targetIndex] : undefined;
      const isStreamingAssistant =
        target !== undefined && target.role === "assistant" && target.status === "streaming";
      if (!isStreamingAssistant && state.status !== "streaming") {
        return state;
      }
      const messageUsage = isStreamingAssistant ? cloneChatUsage(input.usage) : undefined;
      const messageRoute = isStreamingAssistant ? cloneChatRoute(input.route) : undefined;
      const messages = isStreamingAssistant
        ? replaceMessageAt(state.messages, targetIndex, {
            ...target,
            status: "done",
            parts: failRunningTools(target.parts),
            ...(messageUsage !== undefined ? { usage: messageUsage } : {}),
            ...(messageRoute !== undefined ? { route: messageRoute } : {}),
          })
        : state.messages;
      const next: ChatState = {
        ...withoutActive(state),
        messages,
        status: "idle",
        statusLabel: undefined,
        finishReason: input.finishReason,
      };
      delete next.activityLabel;
      const stateRoute = cloneChatRoute(input.route);
      if (stateRoute !== undefined) {
        next.route = stateRoute;
      } else {
        delete next.route;
      }
      const stateUsage = cloneChatUsage(input.usage);
      if (stateUsage !== undefined) {
        next.usage = stateUsage;
      } else {
        delete next.usage;
      }
      return applySessionUsage(next);
    }

    case "aborted":
    case "abort":
      return abortCurrent(state);

    case "error": {
      const error = {
        code: input.code,
        message: input.message,
        retryable: input.retryable,
      };
      const targetIndex = resolveTerminalTargetIndex(state);
      const target = targetIndex >= 0 ? state.messages[targetIndex] : undefined;
      const messages =
        target && target.role === "assistant" && target.status !== "done"
          ? replaceMessageAt(state.messages, targetIndex, {
              ...target,
              status: "error",
              parts: failRunningTools(target.parts),
              error,
            })
          : [
              ...state.messages,
              {
                id: `assistant-${state.messages.length}`,
                role: "assistant" as const,
                parts: [],
                status: "error" as const,
                error,
                createdAt: now ?? Date.now(),
              },
            ];
      const next: ChatState = {
        ...withoutActive(state),
        messages,
        status: "error",
        statusLabel: undefined,
        error,
      };
      delete next.activityLabel;
      return next;
    }

    case "truncate_from": {
      const idx = state.messages.findIndex((msg) => msg.id === input.messageId);
      if (idx === -1) {
        return state;
      }
      const messages = state.messages.slice(0, idx);
      const next: ChatState = {
        ...state,
        messages,
        status: "idle",
      };
      delete next.statusLabel;
      delete next.activityLabel;
      delete next.error;
      if (
        next.activeMessageId !== undefined &&
        !messages.some((msg) => msg.id === next.activeMessageId)
      ) {
        delete next.activeMessageId;
      }
      return applySessionUsage(next);
    }

    case "load": {
      const next: ChatState = {
        ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
        messages: input.messages.map(cloneMessage),
        status: "idle",
      };
      return applySessionUsage(next);
    }

    case "reset":
      return initialChatState();
  }
}

/**
 * Concatenates the text parts of a message, skipping reasoning, tools, media and Custom Parts.
 *
 * @param message - Message to read.
 * @returns The message's answer text, or `""` when it has no text parts.
 * @example
 * ```ts
 * import { messageText } from "@pelen/kit/chat";
 * import type { UiMessage } from "@pelen/kit/chat";
 *
 * declare const message: UiMessage;
 *
 * await navigator.clipboard.writeText(messageText(message));
 * ```
 */
export function messageText(message: UiMessage): string {
  let text = "";
  for (const part of message.parts) {
    if (part.type === "text") {
      text += part.text;
    }
  }
  return text;
}
