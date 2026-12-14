import {
  isEvalArtifact,
  isEvalTargetToolCall,
  safeArtifactUrl,
  type EvalArtifact,
  type EvalCaseDraft,
  type EvalCaseExpected,
  type EvalCaseInput,
  type EvalCaseMessage,
  type EvalDatasetInput,
  type EvalHumanReviewInput,
  type EvalHumanVerdict,
  type EvalModality,
  type EvalRunConfig,
  type EvalScorerKind,
  type EvalScorerPreviewRequest,
  type EvalScorerSpec,
  type EvalStartRunRequest,
  type EvalTargetOutput,
} from "../index.js";
import { EvalEngineError } from "./errors.js";

export const SCORER_KINDS: readonly EvalScorerKind[] = [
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
];

export const VALID_SCORER_KINDS: ReadonlySet<EvalScorerKind> = new Set(SCORER_KINDS);

export const MODALITIES: readonly EvalModality[] = [
  "text",
  "image",
  "audio",
  "video",
  "transition",
  "json",
  "trace",
];

export const VALID_MODALITIES: ReadonlySet<EvalModality> = new Set(MODALITIES);

export const VALID_HUMAN_VERDICTS: ReadonlySet<EvalHumanVerdict> = new Set([
  "pass",
  "fail",
  "skip",
]);

export const MESSAGE_ROLES: readonly EvalCaseMessage["role"][] = [
  "system",
  "user",
  "assistant",
  "tool",
];

export const VALID_MESSAGE_ROLES: ReadonlySet<EvalCaseMessage["role"]> = new Set(MESSAGE_ROLES);

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function badRequest(message: string): EvalEngineError {
  return new EvalEngineError({
    code: "bad_request",
    status: 400,
    message,
  });
}

function assertNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw badRequest(`Field "${field}" must be a non-empty string.`);
  }
  return value.trim();
}

function assertOptionalNonEmptyString(value: unknown, field: string): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  return assertNonEmptyString(value, field);
}

function assertOptionalString(value: unknown, field: string): void {
  if (value !== undefined && typeof value !== "string") {
    throw badRequest(`Field "${field}" must be a string.`);
  }
}

function assertOptionalBoolean(value: unknown, field: string): void {
  if (value !== undefined && typeof value !== "boolean") {
    throw badRequest(`Field "${field}" must be a boolean.`);
  }
}

function assertOptionalRecord(value: unknown, field: string): void {
  if (value !== undefined && !isRecord(value)) {
    throw badRequest(`Field "${field}" must be an object.`);
  }
}

function assertOptionalFiniteNumber(value: unknown, field: string): void {
  if (value !== undefined && (typeof value !== "number" || !Number.isFinite(value))) {
    throw badRequest(`Field "${field}" must be a finite number.`);
  }
}

function assertOptionalNonNegativeNumber(value: unknown, field: string): void {
  if (
    value !== undefined &&
    (typeof value !== "number" || !Number.isFinite(value) || value < 0)
  ) {
    throw badRequest(`Field "${field}" must be a non-negative finite number.`);
  }
}

function assertOptionalStringArray(value: unknown, field: string): void {
  if (value === undefined) {
    return;
  }
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw badRequest(`Field "${field}" must be an array of strings.`);
  }
}

function assertSafeMediaUrl(
  url: string,
  modality: "image" | "audio" | "video",
  field: string,
): void {
  const safe = safeArtifactUrl(url, { allowDataUri: true });
  if (safe === null) {
    throw badRequest(`Field "${field}" must be a safe ${modality} artifact URL.`);
  }
  const lower = safe.toLowerCase();
  if (lower.startsWith("data:") && !lower.startsWith(`data:${modality}/`)) {
    throw badRequest(
      `Field "${field}" data URI must use a supported ${modality}/* media type.`,
    );
  }
}

function validateArtifactUrls(artifact: EvalArtifact, field: string): void {
  switch (artifact.kind) {
    case "image":
      assertSafeMediaUrl(artifact.url, "image", `${field}.url`);
      return;
    case "audio":
      assertSafeMediaUrl(artifact.url, "audio", `${field}.url`);
      return;
    case "video":
      assertSafeMediaUrl(artifact.url, "video", `${field}.url`);
      if (artifact.posterUrl !== undefined) {
        assertSafeMediaUrl(artifact.posterUrl, "image", `${field}.posterUrl`);
      }
      return;
    case "transition":
      if (artifact.fromFrame !== undefined) {
        validateArtifactUrls(artifact.fromFrame, `${field}.fromFrame`);
      }
      if (artifact.toFrame !== undefined) {
        validateArtifactUrls(artifact.toFrame, `${field}.toFrame`);
      }
      if (artifact.clipUrl !== undefined) {
        assertSafeMediaUrl(artifact.clipUrl, "video", `${field}.clipUrl`);
      }
      return;
    case "text":
    case "json":
    case "trace":
      return;
  }
}

function validateArtifacts(value: unknown, field: string): readonly EvalArtifact[] {
  if (!Array.isArray(value)) {
    throw badRequest(`Field "${field}" must be an array of valid EvalArtifact objects.`);
  }
  for (let i = 0; i < value.length; i += 1) {
    const item = value[i];
    if (!isEvalArtifact(item)) {
      throw badRequest(`Field "${field}[${i}]" must be a valid EvalArtifact.`);
    }
    validateArtifactUrls(item, `${field}[${i}]`);
  }
  return structuredClone(value) as readonly EvalArtifact[];
}

function validateMessages(value: unknown, field: string): readonly EvalCaseMessage[] {
  if (!Array.isArray(value)) {
    throw badRequest(`Field "${field}" must be an array of messages.`);
  }
  const clean: EvalCaseMessage[] = [];
  for (let i = 0; i < value.length; i += 1) {
    const item = value[i];
    if (
      !isRecord(item) ||
      typeof item.role !== "string" ||
      !VALID_MESSAGE_ROLES.has(item.role as EvalCaseMessage["role"]) ||
      typeof item.content !== "string"
    ) {
      throw badRequest(
        `Field "${field}[${i}]" must have role in ${MESSAGE_ROLES.join("|")} and string content.`,
      );
    }
    clean.push({
      role: item.role as EvalCaseMessage["role"],
      content: item.content,
    });
  }
  return clean;
}

export function validateDatasetInput(body: unknown): EvalDatasetInput {
  if (!isRecord(body)) {
    throw badRequest("Dataset payload must be a JSON object.");
  }
  const name = assertNonEmptyString(body.name, "name");
  assertOptionalString(body.description, "description");
  assertOptionalStringArray(body.tags, "tags");
  assertOptionalRecord(body.metadata, "metadata");
  return {
    name,
    ...(body.description !== undefined ? { description: body.description as string } : {}),
    ...(body.tags !== undefined ? { tags: [...(body.tags as string[])] } : {}),
    ...(body.metadata !== undefined
      ? { metadata: structuredClone(body.metadata as Record<string, unknown>) }
      : {}),
  };
}

export function validateDatasetPatch(body: unknown): Partial<EvalDatasetInput> {
  if (!isRecord(body)) {
    throw badRequest("Dataset update payload must be a JSON object.");
  }
  const name = assertOptionalNonEmptyString(body.name, "name");
  assertOptionalString(body.description, "description");
  assertOptionalStringArray(body.tags, "tags");
  assertOptionalRecord(body.metadata, "metadata");
  return {
    ...(name !== undefined ? { name } : {}),
    ...(body.description !== undefined ? { description: body.description as string } : {}),
    ...(body.tags !== undefined ? { tags: [...(body.tags as string[])] } : {}),
    ...(body.metadata !== undefined
      ? { metadata: structuredClone(body.metadata as Record<string, unknown>) }
      : {}),
  };
}

export function validateCaseDraft(draft: unknown, fieldPrefix = "caseDraft"): EvalCaseDraft {
  if (!isRecord(draft)) {
    throw badRequest(`${fieldPrefix} must be an object.`);
  }
  const id = assertOptionalNonEmptyString(draft.id, `${fieldPrefix}.id`);
  const externalId = assertOptionalNonEmptyString(draft.externalId, `${fieldPrefix}.externalId`);
  if (!isRecord(draft.input)) {
    throw badRequest(`${fieldPrefix}.input must be an object.`);
  }

  const rawInput = draft.input;
  assertOptionalString(rawInput.prompt, `${fieldPrefix}.input.prompt`);
  assertOptionalString(rawInput.systemPrompt, `${fieldPrefix}.input.systemPrompt`);
  assertOptionalRecord(rawInput.variables, `${fieldPrefix}.input.variables`);
  assertOptionalRecord(rawInput.metadata, `${fieldPrefix}.input.metadata`);

  const cleanInput: EvalCaseInput = {
    ...(rawInput.prompt !== undefined ? { prompt: rawInput.prompt as string } : {}),
    ...(rawInput.systemPrompt !== undefined
      ? { systemPrompt: rawInput.systemPrompt as string }
      : {}),
    ...(rawInput.messages !== undefined
      ? { messages: validateMessages(rawInput.messages, `${fieldPrefix}.input.messages`) }
      : {}),
    ...(rawInput.variables !== undefined
      ? { variables: structuredClone(rawInput.variables as Record<string, unknown>) }
      : {}),
    ...(rawInput.artifacts !== undefined
      ? { artifacts: validateArtifacts(rawInput.artifacts, `${fieldPrefix}.input.artifacts`) }
      : {}),
    ...(rawInput.metadata !== undefined
      ? { metadata: structuredClone(rawInput.metadata as Record<string, unknown>) }
      : {}),
  };

  let cleanExpected: EvalCaseExpected | undefined;
  if (draft.expected !== undefined) {
    if (!isRecord(draft.expected)) {
      throw badRequest(`${fieldPrefix}.expected must be an object.`);
    }
    const rawExpected = draft.expected;
    assertOptionalString(rawExpected.text, `${fieldPrefix}.expected.text`);
    assertOptionalString(rawExpected.label, `${fieldPrefix}.expected.label`);
    assertOptionalBoolean(rawExpected.shouldRefuse, `${fieldPrefix}.expected.shouldRefuse`);
    assertOptionalStringArray(
      rawExpected.requiredSubstrings,
      `${fieldPrefix}.expected.requiredSubstrings`,
    );
    assertOptionalStringArray(
      rawExpected.forbiddenSubstrings,
      `${fieldPrefix}.expected.forbiddenSubstrings`,
    );
    assertOptionalString(rawExpected.regex, `${fieldPrefix}.expected.regex`);
    assertOptionalNonNegativeNumber(rawExpected.maxLatencyMs, `${fieldPrefix}.expected.maxLatencyMs`);
    assertOptionalNonNegativeNumber(rawExpected.maxCostUsd, `${fieldPrefix}.expected.maxCostUsd`);
    assertOptionalString(rawExpected.rubric, `${fieldPrefix}.expected.rubric`);
    assertOptionalRecord(rawExpected.metadata, `${fieldPrefix}.expected.metadata`);
    if (rawExpected.artifacts !== undefined) {
      validateArtifacts(rawExpected.artifacts, `${fieldPrefix}.expected.artifacts`);
    }
    cleanExpected = structuredClone(rawExpected) as EvalCaseExpected;
  }

  assertOptionalStringArray(draft.tags, `${fieldPrefix}.tags`);
  assertOptionalRecord(draft.metadata, `${fieldPrefix}.metadata`);

  return {
    ...(id !== undefined ? { id } : {}),
    ...(externalId !== undefined ? { externalId } : {}),
    input: cleanInput,
    ...(cleanExpected !== undefined ? { expected: cleanExpected } : {}),
    ...(draft.tags !== undefined ? { tags: [...(draft.tags as string[])] } : {}),
    ...(draft.metadata !== undefined
      ? { metadata: structuredClone(draft.metadata as Record<string, unknown>) }
      : {}),
  };
}

export function validateTargetOutput(
  output: unknown,
  fieldPrefix = "output",
): EvalTargetOutput {
  if (!isRecord(output)) {
    throw badRequest(`Field "${fieldPrefix}" must be an object.`);
  }
  if (
    typeof output.latencyMs !== "number" ||
    !Number.isFinite(output.latencyMs) ||
    output.latencyMs < 0
  ) {
    throw badRequest(`Field "${fieldPrefix}.latencyMs" must be a non-negative finite number.`);
  }
  assertOptionalString(output.text, `${fieldPrefix}.text`);
  assertOptionalBoolean(output.refused, `${fieldPrefix}.refused`);
  assertOptionalNonNegativeNumber(output.inputTokens, `${fieldPrefix}.inputTokens`);
  assertOptionalNonNegativeNumber(output.outputTokens, `${fieldPrefix}.outputTokens`);
  assertOptionalNonNegativeNumber(output.cachedInputTokens, `${fieldPrefix}.cachedInputTokens`);
  assertOptionalNonNegativeNumber(output.costUsd, `${fieldPrefix}.costUsd`);
  assertOptionalString(output.provider, `${fieldPrefix}.provider`);
  assertOptionalString(output.model, `${fieldPrefix}.model`);
  assertOptionalRecord(output.metadata, `${fieldPrefix}.metadata`);
  if (output.artifacts !== undefined) {
    validateArtifacts(output.artifacts, `${fieldPrefix}.artifacts`);
  }
  if (output.toolCalls !== undefined) {
    if (!Array.isArray(output.toolCalls) || !output.toolCalls.every(isEvalTargetToolCall)) {
      throw badRequest(`Field "${fieldPrefix}.toolCalls" must be an array of valid tool calls.`);
    }
  }
  return structuredClone(output) as unknown as EvalTargetOutput;
}

export function validateScorerSpec(spec: unknown): EvalScorerSpec {
  if (!isRecord(spec)) {
    throw badRequest("Scorer payload must be a JSON object.");
  }
  const id = assertNonEmptyString(spec.id, "id");
  const name = assertNonEmptyString(spec.name, "name");
  assertOptionalString(spec.description, "description");
  if (typeof spec.kind !== "string" || !VALID_SCORER_KINDS.has(spec.kind as EvalScorerKind)) {
    throw badRequest(`Unsupported scorer kind "${String(spec.kind)}".`);
  }
  if (typeof spec.weight !== "number" || !Number.isFinite(spec.weight) || spec.weight < 0) {
    throw badRequest("Scorer weight must be a non-negative finite number.");
  }
  if (
    typeof spec.threshold !== "number" ||
    !Number.isFinite(spec.threshold) ||
    spec.threshold < 0 ||
    spec.threshold > 1
  ) {
    throw badRequest("Scorer threshold must be a finite number between 0 and 1.");
  }
  if (typeof spec.hardFail !== "boolean") {
    throw badRequest("Scorer hardFail must be a boolean.");
  }
  if (typeof spec.enabled !== "boolean") {
    throw badRequest("Scorer enabled must be a boolean.");
  }
  if (!isRecord(spec.config)) {
    throw badRequest("Scorer config must be an object.");
  }

  return {
    ...(structuredClone(spec) as unknown as EvalScorerSpec),
    id,
    name,
  };
}

export function validateScorerPreviewRequest(body: unknown): EvalScorerPreviewRequest {
  if (!isRecord(body)) {
    throw badRequest("Scorer preview payload must be a JSON object.");
  }
  const scorer = validateScorerSpec(body.scorer);
  const caseDraft = validateCaseDraft(body.caseDraft, "caseDraft");
  const output = validateTargetOutput(body.output, "output");
  return { scorer, caseDraft, output };
}

export function validateStartRunRequest(body: unknown): EvalStartRunRequest {
  if (!isRecord(body)) {
    throw badRequest("Run start payload must be a JSON object.");
  }
  const datasetId = assertNonEmptyString(body.datasetId, "datasetId");
  const targetId = assertNonEmptyString(body.targetId, "targetId");
  assertOptionalStringArray(body.scorerIds, "scorerIds");
  assertOptionalString(body.label, "label");
  assertOptionalRecord(body.metadata, "metadata");
  let cleanConfig: Partial<EvalRunConfig> | undefined;
  if (body.config !== undefined) {
    if (!isRecord(body.config)) {
      throw badRequest('Field "config" must be an object.');
    }
    assertOptionalFiniteNumber(body.config.concurrency, "config.concurrency");
    assertOptionalFiniteNumber(body.config.passThreshold, "config.passThreshold");
    assertOptionalFiniteNumber(body.config.caseTimeoutMs, "config.caseTimeoutMs");
    assertOptionalStringArray(body.config.caseIds, "config.caseIds");
    assertOptionalStringArray(body.config.tags, "config.tags");
    assertOptionalFiniteNumber(body.config.limit, "config.limit");
    assertOptionalRecord(body.config.targetParams, "config.targetParams");
    assertOptionalRecord(body.config.metadata, "config.metadata");
    cleanConfig = {
      ...(body.config.concurrency !== undefined
        ? { concurrency: body.config.concurrency as number }
        : {}),
      ...(body.config.passThreshold !== undefined
        ? { passThreshold: body.config.passThreshold as number }
        : {}),
      ...(body.config.caseTimeoutMs !== undefined
        ? { caseTimeoutMs: body.config.caseTimeoutMs as number }
        : {}),
      ...(body.config.caseIds !== undefined ? { caseIds: [...(body.config.caseIds as string[])] } : {}),
      ...(body.config.tags !== undefined ? { tags: [...(body.config.tags as string[])] } : {}),
      ...(body.config.limit !== undefined ? { limit: body.config.limit as number } : {}),
      ...(body.config.targetParams !== undefined
        ? { targetParams: structuredClone(body.config.targetParams as Record<string, unknown>) }
        : {}),
      ...(body.config.metadata !== undefined
        ? { metadata: structuredClone(body.config.metadata as Record<string, unknown>) }
        : {}),
    };
  }
  return {
    datasetId,
    targetId,
    ...(body.scorerIds !== undefined ? { scorerIds: [...(body.scorerIds as string[])] } : {}),
    ...(cleanConfig !== undefined ? { config: cleanConfig } : {}),
    ...(body.label !== undefined ? { label: body.label as string } : {}),
    ...(body.metadata !== undefined
      ? { metadata: structuredClone(body.metadata as Record<string, unknown>) }
      : {}),
  };
}

export function validateHumanReviewInput(body: unknown): EvalHumanReviewInput {
  if (!isRecord(body)) {
    throw badRequest("Human review payload must be a JSON object.");
  }
  const caseId = assertNonEmptyString(body.caseId, "caseId");
  assertOptionalString(body.reviewerId, "reviewerId");
  if (
    typeof body.verdict !== "string" ||
    !VALID_HUMAN_VERDICTS.has(body.verdict as EvalHumanVerdict)
  ) {
    throw badRequest('Field "verdict" must be "pass", "fail", or "skip".');
  }
  assertOptionalFiniteNumber(body.score, "score");
  if (typeof body.score === "number" && (body.score < 0 || body.score > 1)) {
    throw badRequest('Field "score" must be between 0 and 1.');
  }
  assertOptionalStringArray(body.defectTags, "defectTags");
  assertOptionalString(body.notes, "notes");
  return {
    caseId,
    ...(body.reviewerId !== undefined ? { reviewerId: body.reviewerId as string } : {}),
    verdict: body.verdict as EvalHumanVerdict,
    ...(body.score !== undefined ? { score: body.score as number } : {}),
    ...(body.defectTags !== undefined ? { defectTags: [...(body.defectTags as string[])] } : {}),
    ...(body.notes !== undefined ? { notes: body.notes as string } : {}),
  };
}
