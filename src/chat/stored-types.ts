import type {
  ChatAttachmentRef,
  ChatRouteInfo,
  ChatUsage,
  MediaPart,
  UiMessagePart,
} from "./protocol.js";

/** A tool invocation requested by the model and persisted on an assistant message. */
export interface StoredToolCall {
  /** Tool call ID from the stream adapter, echoed by the corresponding tool result message. */
  id: string;
  /** Tool name requested by the model, even if no matching tool is registered. */
  name: string;
  /** Original model arguments before any tool Guardrail transformation. */
  args: unknown;
}

/** One persisted message inside a Chat Session. */
export interface StoredChatMessage {
  /** Unique identifier for this persisted message row. */
  id: string;
  /** Author role of the persisted message. */
  role: "user" | "assistant" | "tool";
  /** Text of the message, or the serialized model-facing result for a tool row. */
  content: string;
  /** Unix timestamp in milliseconds when the message was created. */
  createdAt: number;
  /**
   * Reasoning text streamed alongside an assistant message.
   * @default undefined
   */
  reasoning?: string;
  /**
   * Tool calls requested by an assistant message.
   * @default undefined
   */
  toolCalls?: StoredToolCall[];
  /**
   * For `role: "tool"`: the id of the tool call this message answers.
   * @default undefined
   */
  toolCallId?: string;
  /**
   * For `role: "tool"`: the requested tool name, including for blocked or unknown tools.
   * @default undefined
   */
  toolName?: string;
  /**
   * For `role: "tool"`: whether execution succeeded and the result passed the tool Guardrails.
   * @default undefined
   */
  ok?: boolean;
  /**
   * For `role: "user"`: optional client-supplied id used to make unacknowledged retries idempotent.
   * @default undefined
   */
  clientMessageId?: string;
  /**
   * For `role: "user"`: attachment references sent with the message.
   * @default undefined
   */
  attachments?: ChatAttachmentRef[];
  /**
   * Media items produced or attached alongside the message.
   * @default undefined
   */
  media?: readonly MediaPart[];
  /**
   * Ordered display snapshot on the first assistant row of a turn with Custom Parts.
   *
   * Preserve this array in the Chat Session Store so {@link storedToUiMessages} can
   * replay the turn in stream order. The Chat Engine can create an empty assistant
   * row just for this snapshot and omits such display-only rows from model history.
   * @default undefined
   */
  readonly displayParts?: readonly UiMessagePart[];
  /**
   * Aggregated token usage and estimated cost recorded on the first assistant row of a completed turn.
   * @default undefined
   */
  usage?: ChatUsage;
  /**
   * Provider and Model Route recorded on the first assistant row of a completed turn.
   * @default undefined
   */
  route?: ChatRouteInfo;
}
