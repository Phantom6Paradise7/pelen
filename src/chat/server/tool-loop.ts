import {
  runOutputGuardrails,
  runToolGuardrails,
  type OutputGuardrail,
  type ToolGuardrail,
} from "../../ai/agents/guardrails.js";
import { isToolMediaResult } from "../../ai/tools/define-tool.js";
import type { Route, RouteLadder, Router, ToolCallProviderMetadata } from "../../ai/types.js";
import type {
  ChatEvent,
  ChatFinishReason,
  ChatRouteInfo,
  ChatUsage,
  MediaPart,
} from "../protocol.js";
import { createOutputStreamPipeline, sanitizeToolMediaParts } from "./agent-adapter.js";
import { createCustomPartEmitter } from "./custom-emitter.js";
import { isToolCustomResult, toolCustomResult } from "./custom-result.js";
import { sanitizeChatError } from "./error-map.js";
import {
  defaultRouterStreamAdapter,
  streamRouterTurnInternal,
  type ChatModelTurn,
  type RouterStreamAdapter,
  type RouterStreamInput,
} from "./router-adapter.js";
import type { ChatTool, EmitCustomPart, StoredChatMessage, StoredToolCall } from "./types.js";

/**
 * Options for {@link runToolLoop}.
 *
 * @typeParam Ctx - Request context passed to tools and guardrails.
 */
export interface RunToolLoopOptions<Ctx> {
  /** Router that serves every model turn. */
  router: Router;
  /** Router Stream Adapter that streams each model turn; defaults to {@link defaultRouterStreamAdapter}. */
  adapter?: RouterStreamAdapter;
  /** Request context passed to tools and guardrails. */
  ctx: Ctx;
  /** Conversation history, ending with the user message being answered. */
  messages: readonly StoredChatMessage[];
  /**
   * System prompt prepended to every model turn.
   * @default undefined — no system message is sent.
   */
  system?: string;
  /**
   * Tools the model may call.
   * @default [] — the model is offered no tools.
   */
  tools?: readonly ChatTool<Ctx>[];
  /**
   * Tool guardrails executed before and after each tool invocation.
   * @default [] — tool calls run unguarded.
   */
  toolGuardrails?: readonly ToolGuardrail<Ctx>[];
  /**
   * Output Guardrails transform streamed answer chunks when all support streaming.
   * Otherwise the loop checks the full answer before sending text. Reasoning streams separately.
   * @default [] — assistant text streams unchanged.
   */
  outputGuardrails?: readonly OutputGuardrail<Ctx>[];
  /**
   * Pinned Route for every model turn.
   * @default undefined — the Router walks its configured Routes.
   */
  route?: Route;
  /**
   * Route Ladder used for automatic routing in every model turn.
   * @default undefined — automatic routing uses the deployment Ladder.
   */
  ladder?: RouteLadder;
  /**
   * Maximum tool-execution rounds before stopping with `finishReason: "tool_limit"`; must be a
   * non-negative integer.
   * @default 5
   */
  maxToolSteps?: number;
  /** Cancellation signal passed to the stream adapter and tools. Pending calls must cooperate. */
  signal: AbortSignal;
  /**
   * Called for every Chat Event the loop produces, including live and returned Custom Parts.
   * @param event - Text, reasoning, status, tool, media, Custom Part or output Guardrail error event.
   */
  emit(event: ChatEvent): void;
  /** Called to mint ids for produced assistant and tool messages. */
  newId(): string;
  /** Clock used for `createdAt` timestamps; defaults to `Date.now`. */
  now?: () => number;
  /**
   * Id for the first produced assistant message (e.g. the `session` event's `messageId`).
   * @default undefined — the id is minted with {@link RunToolLoopOptions.newId}.
   */
  assistantMessageId?: string;
  /**
   * Caller-owned sink receiving produced messages as soon as they are final.
   *
   * When the adapter aborts, the loop saves available streamed answer text, reasoning and
   * pending media here. Text withheld for output Guardrails is excluded.
   * @default undefined — a fresh array is used and returned as {@link ToolLoopResult.produced}.
   */
  produced?: StoredChatMessage[];
}

/** Outcome of a completed {@link runToolLoop} run. */
export interface ToolLoopResult {
  /** Assistant and `role: "tool"` messages produced by the run, in order. */
  produced: StoredChatMessage[];
  /** Why the loop stopped: `"stop"`, `"length"` or `"tool_limit"`. */
  finishReason: ChatFinishReason;
  /** Most recent route reported by the stream adapter. */
  route?: ChatRouteInfo;
  /** Token usage summed across all model turns. */
  usage?: ChatUsage;
  /** Set when an output guardrail blocked the assistant reply. */
  blocked?: boolean;
}

const DEFAULT_MAX_TOOL_STEPS = 5;
const SUMMARY_MAX_CHARS = 200;
const TOOL_FAILED = "Tool execution failed";
const TOOL_BLOCKED = "Tool execution blocked";

/** Throws `RangeError` unless `value` is a non-negative integer (rejects `Infinity`, `NaN`, negatives). */
function assertMaxToolSteps(value: number): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new RangeError("maxToolSteps must be a non-negative integer");
  }
}

function abortError(): Error {
  return new DOMException("The operation was aborted.", "AbortError");
}

/**
 * Checks whether a thrown value is an abort error (any object whose `name` is `"AbortError"`).
 *
 * @param err - Value caught from a rejected promise or `catch` block.
 * @returns `true` when `err` is an abort error, otherwise `false`.
 * @example
 * ```ts
 * import { isAbortError } from "@pelen/kit/chat/server";
 *
 * const controller = new AbortController();
 * controller.abort();
 * try {
 *   await fetch("https://example.com", { signal: controller.signal });
 * } catch (err) {
 *   if (!isAbortError(err)) throw err;
 * }
 * ```
 */
export function isAbortError(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { name?: unknown }).name === "AbortError";
}

function truncate(text: string, max = SUMMARY_MAX_CHARS): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function stringify(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  try {
    return JSON.stringify(value) ?? "null";
  } catch {
    return "[unserializable result]";
  }
}

function addUsage(total: ChatUsage | undefined, next: ChatUsage | undefined): ChatUsage | undefined {
  if (next === undefined) {
    return total;
  }
  const sum: ChatUsage = { ...total };
  for (const key of ["inputTokens", "outputTokens", "totalTokens"] as const) {
    const value = next[key];
    if (value !== undefined) {
      sum[key] = (sum[key] ?? 0) + value;
    }
  }
  return sum;
}

function finishReasonOf(turn: ChatModelTurn): ChatFinishReason {
  return turn.finish === "length" ? "length" : "stop";
}

/**
 * Runs the bounded Tool Loop over a Router.
 *
 * Each round streams a model turn, executes the requested tools, appends the assistant
 * tool-call and `role: "tool"` messages, and re-invokes the model until it answers without
 * tools or {@link RunToolLoopOptions.maxToolSteps} rounds have run. Consecutive chunks of the
 * same kind (text or reasoning) coalesce until the next microtask or an earlier flush.
 *
 * Tools can publish live updates during execution with `emitCustomPart`, or return
 * {@link toolCustomResult} to wait for the after-tool Guardrails. All tools share
 * the same Custom Part ID limit across rounds. Standalone calls send these events
 * to `emit`. The Chat Engine builds the stored display snapshot separately.
 *
 * @typeParam Ctx - Request context passed to tools and guardrails.
 * @param o - Router, history, tools, guardrails and the event sink.
 * @returns Resolves to the produced messages, finish reason, serving route and summed usage.
 * @remarks Server-only building block behind {@link createChatEngine}. Rejects with a `RangeError` when
 * `maxToolSteps` is not a non-negative integer. Cancellation is cooperative. The loop
 * checks the signal between calls and raises an `AbortError` DOMException on detection.
 * An adapter's own `AbortError` propagates unchanged. Other adapter failures propagate
 * unless cancellation takes precedence. Map Router errors with {@link toChatError}.
 *
 * A thrown or rejected `execute` produces a failed `tool_result` with a fixed message.
 * Guardrail and activity label callbacks can reject the loop by throwing. An output
 * Guardrail block emits `error` and resolves with `blocked: true`. Tool arguments are
 * emitted before tool Guardrails run. Tool block reasons and fallback summaries
 * derived from model-facing results can reach clients. Keep those values client-safe.
 * @example
 * ```ts
 * import { runToolLoop } from "@pelen/kit/chat/server";
 * import type { Router } from "@pelen/kit/ai";
 * import { randomUUID } from "node:crypto";
 *
 * declare const router: Router;
 *
 * const result = await runToolLoop({
 *   router,
 *   ctx: undefined,
 *   messages: [{ id: "m1", role: "user", content: "Hello!", createdAt: Date.now() }],
 *   system: "You are a concise assistant.",
 *   maxToolSteps: 3,
 *   signal: AbortSignal.timeout(60_000),
 *   emit: (event) => console.log(event.type),
 *   newId: randomUUID,
 * });
 * console.log(result.finishReason, result.produced.length);
 * ```
 */
export async function runToolLoop<Ctx>(o: RunToolLoopOptions<Ctx>): Promise<ToolLoopResult> {
  return runToolLoopInternal(o);
}

/**
 * Internal Tool Loop implementation supporting a turn-scoped custom part emitter bridge.
 *
 * @internal
 */
export async function runToolLoopInternal<Ctx>(
  o: RunToolLoopOptions<Ctx>,
  turn?: { emitCustomPart: EmitCustomPart; setDisplayFlush(flush: () => void): void },
): Promise<ToolLoopResult> {
  const maxToolSteps = o.maxToolSteps ?? DEFAULT_MAX_TOOL_STEPS;
  assertMaxToolSteps(maxToolSteps);
  const adapter = o.adapter ?? defaultRouterStreamAdapter;
  const useDefaultAdapter = adapter === defaultRouterStreamAdapter;
  const replayMetadata = new Map<
    StoredChatMessage,
    readonly (ToolCallProviderMetadata | undefined)[]
  >();
  const tools = o.tools ?? [];
  const toolGuardrails = o.toolGuardrails ?? [];
  const outputGuardrails = o.outputGuardrails ?? [];
  const byName = new Map(tools.map((t) => [t.name, t]));
  const now = o.now ?? Date.now;
  const produced = o.produced ?? [];
  const history: StoredChatMessage[] = [...o.messages];
  const pendingMedia: MediaPart[] = [];
  let pendingAssistantId = o.assistantMessageId;
  let usage: ChatUsage | undefined;
  let route: ChatRouteInfo | undefined;
  let rounds = 0;

  let pending: { type: "delta" | "reasoning"; text: string } | null = null;
  let flushScheduled = false;
  const flush = (): void => {
    if (pending !== null) {
      const event = pending;
      pending = null;
      o.emit({ type: event.type, text: event.text });
    }
  };
  let open = true;
  const turnEmit =
    turn?.emitCustomPart ??
    createCustomPartEmitter(
      () => open && !o.signal.aborted,
      (event) => {
        o.emit(event);
      },
      flush,
    );
  turn?.setDisplayFlush(flush);
  const push = (type: "delta" | "reasoning", text: string): void => {
    if (text.length === 0) {
      return;
    }
    if (pending !== null && pending.type !== type) {
      flush();
    }
    if (pending === null) {
      pending = { type, text: "" };
    }
    pending.text += text;
    if (!flushScheduled) {
      flushScheduled = true;
      queueMicrotask(() => {
        flushScheduled = false;
        flush();
      });
    }
  };

  const assistantId = (): string => {
    const id = pendingAssistantId ?? o.newId();
    pendingAssistantId = undefined;
    return id;
  };

  const assistant = (
    text: string,
    reasoning: string,
    toolCalls?: StoredToolCall[],
    media?: readonly MediaPart[],
  ): StoredChatMessage => ({
    id: assistantId(),
    role: "assistant",
    content: text,
    createdAt: now(),
    ...(reasoning.length > 0 ? { reasoning } : {}),
    ...(toolCalls !== undefined && toolCalls.length > 0 ? { toolCalls } : {}),
    ...(media !== undefined && media.length > 0 ? { media: [...media] } : {}),
  });

  const pushPartial = (text: string, reasoning: string): void => {
    const media = pendingMedia.length > 0 ? pendingMedia.splice(0) : undefined;
    if (text.length > 0 || reasoning.length > 0 || media !== undefined) {
      produced.push(assistant(text, reasoning, undefined, media));
    }
  };

  const result = (finishReason: ChatFinishReason, blocked?: boolean): ToolLoopResult => ({
    produced,
    finishReason,
    ...(route !== undefined ? { route } : {}),
    ...(usage !== undefined ? { usage } : {}),
    ...(blocked === true ? { blocked: true } : {}),
  });

  try {
    while (true) {
      const streamPipeline = createOutputStreamPipeline(outputGuardrails, o.ctx);
      let sawTextChunk = false;
      let streamedText = "";
      let reasoning = "";
      let turn: ChatModelTurn;
      let turnToolCallMetadata: readonly (ToolCallProviderMetadata | undefined)[] | undefined;
      try {
        if (o.signal.aborted) {
          throw abortError();
        }
        const streamInput: RouterStreamInput = {
          router: o.router,
          messages: [...history],
          ...(o.system !== undefined ? { system: o.system } : {}),
          tools,
          ...(o.route !== undefined ? { route: o.route } : {}),
          ...(o.ladder !== undefined ? { ladder: o.ladder } : {}),
          signal: o.signal,
          onText: (chunk) => {
            if (chunk.length > 0) {
              sawTextChunk = true;
            }
            if (!streamPipeline.canStreamDirectly) {
              return;
            }
            const transformed = streamPipeline.push(chunk);
            if (transformed.length > 0) {
              streamedText += transformed;
              push("delta", transformed);
            }
          },
          onReasoning: (chunk) => {
            reasoning += chunk;
            push("reasoning", chunk);
          },
        };
        if (useDefaultAdapter) {
          const streamed = await streamRouterTurnInternal(streamInput, replayMetadata);
          turn = streamed.turn;
          turnToolCallMetadata = streamed.toolCallMetadata;
        } else {
          turn = await adapter(streamInput);
        }
        if (streamPipeline.canStreamDirectly) {
          const tail = streamPipeline.flush();
          if (tail.length > 0) {
            streamedText += tail;
            push("delta", tail);
          }
        }
      } catch (err) {
        flush();
        if (isAbortError(err) || o.signal.aborted) {
          pushPartial(streamPipeline.canStreamDirectly ? streamedText : "", reasoning);
          throw isAbortError(err) ? err : abortError();
        }
        throw err;
      }
      flush();

      usage = addUsage(usage, turn.usage);
      if (turn.route !== undefined) {
        route = { provider: turn.route.provider, model: turn.route.model };
      }

      const streamedDirectly = streamPipeline.canStreamDirectly && sawTextChunk;
      let finalText =
        streamedDirectly && outputGuardrails.length > 0 ? streamedText : turn.text;
      if (outputGuardrails.length > 0 && !streamedDirectly && finalText.length > 0) {
        const verdict = await runOutputGuardrails(outputGuardrails, finalText, o.ctx);
        if (verdict.action === "block") {
          const safeErr = sanitizeChatError({
            code: "bad_output",
            message: verdict.reason,
            retryable: false,
          });
          o.emit({ type: "error", ...safeErr });
          return result("stop", true);
        }
        if (verdict.action === "transform") {
          finalText = verdict.value;
        }
      }
      if (!streamedDirectly && finalText.length > 0) {
        o.emit({ type: "delta", text: finalText });
      }

      if (turn.toolCalls.length === 0) {
        pushPartial(finalText, turn.reasoning);
        return result(finishReasonOf(turn));
      }
      if (rounds >= maxToolSteps) {
        pushPartial(finalText, turn.reasoning);
        return result("tool_limit");
      }

      const toolMessages: StoredChatMessage[] = [];
      for (const call of turn.toolCalls) {
        if (o.signal.aborted) {
          pushPartial(finalText, turn.reasoning);
          throw abortError();
        }
        const tool = byName.get(call.name);
        const activityLabel = tool?.resolveActivityLabel?.(call.args);
        o.emit({
          type: "tool_call",
          id: call.id,
          name: call.name,
          args: call.args,
          ...(activityLabel !== undefined ? { activityLabel } : {}),
        });
        if (activityLabel !== undefined) {
          o.emit({ type: "status", phase: "tool", label: activityLabel });
        }

        let ok = false;
        let summary: string;
        let content: string;
        let effectiveArgs = call.args;
        let blockedBefore = false;

        if (toolGuardrails.length > 0) {
          const beforeVerdict = await runToolGuardrails(
            toolGuardrails,
            { name: call.name, phase: "before", args: effectiveArgs },
            o.ctx,
          );
          if (beforeVerdict.action === "block") {
            blockedBefore = true;
            summary = truncate(beforeVerdict.reason || TOOL_BLOCKED);
            content = summary;
          } else if (beforeVerdict.action === "transform") {
            effectiveArgs = beforeVerdict.value.args;
          }
        }

        if (blockedBefore) {
          // Blocked by beforeTool guardrail; skip execution.
        } else if (tool === undefined) {
          summary = truncate(`Unknown tool: ${call.name}`);
          content = summary;
        } else {
          let active = true;
          const emitCustomPart: EmitCustomPart = (part) => {
            if (!active || o.signal.aborted) {
              return false;
            }
            return turnEmit(part);
          };
          let executed = false;
          let rawValue: unknown;
          try {
            const maybeResult = tool.execute(effectiveArgs, {
              ctx: o.ctx,
              signal: o.signal,
              toolCallId: call.id,
              emitCustomPart,
            });
            const thenFn =
              (typeof maybeResult === "object" && maybeResult !== null) ||
              typeof maybeResult === "function"
                ? (maybeResult as { then?: unknown }).then
                : undefined;
            if (typeof thenFn === "function") {
              rawValue = await new Promise<unknown>((resolve, reject) => {
                try {
                  (
                    thenFn as (
                      onFulfilled: (value: unknown) => void,
                      onRejected: (reason?: unknown) => void,
                    ) => unknown
                  ).call(
                    maybeResult,
                    (value) => {
                      active = false;
                      resolve(value);
                    },
                    (reason) => {
                      active = false;
                      reject(reason);
                    },
                  );
                } catch (err) {
                  active = false;
                  reject(err);
                }
              });
            } else {
              active = false;
              rawValue = maybeResult;
            }
            executed = true;
          } catch {
            // Never surface tool error messages: they may contain secrets.
            summary = TOOL_FAILED;
            content = TOOL_FAILED;
          } finally {
            active = false;
          }

          if (executed) {
            const customResult = isToolCustomResult(rawValue) ? rawValue : undefined;
            const inner = customResult === undefined ? rawValue : customResult.data;
            const mediaResult = isToolMediaResult(inner) ? inner : undefined;
            let llmPayload: unknown = mediaResult === undefined ? inner : mediaResult.data;
            const validMedia = mediaResult !== undefined ? sanitizeToolMediaParts(mediaResult.media) : [];

            let blockedAfter = false;
            let transformedAfter = false;
            if (toolGuardrails.length > 0) {
              const afterVerdict = await runToolGuardrails(
                toolGuardrails,
                { name: call.name, phase: "after", args: effectiveArgs, result: llmPayload },
                o.ctx,
              );
              if (afterVerdict.action === "block") {
                blockedAfter = true;
                summary = truncate(afterVerdict.reason || TOOL_BLOCKED);
                content = summary;
              } else if (afterVerdict.action === "transform") {
                transformedAfter = true;
                llmPayload = afterVerdict.value.result;
              }
            }

            if (!blockedAfter) {
              ok = true;
              content = stringify(llmPayload);
              for (const media of validMedia) {
                o.emit({ type: "media", media });
                pendingMedia.push(media);
              }
              if (customResult !== undefined) {
                for (const part of customResult.parts) {
                  if (o.signal.aborted) {
                    break;
                  }
                  turnEmit(part);
                }
              }
              const customSummary =
                !transformedAfter && customResult !== undefined ? customResult.summary : undefined;
              let summarized: string | undefined;
              if (typeof customSummary !== "string") {
                const transformedInner =
                  mediaResult !== undefined ? { ...mediaResult, data: llmPayload } : llmPayload;
                const summaryInput = transformedAfter
                  ? customResult !== undefined
                    ? toolCustomResult(transformedInner, customResult.parts)
                    : transformedInner
                  : rawValue;
                try {
                  summarized = tool.summarize?.(summaryInput);
                } catch {
                  summarized = undefined;
                }
              }
              const mediaSummary =
                !transformedAfter && mediaResult !== undefined ? mediaResult.summary : undefined;
              summary = truncate(
                typeof customSummary === "string"
                  ? customSummary
                  : typeof summarized === "string"
                    ? summarized
                    : typeof mediaSummary === "string"
                      ? mediaSummary
                      : content,
              );
            }
          }
        }

        o.emit({ type: "tool_result", id: call.id, ok, summary: summary! });
        toolMessages.push({
          id: o.newId(),
          role: "tool",
          content: content!,
          createdAt: now(),
          toolCallId: call.id,
          toolName: call.name,
          ok,
        });
      }

      if (o.signal.aborted) {
        pushPartial(finalText, turn.reasoning);
        throw abortError();
      }

      const assistantMessage = assistant(finalText, turn.reasoning, turn.toolCalls);
      if (
        turnToolCallMetadata !== undefined &&
        turnToolCallMetadata.some((metadata) => metadata !== undefined)
      ) {
        replayMetadata.set(assistantMessage, turnToolCallMetadata);
      }
      const step = [assistantMessage, ...toolMessages];
      produced.push(...step);
      history.push(...step);
      rounds += 1;
      if (rounds >= maxToolSteps) {
        if (pendingMedia.length > 0) {
          produced.push(assistant("", "", undefined, pendingMedia.splice(0)));
        }
        return result("tool_limit");
      }
    }
  } catch (err) {
    if (pendingMedia.length > 0 && !o.signal.aborted && !isAbortError(err)) {
      pushPartial("", "");
    }
    throw err;
  } finally {
    open = false;
    turn?.setDisplayFlush(() => {});
  }
}
