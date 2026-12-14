/**
 * Isomorphic Eval Client, Eval Protocol parser and encoder, run reducer, statistics, baseline comparison and JSONL codec.
 *
 * Shared by browsers and servers: zero runtime dependencies and no Node-only APIs. Server-side Eval Engine,
 * Eval Stores and Eval Scorers live in `@pelen/kit/eval/server`.
 *
 * @packageDocumentation
 */

export type {
  EvalArtifact,
  EvalAudioArtifact,
  EvalBaselineComparison,
  EvalCase,
  EvalCaseDelta,
  EvalCaseDeltaClassification,
  EvalCaseDraft,
  EvalCaseExpected,
  EvalCaseInput,
  EvalCaseMessage,
  EvalCaseResult,
  EvalCaseStatus,
  EvalClient,
  EvalConcordanceMetrics,
  EvalDataset,
  EvalDatasetInput,
  EvalEvent,
  EvalHumanReview,
  EvalHumanReviewInput,
  EvalHumanVerdict,
  EvalImageArtifact,
  EvalIngestionSummary,
  EvalJsonArtifact,
  EvalModality,
  EvalRun,
  EvalRunConfig,
  EvalRunDetail,
  EvalRunMetrics,
  EvalRunStatus,
  EvalScorerDelta,
  EvalScorerKind,
  EvalScorerMetricSummary,
  EvalScorerPanelVote,
  EvalScorerPreviewRequest,
  EvalScorerPreviewResult,
  EvalScorerResult,
  EvalScorerSpec,
  EvalStartRunRequest,
  EvalTargetDescriptor,
  EvalTargetOutput,
  EvalTargetToolCall,
  EvalTextArtifact,
  EvalTraceArtifact,
  EvalTraceSpan,
  EvalTransitionArtifact,
  EvalUsageMetrics,
  EvalVideoArtifact,
  WilsonInterval,
} from "./types.js";

export { safeArtifactUrl, type SafeArtifactUrlOptions } from "./artifact-url.js";

export {
  createEvalSSEParser,
  encodeEvalSSE,
  EVAL_PROTOCOL_HEADER,
  EVAL_PROTOCOL_VERSION,
  isEvalArtifact,
  isEvalEvent,
  isEvalTargetToolCall,
  type EvalSSEParser,
  type EvalSSEParserOptions,
} from "./protocol.js";

export {
  initialEvalRunStreamState,
  reduceEvalRun,
  type EvalRunStreamState,
} from "./reducer.js";

export {
  computeCaseUsage,
  computeConcordance,
  computeRunMetrics,
  mergeEvalUsage,
  percentile,
  wilsonInterval95,
} from "./stats.js";

export {
  compareRuns,
  type CompareRunsOptions,
  type EvalRunComparisonInput,
} from "./compare.js";

export { parseEvalDatasetJsonl, serializeEvalDatasetJsonl } from "./jsonl.js";

export {
  createEvalClient,
  EvalClientError,
  type CreateEvalClientOptions,
  type EvalHeadersOption,
} from "./client.js";

export { evalEndpoints, type EvalEndpoints } from "./endpoints.js";
