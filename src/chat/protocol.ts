import {
  isCustomPart,
  MAX_CUSTOM_PART_BYTES,
  MAX_CUSTOM_PART_DEPTH,
  MAX_CUSTOM_PART_ID_LEN,
  MAX_CUSTOM_PART_KIND_LEN,
  MAX_CUSTOM_PART_NODES,
  MAX_CUSTOM_PARTS_PER_MESSAGE,
  parseCustomPart,
  type ChatJsonValue,
  type CustomChatEvent,
  type CustomPart,
} from "./custom-part.js";
import { safeMediaUrl } from "./media-url.js";

export {
  isCustomPart,
  MAX_CUSTOM_PART_BYTES,
  MAX_CUSTOM_PART_DEPTH,
  MAX_CUSTOM_PART_ID_LEN,
  MAX_CUSTOM_PART_KIND_LEN,
  MAX_CUSTOM_PART_NODES,
  MAX_CUSTOM_PARTS_PER_MESSAGE,
  parseCustomPart,
  type ChatJsonValue,
  type CustomChatEvent,
  type CustomPart,
};

/**
 * Version number of the Chat Protocol spoken by this build.
 *
 * @remarks
 * Clients send it in the {@link CHAT_PROTOCOL_HEADER} request header and the server echoes it
 * on the response; `sseTransport` rejects a response whose header does not match with a
 * `bad_output` `error` Chat Event.
 */
export const CHAT_PROTOCOL_VERSION = 1 as const;
/**
 * Name of the HTTP header (`x-pelen-chat`) that carries {@link CHAT_PROTOCOL_VERSION} on chat requests and responses.
 */
export const CHAT_PROTOCOL_HEADER = "x-pelen-chat";

/**
 * Stable, client-safe error category carried by an `error` Chat Event.
 *
 * @remarks
 * Codes travel inside the stream and are never thrown. `rate_limited`, `timeout` and
 * `unavailable` are usually retryable; `bad_request` and `unauthorized` usually are not. Check
 * the event's `retryable` flag rather than inferring it from the code.
 */
export type ChatErrorCode =
  | "rate_limited"
  | "timeout"
  | "unavailable"
  | "bad_output"
  | "bad_request"
  | "unauthorized"
  | "internal";

/**
 * Every {@link ChatErrorCode} value, in declaration order, for runtime validation.
 */
export const CHAT_ERROR_CODES: readonly ChatErrorCode[] = [
  "rate_limited",
  "timeout",
  "unavailable",
  "bad_output",
  "bad_request",
  "unauthorized",
  "internal",
];

/** Token counts and estimated cost reported for one assistant turn or session aggregate. */
export interface ChatUsage {
  /** Prompt tokens consumed, including cached input tokens, when reported. */
  inputTokens?: number;
  /** Completion tokens generated, when reported. */
  outputTokens?: number;
  /** Total tokens (`inputTokens + outputTokens`), when reported. */
  totalTokens?: number;
  /** Cached subset of `inputTokens`, when the provider reports it. */
  cachedInputTokens?: number;
  /** Estimated spend in US dollars based on configured rates, when known. */
  estimatedCostUsd?: number;
  /** Whether at least one contributing model call lacked pricing coverage. */
  costIncomplete?: boolean;
}

/** Provider and model of the Route that answered an assistant turn. */
export interface ChatRouteInfo {
  /** Provider ID of the Route, for example `"anthropic"`. */
  provider: string;
  /** Model ID used on that provider. */
  model: string;
}

/**
 * Reason an assistant turn finished normally.
 *
 * @remarks
 * `"stop"`: the model ended its answer. `"length"`: the output token limit cut the answer.
 * `"tool_limit"`: the server's Tool Loop reached its step limit.
 */
export type ChatFinishReason = "stop" | "length" | "tool_limit";

/**
 * One typed Chat Event streamed from the chat server to the client over the Chat Protocol.
 *
 * @remarks
 * Each event travels as the JSON `data` of one SSE frame. After `session`, the host's
 * `onTurnStart` hook can emit `custom` events. If it throws, `error` follows `session`
 * and any such events, before the first `status` can be sent. Otherwise the turn can
 * proceed to `status` and the Tool Loop, which can interleave `reasoning`, `delta`,
 * `tool_call`, `tool_result`, `media`, `custom` and further `status` events.
 *
 * An input Guardrail block, early cancellation or failure to persist the user message
 * before `session` produces only `error` or `aborted`. Requests the handler refuses before streaming
 * (an invalid, too-large or too-long request, failed authorization, an unknown or busy session,
 * or a throwing input Guardrail, `store.load`/`store.create`, or `system`, `tools` or `route`
 * callback) get a non-2xx JSON response with no Chat Events; `sseTransport` reports that
 * response as a single `error` event.
 *
 * A complete stream ends with one terminal event, `done`, `aborted` or `error`. A
 * disconnect can prevent delivery of that event. The default error mapper hides
 * raw provider errors. Supply only client-safe messages in custom mappers and
 * Guardrail reasons. Validate incoming JSON with {@link isChatEvent}.
 */
export type ChatEvent =
  | {
      type: "session";
      /** Chat Session ID; a new ID when the request had none. */
      sessionId: string;
      /** ID of the assistant message this turn streams into. */
      messageId: string;
    }
  | {
      type: "status";
      /** Machine-readable phase of the turn, for example `"thinking"` or `"tool"`. */
      phase: string;
      /** Human-readable status for the Activity Indicator; falls back to `phase` when absent. */
      label?: string;
    }
  | {
      type: "delta";
      /** Next chunk of assistant answer text, appended to the current text part. */
      text: string;
    }
  | {
      type: "reasoning";
      /** Next chunk of model reasoning text, appended to the current reasoning part. */
      text: string;
    }
  | {
      type: "tool_call";
      /** Tool call ID that the matching `tool_result` event repeats. */
      id: string;
      /** Name of the tool being invoked. */
      name: string;
      /** Model arguments before tool Guardrails run, possibly raw text if JSON parsing failed. */
      args: unknown;
      /** Human-readable label shown in the Activity Indicator while the tool runs. */
      activityLabel?: string;
    }
  | {
      type: "tool_result";
      /** ID of the `tool_call` event this result completes. */
      id: string;
      /** Whether the tool succeeded. */
      ok: boolean;
      /** Short human-readable outcome of the tool call. */
      summary?: string;
      /** Client-safe JSON result of the tool, when the server chooses to expose it. */
      result?: unknown;
    }
  | {
      type: "media";
      /** Validated Media Part to append to the assistant message. */
      media: MediaPart;
    }
  | CustomChatEvent
  | {
      type: "done";
      /** Reason the turn finished. */
      finishReason: ChatFinishReason;
      /** Route that produced the answer, when known. */
      route?: ChatRouteInfo;
      /** Token usage of the turn, when the provider reported it. */
      usage?: ChatUsage;
    }
  | { type: "aborted" }
  | {
      type: "error";
      /** Client-safe error category. */
      code: ChatErrorCode;
      /** Sanitized human-readable message, safe to show to end users. */
      message: string;
      /** Whether resending the same request may succeed. */
      retryable: boolean;
    };

/** Reference to a file attached to a chat message. */
export interface ChatAttachmentRef {
  /** Client-assigned attachment ID. */
  id: string;
  /** Original file name shown in the UI. */
  name: string;
  /** MIME type of the file, for example `"image/png"`. */
  mimeType: string;
  /** File size in bytes. */
  size: number;
  /** Uploaded file URL; the server rejects URLs that fail its safe-URL check. */
  url?: string;
}

/**
 * Body of one chat request that a Chat Transport sends to the chat server.
 *
 * @remarks
 * Sent as JSON in a `POST` to the Chat Handler; the response is a Chat Protocol SSE stream of
 * {@link ChatEvent} values.
 */
export interface ChatRequest {
  /** Chat Session to continue; omit to start a new Chat Session. */
  sessionId?: string;
  /** User message to send. */
  message: {
    /** Message text. */
    content: string;
    /** Files attached to the message. */
    attachments?: ChatAttachmentRef[];
  };
  /** Whether to regenerate the answer to the latest user message instead of appending `message`. */
  regenerate?: boolean;
  /**
   * Client-side ID of the user message, used to deduplicate resends and to detect superseded
   * regenerations.
   */
  clientMessageId?: string;
}

/**
 * Function that sends a {@link ChatRequest} and yields the resulting Chat Events.
 *
 * @remarks
 * A Chat Transport should end with one terminal event (`done`, `aborted` or `error`) and yield
 * `aborted` when `signal` aborts. Built-in transports are `sseTransport` (HTTP) and
 * `scriptedTransport` (deterministic, server-free).
 */
export type ChatTransport = (req: ChatRequest, signal: AbortSignal) => AsyncIterable<ChatEvent>;

/** List entry describing one stored Chat Session. */
export interface ChatSessionSummary {
  /** Chat Session ID. */
  id: string;
  /** Display title of the Chat Session. */
  title: string;
  /** Last update time in epoch milliseconds. */
  updatedAt: number;
  /** Number of stored messages in the Chat Session. */
  messageCount: number;
  /** Aggregated token usage and estimated cost across completed assistant turns, when recorded. */
  usage?: ChatUsage;
}

/** Message part holding answer or user text. */
export interface TextPart {
  /** Part discriminant. */
  type: "text";
  /** Text content, possibly Markdown. */
  text: string;
}

/** Message part holding model reasoning text. */
export interface ReasoningPart {
  /** Part discriminant. */
  type: "reasoning";
  /** Reasoning text streamed by the model. */
  text: string;
}

/** Message part tracking one tool call and its result. */
export interface ToolPart {
  /** Part discriminant. */
  type: "tool";
  /** Tool call ID from the `tool_call` Chat Event. */
  id: string;
  /** Name of the invoked tool. */
  name: string;
  /** Arguments from `tool_call`, before any tool Guardrail transformation. */
  args: unknown;
  /** Human-readable label shown in the Activity Indicator while the tool runs. */
  activityLabel?: string;
  /** Lifecycle state; running tools become `"failed"` when the turn ends without a result. */
  status: "running" | "done" | "failed";
  /** Short human-readable outcome of the tool call. */
  summary?: string;
  /** Client-safe JSON result of the tool. */
  result?: unknown;
}

/** Kind of media a Media Part renders. */
export type MediaKind = "image" | "video" | "audio";

/**
 * Media Part: a validated image, video or audio item shown inline in a chat message.
 *
 * @remarks
 * {@link isChatEvent} rejects a `media` Chat Event whose `url` or `poster` fails `safeMediaUrl`
 * with its default options (HTTP(S), root-relative and blob URLs only). This check
 * does not restrict the host or verify the media content.
 */
export interface MediaPart {
  /** Part discriminant. */
  type: "media";
  /** Optional stable ID of the media item. */
  id?: string;
  /** Media kind that selects the renderer. */
  kind: MediaKind;
  /** Media URL. */
  url: string;
  /** Alternative text for images. */
  alt?: string;
  /** Caption or title. */
  title?: string;
  /** MIME type, for example `"video/mp4"`. */
  mimeType?: string;
  /** Poster image URL for videos. */
  poster?: string;
  /** Intrinsic width in pixels. */
  width?: number;
  /** Intrinsic height in pixels. */
  height?: number;
  /** Duration in seconds for video and audio. */
  durationSec?: number;
  /** Extra display metadata as string or finite number values. */
  meta?: Record<string, string | number>;
}

/**
 * Discriminated union of renderable content parts inside a {@link UiMessage}.
 *
 * Includes built-in text, reasoning, tool, and media parts alongside
 * application-defined {@link CustomPart} (`type: "custom"`) display parts.
 */
export type UiMessagePart = TextPart | ReasoningPart | ToolPart | MediaPart | CustomPart;

/** Chat message as rendered by chat UIs and stored in chat state. */
export interface UiMessage {
  /** Message ID; assistant messages use the `messageId` from the `session` Chat Event. */
  id: string;
  /** Author of the message. */
  role: "user" | "assistant";
  /** Ordered content parts. */
  parts: UiMessagePart[];
  /** Files attached to a user message. */
  attachments?: ChatAttachmentRef[];
  /** Lifecycle state of the message. */
  status: "streaming" | "done" | "aborted" | "error";
  /** Error that ended the message, when `status` is `"error"`. */
  error?: {
    /** Client-safe error category. */
    code: ChatErrorCode;
    /** Sanitized human-readable message. */
    message: string;
    /** Whether resending may succeed. */
    retryable: boolean;
  };
  /** Creation time in epoch milliseconds. */
  createdAt: number;
  /** Token usage and estimated cost for a completed assistant message, when reported. */
  usage?: ChatUsage;
  /** Provider and Model Route that answered the assistant message, when known. */
  route?: ChatRouteInfo;
}

/** Capability tag shown next to a model in AI Settings UIs. */
export type AiCapabilityTag = "vision" | "tools" | "json";

/** Model Override: an explicit provider and model pair that pins chat routing. */
export interface AiModelOverride {
  /** Provider ID. */
  provider: string;
  /** Model ID on that provider. */
  model: string;
}

/** Quick Pick: a curated one-click provider and model preset for AI Settings UIs. */
export interface AiQuickPick {
  /** Stable preset ID. */
  id: string;
  /** Human-readable preset name. */
  label: string;
  /** Short description shown under the label. */
  description?: string;
  /** Provider ID the preset selects. */
  provider: string;
  /** Model ID the preset selects. */
  model: string;
  /** Capability tags shown with the preset. */
  capabilities?: AiCapabilityTag[];
}

/** Allowlisted model that the user may select in AI settings. */
export interface AiCatalogModel {
  /** Provider ID. */
  provider: string;
  /** Model ID on that provider. */
  model: string;
  /** Human-readable model name. */
  label?: string;
  /** Capability tags derived from the model's capabilities. */
  capabilities: AiCapabilityTag[];
}

/** Usage Ledger totals and Budget Policy state for one provider. */
export interface AiProviderUsage {
  /** Number of recorded requests. */
  requests: number;
  /** Recorded input tokens. */
  inputTokens: number;
  /** Recorded output tokens. */
  outputTokens: number;
  /** Estimated spend in US dollars. */
  estimatedCostUsd: number;
  /** Applicable spend cap in US dollars (provider cap, else total cap), when a Budget Policy sets one. */
  capUsd?: number;
  /**
   * Provider spend divided by the provider cap, or total spend across providers divided by the
   * total cap (`1` means the cap is reached).
   */
  utilization?: number;
  /** Whether spend reached the provider cap or the total cap. */
  exceeded?: boolean;
}

/** Provider Rate Limits parsed from the provider's latest response headers. */
export interface AiProviderRateLimits {
  /** Request limit of the current window. */
  limitRequests?: number;
  /** Requests left in the current window. */
  remainingRequests?: number;
  /** Raw request-window reset value from the provider header. */
  resetRequests?: string;
  /** Token limit of the current window. */
  limitTokens?: number;
  /** Tokens left in the current window. */
  remainingTokens?: number;
  /** Raw token-window reset value from the provider header. */
  resetTokens?: string;
  /** ISO 8601 timestamp of the most relevant reset (the exhausted window first). */
  resetAt?: string;
  /** Remaining provider credits. */
  remainingCredits?: number;
  /** Remaining account balance in US dollars. */
  balanceUsd?: number;
  /** ISO 8601 timestamp when these limits were captured. */
  updatedAt?: string;
}

/** Availability and telemetry of one configured provider. */
export interface AiProviderStatus {
  /** Provider ID. */
  id: string;
  /** Human-readable provider name. */
  label?: string;
  /** `"ready"`, in a Cooldown, or missing credentials. */
  state: "ready" | "cooldown" | "unconfigured";
  /** ISO 8601 end of the active Cooldown, when `state` is `"cooldown"`. */
  cooldownUntil?: string;
  /** Position of the provider in the Ladder, when it is on the Ladder. */
  ladderIndex?: number;
  /** Usage Ledger totals and budget state. */
  usage?: AiProviderUsage;
  /** Latest Provider Rate Limits. */
  rateLimits?: AiProviderRateLimits;
}

/**
 * Origin of an {@link AiProviderModelOption} shown in Ladder editing UIs.
 *
 * @remarks
 * `"live"`: fetched from live provider discovery. `"stale"`: served from a cached discovery result
 * after a refresh failed. `"catalog"`: taken from the deployment Catalog. `"saved"`: preserved from
 * the principal's saved Route Ladder even when discovery did not return it.
 */
export type AiProviderModelSource = "live" | "stale" | "catalog" | "saved";

/**
 * Non-fatal discovery issue encountered while loading Eligible Models for a provider.
 *
 * @remarks
 * `"unconfigured"`: the provider has no credentials. `"unsupported"`: the provider does not expose
 * live model listing. `"unauthorized"`, `"rate_limited"`, `"timeout"` and `"unavailable"`:
 * sanitized transport or upstream errors from the discovery request.
 */
export type AiProviderModelDiscoveryIssue =
  | "unconfigured"
  | "unsupported"
  | "unauthorized"
  | "rate_limited"
  | "timeout"
  | "unavailable";

/**
 * Editable Route Ladder state included in an {@link AiSettingsSnapshot} when Ladder editing is enabled.
 */
export interface AiLadderState {
  /** Opaque revision token passed back as `expectedRevision` for optimistic concurrency control. */
  revision: string;
  /** Deployment-configured Route Ladder used when no Ladder Override is active. */
  deployment: readonly AiModelOverride[];
  /** Saved principal Ladder Override, or `null` when routing uses the deployment Ladder. */
  saved: readonly AiModelOverride[] | null;
  /** Whether the saved Ladder Override is no longer valid against the current deployment policy. */
  invalid: boolean;
}

/**
 * Request payload for saving or clearing a principal Ladder Override.
 */
export interface AiLadderWrite {
  /** Revision token from the last {@link AiLadderState} read, used to reject stale writes. */
  expectedRevision: string;
  /** Ordered Route Ladder to save, or `null` to reset back to the deployment Ladder. */
  routes: readonly AiModelOverride[] | null;
}

/**
 * Eligible Model entry returned by provider model discovery for Ladder editing UIs.
 */
export interface AiProviderModelOption extends AiCatalogModel {
  /** Origin of this model entry. */
  source: AiProviderModelSource;
}

/**
 * Eligible Model list and discovery metadata for a single configured provider.
 */
export interface AiProviderModels {
  /** Provider ID the model list belongs to. */
  provider: string;
  /** Eligible Models available for selection on this provider. */
  models: readonly AiProviderModelOption[];
  /** Discovery issues encountered while building `models`, empty when live discovery succeeded. */
  issues: readonly AiProviderModelDiscoveryIssue[];
  /** ISO 8601 timestamp of the latest discovery attempt, or `null` when never checked. */
  checkedAt: string | null;
}

/**
 * Client for editing the Route Ladder and querying Eligible Models per provider.
 */
export interface AiLadderClient {
  /** Saves or clears the Ladder Override and resolves to the updated {@link AiSettingsSnapshot}. */
  save(input: AiLadderWrite, signal?: AbortSignal): Promise<AiSettingsSnapshot>;
  /** Loads Eligible Models for `provider`; `signal` cancels the request. */
  models(provider: string, signal?: AbortSignal): Promise<AiProviderModels>;
  /** Refreshes live model discovery for `provider` and resolves to the updated {@link AiProviderModels}. */
  refreshModels(provider: string, signal?: AbortSignal): Promise<AiProviderModels>;
}

/**
 * AI Settings Snapshot: the serializable state that AI Settings UIs render.
 *
 * @remarks
 * Built on the server from the Router status and catalog; it never contains credentials. When the
 * server enables Ladder editing, `ladderSettings` exposes the deployment and saved Route Ladder
 * state.
 */
export interface AiSettingsSnapshot {
  /** Whether routing follows a Model Override or the default Ladder. */
  source: "override" | "defaults";
  /** Route chat requests currently use, or `null` when no route is available. */
  effective: AiModelOverride | null;
  /** Availability of the effective route, or the pinned route when unavailable. */
  effectiveStatus?: Pick<AiProviderStatus, "state" | "cooldownUntil">;
  /** Active Model Override, or `null` when routing uses defaults. */
  override: AiModelOverride | null;
  /** Provider IDs in fallback order. */
  ladder: string[];
  /** Status of every configured provider. */
  providers: AiProviderStatus[];
  /** Allowlisted models the user may select. */
  catalog: AiCatalogModel[];
  /** Curated Quick Picks. */
  quickPicks: AiQuickPick[];
  /** Optional Route Ladder state when the server exposes Ladder editing. */
  ladderSettings?: AiLadderState;
  /** ISO 8601 time the snapshot was built. */
  updatedAt: string;
}

/**
 * AI Settings Client: reads, saves and resets the Model Override from the browser.
 *
 * @remarks
 * Implemented by `trpcAiSettingsClient` from `@pelen/kit/rpc`, or by your own code; accepted by
 * `createAiSettings` and `AiSettingsPanel` in `@pelen/kit/ui`. Each method resolves to a fresh
 * {@link AiSettingsSnapshot}. Clients that support Ladder editing also expose the optional
 * `ladder` sub-client.
 */
export interface AiSettingsClient {
  /** Loads the current snapshot; `signal` cancels the request. */
  get(signal?: AbortSignal): Promise<AiSettingsSnapshot>;
  /** Saves `override` (`null` clears it) and resolves to the updated snapshot. */
  save(override: AiModelOverride | null, signal?: AbortSignal): Promise<AiSettingsSnapshot>;
  /** Clears the Model Override and resolves to the updated snapshot. */
  reset(signal?: AbortSignal): Promise<AiSettingsSnapshot>;
  /** Optional {@link AiLadderClient} for editing the Route Ladder and listing Eligible Models. */
  ladder?: AiLadderClient;
}

const CHAT_ERROR_CODE_SET: ReadonlySet<string> = new Set(CHAT_ERROR_CODES);

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isOptionalString(v: unknown): boolean {
  return v === undefined || typeof v === "string";
}

function isChatRouteInfo(v: unknown): v is ChatRouteInfo {
  return isRecord(v) && typeof v.provider === "string" && typeof v.model === "string";
}

/**
 * Checks whether an untrusted value is a well-formed {@link ChatUsage} object.
 *
 * Every present token count and estimated USD cost must be a finite non-negative number,
 * and `costIncomplete` must be a boolean when present.
 *
 * @param v - Value to check.
 * @returns `true` when `v` is a valid {@link ChatUsage}.
 * @example
 * ```ts
 * import { isChatUsage } from "@pelen/kit/chat";
 *
 * const value: unknown = { inputTokens: 120, outputTokens: 30, estimatedCostUsd: 0.002 };
 * if (isChatUsage(value)) {
 *   console.log(value.estimatedCostUsd);
 * }
 * ```
 */
export function isChatUsage(v: unknown): v is ChatUsage {
  return (
    isRecord(v) &&
    isOptionalNonNegativeNumber(v.inputTokens) &&
    isOptionalNonNegativeNumber(v.outputTokens) &&
    isOptionalNonNegativeNumber(v.totalTokens) &&
    isOptionalNonNegativeNumber(v.cachedInputTokens) &&
    isOptionalNonNegativeNumber(v.estimatedCostUsd) &&
    (v.costIncomplete === undefined || typeof v.costIncomplete === "boolean")
  );
}

function isChatFinishReason(v: unknown): v is ChatFinishReason {
  return v === "stop" || v === "length" || v === "tool_limit";
}

function isMediaKind(v: unknown): v is MediaKind {
  return v === "image" || v === "video" || v === "audio";
}

function isOptionalNonNegativeNumber(v: unknown): boolean {
  return v === undefined || (typeof v === "number" && Number.isFinite(v) && v >= 0);
}

function isOptionalMediaMeta(v: unknown): boolean {
  if (v === undefined) {
    return true;
  }
  if (!isRecord(v)) {
    return false;
  }
  for (const value of Object.values(v)) {
    if (typeof value !== "string" && !(typeof value === "number" && Number.isFinite(value))) {
      return false;
    }
  }
  return true;
}

function isMediaPart(v: unknown): v is MediaPart {
  if (!isRecord(v)) {
    return false;
  }
  if (v.type !== "media" || !isMediaKind(v.kind) || typeof v.url !== "string") {
    return false;
  }
  if (safeMediaUrl(v.url) === null) {
    return false;
  }
  if (v.poster !== undefined && (typeof v.poster !== "string" || safeMediaUrl(v.poster) === null)) {
    return false;
  }
  return (
    isOptionalString(v.id) &&
    isOptionalString(v.alt) &&
    isOptionalString(v.title) &&
    isOptionalString(v.mimeType) &&
    isOptionalNonNegativeNumber(v.width) &&
    isOptionalNonNegativeNumber(v.height) &&
    isOptionalNonNegativeNumber(v.durationSec) &&
    isOptionalMediaMeta(v.meta)
  );
}

/**
 * Checks whether an untrusted value is a well-formed {@link ChatEvent}.
 *
 * Requires an own enumerable `type` data property and checks Media Part URLs with
 * {@link safeMediaUrl}. For `custom`, the own enumerable `part` data property must
 * pass {@link isCustomPart}. Use {@link parseChatEvent} to obtain a canonical copy
 * of a Custom Part event from JSON. Other event kinds can read properties directly,
 * so getters can throw. The guard does not validate application-specific tool arguments or results.
 *
 * @param v - Value to check, usually parsed SSE `data`.
 * @returns `true` when `v` is a valid Chat Event.
 * @example
 * ```ts
 * import { isChatEvent } from "@pelen/kit/chat";
 *
 * const value: unknown = JSON.parse('{"type":"delta","text":"Hi"}');
 * if (isChatEvent(value) && value.type === "delta") {
 *   console.log(value.text);
 * }
 * ```
 */
export function isChatEvent(v: unknown): v is ChatEvent {
  if (!isRecord(v)) {
    return false;
  }

  let typeDescriptor: PropertyDescriptor | undefined;
  try {
    typeDescriptor = Object.getOwnPropertyDescriptor(v, "type");
  } catch {
    return false;
  }
  if (!typeDescriptor?.enumerable || !Object.hasOwn(typeDescriptor, "value")) {
    return false;
  }

  const eventType = typeDescriptor.value;
  if (typeof eventType !== "string") {
    return false;
  }

  switch (eventType) {
    case "session":
      return typeof v.sessionId === "string" && typeof v.messageId === "string";
    case "status":
      return typeof v.phase === "string" && isOptionalString(v.label);
    case "delta":
    case "reasoning":
      return typeof v.text === "string";
    case "tool_call":
      return (
        typeof v.id === "string" &&
        typeof v.name === "string" &&
        Object.hasOwn(v, "args") &&
        isOptionalString(v.activityLabel)
      );
    case "tool_result":
      return (
        typeof v.id === "string" &&
        typeof v.ok === "boolean" &&
        isOptionalString(v.summary)
      );
    case "media":
      return isMediaPart(v.media);
    case "custom": {
      try {
        const partDescriptor = Object.getOwnPropertyDescriptor(v, "part");
        if (!partDescriptor?.enumerable || !Object.hasOwn(partDescriptor, "value")) {
          return false;
        }
        return isCustomPart(partDescriptor.value);
      } catch {
        return false;
      }
    }
    case "done":
      return (
        isChatFinishReason(v.finishReason) &&
        (v.route === undefined || isChatRouteInfo(v.route)) &&
        (v.usage === undefined || isChatUsage(v.usage))
      );
    case "aborted":
      return true;
    case "error":
      return (
        typeof v.code === "string" &&
        CHAT_ERROR_CODE_SET.has(v.code) &&
        typeof v.message === "string" &&
        typeof v.retryable === "boolean"
      );
    default:
      return false;
  }
}
