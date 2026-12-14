import type {
  EvalCaseResult,
  EvalConcordanceMetrics,
  EvalHumanReview,
  EvalRunMetrics,
  EvalScorerKind,
  EvalScorerMetricSummary,
  EvalScorerSpec,
  EvalTargetOutput,
  EvalUsageMetrics,
  WilsonInterval,
} from "./types.js";

export type { WilsonInterval } from "./types.js";

const WILSON_Z_95 = 1.959963984540054;

function isNonNegativeFinite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function safeAdd(a: number, b: number): number {
  const sum = a + b;
  return Number.isFinite(sum) ? sum : Number.MAX_VALUE;
}

function sanitizeUsageEntry(value: EvalUsageMetrics | undefined): EvalUsageMetrics | undefined {
  if (value === undefined) {
    return undefined;
  }
  const inputTokens = isNonNegativeFinite(value.inputTokens) ? value.inputTokens : undefined;
  const outputTokens = isNonNegativeFinite(value.outputTokens) ? value.outputTokens : undefined;
  const cachedInputTokens = isNonNegativeFinite(value.cachedInputTokens)
    ? value.cachedInputTokens
    : undefined;
  const costUsd = isNonNegativeFinite(value.costUsd) ? value.costUsd : undefined;
  const explicitIncomplete = value.costIncomplete === true;

  if (
    inputTokens === undefined &&
    outputTokens === undefined &&
    cachedInputTokens === undefined &&
    costUsd === undefined &&
    !explicitIncomplete
  ) {
    return undefined;
  }

  const hasPositiveTokens =
    (inputTokens !== undefined && inputTokens > 0) ||
    (outputTokens !== undefined && outputTokens > 0) ||
    (cachedInputTokens !== undefined && cachedInputTokens > 0);
  const costIncomplete = explicitIncomplete || (costUsd === undefined && hasPositiveTokens);

  return {
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
    ...(costUsd !== undefined ? { costUsd } : {}),
    ...(costIncomplete ? { costIncomplete: true } : {}),
  };
}

function extractTargetOutputUsage(
  output: EvalTargetOutput | undefined,
): EvalUsageMetrics | undefined {
  if (output === undefined) {
    return undefined;
  }
  return mergeEvalUsage({
    ...(output.inputTokens !== undefined ? { inputTokens: output.inputTokens } : {}),
    ...(output.outputTokens !== undefined ? { outputTokens: output.outputTokens } : {}),
    ...(output.cachedInputTokens !== undefined
      ? { cachedInputTokens: output.cachedInputTokens }
      : {}),
    ...(output.costUsd !== undefined ? { costUsd: output.costUsd } : {}),
  });
}

/**
 * Merges one or more {@link EvalUsageMetrics} records into a single finite, non-negative total.
 *
 * Non-finite and negative numbers are dropped, explicit zeros are preserved, absent fields are
 * never invented, and overflowing sums are clamped to stay finite. Sets `costIncomplete: true`
 * when any token-bearing contribution lacks a usable `costUsd`, combines priced and unpriced
 * token-bearing entries, or already carries `costIncomplete: true`.
 *
 * @param values - Usage records to sum; `undefined` and empty entries are ignored.
 * @returns The merged usage record, or `undefined` when no usable usage field was provided.
 * @example
 * ```ts
 * import { mergeEvalUsage } from "@pelen/kit/eval";
 *
 * const total = mergeEvalUsage(
 *   { inputTokens: 100, outputTokens: 20, cachedInputTokens: 40, costUsd: 0.01 },
 *   { inputTokens: 50, outputTokens: 10, costUsd: 0.005 },
 * );
 * console.log(total?.inputTokens, total?.costUsd);
 * ```
 */
export function mergeEvalUsage(
  ...values: readonly (EvalUsageMetrics | undefined)[]
): EvalUsageMetrics | undefined {
  let inputTokens: number | undefined;
  let outputTokens: number | undefined;
  let cachedInputTokens: number | undefined;
  let costUsd: number | undefined;
  let costIncomplete = false;
  let hasAny = false;

  for (const raw of values) {
    const entry = sanitizeUsageEntry(raw);
    if (entry === undefined) {
      continue;
    }
    hasAny = true;
    if (entry.inputTokens !== undefined) {
      inputTokens =
        inputTokens === undefined ? entry.inputTokens : safeAdd(inputTokens, entry.inputTokens);
    }
    if (entry.outputTokens !== undefined) {
      outputTokens =
        outputTokens === undefined
          ? entry.outputTokens
          : safeAdd(outputTokens, entry.outputTokens);
    }
    if (entry.cachedInputTokens !== undefined) {
      cachedInputTokens =
        cachedInputTokens === undefined
          ? entry.cachedInputTokens
          : safeAdd(cachedInputTokens, entry.cachedInputTokens);
    }
    if (entry.costUsd !== undefined) {
      costUsd = costUsd === undefined ? entry.costUsd : safeAdd(costUsd, entry.costUsd);
    }
    if (entry.costIncomplete === true) {
      costIncomplete = true;
    }
  }

  if (!hasAny) {
    return undefined;
  }

  return {
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
    ...(costUsd !== undefined ? { costUsd } : {}),
    ...(costIncomplete ? { costIncomplete: true } : {}),
  };
}

/**
 * Separates and combines Eval Target and Eval Scorer usage for a single {@link EvalCaseResult}.
 *
 * Invalid (`NaN`, infinite or negative) values are ignored so malformed payloads cannot contaminate
 * case totals. Absent sources stay `undefined` rather than being invented as zeros.
 *
 * @param result - Completed case result containing an optional target output and scorer results.
 * @returns Separate `targetUsage`, `scorerUsage` and `combinedUsage` objects, omitting any that had no usable data.
 * @example
 * ```ts
 * import { computeCaseUsage } from "@pelen/kit/eval";
 * import type { EvalCaseResult } from "@pelen/kit/eval";
 *
 * declare const caseResult: EvalCaseResult;
 *
 * const { targetUsage, scorerUsage, combinedUsage } = computeCaseUsage(caseResult);
 * console.log(targetUsage?.costUsd, scorerUsage?.costUsd, combinedUsage?.costUsd);
 * ```
 */
export function computeCaseUsage(result: EvalCaseResult): {
  targetUsage?: EvalUsageMetrics;
  scorerUsage?: EvalUsageMetrics;
  combinedUsage?: EvalUsageMetrics;
} {
  const targetUsage = extractTargetOutputUsage(result.output);
  const scorerUsage = mergeEvalUsage(...result.scorerResults.map((sr) => sr.usage));
  const combinedUsage = mergeEvalUsage(targetUsage, scorerUsage);

  return {
    ...(targetUsage !== undefined ? { targetUsage } : {}),
    ...(scorerUsage !== undefined ? { scorerUsage } : {}),
    ...(combinedUsage !== undefined ? { combinedUsage } : {}),
  };
}

/**
 * Computes the two-sided 95% Wilson score confidence interval for a pass rate.
 *
 * Unlike the normal approximation, the interval stays inside `0..1` and is meaningful for small
 * runs and pass rates near `0` or `1`.
 *
 * @param passed - Number of passing cases; clamped to `0..total`.
 * @param total - Number of evaluated cases.
 * @returns The `lower` and `upper` bounds; `{ lower: 0, upper: 0 }` when `total` is not positive or an input is not finite.
 * @example
 * ```ts
 * import { wilsonInterval95 } from "@pelen/kit/eval";
 *
 * const { lower, upper } = wilsonInterval95(42, 50);
 * console.log(`pass rate 84% (95% CI ${(lower * 100).toFixed(1)}–${(upper * 100).toFixed(1)}%)`);
 * ```
 */
export function wilsonInterval95(passed: number, total: number): WilsonInterval {
  if (!Number.isFinite(passed) || !Number.isFinite(total) || total <= 0) {
    return { lower: 0, upper: 0 };
  }

  const clampedPassed = Math.min(total, Math.max(0, passed));
  const p = clampedPassed / total;
  const z2 = WILSON_Z_95 * WILSON_Z_95;
  const denom = 1 + z2 / total;
  const center = (p + z2 / (2 * total)) / denom;
  const margin =
    (WILSON_Z_95 * Math.sqrt((p * (1 - p)) / total + z2 / (4 * total * total))) / denom;

  const lower = clampedPassed <= 0 ? 0 : Math.max(0, center - margin);
  const upper = clampedPassed >= total ? 1 : Math.min(1, center + margin);

  return { lower, upper };
}

/**
 * Computes the nearest-rank percentile of a list of numbers without mutating it.
 *
 * @param values - Sample values; non-finite values are ignored.
 * @param p - Percentile from `0` to `100`; values outside the range are clamped.
 * @returns The percentile value, or `0` when there are no finite values or `p` is not finite.
 * @example
 * ```ts
 * import { percentile } from "@pelen/kit/eval";
 *
 * const latencies = [120, 95, 310, 180, 101];
 * percentile(latencies, 50); // 120
 * percentile(latencies, 95); // 310
 * ```
 */
export function percentile(values: readonly number[], p: number): number {
  if (!Number.isFinite(p) || values.length === 0) {
    return 0;
  }

  const finite = values.filter((v) => Number.isFinite(v));
  if (finite.length === 0) {
    return 0;
  }

  const sorted = finite.sort((a, b) => a - b);
  const clampedP = Math.min(100, Math.max(0, p));
  if (clampedP <= 0) {
    return sorted[0] ?? 0;
  }

  const rank = Math.ceil((clampedP / 100) * sorted.length);
  const index = Math.min(sorted.length - 1, Math.max(0, rank - 1));
  return sorted[index] ?? 0;
}

interface ScorerAccumulator {
  scorerId: string;
  scorerName: string;
  kind: EvalScorerKind;
  passCount: number;
  failCount: number;
  scoreSum: number;
  count: number;
}

/**
 * Aggregates per-case results into the {@link EvalRunMetrics} of an Eval Run.
 *
 * Pass rate, mean score, latency percentiles and the Wilson interval cover evaluated cases only.
 * Legacy `tokens` and `costUsd` remain target-output totals for backward compatibility; optional
 * `scorerUsage` and `combinedUsage` add Eval Scorer and combined target-plus-scorer totals when
 * reported, dropping non-finite or negative values and clamping overflowing sums.
 *
 * @param results - Per-case results evaluated so far.
 * @param scorers - Eval Scorers of the run; listed scorers appear in `byScorer` even without results.
 * @param _passThreshold - Unused; case `status` already reflects the run pass threshold.
 * @param totalCases - Planned case count reported as `totalCases`; never lower than `results.length`.
 * @returns The aggregate metrics.
 * @example
 * ```ts
 * import { computeRunMetrics } from "@pelen/kit/eval";
 * import type { EvalRunDetail } from "@pelen/kit/eval";
 *
 * declare const detail: EvalRunDetail;
 *
 * const metrics = computeRunMetrics(detail.results, undefined, undefined, 120);
 * console.log(metrics.passRate, metrics.wilson95, metrics.combinedUsage?.costUsd);
 * ```
 */
export function computeRunMetrics(
  results: readonly EvalCaseResult[],
  scorers?: readonly EvalScorerSpec[],
  _passThreshold?: number,
  totalCases?: number,
): EvalRunMetrics {
  void _passThreshold;
  const evaluatedCount = results.length;
  const resolvedTotalCases =
    totalCases !== undefined && Number.isFinite(totalCases)
      ? Math.max(evaluatedCount, Math.trunc(totalCases))
      : evaluatedCount;
  let passCount = 0;
  let failCount = 0;
  let errorCount = 0;
  let scoreSum = 0;
  let latencySum = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let costUsd = 0;

  const latencies: number[] = [];
  const scorerUsages: EvalUsageMetrics[] = [];
  const combinedUsages: EvalUsageMetrics[] = [];
  const scorerMap = new Map<string, ScorerAccumulator>();

  if (scorers !== undefined) {
    for (const spec of scorers) {
      scorerMap.set(spec.id, {
        scorerId: spec.id,
        scorerName: spec.name,
        kind: spec.kind,
        passCount: 0,
        failCount: 0,
        scoreSum: 0,
        count: 0,
      });
    }
  }

  for (const result of results) {
    if (result.status === "passed") {
      passCount += 1;
    } else if (result.status === "failed") {
      failCount += 1;
    } else if (result.status === "error") {
      errorCount += 1;
    }

    scoreSum += result.score;
    latencies.push(result.latencyMs);
    latencySum += result.latencyMs;

    if (result.output !== undefined) {
      if (isNonNegativeFinite(result.output.inputTokens)) {
        inputTokens = safeAdd(inputTokens, result.output.inputTokens);
      }
      if (isNonNegativeFinite(result.output.outputTokens)) {
        outputTokens = safeAdd(outputTokens, result.output.outputTokens);
      }
      if (isNonNegativeFinite(result.output.costUsd)) {
        costUsd = safeAdd(costUsd, result.output.costUsd);
      }
    }

    const caseUsage = computeCaseUsage(result);
    if (caseUsage.scorerUsage !== undefined) {
      scorerUsages.push(caseUsage.scorerUsage);
    }
    if (caseUsage.combinedUsage !== undefined) {
      combinedUsages.push(caseUsage.combinedUsage);
    }

    for (const sr of result.scorerResults) {
      let acc = scorerMap.get(sr.scorerId);
      if (acc === undefined) {
        acc = {
          scorerId: sr.scorerId,
          scorerName: sr.scorerName,
          kind: sr.kind,
          passCount: 0,
          failCount: 0,
          scoreSum: 0,
          count: 0,
        };
        scorerMap.set(sr.scorerId, acc);
      }
      if (sr.passed) {
        acc.passCount += 1;
      } else {
        acc.failCount += 1;
      }
      acc.scoreSum += sr.score;
      acc.count += 1;
    }
  }

  const byScorer: Record<string, EvalScorerMetricSummary> = Object.fromEntries(
    Array.from(scorerMap.entries(), ([id, acc]): [string, EvalScorerMetricSummary] => [
      id,
      {
        scorerId: acc.scorerId,
        scorerName: acc.scorerName,
        kind: acc.kind,
        passCount: acc.passCount,
        failCount: acc.failCount,
        passRate: acc.count > 0 ? acc.passCount / acc.count : 0,
        averageScore: acc.count > 0 ? acc.scoreSum / acc.count : 0,
      },
    ]),
  );

  const passRate = evaluatedCount > 0 ? passCount / evaluatedCount : 0;
  const scorerUsage = mergeEvalUsage(...scorerUsages);
  const combinedUsage = mergeEvalUsage(...combinedUsages);

  return {
    totalCases: resolvedTotalCases,
    passCount,
    failCount,
    errorCount,
    passRate,
    wilson95: wilsonInterval95(passCount, evaluatedCount),
    averageScore: evaluatedCount > 0 ? scoreSum / evaluatedCount : 0,
    latencyMs: {
      p50: percentile(latencies, 50),
      p95: percentile(latencies, 95),
      mean: latencies.length > 0 ? latencySum / latencies.length : 0,
    },
    tokens: {
      input: inputTokens,
      output: outputTokens,
      total: safeAdd(inputTokens, outputTokens),
    },
    costUsd,
    ...(scorerUsage !== undefined ? { scorerUsage } : {}),
    ...(combinedUsage !== undefined ? { combinedUsage } : {}),
    byScorer,
  };
}

/**
 * Computes Judge-Human Concordance between automated case outcomes and Human Review verdicts.
 *
 * A case counts as an automated pass when its `status` is `"passed"`. Reviews with verdict `"skip"`
 * and reviews whose case has no result are ignored.
 *
 * @param results - Per-case results of the Eval Run.
 * @param reviews - Human Reviews of the same run.
 * @returns Agreement rate, Cohen's kappa, precision, recall and confusion counts; all zero when nothing was compared.
 * @example
 * ```ts
 * import { computeConcordance, createEvalClient } from "@pelen/kit/eval";
 *
 * const client = createEvalClient({ baseUrl: "https://example.com/api/eval" });
 * const detail = await client.getRun("run-1");
 * const reviews = await client.listReviews("run-1");
 *
 * const { agreementRate, cohensKappa } = computeConcordance(detail.results, reviews);
 * console.log(agreementRate, cohensKappa);
 * ```
 */
export function computeConcordance(
  results: readonly EvalCaseResult[],
  reviews: readonly EvalHumanReview[],
): EvalConcordanceMetrics {
  const resultsByCaseId = new Map<string, EvalCaseResult>();
  for (const result of results) {
    resultsByCaseId.set(result.caseId, result);
  }

  let truePositives = 0;
  let trueNegatives = 0;
  let falsePositives = 0;
  let falseNegatives = 0;

  for (const review of reviews) {
    if (review.verdict === "skip") {
      continue;
    }
    const caseResult = resultsByCaseId.get(review.caseId);
    if (caseResult === undefined) {
      continue;
    }
    const autoPass = caseResult.status === "passed";
    const humanPass = review.verdict === "pass";

    if (autoPass && humanPass) {
      truePositives += 1;
    } else if (!autoPass && !humanPass) {
      trueNegatives += 1;
    } else if (autoPass && !humanPass) {
      falsePositives += 1;
    } else {
      falseNegatives += 1;
    }
  }

  const totalReviewed = truePositives + trueNegatives + falsePositives + falseNegatives;
  if (totalReviewed === 0) {
    return {
      totalReviewed: 0,
      agreementRate: 0,
      cohensKappa: 0,
      precision: 0,
      recall: 0,
      truePositives: 0,
      trueNegatives: 0,
      falsePositives: 0,
      falseNegatives: 0,
    };
  }

  const agreementRate = (truePositives + trueNegatives) / totalReviewed;
  const precision =
    truePositives + falsePositives > 0
      ? truePositives / (truePositives + falsePositives)
      : 0;
  const recall =
    truePositives + falseNegatives > 0
      ? truePositives / (truePositives + falseNegatives)
      : 0;

  const pAutoPass = (truePositives + falsePositives) / totalReviewed;
  const pAutoFail = (trueNegatives + falseNegatives) / totalReviewed;
  const pHumanPass = (truePositives + falseNegatives) / totalReviewed;
  const pHumanFail = (trueNegatives + falsePositives) / totalReviewed;
  const pExpected = pAutoPass * pHumanPass + pAutoFail * pHumanFail;

  let cohensKappa: number;
  if (Math.abs(1 - pExpected) < 1e-12) {
    cohensKappa = agreementRate === 1 ? 1 : 0;
  } else {
    cohensKappa = (agreementRate - pExpected) / (1 - pExpected);
  }

  return {
    totalReviewed,
    agreementRate,
    cohensKappa,
    precision,
    recall,
    truePositives,
    trueNegatives,
    falsePositives,
    falseNegatives,
  };
}
