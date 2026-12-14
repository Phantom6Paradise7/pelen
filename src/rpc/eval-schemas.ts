import { z } from "zod";
import {
  safeArtifactUrl,
  type EvalArtifact,
  type EvalAudioArtifact,
  type EvalCase,
  type EvalCaseDraft,
  type EvalCaseExpected,
  type EvalCaseInput,
  type EvalCaseMessage,
  type EvalCaseResult,
  type EvalCaseStatus,
  type EvalDataset,
  type EvalDatasetInput,
  type EvalEvent,
  type EvalHumanReview,
  type EvalHumanReviewInput,
  type EvalHumanVerdict,
  type EvalImageArtifact,
  type EvalJsonArtifact,
  type EvalModality,
  type EvalRun,
  type EvalRunConfig,
  type EvalRunMetrics,
  type EvalRunStatus,
  type EvalScorerKind,
  type EvalScorerMetricSummary,
  type EvalScorerPanelVote,
  type EvalScorerPreviewRequest,
  type EvalScorerResult,
  type EvalScorerSpec,
  type EvalStartRunRequest,
  type EvalTargetDescriptor,
  type EvalTargetOutput,
  type EvalTargetToolCall,
  type EvalTextArtifact,
  type EvalTraceArtifact,
  type EvalTraceSpan,
  type EvalTransitionArtifact,
  type EvalUsageMetrics,
  type EvalVideoArtifact,
  type WilsonInterval,
} from "../eval/index.js";

const EVAL_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;
const MAX_EXTERNAL_ID_LEN = 200;
const MAX_SHORT_TEXT_LEN = 500;
const MAX_DESCRIPTION_LEN = 4_000;
const MAX_URL_LEN = 8_192;
const MAX_DATA_URI_LEN = 524_288;
const MAX_DATA_URI_BYTES = 393_216;
const MAX_TEXT_LEN = 100_000;
const MAX_JSONL_LEN = 1_000_000;
const MAX_TIMESTAMP_LEN = 64;
const MAX_TAG_LEN = 128;
const MAX_TAGS = 64;
const MAX_ARTIFACTS = 64;
const MAX_MESSAGES = 256;
const MAX_SPANS = 512;
const MAX_LIST_ITEMS = 128;
const MAX_SCORERS = 128;
const MAX_PANEL_VOTES = 32;
const MAX_CASES_PER_BATCH = 500;
const MAX_CASE_LIMIT = 10_000;
const MAX_CONCURRENCY = 16;
const MAX_CASE_TIMEOUT_MS = 600_000;

/** Zod v4 schema for an Eval identifier: 1 to 128 characters of letters, digits, `_` or `-`. */
export const EvalIdSchema = z
  .string()
  .regex(EVAL_ID_RE, "Identifier must match /^[a-zA-Z0-9_-]{1,128}$/.");

const externalIdSchema = z.string().trim().min(1).max(MAX_EXTERNAL_ID_LEN);
const isoTimestampSchema = z.string().min(1).max(MAX_TIMESTAMP_LEN);
const tagsArraySchema = z.array(z.string().min(1).max(MAX_TAG_LEN)).max(MAX_TAGS);
const metadataRecordSchema = z.record(z.string().max(MAX_EXTERNAL_ID_LEN), z.unknown());
const unitScoreSchema = z.number().finite().min(0).max(1);

const safeArtifactUrlSchema = z
  .string()
  .min(1)
  .max(MAX_DATA_URI_LEN)
  .refine(
    (value) => {
      const isDataUri = value.trimStart().toLowerCase().startsWith("data:");
      if (!isDataUri && value.length > MAX_URL_LEN) {
        return false;
      }
      return (
        safeArtifactUrl(value, {
          allowDataUri: true,
          maxDataUriBytes: MAX_DATA_URI_BYTES,
        }) !== null
      );
    },
    {
      message: "Invalid or unsafe artifact URL.",
    },
  );

/** Zod v4 enum schema for an {@link EvalModality}. */
export const EvalModalitySchema = z.enum([
  "text",
  "image",
  "audio",
  "video",
  "transition",
  "json",
  "trace",
]) satisfies z.ZodType<EvalModality>;

/** Zod v4 schema for a trace span inside a trace Eval Artifact. */
export const EvalTraceSpanSchema = z.object({
  id: EvalIdSchema,
  name: z.string().min(1).max(MAX_SHORT_TEXT_LEN),
  parentId: EvalIdSchema.optional(),
  kind: z.enum(["llm", "tool", "retrieval", "guardrail", "custom"]).optional(),
  startMs: z.number().finite().nonnegative().optional(),
  durationMs: z.number().finite().nonnegative().optional(),
  status: z.enum(["ok", "error"]).optional(),
  error: z.string().max(MAX_TEXT_LEN).optional(),
  input: z.unknown().optional(),
  output: z.unknown().optional(),
  attributes: metadataRecordSchema.optional(),
}) satisfies z.ZodType<EvalTraceSpan>;

const EvalTextArtifactSchema = z.object({
  kind: z.literal("text"),
  text: z.string().max(MAX_TEXT_LEN),
  label: z.string().max(MAX_SHORT_TEXT_LEN).optional(),
  mimeType: z.string().max(MAX_SHORT_TEXT_LEN).optional(),
  metadata: metadataRecordSchema.optional(),
}) satisfies z.ZodType<EvalTextArtifact>;

const EvalImageArtifactSchema = z.object({
  kind: z.literal("image"),
  url: safeArtifactUrlSchema,
  alt: z.string().max(MAX_DESCRIPTION_LEN).optional(),
  label: z.string().max(MAX_SHORT_TEXT_LEN).optional(),
  mimeType: z.string().max(MAX_SHORT_TEXT_LEN).optional(),
  width: z.number().finite().nonnegative().optional(),
  height: z.number().finite().nonnegative().optional(),
  aspectRatio: z.number().finite().positive().optional(),
  hasTextOverlay: z.boolean().optional(),
  metadata: metadataRecordSchema.optional(),
}) satisfies z.ZodType<EvalImageArtifact>;

const EvalAudioArtifactSchema = z.object({
  kind: z.literal("audio"),
  url: safeArtifactUrlSchema,
  label: z.string().max(MAX_SHORT_TEXT_LEN).optional(),
  mimeType: z.string().max(MAX_SHORT_TEXT_LEN).optional(),
  durationSec: z.number().finite().nonnegative().optional(),
  lufs: z.number().finite().optional(),
  truePeakDbfs: z.number().finite().optional(),
  deadAirSec: z.number().finite().nonnegative().optional(),
  sampleRateHz: z.number().finite().positive().optional(),
  channels: z.number().int().positive().max(64).optional(),
  metadata: metadataRecordSchema.optional(),
}) satisfies z.ZodType<EvalAudioArtifact>;

const EvalVideoArtifactSchema = z.object({
  kind: z.literal("video"),
  url: safeArtifactUrlSchema,
  label: z.string().max(MAX_SHORT_TEXT_LEN).optional(),
  mimeType: z.string().max(MAX_SHORT_TEXT_LEN).optional(),
  posterUrl: safeArtifactUrlSchema.optional(),
  width: z.number().finite().nonnegative().optional(),
  height: z.number().finite().nonnegative().optional(),
  durationSec: z.number().finite().nonnegative().optional(),
  fps: z.number().finite().positive().optional(),
  lufs: z.number().finite().optional(),
  truePeakDbfs: z.number().finite().optional(),
  metadata: metadataRecordSchema.optional(),
}) satisfies z.ZodType<EvalVideoArtifact>;

const EvalTransitionArtifactSchema = z.object({
  kind: z.literal("transition"),
  transitionKind: z.string().min(1).max(MAX_SHORT_TEXT_LEN),
  durationMs: z.number().finite().nonnegative().optional(),
  fromFrame: EvalImageArtifactSchema.optional(),
  toFrame: EvalImageArtifactSchema.optional(),
  clipUrl: safeArtifactUrlSchema.optional(),
  continuityScoreHint: unitScoreSchema.optional(),
  label: z.string().max(MAX_SHORT_TEXT_LEN).optional(),
  metadata: metadataRecordSchema.optional(),
}) satisfies z.ZodType<EvalTransitionArtifact>;

const EvalJsonArtifactSchema = z.object({
  kind: z.literal("json"),
  value: z.unknown(),
  label: z.string().max(MAX_SHORT_TEXT_LEN).optional(),
  schemaName: z.string().max(MAX_SHORT_TEXT_LEN).optional(),
  metadata: metadataRecordSchema.optional(),
}) satisfies z.ZodType<EvalJsonArtifact>;

const EvalTraceArtifactSchema = z.object({
  kind: z.literal("trace"),
  spans: z.array(EvalTraceSpanSchema).max(MAX_SPANS),
  label: z.string().max(MAX_SHORT_TEXT_LEN).optional(),
  totalDurationMs: z.number().finite().nonnegative().optional(),
  metadata: metadataRecordSchema.optional(),
}) satisfies z.ZodType<EvalTraceArtifact>;

/** Zod v4 schema for an {@link EvalArtifact}, discriminated on `kind` and rejecting unsafe artifact URLs. */
export const EvalArtifactSchema = z.discriminatedUnion("kind", [
  EvalTextArtifactSchema,
  EvalImageArtifactSchema,
  EvalAudioArtifactSchema,
  EvalVideoArtifactSchema,
  EvalTransitionArtifactSchema,
  EvalJsonArtifactSchema,
  EvalTraceArtifactSchema,
]) satisfies z.ZodType<EvalArtifact>;

const EvalCaseMessageSchema = z.object({
  role: z.enum(["system", "user", "assistant", "tool"]),
  content: z.string().max(MAX_TEXT_LEN),
}) satisfies z.ZodType<EvalCaseMessage>;

/** Zod v4 schema for an {@link EvalCaseInput}. */
export const EvalCaseInputSchema = z.object({
  prompt: z.string().max(MAX_TEXT_LEN).optional(),
  systemPrompt: z.string().max(MAX_TEXT_LEN).optional(),
  messages: z.array(EvalCaseMessageSchema).max(MAX_MESSAGES).optional(),
  variables: metadataRecordSchema.optional(),
  artifacts: z.array(EvalArtifactSchema).max(MAX_ARTIFACTS).optional(),
  metadata: metadataRecordSchema.optional(),
}) satisfies z.ZodType<EvalCaseInput>;

/** Zod v4 schema for an {@link EvalCaseExpected}. */
export const EvalCaseExpectedSchema = z.object({
  text: z.string().max(MAX_TEXT_LEN).optional(),
  label: z.string().max(MAX_SHORT_TEXT_LEN).optional(),
  json: z.unknown().optional(),
  shouldRefuse: z.boolean().optional(),
  requiredSubstrings: z.array(z.string().max(MAX_SHORT_TEXT_LEN)).max(MAX_LIST_ITEMS).optional(),
  forbiddenSubstrings: z.array(z.string().max(MAX_SHORT_TEXT_LEN)).max(MAX_LIST_ITEMS).optional(),
  regex: z.string().max(MAX_DESCRIPTION_LEN).optional(),
  maxLatencyMs: z.number().finite().nonnegative().optional(),
  maxCostUsd: z.number().finite().nonnegative().optional(),
  artifacts: z.array(EvalArtifactSchema).max(MAX_ARTIFACTS).optional(),
  rubric: z.string().max(MAX_TEXT_LEN).optional(),
  metadata: metadataRecordSchema.optional(),
}) satisfies z.ZodType<EvalCaseExpected>;

/** Zod v4 schema for an {@link EvalCaseDraft}, the payload used to create or update an Eval Case. */
export const EvalCaseDraftSchema = z.object({
  id: EvalIdSchema.optional(),
  externalId: externalIdSchema.optional(),
  input: EvalCaseInputSchema,
  expected: EvalCaseExpectedSchema.optional(),
  tags: tagsArraySchema.optional(),
  metadata: metadataRecordSchema.optional(),
}) satisfies z.ZodType<EvalCaseDraft>;

/** Zod v4 schema for a stored {@link EvalCase}. */
export const EvalCaseSchema = z.object({
  id: EvalIdSchema,
  datasetId: EvalIdSchema,
  externalId: externalIdSchema.optional(),
  input: EvalCaseInputSchema,
  expected: EvalCaseExpectedSchema.optional(),
  tags: tagsArraySchema.optional(),
  metadata: metadataRecordSchema.optional(),
  createdAt: isoTimestampSchema,
  updatedAt: isoTimestampSchema,
}) satisfies z.ZodType<EvalCase>;

/** Zod v4 schema for an {@link EvalDatasetInput} used to create an Eval Dataset. */
export const EvalDatasetInputSchema = z.object({
  name: z.string().trim().min(1).max(MAX_SHORT_TEXT_LEN),
  description: z.string().max(MAX_DESCRIPTION_LEN).optional(),
  tags: tagsArraySchema.optional(),
  metadata: metadataRecordSchema.optional(),
}) satisfies z.ZodType<EvalDatasetInput>;

/** Zod v4 schema for a partial {@link EvalDatasetInput} used to update an Eval Dataset. */
export const EvalDatasetPatchSchema = EvalDatasetInputSchema.partial();

/** Zod v4 schema for a stored {@link EvalDataset}. */
export const EvalDatasetSchema = z.object({
  id: EvalIdSchema,
  name: z.string().min(1).max(MAX_SHORT_TEXT_LEN),
  description: z.string().max(MAX_DESCRIPTION_LEN).optional(),
  revision: z.number().int().nonnegative(),
  caseCount: z.number().int().nonnegative().optional(),
  tags: tagsArraySchema.optional(),
  metadata: metadataRecordSchema.optional(),
  baselineRunId: EvalIdSchema.nullable().optional(),
  createdAt: isoTimestampSchema,
  updatedAt: isoTimestampSchema,
}) satisfies z.ZodType<EvalDataset>;

/** Zod v4 enum schema for an {@link EvalScorerKind}. */
export const EvalScorerKindSchema = z.enum([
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
]) satisfies z.ZodType<EvalScorerKind>;

/** Zod v4 schema for an {@link EvalScorerSpec}. */
export const EvalScorerSpecSchema = z.object({
  id: EvalIdSchema,
  name: z.string().trim().min(1).max(MAX_SHORT_TEXT_LEN),
  description: z.string().max(MAX_DESCRIPTION_LEN).optional(),
  kind: EvalScorerKindSchema,
  weight: z.number().finite().nonnegative(),
  threshold: unitScoreSchema,
  hardFail: z.boolean(),
  enabled: z.boolean(),
  config: metadataRecordSchema,
  createdAt: isoTimestampSchema.optional(),
  updatedAt: isoTimestampSchema.optional(),
}) satisfies z.ZodType<EvalScorerSpec>;

/** Zod v4 schema for {@link EvalUsageMetrics}, with finite non-negative token counts and estimated cost. */
export const EvalUsageMetricsSchema = z.strictObject({
  inputTokens: z.number().finite().nonnegative().optional(),
  outputTokens: z.number().finite().nonnegative().optional(),
  cachedInputTokens: z.number().finite().nonnegative().optional(),
  costUsd: z.number().finite().nonnegative().optional(),
  costIncomplete: z.boolean().optional(),
}) satisfies z.ZodType<EvalUsageMetrics>;

const EvalScorerPanelVoteSchema = z.object({
  provider: z.string().min(1).max(MAX_EXTERNAL_ID_LEN),
  model: z.string().min(1).max(MAX_EXTERNAL_ID_LEN),
  score: unitScoreSchema,
  passed: z.boolean(),
  reason: z.string().max(MAX_TEXT_LEN).optional(),
  latencyMs: z.number().finite().nonnegative().optional(),
  error: z.string().max(MAX_TEXT_LEN).optional(),
}) satisfies z.ZodType<EvalScorerPanelVote>;

/** Zod v4 schema for an {@link EvalScorerResult}, including Judge Panel votes. */
export const EvalScorerResultSchema = z.object({
  scorerId: EvalIdSchema,
  scorerName: z.string().max(MAX_SHORT_TEXT_LEN),
  kind: EvalScorerKindSchema,
  score: unitScoreSchema,
  passed: z.boolean(),
  hardFail: z.boolean(),
  reason: z.string().max(MAX_TEXT_LEN),
  latencyMs: z.number().finite().nonnegative(),
  panelVotes: z.array(EvalScorerPanelVoteSchema).max(MAX_PANEL_VOTES).optional(),
  panelSpread: z.number().finite().nonnegative().optional(),
  panelAgreement: unitScoreSchema.optional(),
  details: metadataRecordSchema.optional(),
  usage: EvalUsageMetricsSchema.optional(),
  metadata: metadataRecordSchema.optional(),
}) satisfies z.ZodType<EvalScorerResult>;

/** Zod v4 schema for an {@link EvalTargetDescriptor}. */
export const EvalTargetDescriptorSchema = z.object({
  id: EvalIdSchema,
  name: z.string().min(1).max(MAX_SHORT_TEXT_LEN),
  description: z.string().max(MAX_DESCRIPTION_LEN).optional(),
  modalities: z.array(EvalModalitySchema).max(16).optional(),
  provider: z.string().max(MAX_EXTERNAL_ID_LEN).optional(),
  model: z.string().max(MAX_EXTERNAL_ID_LEN).optional(),
  metadata: metadataRecordSchema.optional(),
}) satisfies z.ZodType<EvalTargetDescriptor>;

const EvalTargetToolCallSchema = z.object({
  id: z.string().min(1).max(MAX_EXTERNAL_ID_LEN).optional(),
  name: z.string().min(1).max(MAX_SHORT_TEXT_LEN),
  args: z.unknown(),
  result: z.unknown().optional(),
  ok: z.boolean().optional(),
}) satisfies z.ZodType<EvalTargetToolCall>;

/** Zod v4 schema for an {@link EvalTargetOutput}. */
export const EvalTargetOutputSchema = z.object({
  text: z.string().max(MAX_TEXT_LEN).optional(),
  json: z.unknown().optional(),
  artifacts: z.array(EvalArtifactSchema).max(MAX_ARTIFACTS).optional(),
  toolCalls: z.array(EvalTargetToolCallSchema).max(MAX_LIST_ITEMS).optional(),
  refused: z.boolean().optional(),
  latencyMs: z.number().finite().nonnegative(),
  inputTokens: z.number().finite().nonnegative().optional(),
  outputTokens: z.number().finite().nonnegative().optional(),
  cachedInputTokens: z.number().finite().nonnegative().optional(),
  costUsd: z.number().finite().nonnegative().optional(),
  provider: z.string().max(MAX_EXTERNAL_ID_LEN).optional(),
  model: z.string().max(MAX_EXTERNAL_ID_LEN).optional(),
  metadata: metadataRecordSchema.optional(),
}) satisfies z.ZodType<EvalTargetOutput>;

/** Zod v4 enum schema for an {@link EvalRunStatus}. */
export const EvalRunStatusSchema = z.enum([
  "queued",
  "running",
  "completed",
  "failed",
  "cancelled",
]) satisfies z.ZodType<EvalRunStatus>;

/** Zod v4 enum schema for an {@link EvalCaseStatus}. */
export const EvalCaseStatusSchema = z.enum([
  "passed",
  "failed",
  "error",
]) satisfies z.ZodType<EvalCaseStatus>;

/** Zod v4 schema for an {@link EvalRunConfig} with concurrency capped at 16 and case timeouts at 600 000 ms. */
export const EvalRunConfigSchema = z.object({
  concurrency: z.number().int().min(1).max(MAX_CONCURRENCY),
  passThreshold: unitScoreSchema,
  caseTimeoutMs: z.number().finite().positive().max(MAX_CASE_TIMEOUT_MS),
  caseIds: z.array(EvalIdSchema).max(MAX_CASES_PER_BATCH).optional(),
  tags: tagsArraySchema.optional(),
  limit: z.number().int().nonnegative().max(MAX_CASE_LIMIT).optional(),
  targetParams: metadataRecordSchema.optional(),
  metadata: metadataRecordSchema.optional(),
}) satisfies z.ZodType<EvalRunConfig>;

const WilsonIntervalSchema = z.object({
  lower: unitScoreSchema,
  upper: unitScoreSchema,
}) satisfies z.ZodType<WilsonInterval>;

const EvalScorerMetricSummarySchema = z.object({
  scorerId: EvalIdSchema,
  scorerName: z.string().max(MAX_SHORT_TEXT_LEN),
  kind: EvalScorerKindSchema,
  passCount: z.number().int().nonnegative(),
  failCount: z.number().int().nonnegative(),
  passRate: unitScoreSchema,
  averageScore: unitScoreSchema,
}) satisfies z.ZodType<EvalScorerMetricSummary>;

/** Zod v4 schema for {@link EvalRunMetrics}. */
export const EvalRunMetricsSchema = z.object({
  totalCases: z.number().int().nonnegative(),
  passCount: z.number().int().nonnegative(),
  failCount: z.number().int().nonnegative(),
  errorCount: z.number().int().nonnegative(),
  passRate: unitScoreSchema,
  wilson95: WilsonIntervalSchema,
  averageScore: unitScoreSchema,
  latencyMs: z.object({
    p50: z.number().finite().nonnegative(),
    p95: z.number().finite().nonnegative(),
    mean: z.number().finite().nonnegative(),
  }),
  tokens: z.object({
    input: z.number().finite().nonnegative(),
    output: z.number().finite().nonnegative(),
    total: z.number().finite().nonnegative(),
  }),
  costUsd: z.number().finite().nonnegative(),
  scorerUsage: EvalUsageMetricsSchema.optional(),
  combinedUsage: EvalUsageMetricsSchema.optional(),
  byScorer: z.record(z.string().max(MAX_EXTERNAL_ID_LEN), EvalScorerMetricSummarySchema),
}) satisfies z.ZodType<EvalRunMetrics>;

/** Zod v4 schema for an {@link EvalRun}. */
export const EvalRunSchema = z.object({
  id: EvalIdSchema,
  datasetId: EvalIdSchema,
  datasetRevision: z.number().int().nonnegative(),
  targetId: EvalIdSchema,
  scorerIds: z.array(EvalIdSchema).max(MAX_SCORERS),
  status: EvalRunStatusSchema,
  config: EvalRunConfigSchema,
  metrics: EvalRunMetricsSchema.optional(),
  error: z.string().max(MAX_TEXT_LEN).optional(),
  label: z.string().max(MAX_SHORT_TEXT_LEN).optional(),
  metadata: metadataRecordSchema.optional(),
  createdAt: isoTimestampSchema,
  startedAt: isoTimestampSchema.optional(),
  completedAt: isoTimestampSchema.optional(),
}) satisfies z.ZodType<EvalRun>;

/** Zod v4 schema for an {@link EvalCaseResult}. */
export const EvalCaseResultSchema = z.object({
  runId: EvalIdSchema,
  caseId: EvalIdSchema,
  externalId: externalIdSchema.optional(),
  status: EvalCaseStatusSchema,
  score: unitScoreSchema,
  hardFailed: z.boolean(),
  output: EvalTargetOutputSchema.optional(),
  scorerResults: z.array(EvalScorerResultSchema).max(MAX_SCORERS),
  latencyMs: z.number().finite().nonnegative(),
  error: z.string().max(MAX_TEXT_LEN).optional(),
  completedAt: isoTimestampSchema,
}) satisfies z.ZodType<EvalCaseResult>;

/** Zod v4 enum schema for an {@link EvalHumanVerdict}. */
export const EvalHumanVerdictSchema = z.enum([
  "pass",
  "fail",
  "skip",
]) satisfies z.ZodType<EvalHumanVerdict>;

/** Zod v4 schema for an {@link EvalHumanReviewInput}. */
export const EvalHumanReviewInputSchema = z.object({
  caseId: EvalIdSchema,
  reviewerId: externalIdSchema.optional(),
  verdict: EvalHumanVerdictSchema,
  score: unitScoreSchema.optional(),
  defectTags: tagsArraySchema.optional(),
  notes: z.string().max(MAX_TEXT_LEN).optional(),
}) satisfies z.ZodType<EvalHumanReviewInput>;

/** Zod v4 schema for a stored {@link EvalHumanReview}. */
export const EvalHumanReviewSchema = z.object({
  id: EvalIdSchema,
  runId: EvalIdSchema,
  caseId: EvalIdSchema,
  reviewerId: externalIdSchema,
  verdict: EvalHumanVerdictSchema,
  score: unitScoreSchema.optional(),
  defectTags: tagsArraySchema.optional(),
  notes: z.string().max(MAX_TEXT_LEN).optional(),
  createdAt: isoTimestampSchema,
  updatedAt: isoTimestampSchema.optional(),
}) satisfies z.ZodType<EvalHumanReview>;

/** Zod v4 schema for an {@link EvalEvent}, discriminated on `type`. */
export const EvalEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("eval_run_start"),
    runId: EvalIdSchema,
    datasetId: EvalIdSchema,
    datasetRevision: z.number().int().nonnegative(),
    totalCases: z.number().int().nonnegative(),
    startedAt: isoTimestampSchema,
  }),
  z.object({
    type: z.literal("case_start"),
    runId: EvalIdSchema,
    caseId: EvalIdSchema,
    caseIndex: z.number().int().nonnegative(),
  }),
  z.object({
    type: z.literal("scorer_result"),
    runId: EvalIdSchema,
    caseId: EvalIdSchema,
    result: EvalScorerResultSchema,
  }),
  z.object({
    type: z.literal("case_result"),
    runId: EvalIdSchema,
    result: EvalCaseResultSchema,
  }),
  z.object({
    type: z.literal("run_summary"),
    runId: EvalIdSchema,
    metrics: EvalRunMetricsSchema,
  }),
  z.object({
    type: z.literal("run_done"),
    runId: EvalIdSchema,
    status: z.enum(["completed", "failed", "cancelled"]),
    completedAt: isoTimestampSchema,
    metrics: EvalRunMetricsSchema.optional(),
  }),
  z.object({
    type: z.literal("run_aborted"),
    runId: EvalIdSchema,
    reason: z.string().max(MAX_TEXT_LEN).optional(),
    completedAt: isoTimestampSchema,
  }),
  z.object({
    type: z.literal("run_error"),
    runId: EvalIdSchema,
    code: z.string().min(1).max(MAX_SHORT_TEXT_LEN),
    message: z.string().max(MAX_TEXT_LEN),
    retryable: z.boolean(),
  }),
]) satisfies z.ZodType<EvalEvent>;

// Procedure input schemas

/** Zod v4 input schema for procedures addressing one Eval Dataset by `datasetId`. */
export const EvalDatasetIdInputSchema = z.object({
  datasetId: EvalIdSchema,
});

/** Zod v4 input schema for updating an Eval Dataset with a `patch`. */
export const EvalUpdateDatasetInputSchema = z.object({
  datasetId: EvalIdSchema,
  patch: EvalDatasetPatchSchema,
});

/** Zod v4 input schema for listing an Eval Dataset's cases with optional id, tag, modality, search and limit filters. */
export const EvalListCasesInputSchema = z.object({
  datasetId: EvalIdSchema,
  caseIds: z.array(EvalIdSchema).max(MAX_CASES_PER_BATCH).optional(),
  tags: tagsArraySchema.optional(),
  modality: EvalModalitySchema.optional(),
  search: z.string().max(MAX_SHORT_TEXT_LEN).optional(),
  limit: z.number().int().nonnegative().max(MAX_CASE_LIMIT).optional(),
});

/** Zod v4 input schema for creating or updating up to 500 Eval Cases in one Eval Dataset. */
export const EvalUpsertCasesInputSchema = z.object({
  datasetId: EvalIdSchema,
  cases: z.array(EvalCaseDraftSchema).max(MAX_CASES_PER_BATCH),
});

/** Zod v4 input schema for deleting one Eval Case. */
export const EvalDeleteCaseInputSchema = z.object({
  datasetId: EvalIdSchema,
  caseId: EvalIdSchema,
});

/** Zod v4 input schema for importing JSONL text (at most 1 000 000 characters) into an Eval Dataset. */
export const EvalImportJsonlInputSchema = z.object({
  datasetId: EvalIdSchema,
  jsonl: z.string().max(MAX_JSONL_LEN),
});

/** Zod v4 input schema for running an Eval Ingestion Adapter against a source. */
export const EvalIngestInputSchema = z.object({
  datasetId: EvalIdSchema,
  adapterId: EvalIdSchema,
  source: z.unknown(),
});

/** Zod v4 input schema for procedures addressing one Eval Scorer by `scorerId`. */
export const EvalScorerIdInputSchema = z.object({
  scorerId: EvalIdSchema,
});

/** Zod v4 input schema for previewing an Eval Scorer against a case draft and target output. */
export const EvalScorerPreviewInputSchema = z.object({
  scorer: EvalScorerSpecSchema,
  caseDraft: EvalCaseDraftSchema,
  output: EvalTargetOutputSchema,
}) satisfies z.ZodType<EvalScorerPreviewRequest>;

/** Optional Zod v4 input schema for listing Eval Runs, optionally filtered by `datasetId`. */
export const EvalListRunsInputSchema = z
  .object({
    datasetId: EvalIdSchema.optional(),
  })
  .optional();

/** Zod v4 input schema for procedures addressing one Eval Run by `runId`. */
export const EvalRunIdInputSchema = z.object({
  runId: EvalIdSchema,
});

/** Zod v4 input schema for an {@link EvalStartRunRequest}. */
export const EvalStartRunInputSchema = z.object({
  datasetId: EvalIdSchema,
  targetId: EvalIdSchema,
  scorerIds: z.array(EvalIdSchema).max(MAX_SCORERS).optional(),
  config: EvalRunConfigSchema.partial().optional(),
  label: z.string().max(MAX_SHORT_TEXT_LEN).optional(),
  metadata: metadataRecordSchema.optional(),
}) satisfies z.ZodType<EvalStartRunRequest>;

/** Zod v4 input schema for pinning (or clearing with `null`) an Eval Dataset's Eval Baseline run. */
export const EvalPinBaselineInputSchema = z.object({
  datasetId: EvalIdSchema,
  runId: EvalIdSchema.nullable(),
});

/** Zod v4 input schema for comparing a candidate Eval Run against a baseline run. */
export const EvalCompareRunsInputSchema = z.object({
  baselineRunId: EvalIdSchema,
  candidateRunId: EvalIdSchema,
  scoreDeltaThreshold: unitScoreSchema.optional(),
});

/** Zod v4 input schema for submitting a Human Review for one Eval Run. */
export const EvalSubmitReviewInputSchema = z.object({
  runId: EvalIdSchema,
  review: EvalHumanReviewInputSchema,
});
