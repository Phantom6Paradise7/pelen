import { PelenError } from "../errors.js";
import { createReasoningFilter } from "../streams/reasoning.js";
import type {
  Completion,
  FinishReason,
  GeminiToolCallMetadata,
  Route,
  StreamEvent,
  ToolCall,
  ToolCallProviderMetadata,
  TransportRequest,
  Usage,
} from "../types.js";

const CONTENT_FILTER_FINISH_REASONS = new Set([
  "SAFETY",
  "RECITATION",
  "BLOCKLIST",
  "PROHIBITED_CONTENT",
  "SPII",
  "IMAGE_SAFETY",
  "IMAGE_PROHIBITED_CONTENT",
  "IMAGE_RECITATION",
  "MODEL_ARMOR",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function nonNegativeInteger(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    return undefined;
  }
  return value === 0 ? 0 : value;
}

export function normalizeGeminiUsage(value: unknown): Usage | undefined {
  if (!isRecord(value)) {
    return undefined;
  }

  const inputTokens = nonNegativeInteger(value.promptTokenCount);
  const candidatesTokens = nonNegativeInteger(value.candidatesTokenCount);
  const reasoningTokens = nonNegativeInteger(value.thoughtsTokenCount);
  const cachedInputTokens = nonNegativeInteger(value.cachedContentTokenCount);
  const rawTotalTokens = nonNegativeInteger(value.totalTokenCount);

  const outputTokens =
    candidatesTokens !== undefined || reasoningTokens !== undefined
      ? (candidatesTokens ?? 0) + (reasoningTokens ?? 0)
      : undefined;

  const totalTokens =
    rawTotalTokens ??
    (inputTokens !== undefined && outputTokens !== undefined
      ? inputTokens + outputTokens
      : undefined);

  const usage: Usage = {
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(totalTokens !== undefined ? { totalTokens } : {}),
    ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
    ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
  };

  return Object.keys(usage).length > 0 ? usage : undefined;
}

export function normalizeGeminiFinishReason(
  value: unknown,
  hasCalls: boolean,
): FinishReason {
  if (typeof value !== "string") {
    return "unknown";
  }

  const normalized = value.trim();
  if (normalized === "STOP") {
    return hasCalls ? "tool_calls" : "stop";
  }
  if (normalized === "MAX_TOKENS") {
    return "length";
  }
  if (CONTENT_FILTER_FINISH_REASONS.has(normalized)) {
    return "content_filter";
  }
  return "unknown";
}

export interface GeminiNormalizedEnd {
  readonly events: readonly StreamEvent[];
  readonly finishReason: FinishReason;
  readonly usage?: Usage;
  readonly toolCalls: readonly ToolCall[];
  readonly hasTerminalSignal: boolean;
  readonly sawCandidate: boolean;
  readonly promptBlocked: boolean;
}

export interface GeminiStreamNormalizer {
  pushFrame(payload: unknown): readonly StreamEvent[];
  finish(): GeminiNormalizedEnd;
}

export function createGeminiStreamNormalizer(
  route: Route,
  reasoningMode: "preserve" | "strip" = "preserve",
): GeminiStreamNormalizer {
  const routeCopy: Route = { provider: route.provider, model: route.model };
  const reasoningFilter = createReasoningFilter(reasoningMode);
  const seenCallIds = new Set<string>();
  const toolCalls: ToolCall[] = [];

  let nextCallIndex = 0;
  let hasUsableTextOrCalls = false;
  let sawCandidate = false;
  let promptBlocked = false;
  let rawFinishReason: string | undefined;
  let usage: Usage | undefined;

  function appendReasoningEvents(
    target: StreamEvent[],
    events: ReturnType<typeof reasoningFilter.pushText>,
  ): void {
    for (const event of events) {
      if (event.type === "text-delta" && event.text.length > 0) {
        hasUsableTextOrCalls = true;
      }
      target.push(event);
    }
  }

  return {
    pushFrame(payload: unknown): readonly StreamEvent[] {
      if (!isRecord(payload)) {
        throw new PelenError("invalid_output", { route: routeCopy });
      }

      if (payload.usageMetadata !== undefined) {
        const normalizedUsage = normalizeGeminiUsage(payload.usageMetadata);
        if (normalizedUsage !== undefined) {
          usage = normalizedUsage;
        }
      }

      if (
        isRecord(payload.promptFeedback) &&
        nonEmptyString(payload.promptFeedback.blockReason) !== undefined
      ) {
        promptBlocked = true;
      }

      if (payload.candidates === undefined) {
        return [];
      }

      if (!Array.isArray(payload.candidates)) {
        throw new PelenError("invalid_output", { route: routeCopy });
      }

      if (payload.candidates.length === 0) {
        return [];
      }

      sawCandidate = true;
      const candidate = payload.candidates[0];
      if (!isRecord(candidate)) {
        throw new PelenError("invalid_output", { route: routeCopy });
      }

      const candidateFinishReason = nonEmptyString(candidate.finishReason);
      if (candidateFinishReason !== undefined) {
        rawFinishReason = candidateFinishReason;
      }

      const events: StreamEvent[] = [];

      if (candidate.content === undefined) {
        return events;
      }

      if (!isRecord(candidate.content)) {
        throw new PelenError("invalid_output", { route: routeCopy });
      }

      if (candidate.content.parts === undefined) {
        return events;
      }

      if (!Array.isArray(candidate.content.parts)) {
        throw new PelenError("invalid_output", { route: routeCopy });
      }

      for (const part of candidate.content.parts) {
        if (!isRecord(part)) {
          continue;
        }

        if (part.thought === true) {
          if (typeof part.text === "string" && part.text.length > 0) {
            appendReasoningEvents(events, reasoningFilter.pushReasoning(part.text));
          }
          continue;
        }

        if (typeof part.text === "string" && part.text.length > 0) {
          appendReasoningEvents(events, reasoningFilter.endReasoning());
          appendReasoningEvents(events, reasoningFilter.pushText(part.text));
        }

        if (part.functionCall !== undefined) {
          appendReasoningEvents(events, reasoningFilter.endReasoning());

          if (!isRecord(part.functionCall)) {
            throw new PelenError("invalid_output", { route: routeCopy });
          }

          const name = nonEmptyString(part.functionCall.name);
          if (name === undefined) {
            throw new PelenError("invalid_output", { route: routeCopy });
          }

          let argsObj: Record<string, unknown>;
          if (part.functionCall.args === undefined) {
            argsObj = {};
          } else if (isRecord(part.functionCall.args)) {
            argsObj = part.functionCall.args;
          } else {
            throw new PelenError("invalid_output", { route: routeCopy });
          }

          let serializedArgs: string;
          try {
            serializedArgs = JSON.stringify(argsObj);
          } catch {
            throw new PelenError("invalid_output", { route: routeCopy });
          }

          const rawId = part.functionCall.id;
          if (rawId !== undefined && typeof rawId !== "string") {
            throw new PelenError("invalid_output", { route: routeCopy });
          }

          const wireId = nonEmptyString(rawId);
          const callIndex = nextCallIndex;
          nextCallIndex += 1;
          const callId = wireId ?? `gemini-call-${callIndex}`;

          if (seenCallIds.has(callId)) {
            throw new PelenError("invalid_output", { route: routeCopy });
          }
          seenCallIds.add(callId);

          const thoughtSignature = nonEmptyString(part.thoughtSignature);
          const geminiMeta: GeminiToolCallMetadata = {
            ...(wireId !== undefined ? { wireId } : {}),
            ...(thoughtSignature !== undefined ? { thoughtSignature } : {}),
          };
          const providerMetadata: ToolCallProviderMetadata | undefined =
            Object.keys(geminiMeta).length > 0 ? { gemini: geminiMeta } : undefined;

          const toolCall: ToolCall = {
            id: callId,
            name,
            arguments: serializedArgs,
            ...(providerMetadata !== undefined ? { providerMetadata } : {}),
          };

          toolCalls.push(toolCall);
          hasUsableTextOrCalls = true;

          events.push({
            type: "tool-call-delta",
            index: callIndex,
            id: callId,
            name,
            argumentsDelta: serializedArgs,
          });
          events.push({
            type: "tool-call",
            toolCall,
          });
        }
      }

      return events;
    },

    finish(): GeminiNormalizedEnd {
      const flushEvents: StreamEvent[] = [];
      appendReasoningEvents(flushEvents, reasoningFilter.finish());

      if (rawFinishReason === "MALFORMED_FUNCTION_CALL" && !hasUsableTextOrCalls) {
        throw new PelenError("invalid_output", { route: routeCopy });
      }

      let finishReason: FinishReason;
      if (rawFinishReason !== undefined) {
        finishReason = normalizeGeminiFinishReason(rawFinishReason, toolCalls.length > 0);
      } else if (promptBlocked) {
        finishReason = "content_filter";
      } else {
        finishReason = "unknown";
      }

      const hasTerminalSignal = rawFinishReason !== undefined || promptBlocked;

      return {
        events: flushEvents,
        finishReason,
        ...(usage !== undefined ? { usage } : {}),
        toolCalls: [...toolCalls],
        hasTerminalSignal,
        sawCandidate,
        promptBlocked,
      };
    },
  };
}

export function normalizeGeminiCompletion(
  value: unknown,
  input: TransportRequest,
): Completion {
  const routeCopy: Route = {
    provider: input.route.provider,
    model: input.route.model,
  };

  const normalizer = createGeminiStreamNormalizer(
    routeCopy,
    input.request.reasoning ?? "preserve",
  );

  const textChunks: string[] = [];
  const reasoningChunks: string[] = [];

  const collect = (events: readonly StreamEvent[]): void => {
    for (const event of events) {
      if (event.type === "text-delta") {
        textChunks.push(event.text);
      } else if (event.type === "reasoning-delta") {
        reasoningChunks.push(event.text);
      }
    }
  };

  collect(normalizer.pushFrame(value));
  const end = normalizer.finish();
  collect(end.events);

  if (!end.sawCandidate && !end.promptBlocked) {
    throw new PelenError("invalid_output", { route: routeCopy });
  }

  const reasoning = reasoningChunks.join("");

  return {
    route: routeCopy,
    text: textChunks.join(""),
    ...(reasoning.length > 0 ? { reasoning } : {}),
    toolCalls: end.toolCalls,
    finishReason: end.finishReason,
    ...(end.usage !== undefined ? { usage: end.usage } : {}),
  };
}
