import { PelenError, markNonResponseFormatCapabilityError } from "../errors.js";
import type {
  ContentPart,
  ModelCapabilities,
  Route,
  ToolChoice,
  ToolDefinition,
  TransportRequest,
} from "../types.js";

const MODELS_PREFIX = "models/";
const UNSAFE_MODEL_CHARS_RE = /[/?#\\\s]/;

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

interface GeminiTextPart {
  text: string;
}

interface GeminiInlineDataPart {
  inlineData: {
    mimeType: string;
    data: string;
  };
}

interface GeminiFileDataPart {
  fileData: {
    fileUri: string;
    mimeType?: string;
  };
}

interface GeminiFunctionCallPart {
  functionCall: {
    name: string;
    args: Record<string, unknown>;
    id?: string;
  };
  thoughtSignature?: string;
}

interface GeminiFunctionResponsePart {
  functionResponse: {
    name: string;
    id?: string;
    response: Record<string, unknown>;
  };
}

type GeminiWirePart =
  | GeminiTextPart
  | GeminiInlineDataPart
  | GeminiFileDataPart
  | GeminiFunctionCallPart
  | GeminiFunctionResponsePart;

interface GeminiWireContent {
  role: "user" | "model";
  parts: GeminiWirePart[];
}

export interface GeminiRequestBody {
  [key: string]: unknown;
  contents: GeminiWireContent[];
  systemInstruction?: { parts: GeminiTextPart[] };
  tools?: Record<string, unknown>[];
  toolConfig?: Record<string, unknown>;
  generationConfig?: Record<string, unknown>;
}

interface PendingAssistantCall {
  readonly id: string;
  readonly name: string;
  readonly order: number;
  readonly wireId?: string;
}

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

function parsePlainJsonObject(raw: string): Record<string, unknown> | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
  return isRecord(parsed) ? parsed : undefined;
}

function parseToolCallArgs(raw: string, route: Route): Record<string, unknown> {
  const parsed = parsePlainJsonObject(raw);
  if (parsed === undefined) {
    throw new PelenError("invalid_request", { route });
  }
  return parsed;
}

function toWirePart(
  part: ContentPart,
  route: Route,
  capabilities: ModelCapabilities | undefined,
): GeminiWirePart {
  switch (part.type) {
    case "text":
      return { text: part.text };

    case "image": {
      if (capabilities?.images === false) {
        throw markNonResponseFormatCapabilityError(
          new PelenError("unsupported_capability", { route }),
        );
      }

      if (part.source.type === "base64") {
        if (part.source.data.trim().length === 0) {
          throw new PelenError("invalid_request", { route });
        }
        const mimeType =
          part.mediaType !== undefined ? part.mediaType.trim() : "image/jpeg";
        if (mimeType.length === 0) {
          throw new PelenError("invalid_request", { route });
        }
        return {
          inlineData: {
            mimeType,
            data: part.source.data,
          },
        };
      }

      if (part.source.url.trim().length === 0) {
        throw new PelenError("invalid_request", { route });
      }
      if (part.mediaType !== undefined) {
        const mimeType = part.mediaType.trim();
        if (mimeType.length === 0) {
          throw new PelenError("invalid_request", { route });
        }
        return {
          fileData: {
            fileUri: part.source.url,
            mimeType,
          },
        };
      }
      return {
        fileData: {
          fileUri: part.source.url,
        },
      };
    }

    case "file": {
      if (capabilities?.files === false) {
        throw markNonResponseFormatCapabilityError(
          new PelenError("unsupported_capability", { route }),
        );
      }

      const mimeType = part.mediaType.trim();
      if (mimeType.length === 0) {
        throw new PelenError("invalid_request", { route });
      }

      if (part.source.type === "base64") {
        if (part.source.data.trim().length === 0) {
          throw new PelenError("invalid_request", { route });
        }
        return {
          inlineData: {
            mimeType,
            data: part.source.data,
          },
        };
      }

      if (part.source.url.trim().length === 0) {
        throw new PelenError("invalid_request", { route });
      }
      return {
        fileData: {
          mimeType,
          fileUri: part.source.url,
        },
      };
    }
  }
}

function toTextOnlyString(parts: readonly ContentPart[], route: Route): string {
  const chunks: string[] = [];
  for (const part of parts) {
    if (part.type !== "text") {
      throw markNonResponseFormatCapabilityError(
        new PelenError("unsupported_capability", { route }),
      );
    }
    chunks.push(part.text);
  }
  return chunks.join("");
}

function toSystemTextParts(
  content: string | readonly ContentPart[],
  route: Route,
): GeminiTextPart[] {
  if (typeof content === "string") {
    return [{ text: content }];
  }
  const parts: GeminiTextPart[] = [];
  for (const part of content) {
    if (part.type !== "text") {
      throw markNonResponseFormatCapabilityError(
        new PelenError("unsupported_capability", { route }),
      );
    }
    parts.push({ text: part.text });
  }
  return parts;
}

function toToolResponsePayload(
  content: string | readonly ContentPart[],
  isError: boolean | undefined,
  route: Route,
): Record<string, unknown> {
  const text =
    typeof content === "string" ? content : toTextOnlyString(content, route);
  const parsedObject = parsePlainJsonObject(text);

  if (isError === true) {
    return { error: parsedObject ?? text };
  }

  return parsedObject ?? { result: text };
}

function toWireTools(tools: readonly ToolDefinition[]): Record<string, unknown>[] {
  return [
    {
      functionDeclarations: tools.map((tool) => ({
        name: tool.name,
        ...(tool.description !== undefined ? { description: tool.description } : {}),
        parametersJsonSchema: tool.inputSchema,
      })),
    },
  ];
}

function toWireToolConfig(
  choice: ToolChoice,
  tools: readonly ToolDefinition[] | undefined,
  route: Route,
): Record<string, unknown> {
  const declaredNames = new Set((tools ?? []).map((tool) => tool.name));

  if (typeof choice === "string") {
    switch (choice) {
      case "auto":
        return { functionCallingConfig: { mode: "AUTO" } };
      case "none":
        return { functionCallingConfig: { mode: "NONE" } };
      case "required":
        if (declaredNames.size === 0) {
          throw new PelenError("invalid_request", { route });
        }
        return { functionCallingConfig: { mode: "ANY" } };
    }
  }

  if (!declaredNames.has(choice.name)) {
    throw new PelenError("invalid_request", { route });
  }

  return {
    functionCallingConfig: {
      mode: "ANY",
      allowedFunctionNames: [choice.name],
    },
  };
}

export function normalizeGeminiModelId(model: string, route?: Route): string {
  const normalized = model.startsWith(MODELS_PREFIX)
    ? model.slice(MODELS_PREFIX.length)
    : model;

  if (
    normalized.length === 0 ||
    normalized.includes("..") ||
    UNSAFE_MODEL_CHARS_RE.test(normalized) ||
    hasControlChar(normalized)
  ) {
    throw new PelenError("invalid_request", route !== undefined ? { route } : undefined);
  }

  return normalized;
}

export function buildGeminiRequest(
  input: TransportRequest,
  capabilities?: ModelCapabilities,
): GeminiRequestBody {
  const { route, request } = input;

  if (
    request.tools !== undefined &&
    request.tools.length > 0 &&
    capabilities?.tools === false
  ) {
    throw markNonResponseFormatCapabilityError(
      new PelenError("unsupported_capability", { route }),
    );
  }

  const systemParts: GeminiTextPart[] = [];
  const contents: GeminiWireContent[] = [];

  let pendingCalls: Map<string, PendingAssistantCall> | undefined;
  let collectedToolResponses: Map<number, GeminiFunctionResponsePart> | undefined;
  let seenToolCallIds: Set<string> | undefined;

  const flushToolResponses = (): void => {
    if (collectedToolResponses !== undefined && collectedToolResponses.size > 0) {
      const orderedParts = [...collectedToolResponses.entries()]
        .sort(([a], [b]) => a - b)
        .map(([, part]) => part);
      contents.push({ role: "user", parts: orderedParts });
    }
    pendingCalls = undefined;
    collectedToolResponses = undefined;
    seenToolCallIds = undefined;
  };

  for (const message of request.messages) {
    switch (message.role) {
      case "system": {
        systemParts.push(...toSystemTextParts(message.content, route));
        break;
      }

      case "user": {
        flushToolResponses();
        const parts: GeminiWirePart[] =
          typeof message.content === "string"
            ? [{ text: message.content }]
            : message.content.map((part) => toWirePart(part, route, capabilities));
        contents.push({ role: "user", parts });
        break;
      }

      case "assistant": {
        flushToolResponses();
        const parts: GeminiWirePart[] = [];

        if (typeof message.content === "string") {
          if (message.content.length > 0) {
            parts.push({ text: message.content });
          }
        } else if (message.content !== undefined) {
          for (const part of message.content) {
            parts.push(toWirePart(part, route, capabilities));
          }
        }

        if (message.toolCalls !== undefined && message.toolCalls.length > 0) {
          const nextPending = new Map<string, PendingAssistantCall>();
          for (let index = 0; index < message.toolCalls.length; index += 1) {
            const call = message.toolCalls[index];
            if (call === undefined) {
              continue;
            }

            const callId = nonEmptyString(call.id);
            const callName = nonEmptyString(call.name);
            if (callId === undefined || callName === undefined || nextPending.has(call.id)) {
              throw new PelenError("invalid_request", { route });
            }

            const args = parseToolCallArgs(call.arguments, route);
            const geminiMeta = call.providerMetadata?.gemini;
            const wireId = nonEmptyString(geminiMeta?.wireId);
            const thoughtSignature = nonEmptyString(geminiMeta?.thoughtSignature);

            parts.push({
              functionCall: {
                name: call.name,
                args,
                ...(wireId !== undefined ? { id: wireId } : {}),
              },
              ...(thoughtSignature !== undefined ? { thoughtSignature } : {}),
            });

            nextPending.set(call.id, {
              id: call.id,
              name: call.name,
              order: index,
              ...(wireId !== undefined ? { wireId } : {}),
            });
          }

          pendingCalls = nextPending;
          collectedToolResponses = new Map();
          seenToolCallIds = new Set();
        }

        if (parts.length === 0 && typeof message.content === "string") {
          parts.push({ text: message.content });
        }

        contents.push({ role: "model", parts });
        break;
      }

      case "tool": {
        const matchedCall = pendingCalls?.get(message.toolCallId);
        if (
          matchedCall === undefined ||
          collectedToolResponses === undefined ||
          seenToolCallIds === undefined ||
          seenToolCallIds.has(message.toolCallId)
        ) {
          throw new PelenError("invalid_request", { route });
        }

        seenToolCallIds.add(message.toolCallId);

        const responsePayload = toToolResponsePayload(
          message.content,
          message.isError,
          route,
        );

        collectedToolResponses.set(matchedCall.order, {
          functionResponse: {
            name: matchedCall.name,
            ...(matchedCall.wireId !== undefined ? { id: matchedCall.wireId } : {}),
            response: responsePayload,
          },
        });
        break;
      }
    }
  }

  flushToolResponses();

  const generationConfig: Record<string, unknown> = {};
  if (request.maxTokens !== undefined) {
    generationConfig.maxOutputTokens = request.maxTokens;
  }
  if (request.temperature !== undefined && capabilities?.temperature !== false) {
    generationConfig.temperature = request.temperature;
  }
  if (request.responseFormat !== undefined) {
    switch (request.responseFormat.type) {
      case "text":
        break;
      case "json_object":
        if (capabilities?.jsonObject === false) {
          throw new PelenError("unsupported_capability", { route });
        }
        generationConfig.responseMimeType = "application/json";
        break;
      case "json_schema":
        if (capabilities?.jsonSchema === false) {
          throw new PelenError("unsupported_capability", { route });
        }
        generationConfig.responseMimeType = "application/json";
        generationConfig.responseJsonSchema = request.responseFormat.schema;
        break;
    }
  }

  const tools =
    request.tools !== undefined && request.tools.length > 0
      ? toWireTools(request.tools)
      : undefined;
  const toolConfig =
    request.toolChoice !== undefined
      ? toWireToolConfig(request.toolChoice, request.tools, route)
      : undefined;

  return {
    contents,
    ...(systemParts.length > 0 ? { systemInstruction: { parts: systemParts } } : {}),
    ...(tools !== undefined ? { tools } : {}),
    ...(toolConfig !== undefined ? { toolConfig } : {}),
    ...(Object.keys(generationConfig).length > 0 ? { generationConfig } : {}),
  };
}
