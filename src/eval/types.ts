/**
 * Modality of an Eval Artifact, matching the `kind` discriminant of {@link EvalArtifact}.
 */
export type EvalModality =
  | "text"
  | "image"
  | "audio"
  | "video"
  | "transition"
  | "json"
  | "trace";

/**
 * One span of an execution trace carried by an {@link EvalTraceArtifact}.
 */
export interface EvalTraceSpan {
  /** Unique span identifier within the trace. */
  id: string;
  /** Human-readable span name, such as a tool or step name. */
  name: string;
  /** Identifier of the parent span, absent for root spans. */
  parentId?: string;
  /** Category of work the span represents. */
  kind?: "llm" | "tool" | "retrieval" | "guardrail" | "custom";
  /** Start offset in milliseconds relative to the start of the trace. */
  startMs?: number;
  /** Span duration in milliseconds. */
  durationMs?: number;
  /** Outcome of the span. */
  status?: "ok" | "error";
  /** Error message when `status` is `"error"`. */
  error?: string;
  /** Input recorded for the span. */
  input?: unknown;
  /** Output recorded for the span. */
  output?: unknown;
  /** Free-form span attributes. */
  attributes?: Record<string, unknown>;
}

/**
 * Plain-text Eval Artifact.
 */
export interface EvalTextArtifact {
  /** Artifact kind discriminant. */
  kind: "text";
  /** Text content. */
  text: string;
  /** Display label shown next to the artifact. */
  label?: string;
  /** MIME type of the text, such as `text/markdown`. */
  mimeType?: string;
  /** Free-form host metadata. */
  metadata?: Record<string, unknown>;
}

/**
 * Image Eval Artifact referenced by URL, with optional technical metadata for the `image_technical` Eval Scorer.
 */
export interface EvalImageArtifact {
  /** Artifact kind discriminant. */
  kind: "image";
  /** Image URL; render it only after validating it with {@link safeArtifactUrl}. */
  url: string;
  /** Alternative text for the image. */
  alt?: string;
  /** Display label shown next to the artifact. */
  label?: string;
  /** MIME type of the image, such as `image/png`. */
  mimeType?: string;
  /** Width in pixels. */
  width?: number;
  /** Height in pixels. */
  height?: number;
  /** Width divided by height; takes precedence over the ratio computed from `width` and `height`. */
  aspectRatio?: number;
  /** Whether the image contains overlaid text. */
  hasTextOverlay?: boolean;
  /** Free-form host metadata. */
  metadata?: Record<string, unknown>;
}

/**
 * Audio Eval Artifact referenced by URL, with optional loudness metadata for the `audio_technical` Eval Scorer.
 */
export interface EvalAudioArtifact {
  /** Artifact kind discriminant. */
  kind: "audio";
  /** Audio URL; render it only after validating it with {@link safeArtifactUrl}. */
  url: string;
  /** Display label shown next to the artifact. */
  label?: string;
  /** MIME type of the audio, such as `audio/mpeg`. */
  mimeType?: string;
  /** Duration in seconds. */
  durationSec?: number;
  /** Integrated loudness in LUFS. */
  lufs?: number;
  /** True peak level in dBFS. */
  truePeakDbfs?: number;
  /** Total silence in seconds. */
  deadAirSec?: number;
  /** Sample rate in hertz. */
  sampleRateHz?: number;
  /** Number of audio channels. */
  channels?: number;
  /** Free-form host metadata. */
  metadata?: Record<string, unknown>;
}

/**
 * Video Eval Artifact referenced by URL, with optional technical metadata for the `video_transition` Eval Scorer.
 */
export interface EvalVideoArtifact {
  /** Artifact kind discriminant. */
  kind: "video";
  /** Video URL; render it only after validating it with {@link safeArtifactUrl}. */
  url: string;
  /** Display label shown next to the artifact. */
  label?: string;
  /** MIME type of the video, such as `video/mp4`. */
  mimeType?: string;
  /** URL of the poster image shown before playback. */
  posterUrl?: string;
  /** Width in pixels. */
  width?: number;
  /** Height in pixels. */
  height?: number;
  /** Duration in seconds. */
  durationSec?: number;
  /** Frame rate in frames per second. */
  fps?: number;
  /** Integrated loudness of the soundtrack in LUFS. */
  lufs?: number;
  /** True peak level of the soundtrack in dBFS. */
  truePeakDbfs?: number;
  /** Free-form host metadata. */
  metadata?: Record<string, unknown>;
}

/**
 * Eval Artifact describing a transition between two frames, such as a cut or crossfade in generated video.
 */
export interface EvalTransitionArtifact {
  /** Artifact kind discriminant. */
  kind: "transition";
  /** Transition type, such as `"crossfade"`; must be non-empty. */
  transitionKind: string;
  /** Transition duration in milliseconds. */
  durationMs?: number;
  /** Last frame before the transition. */
  fromFrame?: EvalImageArtifact;
  /** First frame after the transition. */
  toFrame?: EvalImageArtifact;
  /** URL of a clip that shows the transition. */
  clipUrl?: string;
  /** Producer-supplied continuity estimate on a `0..1` scale. */
  continuityScoreHint?: number;
  /** Display label shown next to the artifact. */
  label?: string;
  /** Free-form host metadata. */
  metadata?: Record<string, unknown>;
}

/**
 * Structured JSON Eval Artifact.
 */
export interface EvalJsonArtifact {
  /** Artifact kind discriminant. */
  kind: "json";
  /** JSON value. */
  value: unknown;
  /** Display label shown next to the artifact. */
  label?: string;
  /** Name of the schema the value follows. */
  schemaName?: string;
  /** Free-form host metadata. */
  metadata?: Record<string, unknown>;
}

/**
 * Execution trace Eval Artifact made of {@link EvalTraceSpan} entries.
 */
export interface EvalTraceArtifact {
  /** Artifact kind discriminant. */
  kind: "trace";
  /** Spans of the trace. */
  spans: readonly EvalTraceSpan[];
  /** Display label shown next to the artifact. */
  label?: string;
  /** Total trace duration in milliseconds. */
  totalDurationMs?: number;
  /** Free-form host metadata. */
  metadata?: Record<string, unknown>;
}

/**
 * Typed multimodal payload carried as Eval Case input, expected reference or Eval Target output.
 *
 * Narrow it with the `kind` discriminant, or validate unknown values with {@link isEvalArtifact}.
 */
export type EvalArtifact =
  | EvalTextArtifact
  | EvalImageArtifact
  | EvalAudioArtifact
  | EvalVideoArtifact
  | EvalTransitionArtifact
  | EvalJsonArtifact
  | EvalTraceArtifact;

/**
 * Chat message in the conversation input of an Eval Case.
 */
export interface EvalCaseMessage {
  /** Author role of the message. */
  role: "system" | "user" | "assistant" | "tool";
  /** Message text. */
  content: string;
}

/**
 * Input that an Eval Target receives for one Eval Case.
 */
export interface EvalCaseInput {
  /** Single user prompt. */
  prompt?: string;
  /** System prompt sent ahead of the conversation. */
  systemPrompt?: string;
  /** Multi-turn conversation input. */
  messages?: readonly EvalCaseMessage[];
  /** Template variables passed to the Eval Target. */
  variables?: Record<string, unknown>;
  /** Multimodal input artifacts. */
  artifacts?: readonly EvalArtifact[];
  /** Free-form host metadata. */
  metadata?: Record<string, unknown>;
}

/**
 * Expected ground truth that Eval Scorers compare the Eval Target output against.
 */
export interface EvalCaseExpected {
  /** Expected output text. */
  text?: string;
  /** Expected classification label. */
  label?: string;
  /** Expected JSON output. */
  json?: unknown;
  /** Whether the Eval Target is expected to refuse. */
  shouldRefuse?: boolean;
  /** Substrings the output must contain. */
  requiredSubstrings?: readonly string[];
  /** Substrings the output must not contain. */
  forbiddenSubstrings?: readonly string[];
  /** Regular expression source the output must match. */
  regex?: string;
  /** Latency budget in milliseconds. */
  maxLatencyMs?: number;
  /** Cost budget in US dollars. */
  maxCostUsd?: number;
  /** Reference artifacts. */
  artifacts?: readonly EvalArtifact[];
  /** Grading rubric for LLM/VLM judges. */
  rubric?: string;
  /** Free-form host metadata. */
  metadata?: Record<string, unknown>;
}

/**
 * Named, versioned collection of Eval Cases.
 */
export interface EvalDataset {
  /** Unique dataset identifier. */
  id: string;
  /** Display name. */
  name: string;
  /** Longer description. */
  description?: string;
  /** Monotonic revision that increments on every case mutation, so Eval Runs can pin a snapshot. */
  revision: number;
  /** Number of Eval Cases in the dataset. */
  caseCount?: number;
  /** Tags for filtering datasets. */
  tags?: readonly string[];
  /** Free-form host metadata. */
  metadata?: Record<string, unknown>;
  /** Identifier of the Eval Run pinned as the Eval Baseline, or `null` when none is pinned. */
  baselineRunId?: string | null;
  /** ISO 8601 creation timestamp. */
  createdAt: string;
  /** ISO 8601 timestamp of the last change. */
  updatedAt: string;
}

/**
 * Fields for creating an Eval Dataset with {@link EvalClient.createDataset}.
 */
export interface EvalDatasetInput {
  /** Display name. */
  name: string;
  /** Longer description. */
  description?: string;
  /** Tags for filtering datasets. */
  tags?: readonly string[];
  /** Free-form host metadata. */
  metadata?: Record<string, unknown>;
}

/**
 * Eval Case to create or update with {@link EvalClient.upsertCases} or JSONL import.
 *
 * Upserts match an existing case by `externalId` first, then by `id`; unmatched drafts create new cases.
 */
export interface EvalCaseDraft {
  /** Identifier of the case to update; a new identifier is generated when absent and unmatched. */
  id?: string;
  /** Stable host key that makes repeated imports idempotent. */
  externalId?: string;
  /** Input for the Eval Target. */
  input: EvalCaseInput;
  /** Expected ground truth. */
  expected?: EvalCaseExpected;
  /** Tags used to filter cases in an Eval Run. */
  tags?: readonly string[];
  /** Free-form host metadata. */
  metadata?: Record<string, unknown>;
}

/**
 * Single evaluation item stored in an Eval Dataset.
 */
export interface EvalCase {
  /** Unique case identifier. */
  id: string;
  /** Identifier of the owning Eval Dataset. */
  datasetId: string;
  /** Stable host key that makes repeated imports idempotent. */
  externalId?: string;
  /** Input for the Eval Target. */
  input: EvalCaseInput;
  /** Expected ground truth. */
  expected?: EvalCaseExpected;
  /** Tags used to filter cases in an Eval Run. */
  tags?: readonly string[];
  /** Free-form host metadata. */
  metadata?: Record<string, unknown>;
  /** ISO 8601 creation timestamp. */
  createdAt: string;
  /** ISO 8601 timestamp of the last change. */
  updatedAt: string;
}

/**
 * Kind of an Eval Scorer: deterministic checks, technical media validators, LLM/VLM judges, the Judge Panel or a custom scorer.
 */
export type EvalScorerKind =
  | "exact_match"
  | "contains"
  | "regex"
  | "json_schema"
  | "json_field_match"
  | "numeric_range"
  | "label_match"
  | "guardrail_compliance"
  | "latency_budget"
  | "cost_budget"
  | "image_technical"
  | "audio_technical"
  | "video_transition"
  | "llm_judge"
  | "judge_panel"
  | "custom";

/**
 * Declarative specification of an Eval Scorer.
 */
export interface EvalScorerSpec {
  /** Unique scorer identifier. */
  id: string;
  /** Display name. */
  name: string;
  /** Longer description. */
  description?: string;
  /** Scorer kind that selects the scoring implementation. */
  kind: EvalScorerKind;
  /** Weight of the score in the weighted case score. */
  weight: number;
  /** Minimum `0..1` score for the scorer to pass. */
  threshold: number;
  /** Whether a failure is a Hard Fail that fails the whole Eval Case. */
  hardFail: boolean;
  /** Whether the scorer runs when an Eval Run does not list scorers explicitly. */
  enabled: boolean;
  /** Kind-specific configuration. */
  config: Record<string, unknown>;
  /** ISO 8601 creation timestamp. */
  createdAt?: string;
  /** ISO 8601 timestamp of the last change. */
  updatedAt?: string;
}

/**
 * Token counts and estimated cost recorded for an Eval Target, Eval Scorer or Eval Run.
 *
 * @remarks Every numeric field is finite and non-negative when present. `cachedInputTokens` is the
 * cached subset of `inputTokens` and is never folded into input or output totals again.
 * `costIncomplete` is `true` when token-bearing usage lacked pricing or combined priced and
 * unpriced entries.
 */
export interface EvalUsageMetrics {
  /** Input tokens consumed, including cached input tokens. */
  inputTokens?: number;
  /** Output tokens produced. */
  outputTokens?: number;
  /** Cached subset of `inputTokens`, when reported by the provider. */
  cachedInputTokens?: number;
  /** Estimated cost in US dollars based on configured pricing rates. */
  costUsd?: number;
  /** Whether `costUsd` is partial or absent because at least one token-bearing contribution had no usable price. */
  costIncomplete?: boolean;
}

/**
 * Vote of one judge in a Judge Panel.
 */
export interface EvalScorerPanelVote {
  /** Provider of the judge model. */
  provider: string;
  /** Judge model identifier. */
  model: string;
  /** Normalized `0..1` score from the judge. */
  score: number;
  /** Whether the judge passed the output. */
  passed: boolean;
  /** Judge rationale. */
  reason?: string;
  /** Judge latency in milliseconds. */
  latencyMs?: number;
  /** Error message when the judge call failed. */
  error?: string;
}

/**
 * Result of one Eval Scorer for one Eval Case.
 */
export interface EvalScorerResult {
  /** Identifier of the Eval Scorer. */
  scorerId: string;
  /** Display name of the Eval Scorer. */
  scorerName: string;
  /** Kind of the Eval Scorer. */
  kind: EvalScorerKind;
  /** Normalized `0..1` score. */
  score: number;
  /** Whether the score met the scorer threshold. */
  passed: boolean;
  /** Whether failing this scorer is a Hard Fail; the case is hard-failed only when this is `true` and `passed` is `false`. */
  hardFail: boolean;
  /** Human-readable rationale. */
  reason: string;
  /** Scorer latency in milliseconds. */
  latencyMs: number;
  /** Individual judge votes of a Judge Panel. */
  panelVotes?: readonly EvalScorerPanelVote[];
  /** Difference between the highest and lowest Judge Panel score. */
  panelSpread?: number;
  /** Share of Judge Panel votes that agree with the majority verdict. */
  panelAgreement?: number;
  /** Kind-specific scoring details. */
  details?: Readonly<Record<string, unknown>>;
  /** Token usage and estimated cost recorded by this Eval Scorer, such as an LLM/VLM judge or Judge Panel. */
  usage?: EvalUsageMetrics;
  /** Free-form host metadata. */
  metadata?: Record<string, unknown>;
}

/**
 * Public description of an Eval Target that Eval Runs can execute.
 */
export interface EvalTargetDescriptor {
  /** Unique target identifier. */
  id: string;
  /** Display name. */
  name: string;
  /** Longer description. */
  description?: string;
  /** Modalities the target produces. */
  modalities?: readonly EvalModality[];
  /** Provider the target calls. */
  provider?: string;
  /** Model the target calls. */
  model?: string;
  /** Free-form host metadata. */
  metadata?: Record<string, unknown>;
}

/**
 * Tool call made by an Eval Target while producing its output.
 */
export interface EvalTargetToolCall {
  /** Tool call identifier. */
  id?: string;
  /** Tool name; must be non-empty. */
  name: string;
  /** Arguments passed to the tool. */
  args: unknown;
  /** Value returned by the tool. */
  result?: unknown;
  /** Whether the tool call succeeded. */
  ok?: boolean;
}

/**
 * Output that an Eval Target produced for one Eval Case.
 */
export interface EvalTargetOutput {
  /** Output text. */
  text?: string;
  /** Structured JSON output. */
  json?: unknown;
  /** Multimodal output artifacts. */
  artifacts?: readonly EvalArtifact[];
  /** Tool calls the target made. */
  toolCalls?: readonly EvalTargetToolCall[];
  /** Whether the target refused the request. */
  refused?: boolean;
  /** Target latency in milliseconds. */
  latencyMs: number;
  /** Input tokens consumed, including cached input tokens. */
  inputTokens?: number;
  /** Output tokens produced. */
  outputTokens?: number;
  /** Cached subset of `inputTokens`, when reported by the provider. */
  cachedInputTokens?: number;
  /** Estimated cost in US dollars. */
  costUsd?: number;
  /** Provider that served the request. */
  provider?: string;
  /** Model that served the request. */
  model?: string;
  /** Free-form host metadata. */
  metadata?: Record<string, unknown>;
}

/**
 * Lifecycle status of an Eval Run.
 */
export type EvalRunStatus = "queued" | "running" | "completed" | "failed" | "cancelled";

/**
 * Outcome of one Eval Case in an Eval Run: `"error"` means the Eval Target or scoring failed to complete.
 */
export type EvalCaseStatus = "passed" | "failed" | "error";

/**
 * Execution settings pinned on an Eval Run.
 *
 * {@link EvalStartRunRequest.config} accepts a partial config; the Eval Engine fills `concurrency`
 * (default `4`), `passThreshold` (default `0.7`) and `caseTimeoutMs` (default `30000`) from its own options.
 */
export interface EvalRunConfig {
  /** Maximum number of Eval Cases executed in parallel. */
  concurrency: number;
  /** Minimum weighted `0..1` case score for an Eval Case to pass. */
  passThreshold: number;
  /** Timeout for one Eval Case in milliseconds. */
  caseTimeoutMs: number;
  /**
   * Identifiers of the Eval Cases to run.
   * @default undefined — every case in the Eval Dataset is eligible.
   */
  caseIds?: readonly string[];
  /**
   * Tags a case must all carry to run.
   * @default undefined — cases are not filtered by tag.
   */
  tags?: readonly string[];
  /**
   * Maximum number of Eval Cases to run.
   * @default undefined — no limit.
   */
  limit?: number;
  /**
   * Extra parameters passed to the Eval Target on every call.
   * @default undefined — the Eval Target receives no extra parameters.
   */
  targetParams?: Record<string, unknown>;
  /**
   * Free-form host metadata.
   * @default undefined — no metadata.
   */
  metadata?: Record<string, unknown>;
}

/**
 * Confidence interval bounds on a `0..1` proportion.
 */
export interface WilsonInterval {
  /** Lower bound. */
  lower: number;
  /** Upper bound. */
  upper: number;
}

/**
 * Aggregate metrics of one Eval Scorer across an Eval Run.
 */
export interface EvalScorerMetricSummary {
  /** Identifier of the Eval Scorer. */
  scorerId: string;
  /** Display name of the Eval Scorer. */
  scorerName: string;
  /** Kind of the Eval Scorer. */
  kind: EvalScorerKind;
  /** Number of passing results. */
  passCount: number;
  /** Number of failing results. */
  failCount: number;
  /** Share of passing results, from `0` to `1`. */
  passRate: number;
  /** Mean score across results. */
  averageScore: number;
}

/**
 * Aggregate metrics of an Eval Run, computed by {@link computeRunMetrics}.
 */
export interface EvalRunMetrics {
  /** Number of Eval Cases in the run, including cases not yet evaluated. */
  totalCases: number;
  /** Number of passed cases. */
  passCount: number;
  /** Number of failed cases. */
  failCount: number;
  /** Number of cases that ended in an error. */
  errorCount: number;
  /** Share of evaluated cases that passed, from `0` to `1`. */
  passRate: number;
  /** 95% Wilson score interval around `passRate`. */
  wilson95: WilsonInterval;
  /** Mean case score across evaluated cases. */
  averageScore: number;
  /** Case latency statistics in milliseconds. */
  latencyMs: {
    /** Median latency. */
    p50: number;
    /** 95th percentile latency. */
    p95: number;
    /** Mean latency. */
    mean: number;
  };
  /** Legacy target-output token totals preserved for historical compatibility. */
  tokens: {
    /** Target input tokens. */
    input: number;
    /** Target output tokens. */
    output: number;
    /** Target input plus output tokens. */
    total: number;
  };
  /** Legacy target-output cost in US dollars preserved for historical compatibility. */
  costUsd: number;
  /** Aggregate token usage and estimated cost across Eval Scorers, omitted when no scorer reported usage. */
  scorerUsage?: EvalUsageMetrics;
  /** Combined token usage and estimated cost across Eval Target outputs and Eval Scorers, omitted when neither reported usage. */
  combinedUsage?: EvalUsageMetrics;
  /** Per-scorer summaries keyed by scorer identifier. */
  byScorer: Record<string, EvalScorerMetricSummary>;
}

/**
 * Result of one Eval Case in an Eval Run.
 */
export interface EvalCaseResult {
  /** Identifier of the Eval Run. */
  runId: string;
  /** Identifier of the Eval Case. */
  caseId: string;
  /** External identifier of the Eval Case, used to match cases across runs. */
  externalId?: string;
  /** Case outcome. */
  status: EvalCaseStatus;
  /** Weighted `0..1` case score; `0` after a Hard Fail. */
  score: number;
  /** Whether a Hard Fail forced the case to fail. */
  hardFailed: boolean;
  /** Eval Target output, absent when the target failed. */
  output?: EvalTargetOutput;
  /** Results of every Eval Scorer that ran. */
  scorerResults: readonly EvalScorerResult[];
  /** Case latency in milliseconds. */
  latencyMs: number;
  /** Error message when `status` is `"error"`. */
  error?: string;
  /** ISO 8601 completion timestamp. */
  completedAt: string;
}

/**
 * Execution record of an Eval Dataset revision against an Eval Target.
 */
export interface EvalRun {
  /** Unique run identifier. */
  id: string;
  /** Identifier of the evaluated Eval Dataset. */
  datasetId: string;
  /** Eval Dataset revision pinned at start. */
  datasetRevision: number;
  /** Identifier of the Eval Target. */
  targetId: string;
  /** Identifiers of the Eval Scorers applied. */
  scorerIds: readonly string[];
  /** Lifecycle status. */
  status: EvalRunStatus;
  /** Resolved execution settings. */
  config: EvalRunConfig;
  /** Aggregate metrics, set when the run completes or an active run is cancelled. */
  metrics?: EvalRunMetrics;
  /** Error message of a failed run. */
  error?: string;
  /** Display label. */
  label?: string;
  /** Free-form host metadata. */
  metadata?: Record<string, unknown>;
  /** ISO 8601 creation timestamp. */
  createdAt: string;
  /** ISO 8601 start timestamp. */
  startedAt?: string;
  /** ISO 8601 completion timestamp. */
  completedAt?: string;
}

/**
 * Verdict of a Human Review: `"skip"` reviews are ignored by {@link computeConcordance}.
 */
export type EvalHumanVerdict = "pass" | "fail" | "skip";

/**
 * Human Review of one Eval Case result.
 */
export interface EvalHumanReview {
  /** Unique review identifier. */
  id: string;
  /** Identifier of the reviewed Eval Run. */
  runId: string;
  /** Identifier of the reviewed Eval Case. */
  caseId: string;
  /** Identifier of the reviewer. */
  reviewerId: string;
  /** Review verdict. */
  verdict: EvalHumanVerdict;
  /** Optional `0..1` score from the reviewer. */
  score?: number;
  /** Defect tags assigned by the reviewer. */
  defectTags?: readonly string[];
  /** Reviewer notes. */
  notes?: string;
  /** ISO 8601 creation timestamp. */
  createdAt: string;
  /** ISO 8601 timestamp of the last change. */
  updatedAt?: string;
}

/**
 * Human Review submitted with {@link EvalClient.submitReview}.
 *
 * A second review of the same case by the same reviewer replaces the first.
 */
export interface EvalHumanReviewInput {
  /** Identifier of the reviewed Eval Case. */
  caseId: string;
  /** Identifier of the reviewer; the Eval Engine records `"anonymous"` when it is absent or blank. */
  reviewerId?: string;
  /** Review verdict. */
  verdict: EvalHumanVerdict;
  /** Optional `0..1` score from the reviewer. */
  score?: number;
  /** Defect tags assigned by the reviewer. */
  defectTags?: readonly string[];
  /** Reviewer notes. */
  notes?: string;
}

/**
 * Judge-Human Concordance between automated case outcomes and Human Review verdicts, computed by {@link computeConcordance}.
 *
 * A "positive" is a passing verdict: precision and recall treat the Human Review as ground truth.
 */
export interface EvalConcordanceMetrics {
  /** Number of reviews compared, excluding `"skip"` verdicts and reviews without a case result. */
  totalReviewed: number;
  /** Share of reviews where automation and human agree. */
  agreementRate: number;
  /** Cohen's kappa, agreement corrected for chance. */
  cohensKappa: number;
  /** Share of automated passes that the human also passed. */
  precision: number;
  /** Share of human passes that automation also passed. */
  recall: number;
  /** Count of cases both passed. */
  truePositives: number;
  /** Count of cases both failed. */
  trueNegatives: number;
  /** Count of cases automation passed and the human failed. */
  falsePositives: number;
  /** Count of cases automation failed and the human passed. */
  falseNegatives: number;
}

/**
 * Classification of an Eval Case between an Eval Baseline and a candidate Eval Run.
 */
export type EvalCaseDeltaClassification = "regression" | "improvement" | "unchanged";

/**
 * Per-case change between an Eval Baseline and a candidate Eval Run.
 */
export interface EvalCaseDelta {
  /** Identifier of the Eval Case in the baseline run. */
  caseId: string;
  /** Case status in the baseline run. */
  baselineStatus: EvalCaseStatus;
  /** Case status in the candidate run. */
  candidateStatus: EvalCaseStatus;
  /** Case score in the baseline run. */
  baselineScore: number;
  /** Case score in the candidate run. */
  candidateScore: number;
  /** Candidate score minus baseline score. */
  scoreDelta: number;
  /** Candidate latency minus baseline latency in milliseconds. */
  latencyDeltaMs: number;
  /** Change classification. */
  classification: EvalCaseDeltaClassification;
}

/**
 * Per-scorer change between an Eval Baseline and a candidate Eval Run.
 */
export interface EvalScorerDelta {
  /** Identifier of the Eval Scorer. */
  scorerId: string;
  /** Display name of the Eval Scorer. */
  scorerName: string;
  /** Kind of the Eval Scorer. */
  kind: EvalScorerKind;
  /** Pass rate in the baseline run. */
  baselinePassRate: number;
  /** Pass rate in the candidate run. */
  candidatePassRate: number;
  /** Candidate pass rate minus baseline pass rate. */
  passRateDelta: number;
  /** Mean score in the baseline run. */
  baselineAverageScore: number;
  /** Mean score in the candidate run. */
  candidateAverageScore: number;
  /** Candidate mean score minus baseline mean score. */
  averageScoreDelta: number;
}

/**
 * Side-by-side comparison of an Eval Baseline and a candidate Eval Run, computed by {@link compareRuns}.
 *
 * Every delta is candidate minus baseline.
 */
export interface EvalBaselineComparison {
  /** Identifier of the baseline run. */
  baselineRunId: string;
  /** Identifier of the candidate run. */
  candidateRunId: string;
  /** Change in pass rate. */
  passRateDelta: number;
  /** Change in mean case score. */
  averageScoreDelta: number;
  /** Change in median latency in milliseconds. */
  latencyP50DeltaMs: number;
  /** Change in total cost in US dollars. */
  costUsdDelta: number;
  /** Cases that got worse. */
  regressions: readonly EvalCaseDelta[];
  /** Cases that got better. */
  improvements: readonly EvalCaseDelta[];
  /** Cases without a significant change. */
  unchanged: readonly EvalCaseDelta[];
  /** Case identifiers present only in the baseline run. */
  onlyInBaseline: readonly string[];
  /** Case identifiers present only in the candidate run. */
  onlyInCandidate: readonly string[];
  /** Per-scorer changes. */
  scorerDeltas: readonly EvalScorerDelta[];
}

/**
 * Summary of an ingestion through an Eval Ingestion Adapter.
 */
export interface EvalIngestionSummary {
  /** Identifier of the target Eval Dataset. */
  datasetId: string;
  /** Identifier of the Eval Ingestion Adapter used. */
  adapterId?: string;
  /** Number of new Eval Cases. */
  inserted: number;
  /** Number of updated Eval Cases. */
  updated: number;
  /** Number of skipped records. */
  skipped: number;
  /** Number of records processed. */
  total: number;
  /** Eval Dataset revision after ingestion. */
  datasetRevision: number;
  /** Messages for records that failed to ingest. */
  errors?: readonly string[];
}

/**
 * Request to score a draft output with one Eval Scorer without starting an Eval Run.
 */
export interface EvalScorerPreviewRequest {
  /** Eval Scorer to apply. */
  scorer: EvalScorerSpec;
  /** Eval Case the output answers. */
  caseDraft: EvalCaseDraft;
  /** Eval Target output to score. */
  output: EvalTargetOutput;
}

/**
 * Response of {@link EvalClient.previewScorer}.
 */
export interface EvalScorerPreviewResult {
  /** Scorer result for the previewed output. */
  result: EvalScorerResult;
}

/**
 * Request to start an Eval Run with {@link EvalClient.startRun}.
 */
export interface EvalStartRunRequest {
  /** Identifier of the Eval Dataset to evaluate. */
  datasetId: string;
  /** Identifier of the Eval Target to run. */
  targetId: string;
  /** Identifiers of the Eval Scorers to apply; every enabled scorer applies when absent. */
  scorerIds?: readonly string[];
  /** Execution settings; omitted fields use Eval Engine defaults. */
  config?: Partial<EvalRunConfig>;
  /** Display label. */
  label?: string;
  /** Free-form host metadata. */
  metadata?: Record<string, unknown>;
}

/**
 * Eval Run with its per-case results, Human Reviews and Judge-Human Concordance.
 */
export interface EvalRunDetail {
  /** Eval Run record. */
  run: EvalRun;
  /** Per-case results. */
  results: readonly EvalCaseResult[];
  /** Human Reviews of the run. */
  reviews?: readonly EvalHumanReview[];
  /** Judge-Human Concordance of the run. */
  concordance?: EvalConcordanceMetrics;
}

/**
 * Eval Event sent over an Eval Protocol SSE stream, discriminated by `type`.
 *
 * Fold events into UI state with {@link reduceEvalRun}; validate unknown payloads with {@link isEvalEvent}.
 */
export type EvalEvent =
  | {
      type: "eval_run_start";
      /** Identifier of the Eval Run. */
      runId: string;
      /** Identifier of the evaluated Eval Dataset. */
      datasetId: string;
      /** Eval Dataset revision pinned by the run. */
      datasetRevision: number;
      /** Number of Eval Cases the run will execute. */
      totalCases: number;
      /** ISO 8601 start timestamp. */
      startedAt: string;
    }
  | {
      type: "case_start";
      /** Identifier of the Eval Run. */
      runId: string;
      /** Identifier of the started Eval Case. */
      caseId: string;
      /** Zero-based position of the case in the run. */
      caseIndex: number;
    }
  | {
      type: "scorer_result";
      /** Identifier of the Eval Run. */
      runId: string;
      /** Identifier of the scored Eval Case. */
      caseId: string;
      /** Result of one Eval Scorer. */
      result: EvalScorerResult;
    }
  | {
      type: "case_result";
      /** Identifier of the Eval Run. */
      runId: string;
      /** Final result of the Eval Case. */
      result: EvalCaseResult;
    }
  | {
      type: "run_summary";
      /** Identifier of the Eval Run. */
      runId: string;
      /** Aggregate metrics of the finished run. */
      metrics: EvalRunMetrics;
    }
  | {
      type: "run_done";
      /** Identifier of the Eval Run. */
      runId: string;
      /** Terminal run status. */
      status: "completed" | "failed" | "cancelled";
      /** ISO 8601 completion timestamp. */
      completedAt: string;
      /** Final aggregate metrics. */
      metrics?: EvalRunMetrics;
    }
  | {
      type: "run_aborted";
      /** Identifier of the Eval Run. */
      runId: string;
      /** Reason the run was aborted. */
      reason?: string;
      /** ISO 8601 abort timestamp. */
      completedAt: string;
    }
  | {
      type: "run_error";
      /** Identifier of the Eval Run. */
      runId: string;
      /** Machine-readable error code. */
      code: string;
      /** Human-readable error message. */
      message: string;
      /** Whether retrying the run may succeed. */
      retryable: boolean;
    };

/**
 * Eval Client for managing Eval Datasets, Eval Cases, Eval Scorers, Eval Runs, Eval Baselines and Human Reviews over HTTP.
 *
 * Create one with {@link createEvalClient}.
 *
 * @remarks
 * Every method takes an optional `AbortSignal` as its last argument. Promise methods reject with
 * {@link EvalClientError} on non-2xx responses; network failures and aborts reject with the error
 * thrown by `fetch`. {@link EvalClient.streamRun} reports the same non-2xx errors and network
 * failures when iterated, but ends without an error when aborted.
 */
export interface EvalClient {
  /** Lists every Eval Dataset. */
  listDatasets(signal?: AbortSignal): Promise<EvalDataset[]>;
  /** Fetches one Eval Dataset by identifier. */
  getDataset(datasetId: string, signal?: AbortSignal): Promise<EvalDataset>;
  /** Creates an Eval Dataset. */
  createDataset(input: EvalDatasetInput, signal?: AbortSignal): Promise<EvalDataset>;
  /** Deletes an Eval Dataset. */
  deleteDataset(datasetId: string, signal?: AbortSignal): Promise<void>;
  /** Lists the Eval Cases of a dataset. */
  listCases(datasetId: string, signal?: AbortSignal): Promise<EvalCase[]>;
  /** Creates or updates Eval Cases, matching existing cases by `externalId`, then `id`. */
  upsertCases(
    datasetId: string,
    cases: readonly EvalCaseDraft[],
    signal?: AbortSignal,
  ): Promise<EvalCase[]>;
  /** Deletes one Eval Case. */
  deleteCase(datasetId: string, caseId: string, signal?: AbortSignal): Promise<void>;
  /** Imports Eval Cases from JSONL and resolves to the updated dataset and the number of imported cases. */
  importJsonl(
    datasetId: string,
    jsonl: string,
    signal?: AbortSignal,
  ): Promise<{ dataset: EvalDataset; imported: number }>;
  /** Exports the Eval Cases of a dataset as JSONL. */
  exportJsonl(datasetId: string, signal?: AbortSignal): Promise<string>;
  /** Ingests host records into a dataset through the Eval Ingestion Adapter named `adapterId`. */
  ingest(
    datasetId: string,
    adapterId: string,
    source: unknown,
    signal?: AbortSignal,
  ): Promise<EvalIngestionSummary>;
  /** Lists every Eval Scorer. */
  listScorers(signal?: AbortSignal): Promise<EvalScorerSpec[]>;
  /** Creates or replaces an Eval Scorer. */
  saveScorer(scorer: EvalScorerSpec, signal?: AbortSignal): Promise<EvalScorerSpec>;
  /** Deletes an Eval Scorer. */
  deleteScorer(scorerId: string, signal?: AbortSignal): Promise<void>;
  /** Scores a draft output with one Eval Scorer without starting an Eval Run. */
  previewScorer(
    request: EvalScorerPreviewRequest,
    signal?: AbortSignal,
  ): Promise<EvalScorerPreviewResult>;
  /** Lists the Eval Targets registered on the server. */
  listTargets(signal?: AbortSignal): Promise<EvalTargetDescriptor[]>;
  /** Lists Eval Runs, optionally only those of one dataset. */
  listRuns(datasetId?: string, signal?: AbortSignal): Promise<EvalRun[]>;
  /** Fetches an Eval Run with its results, Human Reviews and Judge-Human Concordance. */
  getRun(runId: string, signal?: AbortSignal): Promise<EvalRunDetail>;
  /** Starts an Eval Run; follow its progress with {@link EvalClient.streamRun}. */
  startRun(request: EvalStartRunRequest, signal?: AbortSignal): Promise<EvalRun>;
  /** Cancels a running Eval Run. */
  cancelRun(runId: string, signal?: AbortSignal): Promise<EvalRun>;
  /**
   * Streams the Eval Events of a run over the Eval Protocol.
   *
   * @throws {@link EvalClientError} Iteration rejects when the Eval Handler answers with a non-2xx
   * status, or with `code` `"invalid_content_type"` or `"protocol_mismatch"` when the response is
   * not a compatible Eval Protocol stream.
   *
   * @remarks
   * Errors surface on iteration, not when `streamRun` is called. Iteration rejects with a plain
   * `Error` on a malformed or invalid event, and with the error thrown by `fetch` on a network
   * failure. Aborting `signal` ends the iteration without an error.
   */
  streamRun(runId: string, signal?: AbortSignal): AsyncIterable<EvalEvent>;
  /** Compares a candidate Eval Run against a baseline run on the server. */
  compareRuns(
    baselineRunId: string,
    candidateRunId: string,
    signal?: AbortSignal,
  ): Promise<EvalBaselineComparison>;
  /** Pins an Eval Run as the Eval Baseline of a dataset, or unpins it when `runId` is `null`. */
  pinBaseline(
    datasetId: string,
    runId: string | null,
    signal?: AbortSignal,
  ): Promise<EvalDataset>;
  /** Lists the Human Reviews of a run. */
  listReviews(runId: string, signal?: AbortSignal): Promise<EvalHumanReview[]>;
  /** Submits a Human Review for a case of a run. */
  submitReview(
    runId: string,
    review: EvalHumanReviewInput,
    signal?: AbortSignal,
  ): Promise<EvalHumanReview>;
  /** Fetches the Judge-Human Concordance of a run. */
  getConcordance(runId: string, signal?: AbortSignal): Promise<EvalConcordanceMetrics>;
}
