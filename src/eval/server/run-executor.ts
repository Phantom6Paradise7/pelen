import {
  computeRunMetrics,
  type EvalCase,
  type EvalCaseResult,
  type EvalEvent,
  type EvalRun,
  type EvalScorerResult,
  type EvalScorerSpec,
  type EvalTargetOutput,
} from "../index.js";
import { EvalEngineError, sanitizeEvalError } from "./errors.js";
import type { RunStreamState } from "./run-streams.js";
import type { EvalJudgeRouter, EvalScorerRegistry } from "./scorers/types.js";
import type { EvalStore } from "./stores/types.js";
import type { EvalTarget } from "./targets.js";

const MIN_CONCURRENCY = 1;
const MAX_CONCURRENCY = 16;

export interface ActiveRunState {
  run: EvalRun;
  abortController: AbortController;
  cancelled: boolean;
  finalized: boolean;
  results: EvalCaseResult[];
  scorers: readonly EvalScorerSpec[];
  totalCases: number;
  stream: RunStreamState;
  executionPromise?: Promise<void>;
}

export interface RunExecutorDeps {
  store: EvalStore;
  scorerRegistry: EvalScorerRegistry;
  router?: EvalJudgeRouter;
  skipJudgesOnHardFail: boolean;
  onError?: (err: unknown) => void;
  emitEvent: (stream: RunStreamState, event: EvalEvent) => void;
  releaseActiveRun: (runId: string, active: ActiveRunState) => void;
}

export function reportSafe(onError: ((err: unknown) => void) | undefined, err: unknown): void {
  try {
    onError?.(err);
  } catch {
    // Error callback failures must never break engine execution.
  }
}

export function clampConcurrency(value: number | undefined, fallback: number): number {
  const candidate = value !== undefined && Number.isFinite(value) ? Math.floor(value) : fallback;
  return Math.min(MAX_CONCURRENCY, Math.max(MIN_CONCURRENCY, candidate));
}

export function clampUnit(value: number | undefined, fallback: number): number {
  const candidate = value !== undefined && Number.isFinite(value) ? value : fallback;
  return Math.min(1, Math.max(0, candidate));
}

export function resolvePositiveTimeout(value: number | undefined, fallback: number): number {
  if (value !== undefined && Number.isFinite(value) && value > 0) {
    return Math.floor(value);
  }
  return fallback;
}

function isJudgeScorer(spec: EvalScorerSpec): boolean {
  return spec.kind === "llm_judge" || spec.kind === "judge_panel";
}

function normalizeTargetOutput(
  output: EvalTargetOutput,
  fallbackLatencyMs: number,
): EvalTargetOutput {
  const latencyMs =
    typeof output.latencyMs === "number" &&
    Number.isFinite(output.latencyMs) &&
    output.latencyMs >= 0
      ? output.latencyMs
      : fallbackLatencyMs;
  if (output.latencyMs === latencyMs) {
    return output;
  }
  return {
    ...output,
    latencyMs,
  };
}

async function raceWithSignal<T>(work: () => Promise<T> | T, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    throw signal.reason ?? new DOMException("Aborted", "AbortError");
  }

  let onAbort!: () => void;
  const abortPromise = new Promise<never>((_resolve, reject) => {
    onAbort = () => {
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });

  const workPromise = Promise.resolve().then(work);
  workPromise.catch(() => {});

  try {
    const result = await Promise.race([workPromise, abortPromise]);
    if (signal.aborted) {
      throw signal.reason ?? new DOMException("Aborted", "AbortError");
    }
    return result;
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

function computeWeightedScore(
  results: readonly EvalScorerResult[],
  specsById: ReadonlyMap<string, EvalScorerSpec>,
): number {
  if (results.length === 0) {
    return 1;
  }

  let weightedSum = 0;
  let totalWeight = 0;
  for (const res of results) {
    const spec = specsById.get(res.scorerId);
    const weight =
      spec !== undefined && Number.isFinite(spec.weight) && spec.weight >= 0 ? spec.weight : 1;
    weightedSum += res.score * weight;
    totalWeight += weight;
  }

  if (totalWeight <= 0) {
    const sum = results.reduce((acc, item) => acc + item.score, 0);
    return clampUnit(sum / results.length, 0);
  }

  return clampUnit(weightedSum / totalWeight, 0);
}

async function executeScorerSafely(
  deps: RunExecutorDeps,
  runId: string,
  spec: EvalScorerSpec,
  evalCase: EvalCase,
  output: EvalTargetOutput,
  signal: AbortSignal,
): Promise<EvalScorerResult> {
  const start = performance.now();
  try {
    const fn = deps.scorerRegistry.resolve(spec);
    const raw = await raceWithSignal(
      () =>
        fn({
          evalCase,
          output,
          spec,
          signal,
          runId,
          ...(deps.router !== undefined ? { router: deps.router } : {}),
        }),
      signal,
    );
    return {
      ...raw,
      scorerId: raw.scorerId || spec.id,
      scorerName: raw.scorerName || spec.name,
      kind: raw.kind || spec.kind,
      score: clampUnit(raw.score, 0),
      hardFail: spec.hardFail || raw.hardFail,
      latencyMs:
        Number.isFinite(raw.latencyMs) && raw.latencyMs >= 0
          ? raw.latencyMs
          : Math.max(0, Math.round(performance.now() - start)),
    };
  } catch (err) {
    if (signal.aborted) {
      throw err;
    }
    reportSafe(deps.onError, err);
    const safe = sanitizeEvalError(err);
    return {
      scorerId: spec.id,
      scorerName: spec.name,
      kind: spec.kind,
      score: 0,
      passed: false,
      hardFail: spec.hardFail,
      reason: safe.message,
      latencyMs: Math.max(0, Math.round(performance.now() - start)),
    };
  }
}

async function runScorerBatch(
  deps: RunExecutorDeps,
  active: ActiveRunState,
  scorers: readonly EvalScorerSpec[],
  evalCase: EvalCase,
  output: EvalTargetOutput,
  caseSignal: AbortSignal,
  scorerResults: EvalScorerResult[],
): Promise<{ aborted: boolean; hardFailed: boolean }> {
  const runSignal = active.abortController.signal;
  const runId = active.run.id;
  let hardFailed = false;

  for (const spec of scorers) {
    if (active.cancelled || runSignal.aborted) {
      return { aborted: true, hardFailed };
    }
    const sr = await executeScorerSafely(deps, runId, spec, evalCase, output, caseSignal);
    if (active.cancelled || runSignal.aborted) {
      return { aborted: true, hardFailed };
    }
    scorerResults.push(sr);
    deps.emitEvent(active.stream, {
      type: "scorer_result",
      runId,
      caseId: evalCase.id,
      result: sr,
    });
    if ((spec.hardFail || sr.hardFail) && !sr.passed) {
      hardFailed = true;
    }
  }

  return { aborted: false, hardFailed };
}

async function runSingleCase(
  deps: RunExecutorDeps,
  active: ActiveRunState,
  target: EvalTarget,
  evalCase: EvalCase,
  caseIndex: number,
  deterministicScorers: readonly EvalScorerSpec[],
  judgeScorers: readonly EvalScorerSpec[],
  specsById: ReadonlyMap<string, EvalScorerSpec>,
): Promise<EvalCaseResult | null> {
  const runSignal = active.abortController.signal;
  if (active.cancelled || runSignal.aborted) {
    return null;
  }

  const runId = active.run.id;
  const { config } = active.run;
  deps.emitEvent(active.stream, {
    type: "case_start",
    runId,
    caseId: evalCase.id,
    caseIndex,
  });

  const start = performance.now();
  const timeoutAc = new AbortController();
  const timeoutTimer = setTimeout(() => {
    timeoutAc.abort(new DOMException("Case execution timed out", "TimeoutError"));
  }, config.caseTimeoutMs);
  const caseSignal = AbortSignal.any([runSignal, timeoutAc.signal]);

  let caseResult: EvalCaseResult | null = null;
  try {
    let rawOutput: EvalTargetOutput;
    try {
      rawOutput = await raceWithSignal(
        () =>
          target.execute(evalCase, {
            signal: caseSignal,
            runId,
            datasetId: active.run.datasetId,
            caseId: evalCase.id,
            caseIndex,
            ...(config.targetParams !== undefined ? { targetParams: config.targetParams } : {}),
          }),
        caseSignal,
      );
    } catch (err) {
      if (active.cancelled || runSignal.aborted) {
        return null;
      }
      const elapsed = Math.max(0, Math.round(performance.now() - start));
      const errorMessage = timeoutAc.signal.aborted
        ? `Case execution timed out after ${config.caseTimeoutMs}ms.`
        : err instanceof EvalEngineError
          ? err.message
          : "Target execution failed.";
      if (!(err instanceof EvalEngineError) && !timeoutAc.signal.aborted) {
        reportSafe(deps.onError, err);
      }

      caseResult = {
        runId,
        caseId: evalCase.id,
        ...(evalCase.externalId !== undefined ? { externalId: evalCase.externalId } : {}),
        status: "error",
        score: 0,
        hardFailed: false,
        scorerResults: [],
        latencyMs: elapsed,
        error: errorMessage,
        completedAt: new Date().toISOString(),
      };
    }

    if (caseResult === null) {
      if (active.cancelled || runSignal.aborted) {
        return null;
      }
      const targetElapsed = Math.max(0, Math.round(performance.now() - start));
      const output = normalizeTargetOutput(rawOutput!, targetElapsed);
      const scorerResults: EvalScorerResult[] = [];

      // 1. Deterministic scorers always execute first regardless of listing order.
      const detOutcome = await runScorerBatch(
        deps,
        active,
        deterministicScorers,
        evalCase,
        output,
        caseSignal,
        scorerResults,
      );
      if (detOutcome.aborted) {
        return null;
      }

      // 2. LLM/VLM judge scorers run next unless skipped due to a deterministic hard-fail.
      let anyHardFailed = detOutcome.hardFailed;
      if (!(detOutcome.hardFailed && deps.skipJudgesOnHardFail)) {
        const judgeOutcome = await runScorerBatch(
          deps,
          active,
          judgeScorers,
          evalCase,
          output,
          caseSignal,
          scorerResults,
        );
        if (judgeOutcome.aborted) {
          return null;
        }
        anyHardFailed = anyHardFailed || judgeOutcome.hardFailed;
      }

      // 3. Hard-Fail Invariant: deterministic hard-fail forces status="failed" & score=0
      //    regardless of any judge scores or weighted average.
      const score = anyHardFailed ? 0 : computeWeightedScore(scorerResults, specsById);
      const status = anyHardFailed
        ? "failed"
        : score >= config.passThreshold
          ? "passed"
          : "failed";

      caseResult = {
        runId,
        caseId: evalCase.id,
        ...(evalCase.externalId !== undefined ? { externalId: evalCase.externalId } : {}),
        status,
        score,
        hardFailed: anyHardFailed,
        output,
        scorerResults,
        latencyMs: output.latencyMs,
        completedAt: new Date().toISOString(),
      };
    }
  } catch (err) {
    if (active.cancelled || runSignal.aborted) {
      return null;
    }
    const elapsed = Math.max(0, Math.round(performance.now() - start));
    const errorMessage = timeoutAc.signal.aborted
      ? `Case execution timed out after ${config.caseTimeoutMs}ms.`
      : sanitizeEvalError(err).message;
    if (!timeoutAc.signal.aborted) {
      reportSafe(deps.onError, err);
    }

    caseResult = {
      runId,
      caseId: evalCase.id,
      ...(evalCase.externalId !== undefined ? { externalId: evalCase.externalId } : {}),
      status: "error",
      score: 0,
      hardFailed: false,
      scorerResults: [],
      latencyMs: elapsed,
      error: errorMessage,
      completedAt: new Date().toISOString(),
    };
  } finally {
    clearTimeout(timeoutTimer);
  }

  if (active.cancelled || runSignal.aborted) {
    return null;
  }

  // Persist outside the target/scorer catch so storage errors propagate as fatal worker faults.
  await deps.store.saveCaseResult(caseResult);
  deps.emitEvent(active.stream, { type: "case_result", runId, result: caseResult });
  return caseResult;
}

export async function executeEvalRun(
  deps: RunExecutorDeps,
  active: ActiveRunState,
  target: EvalTarget,
  cases: readonly EvalCase[],
): Promise<void> {
  const runId = active.run.id;
  const { config } = active.run;
  const activeScorers = active.scorers;
  const deterministicScorers = activeScorers.filter((spec) => !isJudgeScorer(spec));
  const judgeScorers = activeScorers.filter((spec) => isJudgeScorer(spec));
  const specsById = new Map<string, EvalScorerSpec>();
  for (const spec of activeScorers) {
    specsById.set(spec.id, spec);
  }

  let hasWorkerError = false;
  let workerError: unknown;

  try {
    let nextIndex = 0;
    const workerCount = Math.min(config.concurrency, Math.max(1, cases.length));

    const runWorker = async (): Promise<void> => {
      try {
        while (!active.cancelled && !active.abortController.signal.aborted) {
          const index = nextIndex;
          if (index >= cases.length) {
            return;
          }
          nextIndex += 1;
          const evalCase = cases[index]!;
          const result = await runSingleCase(
            deps,
            active,
            target,
            evalCase,
            index,
            deterministicScorers,
            judgeScorers,
            specsById,
          );
          if (result !== null) {
            active.results.push(result);
          }
        }
      } catch (err) {
        if (!hasWorkerError && !active.cancelled && !active.abortController.signal.aborted) {
          hasWorkerError = true;
          workerError = err;
          active.cancelled = true;
          active.abortController.abort(new DOMException("Evaluation run failed", "AbortError"));
        }
        throw err;
      }
    };

    // Wait for all sibling workers to settle before finalizing status or releasing the active slot.
    await Promise.allSettled(Array.from({ length: workerCount }, () => runWorker()));

    if (hasWorkerError) {
      throw workerError;
    }

    if (active.cancelled || active.finalized || active.abortController.signal.aborted) {
      return;
    }

    const completedAt = new Date().toISOString();
    const metrics = computeRunMetrics(
      active.results,
      activeScorers,
      config.passThreshold,
      cases.length,
    );
    const completedRun: EvalRun = {
      ...active.run,
      status: "completed",
      metrics,
      completedAt,
    };
    active.finalized = true;
    active.run = completedRun;
    await deps.store.saveRun(completedRun);

    deps.emitEvent(active.stream, { type: "run_summary", runId, metrics });
    deps.emitEvent(active.stream, {
      type: "run_done",
      runId,
      status: "completed",
      completedAt,
      metrics,
    });
  } catch (err) {
    if (!hasWorkerError && (active.cancelled || active.abortController.signal.aborted)) {
      return;
    }
    reportSafe(deps.onError, err);
    const safe = sanitizeEvalError(err);
    const completedAt = new Date().toISOString();
    const failedRun: EvalRun = {
      ...active.run,
      status: "failed",
      error: safe.message,
      completedAt,
    };
    active.finalized = true;
    active.run = failedRun;
    await deps.store.saveRun(failedRun).catch((saveErr) => reportSafe(deps.onError, saveErr));
    deps.emitEvent(active.stream, {
      type: "run_error",
      runId,
      code: safe.code,
      message: safe.message,
      retryable: safe.retryable,
    });
  } finally {
    if (hasWorkerError || !active.cancelled) {
      deps.releaseActiveRun(runId, active);
    }
  }
}
