import { safeAttachmentUrl } from "../attachment-url.js";
import { MAX_CUSTOM_PARTS_PER_MESSAGE, parseCustomPart } from "../custom-part.js";
import { safeMediaUrl } from "../media-url.js";
import type {
  ChatAttachmentRef,
  ChatRouteInfo,
  ChatUsage,
  MediaPart,
  ToolPart,
  UiMessage,
  UiMessagePart,
} from "../protocol.js";
import { mergeChatUsage } from "../usage-aggregation.js";
import type { StoredChatMessage } from "./types.js";

function cloneAttachments(
  attachments: readonly ChatAttachmentRef[] | undefined,
): ChatAttachmentRef[] | undefined {
  if (attachments === undefined || attachments.length === 0) {
    return undefined;
  }
  return attachments.map((attachment) => {
    const safeUrl =
      attachment.url !== undefined
        ? safeAttachmentUrl(attachment.url, attachment.mimeType)
        : null;
    return {
      id: attachment.id,
      name: attachment.name,
      mimeType: attachment.mimeType,
      size: attachment.size,
      ...(safeUrl !== null ? { url: safeUrl } : {}),
    };
  });
}

function cloneMediaPart(part: MediaPart): MediaPart | null {
  const url = safeMediaUrl(part.url);
  if (url === null) {
    return null;
  }
  let poster: string | undefined;
  if (part.poster !== undefined) {
    const safePoster = safeMediaUrl(part.poster);
    if (safePoster !== null) {
      poster = safePoster;
    }
  }
  const copy: MediaPart = {
    type: "media",
    kind: part.kind,
    url,
  };
  if (part.id !== undefined) copy.id = part.id;
  if (part.alt !== undefined) copy.alt = part.alt;
  if (part.title !== undefined) copy.title = part.title;
  if (part.mimeType !== undefined) copy.mimeType = part.mimeType;
  if (poster !== undefined) copy.poster = poster;
  if (part.width !== undefined) copy.width = part.width;
  if (part.height !== undefined) copy.height = part.height;
  if (part.durationSec !== undefined) copy.durationSec = part.durationSec;
  if (part.meta !== undefined) copy.meta = { ...part.meta };
  return copy;
}

function cloneArgs(args: unknown, keepUncloneable = true): unknown {
  if (keepUncloneable && (args === undefined || args === null || typeof args !== "object")) {
    return args;
  }
  try {
    return structuredClone(args);
  } catch {
    return keepUncloneable ? args : undefined;
  }
}

function ownData(object: object, key: string): unknown {
  try {
    const descriptor = Object.getOwnPropertyDescriptor(object, key);
    return descriptor?.enumerable && Object.hasOwn(descriptor, "value") ? descriptor.value : undefined;
  } catch {
    return undefined;
  }
}

function ownKeys(object: object): string[] {
  try {
    return Object.getOwnPropertyNames(object);
  } catch {
    return [];
  }
}

function sanitizeStoredUsage(raw: unknown): ChatUsage | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return undefined;
  }
  const usage: ChatUsage = {};
  let hasField = false;
  for (const key of [
    "inputTokens",
    "outputTokens",
    "totalTokens",
    "cachedInputTokens",
    "estimatedCostUsd",
  ] as const) {
    const value = ownData(raw, key);
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
      usage[key] = value;
      hasField = true;
    }
  }
  const costIncomplete = ownData(raw, "costIncomplete");
  if (typeof costIncomplete === "boolean") {
    usage.costIncomplete = costIncomplete;
    hasField = true;
  }
  return hasField ? usage : undefined;
}

function sanitizeStoredRoute(raw: unknown): ChatRouteInfo | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return undefined;
  }
  const provider = ownData(raw, "provider");
  const model = ownData(raw, "model");
  if (typeof provider !== "string" || typeof model !== "string") {
    return undefined;
  }
  return { provider, model };
}

function sanitizeSnapshotMedia(entry: object): MediaPart | null {
  const kind = ownData(entry, "kind");
  const url = ownData(entry, "url");
  if ((kind !== "image" && kind !== "video" && kind !== "audio") || typeof url !== "string") {
    return null;
  }

  const part: MediaPart = { type: "media", kind, url };
  for (const key of ["id", "alt", "title", "mimeType", "poster"] as const) {
    const value = ownData(entry, key);
    if (typeof value === "string") {
      part[key] = value;
    }
  }
  for (const key of ["width", "height", "durationSec"] as const) {
    const value = ownData(entry, key);
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
      part[key] = value;
    }
  }
  const meta = ownData(entry, "meta");
  if (typeof meta === "object" && meta !== null) {
    const fields: [string, string | number][] = [];
    for (const key of ownKeys(meta)) {
      const value = ownData(meta, key);
      if (typeof value === "string" || (typeof value === "number" && Number.isFinite(value))) {
        fields.push([key, value]);
      }
    }
    part.meta = Object.fromEntries(fields);
  }
  return cloneMediaPart(part);
}

function sanitizeSnapshotTool(entry: object): ToolPart | null {
  const id = ownData(entry, "id");
  const name = ownData(entry, "name");
  const status = ownData(entry, "status");
  if (
    typeof id !== "string" ||
    typeof name !== "string" ||
    (status !== "running" && status !== "done" && status !== "failed")
  ) {
    return null;
  }
  const summary = ownData(entry, "summary");
  const activityLabel = ownData(entry, "activityLabel");
  const result = cloneArgs(ownData(entry, "result"), false);
  return {
    type: "tool",
    id,
    name,
    status,
    args: cloneArgs(ownData(entry, "args"), false),
    ...(result !== undefined ? { result } : {}),
    ...(typeof summary === "string" ? { summary } : {}),
    ...(typeof activityLabel === "string" ? { activityLabel } : {}),
  };
}

function sanitizeDisplayParts(value: unknown): UiMessagePart[] | null {
  try {
    if (!Array.isArray(value)) {
      return null;
    }
  } catch {
    return null;
  }

  const parts: UiMessagePart[] = [];
  const customIds = new Set<string>();
  // Only visit real array entries, even if a stored array is sparse.
  const keys = ownKeys(value)
    .filter((key) => /^(?:0|[1-9]\d*)$/.test(key) && Number(key) < 0xffffffff)
    .sort((a, b) => Number(a) - Number(b));
  for (const key of keys) {
    const entry = ownData(value, key);
    if (typeof entry !== "object" || entry === null) {
      continue;
    }
    const type = ownData(entry, "type");
    switch (type) {
      case "custom": {
        if (customIds.size >= MAX_CUSTOM_PARTS_PER_MESSAGE) {
          break;
        }
        const part = parseCustomPart(entry);
        if (part !== null && !customIds.has(part.id)) {
          customIds.add(part.id);
          parts.push(part);
        }
        break;
      }
      case "text":
      case "reasoning": {
        const text = ownData(entry, "text");
        if (typeof text === "string") {
          parts.push({ type, text });
        }
        break;
      }
      case "media": {
        const part = sanitizeSnapshotMedia(entry);
        if (part !== null) parts.push(part);
        break;
      }
      case "tool": {
        const part = sanitizeSnapshotTool(entry);
        if (part !== null) parts.push(part);
        break;
      }
    }
  }
  return customIds.size > 0 ? parts : null;
}

function appendAssistantParts(target: UiMessagePart[], message: StoredChatMessage): void {
  if (typeof message.reasoning === "string" && message.reasoning.length > 0) {
    target.push({ type: "reasoning", text: message.reasoning });
  }
  if (message.content.length > 0) {
    target.push({ type: "text", text: message.content });
  }
  if (message.toolCalls !== undefined) {
    for (const call of message.toolCalls) {
      const part: ToolPart = {
        type: "tool",
        id: call.id,
        name: call.name,
        args: cloneArgs(call.args),
        status: "failed",
      };
      target.push(part);
    }
  }
  if (message.media !== undefined) {
    for (const media of message.media) {
      const cloned = cloneMediaPart(media);
      if (cloned !== null) {
        target.push(cloned);
      }
    }
  }
}

function attachToolResult(
  messages: UiMessage[],
  toolMessage: StoredChatMessage,
  snapshotOwned: ReadonlySet<UiMessage>,
): void {
  const callId = toolMessage.toolCallId;
  if (callId === undefined) {
    return;
  }
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (msg === undefined || msg.role !== "assistant" || snapshotOwned.has(msg)) {
      continue;
    }
    for (let j = 0; j < msg.parts.length; j += 1) {
      const part = msg.parts[j];
      if (part !== undefined && part.type === "tool" && part.id === callId) {
        msg.parts[j] = {
          ...part,
          status: toolMessage.ok === false ? "failed" : "done",
          ...(toolMessage.content.length > 0 ? { summary: toolMessage.content } : {}),
        };
        return;
      }
    }
  }
}

/**
 * Converts persisted {@link StoredChatMessage} records into client-ready {@link UiMessage} values.
 *
 * If the first assistant row has a `displayParts` snapshot with a valid Custom Part,
 * its sanitized parts supply the whole turn in display order. Replay keeps the first
 * valid occurrence of each Custom Part ID up to the 64-ID limit. Subsequent tool
 * results and assistant continuations after those results do not duplicate the snapshot.
 *
 * Without a usable snapshot, the mapper reconstructs text, reasoning, media and tools
 * from the rows. Tool results complete matching calls, and assistant continuations
 * after tool results merge into the preceding assistant message. A nonempty stored
 * tool result becomes the matching part's summary in full. Keep persisted tool
 * content client-safe even when a shorter summary was streamed.
 *
 * @param messages - Messages loaded from a {@link ChatSessionStore}, in order.
 * @returns The `UiMessage` list for a client transcript.
 * @remarks Unsafe attachment URLs and posters are stripped. Media with unsafe source
 * URLs is dropped. Reconstructed tool calls without a stored result are marked `"failed"`.
 * @example
 * ```ts
 * import { storedToUiMessages } from "@pelen/kit/chat/server";
 * import type { ChatSessionStore } from "@pelen/kit/chat/server";
 *
 * declare const store: ChatSessionStore;
 *
 * const stored = await store.load(undefined, "session-id");
 * const transcript = stored === null ? [] : storedToUiMessages(stored);
 * ```
 */
export function storedToUiMessages(messages: readonly StoredChatMessage[]): UiMessage[] {
  const result: UiMessage[] = [];
  const snapshotOwned = new Set<UiMessage>();
  let currentAssistant: UiMessage | null = null;
  let lastRole: StoredChatMessage["role"] | null = null;

  for (const message of messages) {
    if (message.role === "user") {
      currentAssistant = null;
      const parts: UiMessagePart[] = [];
      if (message.content.length > 0 || !message.media?.length) {
        parts.push({ type: "text", text: message.content });
      }
      if (message.media !== undefined) {
        for (const media of message.media) {
          const cloned = cloneMediaPart(media);
          if (cloned !== null) {
            parts.push(cloned);
          }
        }
      }
      const attachments = cloneAttachments(message.attachments);
      result.push({
        id: message.id,
        role: "user",
        parts,
        ...(attachments !== undefined ? { attachments } : {}),
        status: "done",
        createdAt: message.createdAt,
      });
    } else if (message.role === "assistant") {
      const usage = sanitizeStoredUsage(ownData(message, "usage"));
      const route = sanitizeStoredRoute(ownData(message, "route"));
      if (currentAssistant !== null && lastRole === "tool") {
        if (!snapshotOwned.has(currentAssistant)) {
          appendAssistantParts(currentAssistant.parts, message);
          if (usage !== undefined) {
            const merged = mergeChatUsage(currentAssistant.usage, usage);
            if (merged !== undefined) {
              currentAssistant.usage = merged;
            }
          }
          if (route !== undefined) {
            currentAssistant.route = route;
          }
        }
      } else {
        const snapshot = sanitizeDisplayParts(ownData(message, "displayParts"));
        const parts = snapshot ?? [];
        if (snapshot === null) {
          appendAssistantParts(parts, message);
        }
        const uiMessage: UiMessage = {
          id: message.id,
          role: "assistant",
          parts,
          status: "done",
          createdAt: message.createdAt,
          ...(usage !== undefined ? { usage } : {}),
          ...(route !== undefined ? { route } : {}),
        };
        if (snapshot !== null) {
          snapshotOwned.add(uiMessage);
        }
        result.push(uiMessage);
        currentAssistant = uiMessage;
      }
    } else if (message.role === "tool") {
      if (currentAssistant === null || !snapshotOwned.has(currentAssistant)) {
        attachToolResult(result, message, snapshotOwned);
      }
    }
    lastRole = message.role;
  }

  return result;
}
