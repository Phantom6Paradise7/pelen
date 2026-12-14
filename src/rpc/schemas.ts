import { z } from "zod";
import {
  MAX_ATTACHMENT_DATA_IMAGE_URL_LEN,
  safeAttachmentUrl,
} from "../chat/attachment-url.js";
import {
  MAX_CUSTOM_PARTS_PER_MESSAGE,
  parseCustomPart,
  safeMediaUrl,
  type AiCatalogModel,
  type AiLadderState,
  type AiLadderWrite,
  type AiModelOverride,
  type AiProviderModelDiscoveryIssue,
  type AiProviderModelOption,
  type AiProviderModels,
  type AiProviderModelSource,
  type AiProviderRateLimits,
  type AiProviderStatus,
  type AiProviderUsage,
  type AiQuickPick,
  type AiSettingsSnapshot,
  type ChatAttachmentRef,
  type ChatEvent,
  type ChatRequest,
  type ChatSessionSummary,
  type ChatUsage,
  type CustomPart,
  type MediaPart,
  type ReasoningPart,
  type StoredChatMessage,
  type TextPart,
  type ToolPart,
  type UiMessage,
  type UiMessagePart,
} from "../chat/index.js";

export { SystemSnapshotSchema, ThemeIdSchema } from "./schemas-system.js";

const MAX_ID_LEN = 200;
const MAX_URL_LEN = 8_192;
const MAX_SHORT_TEXT_LEN = 500;
const MAX_MESSAGE_LEN = 200_000;
const MAX_ATTACHMENTS = 32;

const boundedId = z.string().min(1).max(MAX_ID_LEN);

const safeMediaUrlSchema = z
  .string()
  .min(1)
  .max(MAX_URL_LEN)
  .refine((value) => safeMediaUrl(value) !== null, {
    message: "Invalid or unsafe media URL.",
  });

/** Zod v4 schema for a {@link MediaPart}, rejecting unsafe media and poster URLs. */
export const MediaPartSchema = z.object({
  type: z.literal("media"),
  id: boundedId.optional(),
  kind: z.enum(["image", "video", "audio"]),
  url: safeMediaUrlSchema,
  alt: z.string().max(2_000).optional(),
  title: z.string().max(MAX_SHORT_TEXT_LEN).optional(),
  mimeType: z.string().max(MAX_ID_LEN).optional(),
  poster: safeMediaUrlSchema.optional(),
  width: z.number().finite().nonnegative().optional(),
  height: z.number().finite().nonnegative().optional(),
  durationSec: z.number().finite().nonnegative().optional(),
  meta: z.record(z.string().max(MAX_ID_LEN), z.union([z.string().max(1_000), z.number().finite()])).optional(),
}) satisfies z.ZodType<MediaPart>;

/**
 * Zod v4 schema for a {@link CustomPart} with the same bounds as the Chat Protocol.
 *
 * Successful parsing returns a new snapshot from {@link parseCustomPart} with extra
 * envelope fields removed. Invalid input produces a custom Zod issue.
 * @example
 * ```ts
 * import { CustomPartSchema } from "@pelen/kit/rpc";
 *
 * const part = CustomPartSchema.safeParse({
 *   type: "custom", id: "job", kind: "app.status", data: "Ready",
 * });
 * ```
 */
export const CustomPartSchema = z.unknown().transform((value, ctx) => {
  const part = parseCustomPart(value);
  if (part === null) {
    ctx.addIssue({ code: "custom", message: "Invalid custom chat part." });
    return z.NEVER;
  }
  return part;
}) satisfies z.ZodType<CustomPart>;

const TextPartSchema = z.object({
  type: z.literal("text"),
  text: z.string(),
}) satisfies z.ZodType<TextPart>;

const ReasoningPartSchema = z.object({
  type: z.literal("reasoning"),
  text: z.string(),
}) satisfies z.ZodType<ReasoningPart>;

const ToolPartSchema = z.object({
  type: z.literal("tool"),
  id: boundedId,
  name: z.string(),
  args: z.unknown(),
  activityLabel: z.string().optional(),
  status: z.enum(["running", "done", "failed"]),
  summary: z.string().optional(),
  result: z.unknown().optional(),
}) satisfies z.ZodType<ToolPart>;

function readOwnEnumerableData(
  value: unknown,
  key: string,
): { ok: true; value: unknown } | { ok: false } {
  if (typeof value !== "object" || value === null) {
    return { ok: false };
  }
  let descriptor: PropertyDescriptor | undefined;
  try {
    if (Array.isArray(value)) {
      return { ok: false };
    }
    descriptor = Object.getOwnPropertyDescriptor(value, key);
  } catch {
    return { ok: false };
  }
  if (!descriptor?.enumerable || !Object.hasOwn(descriptor, "value")) {
    return { ok: false };
  }
  return { ok: true, value: descriptor.value };
}

function parseWithSchema<T>(
  schema: z.ZodType<T>,
  value: unknown,
  ctx: z.RefinementCtx,
): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      ctx.addIssue({
        code: "custom",
        path: issue.path,
        message: issue.message,
      });
    }
    return z.NEVER;
  }
  return parsed.data;
}

/**
 * Zod v4 schema for one {@link UiMessagePart}, selected by its own enumerable `type` data property.
 *
 * Text, reasoning, tool and media parts use their corresponding field checks.
 * Custom Parts use {@link parseCustomPart}. {@link StoredChatMessageSchema} checks
 * Custom Part ID uniqueness across the complete display snapshot.
 */
export const UiMessagePartSchema = z.unknown().transform((value, ctx): UiMessagePart => {
  const partType = readOwnEnumerableData(value, "type");
  if (!partType.ok || typeof partType.value !== "string") {
    ctx.addIssue({ code: "custom", message: "Invalid UI message part." });
    return z.NEVER;
  }
  switch (partType.value) {
    case "custom": {
      const part = parseCustomPart(value);
      if (part === null) {
        ctx.addIssue({ code: "custom", message: "Invalid custom chat part." });
        return z.NEVER;
      }
      return part;
    }
    case "text":
      return parseWithSchema(TextPartSchema, value, ctx);
    case "reasoning":
      return parseWithSchema(ReasoningPartSchema, value, ctx);
    case "tool":
      return parseWithSchema(ToolPartSchema, value, ctx);
    case "media":
      return parseWithSchema(MediaPartSchema, value, ctx);
    default:
      ctx.addIssue({ code: "custom", message: "Unknown UI message part type." });
      return z.NEVER;
  }
}) satisfies z.ZodType<UiMessagePart>;

const displayPartsSchema = z.array(UiMessagePartSchema).superRefine((parts, ctx) => {
  const customIds = new Set<string>();
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index];
    if (part?.type !== "custom") {
      continue;
    }
    if (customIds.has(part.id)) {
      ctx.addIssue({
        code: "custom",
        path: [index, "id"],
        message: `Duplicate custom part id "${part.id}" in displayParts.`,
      });
      continue;
    }
    customIds.add(part.id);
    if (customIds.size > MAX_CUSTOM_PARTS_PER_MESSAGE) {
      ctx.addIssue({
        code: "custom",
        path: [index],
        message: `displayParts may contain at most ${MAX_CUSTOM_PARTS_PER_MESSAGE} custom parts.`,
      });
    }
  }
});

/** Zod v4 schema for a {@link ChatAttachmentRef}, rejecting unsafe or oversized attachment URLs. */
export const ChatAttachmentRefSchema = z
  .object({
    id: boundedId,
    name: z.string().min(1).max(MAX_SHORT_TEXT_LEN),
    mimeType: z.string().min(1).max(MAX_ID_LEN),
    size: z.number().finite().nonnegative(),
    url: z.string().min(1).max(MAX_ATTACHMENT_DATA_IMAGE_URL_LEN).optional(),
  })
  .superRefine((attachment, ctx) => {
    if (
      attachment.url !== undefined &&
      safeAttachmentUrl(attachment.url, attachment.mimeType) === null
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["url"],
        message: "Invalid or unsafe attachment URL.",
      });
    }
  }) satisfies z.ZodType<ChatAttachmentRef>;

/** Zod v4 schema for a {@link ChatRequest} with bounded message length and at most 32 attachments. */
export const ChatRequestSchema = z.object({
  sessionId: boundedId.optional(),
  message: z.object({
    content: z.string().max(MAX_MESSAGE_LEN),
    attachments: z.array(ChatAttachmentRefSchema).max(MAX_ATTACHMENTS).optional(),
  }),
  regenerate: z.boolean().optional(),
  clientMessageId: boundedId.optional(),
}) satisfies z.ZodType<ChatRequest>;

const ChatErrorCodeSchema = z.enum([
  "rate_limited",
  "timeout",
  "unavailable",
  "bad_output",
  "bad_request",
  "unauthorized",
  "internal",
]);

const ChatRouteInfoSchema = z.object({
  provider: z.string().min(1).max(MAX_ID_LEN),
  model: z.string().min(1).max(MAX_ID_LEN),
});

/** Zod v4 schema for a {@link ChatUsage} payload with finite non-negative token counts and estimated cost. */
export const ChatUsageSchema = z.object({
  inputTokens: z.number().finite().nonnegative().optional(),
  outputTokens: z.number().finite().nonnegative().optional(),
  totalTokens: z.number().finite().nonnegative().optional(),
  cachedInputTokens: z.number().finite().nonnegative().optional(),
  estimatedCostUsd: z.number().finite().nonnegative().optional(),
  costIncomplete: z.boolean().optional(),
}) satisfies z.ZodType<ChatUsage>;

const UiMessageErrorSchema = z.object({
  code: ChatErrorCodeSchema,
  message: z.string().max(2_000),
  retryable: z.boolean(),
});

/**
 * Zod v4 schema for a {@link UiMessage}, including content parts, attachments, error details,
 * token usage and route metadata.
 */
export const UiMessageSchema = z.object({
  id: boundedId,
  role: z.enum(["user", "assistant"]),
  parts: displayPartsSchema,
  attachments: z.array(ChatAttachmentRefSchema).max(MAX_ATTACHMENTS).optional(),
  status: z.enum(["streaming", "done", "aborted", "error"]),
  error: UiMessageErrorSchema.optional(),
  createdAt: z.number().finite(),
  usage: ChatUsageSchema.optional(),
  route: ChatRouteInfoSchema.optional(),
}) satisfies z.ZodType<UiMessage> & {
  readonly shape: Record<keyof UiMessage, z.ZodType>;
};

const BuiltInChatEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("session"),
    sessionId: z.string().max(MAX_ID_LEN),
    messageId: z.string().max(MAX_ID_LEN),
  }),
  z.object({
    type: z.literal("status"),
    phase: z.string().max(MAX_ID_LEN),
    label: z.string().max(MAX_SHORT_TEXT_LEN).optional(),
  }),
  z.object({
    type: z.literal("delta"),
    text: z.string(),
  }),
  z.object({
    type: z.literal("reasoning"),
    text: z.string(),
  }),
  z.object({
    type: z.literal("tool_call"),
    id: z.string().max(MAX_ID_LEN),
    name: z.string().max(MAX_ID_LEN),
    args: z.unknown(),
    activityLabel: z.string().max(MAX_SHORT_TEXT_LEN).optional(),
  }),
  z.object({
    type: z.literal("tool_result"),
    id: z.string().max(MAX_ID_LEN),
    ok: z.boolean(),
    summary: z.string().max(2_000).optional(),
    result: z.unknown().optional(),
  }),
  z.object({
    type: z.literal("media"),
    media: MediaPartSchema,
  }),
  z.object({
    type: z.literal("done"),
    finishReason: z.enum(["stop", "length", "tool_limit"]),
    route: ChatRouteInfoSchema.optional(),
    usage: ChatUsageSchema.optional(),
  }),
  z.object({
    type: z.literal("aborted"),
  }),
  z.object({
    type: z.literal("error"),
    code: ChatErrorCodeSchema,
    message: z.string().max(2_000),
    retryable: z.boolean(),
  }),
]);

/**
 * Zod v4 schema for a streamed {@link ChatEvent}, discriminated by an own enumerable `type` data property.
 *
 * A `custom` event must also carry an own enumerable `part` data property. Parsing
 * returns just the event type and a canonical {@link CustomPart} snapshot.
 */
export const ChatEventSchema = z.unknown().transform((value, ctx): ChatEvent => {
  const eventType = readOwnEnumerableData(value, "type");
  if (!eventType.ok || typeof eventType.value !== "string") {
    ctx.addIssue({ code: "custom", message: "Invalid chat event." });
    return z.NEVER;
  }
  if (eventType.value === "custom") {
    const partDescriptor = readOwnEnumerableData(value, "part");
    if (!partDescriptor.ok) {
      ctx.addIssue({ code: "custom", path: ["part"], message: "Invalid custom chat event." });
      return z.NEVER;
    }
    const part = parseCustomPart(partDescriptor.value);
    if (part === null) {
      ctx.addIssue({ code: "custom", path: ["part"], message: "Invalid custom chat part." });
      return z.NEVER;
    }
    return { type: "custom", part };
  }
  return parseWithSchema(BuiltInChatEventSchema, value, ctx);
}) satisfies z.ZodType<ChatEvent>;

/** Zod v4 schema for a {@link ChatSessionSummary}. */
export const ChatSessionSummarySchema = z.object({
  id: boundedId,
  title: z.string().max(MAX_SHORT_TEXT_LEN),
  updatedAt: z.number().finite(),
  messageCount: z.number().int().nonnegative(),
  usage: ChatUsageSchema.optional(),
}) satisfies z.ZodType<ChatSessionSummary>;

const StoredToolCallSchema = z.object({
  id: boundedId,
  name: z.string().min(1).max(MAX_ID_LEN),
  args: z.unknown(),
});

/**
 * Zod v4 schema for a {@link StoredChatMessage}, including tool calls, attachments and media.
 *
 * Each optional `displayParts` snapshot is checked in order with {@link UiMessagePartSchema}.
 * Duplicate Custom Part IDs and more than 64 Custom Parts in a snapshot are rejected.
 */
export const StoredChatMessageSchema = z.object({
  id: boundedId,
  role: z.enum(["user", "assistant", "tool"]),
  content: z.string().max(MAX_MESSAGE_LEN),
  createdAt: z.number().finite(),
  reasoning: z.string().max(MAX_MESSAGE_LEN).optional(),
  toolCalls: z.array(StoredToolCallSchema).optional(),
  toolCallId: boundedId.optional(),
  toolName: z.string().min(1).max(MAX_ID_LEN).optional(),
  ok: z.boolean().optional(),
  clientMessageId: boundedId.optional(),
  attachments: z.array(ChatAttachmentRefSchema).max(MAX_ATTACHMENTS).optional(),
  media: z.array(MediaPartSchema).optional(),
  displayParts: displayPartsSchema.optional(),
  usage: ChatUsageSchema.optional(),
  route: ChatRouteInfoSchema.optional(),
}) satisfies z.ZodType<StoredChatMessage> & {
  readonly shape: Record<keyof StoredChatMessage, z.ZodType>;
};

/** Zod v4 schema for an {@link AiModelOverride} with trimmed, non-empty `provider` and `model`. */
export const AiModelOverrideSchema = z.object({
  provider: z.string().trim().min(1).max(MAX_ID_LEN),
  model: z.string().trim().min(1).max(MAX_ID_LEN),
}) satisfies z.ZodType<AiModelOverride>;

const trimmedLadderId = z
  .string()
  .min(1)
  .max(MAX_ID_LEN)
  .refine((value) => value === value.trim(), {
    message: "Must not have leading or trailing whitespace.",
  });

const StrictLadderRouteSchema = z.strictObject({
  provider: trimmedLadderId,
  model: trimmedLadderId,
});

function hasUniqueProviders(routes: readonly { provider: string }[]): boolean {
  const providers = new Set<string>();
  for (const route of routes) {
    if (providers.has(route.provider)) {
      return false;
    }
    providers.add(route.provider);
  }
  return true;
}

/** Zod v4 schema for an {@link AiProviderModelSource}. */
export const AiProviderModelSourceSchema = z.enum([
  "live",
  "stale",
  "catalog",
  "saved",
]) satisfies z.ZodType<AiProviderModelSource>;

/** Zod v4 schema for an {@link AiProviderModelDiscoveryIssue}. */
export const AiProviderModelDiscoveryIssueSchema = z.enum([
  "unconfigured",
  "unsupported",
  "unauthorized",
  "rate_limited",
  "timeout",
  "unavailable",
]) satisfies z.ZodType<AiProviderModelDiscoveryIssue>;

/** Zod v4 schema for an {@link AiLadderState}. */
export const AiLadderStateSchema = z.object({
  revision: z.string(),
  deployment: z.array(AiModelOverrideSchema).readonly(),
  saved: z.array(AiModelOverrideSchema).readonly().nullable(),
  invalid: z.boolean(),
}) satisfies z.ZodType<AiLadderState, AiLadderState>;

/**
 * Zod v4 schema for an {@link AiLadderWrite} payload with strict keys, trimmed IDs and unique
 * provider entries.
 */
export const AiLadderWriteSchema = z.strictObject({
  expectedRevision: trimmedLadderId,
  routes: z
    .array(StrictLadderRouteSchema)
    .min(1)
    .refine(hasUniqueProviders, {
      message: "Ladder routes must not contain duplicate providers.",
    })
    .readonly()
    .nullable(),
}) satisfies z.ZodType<AiLadderWrite, AiLadderWrite>;

/** Zod v4 schema for the input to provider model discovery procedures. */
export const AiProviderModelsInputSchema = z.strictObject({
  provider: trimmedLadderId,
});

const AiCapabilityTagSchema = z.enum(["vision", "tools", "json"]);

const AiProviderUsageSchema = z.object({
  requests: z.number().finite().nonnegative(),
  inputTokens: z.number().finite().nonnegative(),
  outputTokens: z.number().finite().nonnegative(),
  estimatedCostUsd: z.number().finite().nonnegative(),
  capUsd: z.number().finite().nonnegative().optional(),
  utilization: z.number().finite().nonnegative().optional(),
  exceeded: z.boolean().optional(),
}) satisfies z.ZodType<AiProviderUsage>;

const AiProviderRateLimitsSchema = z.object({
  limitRequests: z.number().finite().optional(),
  remainingRequests: z.number().finite().optional(),
  resetRequests: z.string().max(MAX_ID_LEN).optional(),
  limitTokens: z.number().finite().optional(),
  remainingTokens: z.number().finite().optional(),
  resetTokens: z.string().max(MAX_ID_LEN).optional(),
  resetAt: z.string().max(MAX_ID_LEN).optional(),
  remainingCredits: z.number().finite().optional(),
  balanceUsd: z.number().finite().optional(),
  updatedAt: z.string().max(MAX_ID_LEN).optional(),
}) satisfies z.ZodType<AiProviderRateLimits>;

const AiProviderStatusSchema = z.object({
  id: boundedId,
  label: z.string().max(MAX_SHORT_TEXT_LEN).optional(),
  state: z.enum(["ready", "cooldown", "unconfigured"]),
  cooldownUntil: z.string().max(MAX_ID_LEN).optional(),
  ladderIndex: z.number().int().nonnegative().optional(),
  usage: AiProviderUsageSchema.optional(),
  rateLimits: AiProviderRateLimitsSchema.optional(),
}) satisfies z.ZodType<AiProviderStatus>;

const AiCatalogModelSchema = z.object({
  provider: boundedId,
  model: boundedId,
  label: z.string().max(MAX_SHORT_TEXT_LEN).optional(),
  capabilities: z.array(AiCapabilityTagSchema),
}) satisfies z.ZodType<AiCatalogModel>;

/** Zod v4 schema for an {@link AiProviderModelOption}. */
export const AiProviderModelOptionSchema = AiCatalogModelSchema.extend({
  source: AiProviderModelSourceSchema,
}) satisfies z.ZodType<AiProviderModelOption>;

/** Zod v4 schema for an {@link AiProviderModels} discovery response. */
export const AiProviderModelsSchema = z.object({
  provider: z.string(),
  models: z.array(AiProviderModelOptionSchema).readonly(),
  issues: z.array(AiProviderModelDiscoveryIssueSchema).readonly(),
  checkedAt: z.string().nullable(),
}) satisfies z.ZodType<AiProviderModels, AiProviderModels>;

const AiQuickPickSchema = z.object({
  id: boundedId,
  label: z.string().min(1).max(MAX_SHORT_TEXT_LEN),
  description: z.string().max(MAX_SHORT_TEXT_LEN).optional(),
  provider: boundedId,
  model: boundedId,
  capabilities: z.array(AiCapabilityTagSchema).optional(),
}) satisfies z.ZodType<AiQuickPick>;

/** Zod v4 schema for an {@link AiSettingsSnapshot}. */
export const AiSettingsSnapshotSchema = z.object({
  source: z.enum(["override", "defaults"]),
  effective: AiModelOverrideSchema.nullable(),
  effectiveStatus: z
    .object({
      state: z.enum(["ready", "cooldown", "unconfigured"]),
      cooldownUntil: z.string().max(MAX_ID_LEN).optional(),
    })
    .optional(),
  override: AiModelOverrideSchema.nullable(),
  ladder: z.array(boundedId),
  providers: z.array(AiProviderStatusSchema),
  catalog: z.array(AiCatalogModelSchema),
  quickPicks: z.array(AiQuickPickSchema),
  ladderSettings: AiLadderStateSchema.optional(),
  updatedAt: z.string().max(MAX_ID_LEN),
}) satisfies z.ZodType<AiSettingsSnapshot>;
