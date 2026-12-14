import {
  type CompletionRequest,
  type JsonSchema,
  type Message,
  type ProviderPricingTable,
  type Router,
  type RouterUsage,
  type StandardSchemaV1,
  type StructuredMode,
  type StructuredRequest,
  type StructuredSchema,
  type ZodLikeSchema,
} from "../../ai/index.js";
import {
  isEvalArtifact,
  isEvalTargetToolCall,
  type EvalArtifact,
  type EvalCase,
  type EvalJsonArtifact,
  type EvalModality,
  type EvalTargetDescriptor,
  type EvalTargetOutput,
  type EvalTargetToolCall,
  type EvalUsageMetrics,
} from "../index.js";
import { readTextCapped } from "./body.js";
import { EvalEngineError } from "./errors.js";
import { extractCompletionUsage } from "./usage.js";

/**
 * Per-case context passed to {@link EvalTarget.execute}.
 */
export interface EvalTargetContext {
  /** Aborts when the run is cancelled or deleted, or the case times out. */
  signal: AbortSignal;
  /** Id of the Eval Run being executed. */
  runId: string;
  /** Id of the Eval Dataset the case belongs to. */
  datasetId: string;
  /** Id of the Eval Case being executed. */
  caseId: string;
  /** Zero-based position of the case in the run's case snapshot. */
  caseIndex: number;
  /** Free-form parameters from the run's `config.targetParams`. */
  targetParams?: Record<string, unknown>;
}

/**
 * Execution boundary invoked once per Eval Case during an Eval Run to produce its output.
 *
 * @remarks Build one with {@link createFunctionTarget}, {@link createPassthroughTarget}, {@link createRouterPromptTarget}, {@link createStructuredTarget} or {@link createHttpTarget}, or implement it directly, and register it in {@link CreateEvalEngineOptions.targets}.
 */
export interface EvalTarget {
  /** Public description; `descriptor.id` is the `targetId` that runs reference. */
  readonly descriptor: EvalTargetDescriptor;
  /** Produces the output for one Eval Case; rejecting fails that case. */
  execute(evalCase: EvalCase, ctx: EvalTargetContext): Promise<EvalTargetOutput>;
}

interface BaseTargetOptions {
  /** Target id that Eval Runs reference as `targetId`. */
  id: string;
  /** Human-readable target name. */
  name: string;
  /**
   * Longer description shown in tooling.
   *
   * @default undefined — the descriptor has no description.
   */
  description?: string;
  /**
   * Artifact modalities the target produces.
   *
   * @default undefined — none are listed; router prompt targets list `["text"]` and structured targets `["json", "text"]`.
   */
  modalities?: readonly EvalModality[];
  /**
   * Provider id recorded on the descriptor; router-backed targets also pin requests to it.
   *
   * @default undefined — no provider is recorded and the Router picks one.
   */
  provider?: string;
  /**
   * Model id recorded on the descriptor; router-backed targets also request it.
   *
   * @default undefined — no model is recorded and the Router picks one.
   */
  model?: string;
  /**
   * Free-form metadata copied onto the descriptor.
   *
   * @default undefined — the descriptor has no metadata.
   */
  metadata?: Record<string, unknown>;
}

/**
 * Value returned by a {@link CreateFunctionTargetOptions.execute} callback: an Eval Target output whose `latencyMs` is optional.
 */
export type FunctionTargetOutput = Omit<EvalTargetOutput, "latencyMs"> & {
  /** Measured latency in milliseconds; measured around the callback when omitted. */
  latencyMs?: number;
};

/**
 * Options for {@link createFunctionTarget}.
 */
export interface CreateFunctionTargetOptions extends BaseTargetOptions {
  /** Called once per Eval Case to produce its output. */
  execute: (
    evalCase: EvalCase,
    ctx: EvalTargetContext,
  ) => Promise<FunctionTargetOutput> | FunctionTargetOutput;
}

/**
 * Options for {@link createPassthroughTarget}.
 */
export interface CreatePassthroughTargetOptions {
  /** Target id that Eval Runs reference as `targetId`. */
  id: string;
  /** Human-readable target name. */
  name: string;
  /**
   * Longer description shown in tooling.
   *
   * @default undefined — the descriptor has no description.
   */
  description?: string;
  /**
   * Artifact modalities the captured outputs contain.
   *
   * @default undefined — no modalities are listed.
   */
  modalities?: readonly EvalModality[];
  /**
   * Free-form metadata copied onto the descriptor.
   *
   * @default undefined — the descriptor has no metadata.
   */
  metadata?: Record<string, unknown>;
}

/**
 * Options for {@link createRouterPromptTarget}.
 */
export interface CreateRouterPromptTargetOptions extends BaseTargetOptions {
  /** Router (or any object with `complete` and optional `usage.estimate`) that answers each case. */
  router: Pick<Router, "complete"> & {
    /**
     * Optional Router usage estimator used to price target completions.
     *
     * @default undefined — falls back to explicit `pricing` or `DEFAULT_MODEL_PRICING`.
     */
    readonly usage?: Pick<RouterUsage, "estimate">;
  };
  /**
   * System prompt used when the case input has no `systemPrompt`.
   *
   * @default undefined — no system message is added.
   */
  systemPrompt?: string;
  /**
   * Sampling temperature forwarded to the Router.
   *
   * @default undefined — the provider default applies.
   */
  temperature?: number;
  /**
   * Maximum output tokens forwarded to the Router.
   *
   * @default undefined — the provider default applies.
   */
  maxTokens?: number;
  /**
   * Whether a pinned `provider`/`model` may fall back to other Routes on failure.
   *
   * @default undefined — the Router's own fallback behavior applies.
   */
  fallback?: boolean;
  /**
   * Explicit per-model price table evaluated before `router.usage.estimate` and `DEFAULT_MODEL_PRICING`.
   *
   * @default undefined — falls back to `router.usage.estimate`, then `DEFAULT_MODEL_PRICING`.
   */
  pricing?: ProviderPricingTable;
  /** Called per case to build the request messages instead of the default case-to-messages mapping. */
  buildMessages?: (evalCase: EvalCase, ctx: EvalTargetContext) => Message[];
}

/**
 * Validator accepted by {@link CreateStructuredTargetOptions.schema}: a Standard Schema, a Zod-like schema with `safeParse`, or a parse function.
 */
export type StructuredTargetSchema<T> =
  | StandardSchemaV1<T>
  | ZodLikeSchema<T>
  | ((value: unknown) => T | Promise<T>);

/**
 * Options for {@link createStructuredTarget}.
 *
 * @typeParam T - Type of the validated object.
 */
export interface CreateStructuredTargetOptions<T = unknown> extends BaseTargetOptions {
  /** Router (or any object with `completeObject` and optional `usage.estimate`) that answers each case. */
  router: Pick<Router, "completeObject"> & {
    /**
     * Optional Router usage estimator used to price target completions.
     *
     * @default undefined — falls back to explicit `pricing` or `DEFAULT_MODEL_PRICING`.
     */
    readonly usage?: Pick<RouterUsage, "estimate">;
  };
  /**
   * System prompt used when the case input has no `systemPrompt`.
   *
   * @default undefined — no system message is added.
   */
  systemPrompt?: string;
  /**
   * Sampling temperature forwarded to the Router.
   *
   * @default undefined — the provider default applies.
   */
  temperature?: number;
  /**
   * Maximum output tokens forwarded to the Router.
   *
   * @default undefined — the provider default applies.
   */
  maxTokens?: number;
  /**
   * Whether a pinned `provider`/`model` may fall back to other Routes on failure.
   *
   * @default undefined — the Router's own fallback behavior applies.
   */
  fallback?: boolean;
  /**
   * Explicit per-model price table evaluated before `router.usage.estimate` and `DEFAULT_MODEL_PRICING`.
   *
   * @default undefined — falls back to `router.usage.estimate`, then `DEFAULT_MODEL_PRICING`.
   */
  pricing?: ProviderPricingTable;
  /** Schema name sent to the provider and recorded on the emitted JSON artifact. */
  schemaName: string;
  /** JSON Schema describing the object the model must return. */
  jsonSchema: JsonSchema;
  /**
   * Validator applied to the parsed object; failures count as a failed structured attempt.
   *
   * @default undefined — the parsed object is accepted without validation.
   */
  schema?: StructuredTargetSchema<T>;
  /**
   * Structured Output modes to try, in order.
   *
   * @default undefined — the Router tries every mode.
   */
  modes?: readonly StructuredMode[];
  /** Called per case to build the request messages instead of the default case-to-messages mapping. */
  buildMessages?: (evalCase: EvalCase, ctx: EvalTargetContext) => Message[];
}

/**
 * Options for {@link createHttpTarget}.
 */
export interface CreateHttpTargetOptions extends BaseTargetOptions {
  /** Endpoint that receives one JSON `POST` per case. */
  url: string;
  /**
   * Extra request headers, for example an `authorization` header; `content-type` defaults to `application/json`.
   *
   * @default undefined — only `content-type` is sent.
   */
  headers?: HeadersInit;
  /**
   * Per-request timeout in milliseconds; non-positive values disable it.
   *
   * @default undefined — only the run's case timeout applies.
   */
  timeoutMs?: number;
  /**
   * Maximum response body size in bytes.
   *
   * @default 2_097_152
   */
  maxResponseBytes?: number;
  /** Custom `fetch` implementation. Defaults to `globalThis.fetch`. */
  fetch?: typeof globalThis.fetch;
}

const DEFAULT_MAX_HTTP_RESPONSE_BYTES = 2 * 1024 * 1024;

function buildDescriptor(
  options: BaseTargetOptions,
  defaultModalities?: readonly EvalModality[],
): EvalTargetDescriptor {
  const modalities = options.modalities ?? defaultModalities;
  return {
    id: options.id,
    name: options.name,
    ...(options.description !== undefined ? { description: options.description } : {}),
    ...(modalities !== undefined ? { modalities: [...modalities] } : {}),
    ...(options.provider !== undefined ? { provider: options.provider } : {}),
    ...(options.model !== undefined ? { model: options.model } : {}),
    ...(options.metadata !== undefined ? { metadata: structuredClone(options.metadata) } : {}),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStandardSchema<T>(value: unknown): value is StandardSchemaV1<T> {
  return (
    typeof value === "object" &&
    value !== null &&
    "~standard" in value &&
    typeof (value as { "~standard"?: { validate?: unknown } })["~standard"]?.validate === "function"
  );
}

function isZodLikeSchema<T>(value: unknown): value is ZodLikeSchema<T> {
  return (
    typeof value === "object" &&
    value !== null &&
    "safeParse" in value &&
    typeof (value as { safeParse?: unknown }).safeParse === "function"
  );
}

function buildCaseMessages(evalCase: EvalCase, defaultSystemPrompt?: string): Message[] {
  const messages: Message[] = [];
  const systemPrompt = evalCase.input.systemPrompt ?? defaultSystemPrompt;

  if (evalCase.input.messages && evalCase.input.messages.length > 0) {
    const hasLeadingSystem = evalCase.input.messages[0]?.role === "system";
    if (systemPrompt !== undefined && !hasLeadingSystem) {
      messages.push({ role: "system", content: systemPrompt });
    }
    for (const msg of evalCase.input.messages) {
      if (msg.role === "tool") {
        messages.push({ role: "tool", toolCallId: "eval-tool", content: msg.content });
      } else if (msg.role === "assistant") {
        messages.push({ role: "assistant", content: msg.content });
      } else {
        messages.push({ role: msg.role, content: msg.content });
      }
    }
    if (evalCase.input.prompt !== undefined) {
      messages.push({ role: "user", content: evalCase.input.prompt });
    }
    return messages;
  }

  if (systemPrompt !== undefined) {
    messages.push({ role: "system", content: systemPrompt });
  }
  messages.push({ role: "user", content: evalCase.input.prompt ?? "" });
  return messages;
}

function safeParseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

const TARGET_OUTPUT_KEYS: ReadonlySet<string> = new Set([
  "text",
  "json",
  "artifacts",
  "toolCalls",
  "refused",
  "latencyMs",
  "inputTokens",
  "outputTokens",
  "cachedInputTokens",
  "costUsd",
  "provider",
  "model",
  "metadata",
]);

function isNonNegativeFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function normalizeArtifacts(
  raw: unknown,
  fallback?: readonly EvalArtifact[],
): EvalArtifact[] | undefined {
  if (Array.isArray(raw)) {
    const valid = raw.filter(isEvalArtifact);
    if (valid.length > 0 || raw.length === 0) {
      return structuredClone(valid);
    }
    return fallback ? structuredClone([...fallback]) : undefined;
  }
  return fallback ? structuredClone([...fallback]) : undefined;
}

function normalizeToolCalls(raw: unknown): EvalTargetToolCall[] | undefined {
  if (!Array.isArray(raw)) {
    return undefined;
  }
  const valid = raw.filter(isEvalTargetToolCall);
  if (valid.length === 0 && raw.length > 0) {
    return undefined;
  }
  return structuredClone(valid);
}

function toTargetOutputUsage(usage: EvalUsageMetrics | undefined): {
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
  costUsd?: number;
} {
  if (usage === undefined) {
    return {};
  }
  return {
    ...(usage.inputTokens !== undefined ? { inputTokens: usage.inputTokens } : {}),
    ...(usage.outputTokens !== undefined ? { outputTokens: usage.outputTokens } : {}),
    ...(usage.cachedInputTokens !== undefined
      ? { cachedInputTokens: usage.cachedInputTokens }
      : {}),
    ...(usage.costUsd !== undefined ? { costUsd: usage.costUsd } : {}),
  };
}

function normalizeTargetOutput(
  candidate: Record<string, unknown>,
  fallbackLatencyMs: number,
  fallbackArtifacts?: readonly EvalArtifact[],
): EvalTargetOutput {
  const latencyMs = isNonNegativeFiniteNumber(candidate.latencyMs)
    ? candidate.latencyMs
    : fallbackLatencyMs;

  const artifacts = normalizeArtifacts(candidate.artifacts, fallbackArtifacts);
  const toolCalls = normalizeToolCalls(candidate.toolCalls);

  return {
    ...(typeof candidate.text === "string" ? { text: candidate.text } : {}),
    ...(candidate.json !== undefined ? { json: structuredClone(candidate.json) } : {}),
    ...(artifacts !== undefined ? { artifacts } : {}),
    ...(toolCalls !== undefined ? { toolCalls } : {}),
    ...(typeof candidate.refused === "boolean" ? { refused: candidate.refused } : {}),
    latencyMs,
    ...(isNonNegativeFiniteNumber(candidate.inputTokens)
      ? { inputTokens: candidate.inputTokens }
      : {}),
    ...(isNonNegativeFiniteNumber(candidate.outputTokens)
      ? { outputTokens: candidate.outputTokens }
      : {}),
    ...(isNonNegativeFiniteNumber(candidate.cachedInputTokens)
      ? { cachedInputTokens: candidate.cachedInputTokens }
      : {}),
    ...(isNonNegativeFiniteNumber(candidate.costUsd) ? { costUsd: candidate.costUsd } : {}),
    ...(typeof candidate.provider === "string" ? { provider: candidate.provider } : {}),
    ...(typeof candidate.model === "string" ? { model: candidate.model } : {}),
    ...(isRecord(candidate.metadata) ? { metadata: structuredClone(candidate.metadata) } : {}),
  };
}

function mapUpstreamHttpError(status: number): EvalEngineError {
  if (status === 429) {
    return new EvalEngineError({
      code: "rate_limited",
      status: 429,
      message: "Target HTTP endpoint rate limited the request.",
      retryable: true,
    });
  }
  if (status === 408) {
    return new EvalEngineError({
      code: "timeout",
      status: 504,
      message: "Target HTTP request timed out.",
      retryable: true,
    });
  }
  if (status >= 500) {
    return new EvalEngineError({
      code: "internal",
      status: 502,
      message: "Target HTTP endpoint returned an upstream error.",
      retryable: true,
    });
  }
  return new EvalEngineError({
    code: "internal",
    status: 502,
    message: "Target HTTP endpoint rejected the request.",
    retryable: false,
  });
}

function readResponseTextBounded(response: Response, maxBytes: number): Promise<string> {
  return readTextCapped(
    response,
    maxBytes,
    () =>
      new EvalEngineError({
        code: "payload_too_large",
        status: 413,
        message: `Target HTTP response exceeds maximum allowed size of ${maxBytes} bytes.`,
        retryable: false,
      }),
  );
}

/**
 * Wraps a sync or async function as an Eval Target, measuring `latencyMs` unless the function returns one.
 *
 * @param options - Descriptor fields and the `execute` callback.
 * @returns An {@link EvalTarget} for {@link CreateEvalEngineOptions.targets}.
 * @example
 * ```ts
 * import { createFunctionTarget } from "@pelen/kit/eval/server";
 *
 * declare function answer(prompt: string, signal: AbortSignal): Promise<string>;
 *
 * const target = createFunctionTarget({
 *   id: "support-bot",
 *   name: "Support bot",
 *   modalities: ["text"],
 *   execute: async (evalCase, ctx) => ({
 *     text: await answer(evalCase.input.prompt ?? "", ctx.signal),
 *   }),
 * });
 * ```
 */
export function createFunctionTarget(options: CreateFunctionTargetOptions): EvalTarget {
  const descriptor = buildDescriptor(options);

  return {
    descriptor,
    async execute(evalCase: EvalCase, ctx: EvalTargetContext): Promise<EvalTargetOutput> {
      const start = performance.now();
      const result = await options.execute(evalCase, ctx);
      const elapsed = Math.max(0, Math.round(performance.now() - start));
      return {
        ...result,
        latencyMs: result.latencyMs ?? elapsed,
      };
    },
  };
}

/**
 * Creates an offline Eval Target that returns pre-captured outputs stored on each case instead of calling a model.
 *
 * @param options - Descriptor fields.
 * @returns An {@link EvalTarget} whose output comes from `input.variables.output` and `input.artifacts`.
 * @remarks A string `output` becomes `text`; an object whose keys are all Eval Target output fields is used as the output; any other value becomes `json`. Input artifacts are passed through. Useful for scoring logged production traffic.
 * @example
 * ```ts
 * import { createEvalEngine, createPassthroughTarget } from "@pelen/kit/eval/server";
 *
 * const engine = createEvalEngine({
 *   targets: [createPassthroughTarget({ id: "captured", name: "Captured outputs" })],
 * });
 * const dataset = await engine.createDataset({ name: "Logged answers" });
 * await engine.upsertCases(dataset.id, [
 *   { input: { prompt: "2 + 2?", variables: { output: "4" } }, expected: { text: "4" } },
 * ]);
 * ```
 */
export function createPassthroughTarget(options: CreatePassthroughTargetOptions): EvalTarget {
  const descriptor = buildDescriptor(options);

  return {
    descriptor,
    async execute(evalCase: EvalCase): Promise<EvalTargetOutput> {
      const start = performance.now();
      const rawOutput = evalCase.input.variables?.output;
      const inputArtifacts = evalCase.input.artifacts;
      const elapsed = Math.max(0, Math.round(performance.now() - start));

      if (typeof rawOutput === "string") {
        return {
          text: rawOutput,
          ...(inputArtifacts !== undefined ? { artifacts: structuredClone(inputArtifacts) } : {}),
          latencyMs: elapsed,
        };
      }

      if (isRecord(rawOutput)) {
        const keys = Object.keys(rawOutput);
        const isTargetOutputEnvelope =
          keys.length > 0 && keys.every((key) => TARGET_OUTPUT_KEYS.has(key));
        if (isTargetOutputEnvelope) {
          return normalizeTargetOutput(rawOutput, elapsed, inputArtifacts);
        }
        return {
          json: structuredClone(rawOutput),
          ...(inputArtifacts !== undefined ? { artifacts: structuredClone(inputArtifacts) } : {}),
          latencyMs: elapsed,
        };
      }

      if (rawOutput !== undefined) {
        return {
          json: structuredClone(rawOutput),
          ...(inputArtifacts !== undefined ? { artifacts: structuredClone(inputArtifacts) } : {}),
          latencyMs: elapsed,
        };
      }

      return {
        ...(inputArtifacts !== undefined ? { artifacts: structuredClone(inputArtifacts) } : {}),
        latencyMs: elapsed,
      };
    },
  };
}

/**
 * Creates an Eval Target that answers each case with `Router.complete` and records text, tool calls, tokens, cost and the resolved Route.
 *
 * @param options - Router, prompt settings, pricing and descriptor fields.
 * @returns An {@link EvalTarget} that sends the case prompt, messages and system prompt to the Router.
 * @remarks Tool-call arguments are parsed as JSON when possible, and a `content_filter` finish reason sets `refused: true`. Router errors reject and fail the case; quota and Cooldown handling is the Router's.
 * @example
 * ```ts
 * import type { Router } from "@pelen/kit/ai";
 * import { createRouterPromptTarget } from "@pelen/kit/eval/server";
 *
 * declare const router: Router;
 *
 * const target = createRouterPromptTarget({
 *   id: "support-prompt-v2",
 *   name: "Support prompt v2",
 *   router,
 *   systemPrompt: "Answer in one short paragraph.",
 *   temperature: 0,
 * });
 * ```
 */
export function createRouterPromptTarget(options: CreateRouterPromptTargetOptions): EvalTarget {
  const descriptor = buildDescriptor(options, ["text"]);

  return {
    descriptor,
    async execute(evalCase: EvalCase, ctx: EvalTargetContext): Promise<EvalTargetOutput> {
      const start = performance.now();
      const messages = options.buildMessages
        ? options.buildMessages(evalCase, ctx)
        : buildCaseMessages(evalCase, options.systemPrompt);

      const request: CompletionRequest = {
        messages,
        signal: ctx.signal,
        attribution: {
          scope: "eval",
          tags: {
            role: "target",
            runId: ctx.runId,
            caseId: ctx.caseId,
          },
        },
        ...(options.provider !== undefined ? { provider: options.provider } : {}),
        ...(options.model !== undefined ? { model: options.model } : {}),
        ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
        ...(options.maxTokens !== undefined ? { maxTokens: options.maxTokens } : {}),
        ...(options.fallback !== undefined ? { fallback: options.fallback } : {}),
      };

      const completion = await options.router.complete(request);
      const latencyMs = Math.max(0, Math.round(performance.now() - start));

      const toolCalls: EvalTargetToolCall[] | undefined =
        completion.toolCalls.length > 0
          ? completion.toolCalls.map((tc) => ({
              id: tc.id,
              name: tc.name,
              args: safeParseJson(tc.arguments),
            }))
          : undefined;

      const usage = extractCompletionUsage(completion, {
        ...(options.pricing !== undefined ? { pricing: options.pricing } : {}),
        router: options.router,
      });

      return {
        text: completion.text,
        ...(toolCalls !== undefined ? { toolCalls } : {}),
        ...(completion.finishReason === "content_filter" ? { refused: true } : {}),
        latencyMs,
        ...toTargetOutputUsage(usage),
        provider: completion.route.provider,
        model: completion.route.model,
      };
    },
  };
}

/**
 * Creates an Eval Target that answers each case with `Router.completeObject` and emits the validated object as JSON.
 *
 * @typeParam T - Type of the validated object.
 * @param options - Router, JSON Schema, optional validator, prompt settings and descriptor fields.
 * @returns An {@link EvalTarget} whose output carries `json`, the serialized `text` and a `json` artifact named `schemaName`.
 * @remarks Standard Schema and Zod-like validators are bridged to the Router's structured schema; validation failures reject with an `Error` and fail the case after the Router exhausts its Structured Output modes.
 * @example
 * ```ts
 * import type { Router } from "@pelen/kit/ai";
 * import { createStructuredTarget } from "@pelen/kit/eval/server";
 *
 * declare const router: Router;
 *
 * const target = createStructuredTarget<{ label: string }>({
 *   id: "ticket-classifier",
 *   name: "Ticket classifier",
 *   router,
 *   schemaName: "ticket_label",
 *   jsonSchema: {
 *     type: "object",
 *     properties: { label: { type: "string" } },
 *     required: ["label"],
 *   },
 * });
 * ```
 */
export function createStructuredTarget<T = unknown>(
  options: CreateStructuredTargetOptions<T>,
): EvalTarget {
  const descriptor = buildDescriptor(options, ["json", "text"]);

  const structuredSchema: StructuredSchema<T> = {
    name: options.schemaName,
    jsonSchema: options.jsonSchema,
    async validate(value: unknown): Promise<T> {
      const validator = options.schema;
      if (validator === undefined) {
        return value as T;
      }
      if (typeof validator === "function") {
        return validator(value);
      }
      if (isStandardSchema<T>(validator)) {
        const result = await validator["~standard"].validate(value);
        if ("issues" in result && result.issues !== undefined) {
          const summary =
            result.issues.length > 0
              ? result.issues.map((issue) => issue.message).join("; ")
              : "Validation failed";
          throw new Error(`Schema validation failed for "${options.schemaName}": ${summary}`);
        }
        return result.value;
      }
      if (isZodLikeSchema<T>(validator)) {
        const parsed = validator.safeParse(value);
        if (!parsed.success) {
          throw new Error(`Schema validation failed for "${options.schemaName}".`);
        }
        return parsed.data;
      }
      return value as T;
    },
  };

  return {
    descriptor,
    async execute(evalCase: EvalCase, ctx: EvalTargetContext): Promise<EvalTargetOutput> {
      const start = performance.now();
      const messages = options.buildMessages
        ? options.buildMessages(evalCase, ctx)
        : buildCaseMessages(evalCase, options.systemPrompt);

      const request: StructuredRequest<T> = {
        messages,
        schema: structuredSchema,
        signal: ctx.signal,
        attribution: {
          scope: "eval",
          tags: {
            role: "target",
            runId: ctx.runId,
            caseId: ctx.caseId,
          },
        },
        ...(options.modes !== undefined ? { modes: options.modes } : {}),
        ...(options.provider !== undefined ? { provider: options.provider } : {}),
        ...(options.model !== undefined ? { model: options.model } : {}),
        ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
        ...(options.maxTokens !== undefined ? { maxTokens: options.maxTokens } : {}),
        ...(options.fallback !== undefined ? { fallback: options.fallback } : {}),
      };

      const structured = await options.router.completeObject(request);
      const latencyMs = Math.max(0, Math.round(performance.now() - start));

      const serialized = JSON.stringify(structured.value);
      const jsonArtifact: EvalJsonArtifact = {
        kind: "json",
        value: structured.value,
        schemaName: options.schemaName,
      };

      const { completion } = structured;
      const usage = extractCompletionUsage(completion, {
        ...(options.pricing !== undefined ? { pricing: options.pricing } : {}),
        router: options.router,
      });

      return {
        text: serialized,
        json: structured.value,
        artifacts: [jsonArtifact],
        latencyMs,
        ...toTargetOutputUsage(usage),
        provider: completion.route.provider,
        model: completion.route.model,
      };
    },
  };
}

/**
 * Creates an Eval Target that `POST`s each case as JSON to a remote endpoint and reads an Eval Target output object back.
 *
 * @param options - Endpoint URL, headers, timeout, response size limit and descriptor fields.
 * @returns An {@link EvalTarget} that sends `runId`, `datasetId`, `caseId`, `caseIndex`, `externalId`, `input` and `targetParams`.
 * @throws {@link EvalEngineError} `execute` rejects with code `timeout`, `cancelled`, `rate_limited` (HTTP 429), `payload_too_large`, or `internal` for other non-2xx statuses, network failures and non-object JSON.
 * @remarks Upstream response bodies and statuses are never copied into error messages, so they cannot leak to clients.
 * @example
 * ```ts
 * import { createHttpTarget } from "@pelen/kit/eval/server";
 *
 * const target = createHttpTarget({
 *   id: "staging-api",
 *   name: "Staging API",
 *   url: "https://example.com/eval",
 *   headers: { authorization: `Bearer ${process.env.EVAL_TARGET_TOKEN}` },
 *   timeoutMs: 15_000,
 * });
 * ```
 */
export function createHttpTarget(options: CreateHttpTargetOptions): EvalTarget {
  const descriptor = buildDescriptor(options);
  const fetchFn = options.fetch ?? globalThis.fetch;
  const maxResponseBytes =
    options.maxResponseBytes !== undefined &&
    Number.isFinite(options.maxResponseBytes) &&
    options.maxResponseBytes > 0
      ? Math.floor(options.maxResponseBytes)
      : DEFAULT_MAX_HTTP_RESPONSE_BYTES;

  return {
    descriptor,
    async execute(evalCase: EvalCase, ctx: EvalTargetContext): Promise<EvalTargetOutput> {
      const start = performance.now();
      const controller = new AbortController();
      let timedOut = false;
      let timer: ReturnType<typeof setTimeout> | undefined;

      const clearTimer = () => {
        if (timer !== undefined) {
          clearTimeout(timer);
          timer = undefined;
        }
      };

      const onParentAbort = () => {
        clearTimer();
        controller.abort(ctx.signal.reason ?? new DOMException("Aborted", "AbortError"));
      };

      if (ctx.signal.aborted) {
        onParentAbort();
      } else {
        ctx.signal.addEventListener("abort", onParentAbort, { once: true });
      }

      if (
        !controller.signal.aborted &&
        options.timeoutMs !== undefined &&
        Number.isFinite(options.timeoutMs) &&
        options.timeoutMs > 0
      ) {
        timer = setTimeout(() => {
          if (controller.signal.aborted) {
            return;
          }
          timedOut = true;
          controller.abort(new DOMException("Target HTTP request timed out", "TimeoutError"));
        }, options.timeoutMs);
      }

      try {
        if (ctx.signal.aborted) {
          throw new EvalEngineError({
            code: "cancelled",
            status: 499,
            message: "Target HTTP request was cancelled.",
            retryable: false,
          });
        }

        const headers = new Headers(options.headers);
        if (!headers.has("content-type")) {
          headers.set("content-type", "application/json");
        }

        const payload = {
          runId: ctx.runId,
          datasetId: ctx.datasetId,
          caseId: evalCase.id,
          caseIndex: ctx.caseIndex,
          ...(evalCase.externalId !== undefined ? { externalId: evalCase.externalId } : {}),
          input: evalCase.input,
          ...(ctx.targetParams !== undefined ? { targetParams: ctx.targetParams } : {}),
        };

        let response: Response;
        try {
          response = await fetchFn(options.url, {
            method: "POST",
            headers,
            body: JSON.stringify(payload),
            signal: controller.signal,
          });
        } catch {
          if (timedOut) {
            throw new EvalEngineError({
              code: "timeout",
              status: 504,
              message: "Target HTTP request timed out.",
              retryable: true,
            });
          }
          if (ctx.signal.aborted || controller.signal.aborted) {
            throw new EvalEngineError({
              code: "cancelled",
              status: 499,
              message: "Target HTTP request was cancelled.",
              retryable: false,
            });
          }
          throw new EvalEngineError({
            code: "internal",
            status: 502,
            message: "Target HTTP request failed.",
            retryable: true,
          });
        }

        if (!response.ok) {
          // Never read or surface raw upstream response bodies or statuses in error messages.
          await response.body?.cancel().catch(() => {});
          throw mapUpstreamHttpError(response.status);
        }

        let rawText: string;
        try {
          rawText = await readResponseTextBounded(response, maxResponseBytes);
        } catch (err) {
          if (err instanceof EvalEngineError) {
            throw err;
          }
          if (timedOut) {
            throw new EvalEngineError({
              code: "timeout",
              status: 504,
              message: "Target HTTP request timed out.",
              retryable: true,
            });
          }
          if (ctx.signal.aborted || controller.signal.aborted) {
            throw new EvalEngineError({
              code: "cancelled",
              status: 499,
              message: "Target HTTP request was cancelled.",
              retryable: false,
            });
          }
          throw new EvalEngineError({
            code: "internal",
            status: 502,
            message: "Target HTTP request failed.",
            retryable: true,
          });
        }

        let parsed: unknown;
        try {
          parsed = JSON.parse(rawText);
        } catch {
          throw new EvalEngineError({
            code: "internal",
            status: 502,
            message: "Target HTTP endpoint returned invalid JSON.",
            retryable: false,
          });
        }

        if (!isRecord(parsed)) {
          throw new EvalEngineError({
            code: "internal",
            status: 502,
            message: "Target HTTP endpoint must return a JSON object.",
            retryable: false,
          });
        }

        const elapsed = Math.max(0, Math.round(performance.now() - start));
        return normalizeTargetOutput(parsed, elapsed);
      } finally {
        clearTimer();
        ctx.signal.removeEventListener("abort", onParentAbort);
      }
    },
  };
}
