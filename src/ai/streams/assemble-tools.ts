import { PelenError } from "../errors.js";
import type {
  GeminiToolCallMetadata,
  StreamEvent,
  ToolCall,
  ToolCallProviderMetadata,
} from "../types.js";

export type ToolCallDelta = Extract<StreamEvent, { type: "tool-call-delta" }> & {
  readonly providerMetadata?: ToolCallProviderMetadata;
};

export interface ToolCallAssembler {
  push(delta: ToolCallDelta): void;
  finish(): readonly ToolCall[];
}

interface PendingToolCall {
  id: string;
  name: string;
  arguments: string;
  providerMetadata?: ToolCallProviderMetadata;
}

function mergeProviderMetadata(
  existing: ToolCallProviderMetadata | undefined,
  incoming: ToolCallProviderMetadata | undefined,
): ToolCallProviderMetadata | undefined {
  if (incoming === undefined) {
    return existing;
  }

  const incomingGemini = incoming.gemini;
  if (incomingGemini === undefined) {
    return existing;
  }

  const existingGemini = existing?.gemini;
  const mergedGemini: GeminiToolCallMetadata = {
    ...(existingGemini?.wireId !== undefined ? { wireId: existingGemini.wireId } : {}),
    ...(existingGemini?.thoughtSignature !== undefined
      ? { thoughtSignature: existingGemini.thoughtSignature }
      : {}),
    ...(incomingGemini.wireId !== undefined ? { wireId: incomingGemini.wireId } : {}),
    ...(incomingGemini.thoughtSignature !== undefined
      ? { thoughtSignature: incomingGemini.thoughtSignature }
      : {}),
  };

  if (Object.keys(mergedGemini).length === 0) {
    return existing;
  }

  return { gemini: mergedGemini };
}

function cloneProviderMetadata(
  metadata: ToolCallProviderMetadata,
): ToolCallProviderMetadata {
  return {
    ...(metadata.gemini !== undefined ? { gemini: { ...metadata.gemini } } : {}),
  };
}

export function createToolCallAssembler(): ToolCallAssembler {
  const entries = new Map<number, PendingToolCall>();
  let invalid = false;

  return {
    push(delta: ToolCallDelta): void {
      if (!Number.isInteger(delta.index) || delta.index < 0) {
        invalid = true;
        return;
      }

      const index = delta.index === 0 ? 0 : delta.index;
      let entry = entries.get(index);
      if (entry === undefined) {
        entry = { id: "", name: "", arguments: "" };
        entries.set(index, entry);
      }

      if (delta.id !== undefined && delta.id.length > 0) {
        if (entry.id.length === 0) {
          entry.id = delta.id;
        } else if (entry.id !== delta.id) {
          invalid = true;
        }
      }

      if (delta.name !== undefined) {
        entry.name += delta.name;
      }

      if (delta.argumentsDelta !== undefined) {
        entry.arguments += delta.argumentsDelta;
      }

      if (delta.providerMetadata !== undefined) {
        entry.providerMetadata = mergeProviderMetadata(
          entry.providerMetadata,
          delta.providerMetadata,
        );
      }
    },

    finish(): readonly ToolCall[] {
      if (invalid) {
        throw new PelenError("invalid_output");
      }

      const sorted = [...entries.entries()].sort(([a], [b]) => a - b);
      const seenIds = new Set<string>();
      const result: ToolCall[] = [];

      for (const [, entry] of sorted) {
        if (entry.id.trim().length === 0 || entry.name.trim().length === 0) {
          throw new PelenError("invalid_output");
        }

        if (seenIds.has(entry.id)) {
          throw new PelenError("invalid_output");
        }
        seenIds.add(entry.id);

        result.push({
          id: entry.id,
          name: entry.name,
          arguments: entry.arguments,
          ...(entry.providerMetadata !== undefined
            ? { providerMetadata: cloneProviderMetadata(entry.providerMetadata) }
            : {}),
        });
      }

      return result;
    },
  };
}
