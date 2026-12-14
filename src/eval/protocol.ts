import type {
  EvalArtifact,
  EvalCaseResult,
  EvalCaseStatus,
  EvalEvent,
  EvalImageArtifact,
  EvalModality,
  EvalRunMetrics,
  EvalScorerKind,
  EvalScorerMetricSummary,
  EvalScorerPanelVote,
  EvalScorerResult,
  EvalTargetOutput,
  EvalTargetToolCall,
  EvalTraceSpan,
  EvalUsageMetrics,
} from "./types.js";

export type { EvalEvent } from "./types.js";

/**
 * Eval Protocol version sent in the {@link EVAL_PROTOCOL_HEADER} header of run streams.
 */
export const EVAL_PROTOCOL_VERSION = 1 as const;
/**
 * Name of the HTTP header (`x-pelen-eval`) that carries the {@link EVAL_PROTOCOL_VERSION} on Eval Protocol requests and responses.
 */
export const EVAL_PROTOCOL_HEADER = "x-pelen-eval";

/**
 * Options for {@link createEvalSSEParser}.
 */
export interface EvalSSEParserOptions {
  /** Called once for every valid Eval Event, in stream order. */
  onEvent: (event: EvalEvent) => void;
  /** Called when a payload is not JSON or not a valid {@link EvalEvent}; the payload is skipped and parsing continues. */
  onError?: (error: Error) => void;
}

/**
 * Incremental Eval Protocol SSE parser created by {@link createEvalSSEParser}.
 */
export interface EvalSSEParser {
  /** Appends a text or UTF-8 byte chunk and dispatches every complete event it contains. */
  feed(chunk: string | Uint8Array): void;
  /** Dispatches a trailing event that the stream ended without a blank line after. */
  flush(): void;
}

const SCORER_KINDS: ReadonlySet<EvalScorerKind> = new Set([
  "exact_match",
  "contains",
  "regex",
  "json_schema",
  "json_field_match",
  "numeric_range",
  "label_match",
  "guardrail_compliance",
  "latency_budget",
  "cost_budget",
  "image_technical",
  "audio_technical",
  "video_transition",
  "llm_judge",
  "judge_panel",
  "custom",
]);

const CASE_STATUSES: ReadonlySet<EvalCaseStatus> = new Set([
  "passed",
  "failed",
  "error",
]);

const ARTIFACT_KINDS: ReadonlySet<EvalModality> = new Set([
  "text",
  "image",
  "audio",
  "video",
  "transition",
  "json",
  "trace",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isNonNegativeNumber(value: unknown): value is number {
  return isFiniteNumber(value) && value >= 0;
}

function isScorerKind(value: unknown): value is EvalScorerKind {
  return typeof value === "string" && SCORER_KINDS.has(value as EvalScorerKind);
}

function isCaseStatus(value: unknown): value is EvalCaseStatus {
  return typeof value === "string" && CASE_STATUSES.has(value as EvalCaseStatus);
}

const TRACE_SPAN_KINDS: ReadonlySet<NonNullable<EvalTraceSpan["kind"]>> = new Set([
  "llm",
  "tool",
  "retrieval",
  "guardrail",
  "custom",
]);

function isEvalTraceSpan(value: unknown): value is EvalTraceSpan {
  if (!isRecord(value) || !isNonEmptyString(value.id) || !isNonEmptyString(value.name)) {
    return false;
  }
  if (value.parentId !== undefined && typeof value.parentId !== "string") {
    return false;
  }
  if (
    value.kind !== undefined &&
    (typeof value.kind !== "string" ||
      !TRACE_SPAN_KINDS.has(value.kind as NonNullable<EvalTraceSpan["kind"]>))
  ) {
    return false;
  }
  if (value.startMs !== undefined && !isNonNegativeNumber(value.startMs)) {
    return false;
  }
  if (value.durationMs !== undefined && !isNonNegativeNumber(value.durationMs)) {
    return false;
  }
  if (value.status !== undefined && value.status !== "ok" && value.status !== "error") {
    return false;
  }
  if (value.error !== undefined && typeof value.error !== "string") {
    return false;
  }
  if (value.attributes !== undefined && !isRecord(value.attributes)) {
    return false;
  }
  return true;
}

function isImageArtifact(value: unknown): value is EvalImageArtifact {
  return isRecord(value) && value.kind === "image" && typeof value.url === "string";
}

/**
 * Checks whether a value is a structurally valid {@link EvalArtifact}.
 *
 * Validates the `kind` discriminant and the fields each kind requires (for example `url` on
 * media, `transitionKind` on transitions and well-formed spans on traces); it does not check URL safety.
 *
 * @param value - Value to check, typically parsed JSON.
 * @returns `true` when `value` is an Eval Artifact.
 * @remarks Validate artifact URLs with {@link safeArtifactUrl} before rendering them.
 * @example
 * ```ts
 * import { isEvalArtifact, safeArtifactUrl } from "@pelen/kit/eval";
 *
 * const value: unknown = JSON.parse('{"kind":"image","url":"https://example.com/cat.png"}');
 * if (isEvalArtifact(value) && value.kind === "image") {
 *   const src = safeArtifactUrl(value.url);
 *   console.log(src);
 * }
 * ```
 */
export function isEvalArtifact(value: unknown): value is EvalArtifact {
  if (!isRecord(value) || typeof value.kind !== "string" || !ARTIFACT_KINDS.has(value.kind as EvalModality)) {
    return false;
  }
  switch (value.kind) {
    case "text":
      return typeof value.text === "string";
    case "image":
      return isImageArtifact(value);
    case "audio":
      return typeof value.url === "string";
    case "video":
      return (
        typeof value.url === "string" &&
        (value.posterUrl === undefined || typeof value.posterUrl === "string")
      );
    case "transition":
      return (
        isNonEmptyString(value.transitionKind) &&
        (value.fromFrame === undefined || isImageArtifact(value.fromFrame)) &&
        (value.toFrame === undefined || isImageArtifact(value.toFrame)) &&
        (value.clipUrl === undefined || typeof value.clipUrl === "string")
      );
    case "json":
      return "value" in value;
    case "trace":
      return Array.isArray(value.spans) && value.spans.every(isEvalTraceSpan);
    default:
      return false;
  }
}

/**
 * Checks whether a value is a structurally valid {@link EvalTargetToolCall}.
 *
 * @param value - Value to check, typically parsed JSON.
 * @returns `true` when `value` has a non-empty `name` and well-typed optional fields.
 * @example
 * ```ts
 * import { isEvalTargetToolCall } from "@pelen/kit/eval";
 * import type { EvalTargetToolCall } from "@pelen/kit/eval";
 *
 * declare const raw: unknown[];
 *
 * const toolCalls: EvalTargetToolCall[] = raw.filter(isEvalTargetToolCall);
 * ```
 */
export function isEvalTargetToolCall(value: unknown): value is EvalTargetToolCall {
  if (!isRecord(value) || !isNonEmptyString(value.name)) {
    return false;
  }
  if (value.id !== undefined && typeof value.id !== "string") {
    return false;
  }
  if (value.ok !== undefined && typeof value.ok !== "boolean") {
    return false;
  }
  if (value.durationMs !== undefined && !isNonNegativeNumber(value.durationMs)) {
    return false;
  }
  return true;
}

function isEvalUsageMetrics(value: unknown): value is EvalUsageMetrics {
  if (!isRecord(value)) {
    return false;
  }
  if (value.inputTokens !== undefined && !isNonNegativeNumber(value.inputTokens)) {
    return false;
  }
  if (value.outputTokens !== undefined && !isNonNegativeNumber(value.outputTokens)) {
    return false;
  }
  if (value.cachedInputTokens !== undefined && !isNonNegativeNumber(value.cachedInputTokens)) {
    return false;
  }
  if (value.costUsd !== undefined && !isNonNegativeNumber(value.costUsd)) {
    return false;
  }
  if (value.costIncomplete !== undefined && typeof value.costIncomplete !== "boolean") {
    return false;
  }
  return true;
}

function isEvalTargetOutput(value: unknown): value is EvalTargetOutput {
  if (!isRecord(value) || !isNonNegativeNumber(value.latencyMs)) {
    return false;
  }
  if (value.text !== undefined && typeof value.text !== "string") {
    return false;
  }
  if (value.refused !== undefined && typeof value.refused !== "boolean") {
    return false;
  }
  if (value.inputTokens !== undefined && !isNonNegativeNumber(value.inputTokens)) {
    return false;
  }
  if (value.outputTokens !== undefined && !isNonNegativeNumber(value.outputTokens)) {
    return false;
  }
  if (value.cachedInputTokens !== undefined && !isNonNegativeNumber(value.cachedInputTokens)) {
    return false;
  }
  if (value.costUsd !== undefined && !isNonNegativeNumber(value.costUsd)) {
    return false;
  }
  if (value.provider !== undefined && typeof value.provider !== "string") {
    return false;
  }
  if (value.model !== undefined && typeof value.model !== "string") {
    return false;
  }
  if (value.metadata !== undefined && !isRecord(value.metadata)) {
    return false;
  }
  if (
    value.artifacts !== undefined &&
    (!Array.isArray(value.artifacts) || !value.artifacts.every(isEvalArtifact))
  ) {
    return false;
  }
  if (
    value.toolCalls !== undefined &&
    (!Array.isArray(value.toolCalls) || !value.toolCalls.every(isEvalTargetToolCall))
  ) {
    return false;
  }
  return true;
}

function isEvalScorerPanelVote(value: unknown): value is EvalScorerPanelVote {
  if (
    !isRecord(value) ||
    !isNonEmptyString(value.provider) ||
    !isNonEmptyString(value.model) ||
    !isFiniteNumber(value.score) ||
    typeof value.passed !== "boolean"
  ) {
    return false;
  }
  if (value.reason !== undefined && typeof value.reason !== "string") {
    return false;
  }
  if (value.latencyMs !== undefined && !isNonNegativeNumber(value.latencyMs)) {
    return false;
  }
  if (value.error !== undefined && typeof value.error !== "string") {
    return false;
  }
  return true;
}

function isEvalScorerResult(value: unknown): value is EvalScorerResult {
  if (
    !isRecord(value) ||
    !isNonEmptyString(value.scorerId) ||
    typeof value.scorerName !== "string" ||
    !isScorerKind(value.kind) ||
    !isFiniteNumber(value.score) ||
    typeof value.passed !== "boolean" ||
    typeof value.hardFail !== "boolean" ||
    typeof value.reason !== "string" ||
    !isNonNegativeNumber(value.latencyMs)
  ) {
    return false;
  }
  if (
    value.panelVotes !== undefined &&
    (!Array.isArray(value.panelVotes) || !value.panelVotes.every(isEvalScorerPanelVote))
  ) {
    return false;
  }
  if (value.panelSpread !== undefined && !isNonNegativeNumber(value.panelSpread)) {
    return false;
  }
  if (value.panelAgreement !== undefined && !isNonNegativeNumber(value.panelAgreement)) {
    return false;
  }
  if (value.details !== undefined && !isRecord(value.details)) {
    return false;
  }
  if (value.usage !== undefined && !isEvalUsageMetrics(value.usage)) {
    return false;
  }
  if (value.metadata !== undefined && !isRecord(value.metadata)) {
    return false;
  }
  return true;
}

function isEvalCaseResult(value: unknown): value is EvalCaseResult {
  if (!isRecord(value)) {
    return false;
  }
  if (
    !isNonEmptyString(value.runId) ||
    !isNonEmptyString(value.caseId) ||
    !isCaseStatus(value.status) ||
    !isFiniteNumber(value.score) ||
    typeof value.hardFailed !== "boolean" ||
    !Array.isArray(value.scorerResults) ||
    !isNonNegativeNumber(value.latencyMs) ||
    typeof value.completedAt !== "string"
  ) {
    return false;
  }
  if (value.externalId !== undefined && typeof value.externalId !== "string") {
    return false;
  }
  if (value.output !== undefined && !isEvalTargetOutput(value.output)) {
    return false;
  }
  if (value.error !== undefined && typeof value.error !== "string") {
    return false;
  }
  return value.scorerResults.every((entry) => isEvalScorerResult(entry));
}

function isEvalScorerMetricSummary(value: unknown): value is EvalScorerMetricSummary {
  return (
    isRecord(value) &&
    isNonEmptyString(value.scorerId) &&
    typeof value.scorerName === "string" &&
    isScorerKind(value.kind) &&
    isNonNegativeNumber(value.passCount) &&
    isNonNegativeNumber(value.failCount) &&
    isFiniteNumber(value.passRate) &&
    isFiniteNumber(value.averageScore)
  );
}

function isEvalRunMetrics(value: unknown): value is EvalRunMetrics {
  if (!isRecord(value)) {
    return false;
  }
  if (
    !isNonNegativeNumber(value.totalCases) ||
    !isNonNegativeNumber(value.passCount) ||
    !isNonNegativeNumber(value.failCount) ||
    !isNonNegativeNumber(value.errorCount) ||
    !isFiniteNumber(value.passRate) ||
    !isRecord(value.wilson95) ||
    !isFiniteNumber(value.wilson95.lower) ||
    !isFiniteNumber(value.wilson95.upper) ||
    !isFiniteNumber(value.averageScore) ||
    !isRecord(value.latencyMs) ||
    !isNonNegativeNumber(value.latencyMs.p50) ||
    !isNonNegativeNumber(value.latencyMs.p95) ||
    !isNonNegativeNumber(value.latencyMs.mean) ||
    !isRecord(value.tokens) ||
    !isNonNegativeNumber(value.tokens.input) ||
    !isNonNegativeNumber(value.tokens.output) ||
    !isNonNegativeNumber(value.tokens.total) ||
    !isNonNegativeNumber(value.costUsd) ||
    !isRecord(value.byScorer)
  ) {
    return false;
  }
  if (value.scorerUsage !== undefined && !isEvalUsageMetrics(value.scorerUsage)) {
    return false;
  }
  if (value.combinedUsage !== undefined && !isEvalUsageMetrics(value.combinedUsage)) {
    return false;
  }
  for (const summary of Object.values(value.byScorer)) {
    if (!isEvalScorerMetricSummary(summary)) {
      return false;
    }
  }
  return true;
}

/**
 * Checks whether a value is a valid {@link EvalEvent}, including its nested results and metrics.
 *
 * @param value - Value to check, typically a parsed SSE payload.
 * @returns `true` when `value` is an Eval Event with a known `type`, a non-empty `runId` and valid fields.
 * @example
 * ```ts
 * import { isEvalEvent } from "@pelen/kit/eval";
 *
 * declare const payload: string;
 *
 * const value: unknown = JSON.parse(payload);
 * if (isEvalEvent(value) && value.type === "run_done") {
 *   console.log(value.status, value.metrics?.passRate);
 * }
 * ```
 */
export function isEvalEvent(value: unknown): value is EvalEvent {
  if (!isRecord(value) || typeof value.type !== "string" || !isNonEmptyString(value.runId)) {
    return false;
  }

  switch (value.type) {
    case "eval_run_start":
      return (
        isNonEmptyString(value.datasetId) &&
        isNonNegativeNumber(value.datasetRevision) &&
        isNonNegativeNumber(value.totalCases) &&
        typeof value.startedAt === "string"
      );
    case "case_start":
      return isNonEmptyString(value.caseId) && isNonNegativeNumber(value.caseIndex);
    case "scorer_result":
      return isNonEmptyString(value.caseId) && isEvalScorerResult(value.result);
    case "case_result":
      return isEvalCaseResult(value.result) && value.result.runId === value.runId;
    case "run_summary":
      return isEvalRunMetrics(value.metrics);
    case "run_done":
      return (
        (value.status === "completed" ||
          value.status === "failed" ||
          value.status === "cancelled") &&
        typeof value.completedAt === "string" &&
        (value.metrics === undefined || isEvalRunMetrics(value.metrics))
      );
    case "run_aborted":
      return (
        typeof value.completedAt === "string" &&
        (value.reason === undefined || typeof value.reason === "string")
      );
    case "run_error":
      return (
        isNonEmptyString(value.code) &&
        typeof value.message === "string" &&
        typeof value.retryable === "boolean"
      );
    default:
      return false;
  }
}

/**
 * Encodes an Eval Event as one SSE frame (`id:`, `event:` and `data:` lines plus a blank line).
 *
 * @param event - Eval Event to encode; its `type` becomes the SSE event name.
 * @param id - Optional SSE event id.
 * @returns The SSE frame text.
 * @remarks Throws a `RangeError` when a string `id` contains CR, LF or NUL characters.
 * @example
 * ```ts
 * import { encodeEvalSSE } from "@pelen/kit/eval";
 *
 * const frame = encodeEvalSSE(
 *   { type: "case_start", runId: "run-1", caseId: "case-1", caseIndex: 0 },
 *   1,
 * );
 * // "id: 1\nevent: case_start\ndata: {...}\n\n"
 * ```
 */
export function encodeEvalSSE(event: EvalEvent, id?: number | string): string {
  if (typeof id === "string" && /[\r\n\0]/.test(id)) {
    throw new RangeError("SSE event id must not contain CR, LF, or NUL characters.");
  }
  const payload = JSON.stringify(event);
  const idPrefix = id !== undefined ? `id: ${String(id)}\n` : "";
  return `${idPrefix}event: ${event.type}\ndata: ${payload}\n\n`;
}

/**
 * Creates an incremental parser that turns Eval Protocol SSE bytes or text into validated Eval Events.
 *
 * Handles chunks split anywhere (including inside multi-byte characters and CRLF pairs), joins
 * multi-line `data:` fields, ignores comments and non-`data` fields, and validates every payload with {@link isEvalEvent}.
 *
 * @param options - Event and error callbacks.
 * @returns An {@link EvalSSEParser}; call {@link EvalSSEParser.flush} when the stream ends.
 * @remarks Malformed JSON or invalid events are reported to `onError` as plain `Error` values and never thrown.
 * @example
 * ```ts
 * import { createEvalSSEParser } from "@pelen/kit/eval";
 *
 * const response = await fetch("https://example.com/api/eval/runs/run-1/stream");
 * const parser = createEvalSSEParser({
 *   onEvent: (event) => console.log(event.type),
 *   onError: (error) => console.warn(error.message),
 * });
 *
 * if (response.body !== null) {
 *   for await (const chunk of response.body) parser.feed(chunk);
 * }
 * parser.flush();
 * ```
 */
export function createEvalSSEParser(options: EvalSSEParserOptions): EvalSSEParser {
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let skipLeadingLf = false;
  let dataLines: string[] = [];

  function dispatch(): void {
    if (dataLines.length === 0) {
      return;
    }
    const raw = dataLines.join("\n");
    dataLines = [];

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      const error =
        err instanceof Error
          ? new Error(`Malformed eval SSE JSON payload: ${err.message}`)
          : new Error("Malformed eval SSE JSON payload");
      options.onError?.(error);
      return;
    }

    if (!isEvalEvent(parsed)) {
      options.onError?.(new Error("Invalid EvalEvent payload in SSE stream"));
      return;
    }

    options.onEvent(parsed);
  }

  function processLine(line: string): void {
    if (line.length === 0) {
      dispatch();
      return;
    }
    if (line.startsWith(":")) {
      return;
    }
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) {
      value = value.slice(1);
    }
    if (field === "data") {
      dataLines.push(value);
    }
  }

  function drain(final: boolean): void {
    let start = 0;
    if (skipLeadingLf && buffer.length > 0) {
      skipLeadingLf = false;
      if (buffer[0] === "\n") {
        start = 1;
      }
    }

    while (start < buffer.length) {
      let newlineIndex = -1;
      for (let i = start; i < buffer.length; i += 1) {
        const ch = buffer[i];
        if (ch === "\n" || ch === "\r") {
          newlineIndex = i;
          break;
        }
      }
      if (newlineIndex === -1) {
        break;
      }
      const ch = buffer[newlineIndex];
      processLine(buffer.slice(start, newlineIndex));
      if (ch === "\n") {
        start = newlineIndex + 1;
      } else if (newlineIndex + 1 < buffer.length) {
        start = buffer[newlineIndex + 1] === "\n" ? newlineIndex + 2 : newlineIndex + 1;
      } else {
        start = newlineIndex + 1;
        skipLeadingLf = true;
      }
    }

    if (start > 0) {
      buffer = buffer.slice(start);
    }

    if (final) {
      skipLeadingLf = false;
      if (buffer.length > 0) {
        processLine(buffer);
        buffer = "";
      }
      dispatch();
    }
  }

  return {
    feed(chunk: string | Uint8Array): void {
      const text =
        typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
      buffer += text;
      drain(false);
    },
    flush(): void {
      buffer += decoder.decode();
      drain(true);
    },
  };
}
