import type { Router, RouterUsage } from "../../../ai/index.js";
import type {
  EvalCase,
  EvalScorerResult,
  EvalScorerSpec,
  EvalTargetOutput,
} from "../../index.js";

/** Router capability required by LLM/VLM judge and Judge Panel scorers: `completeObject` plus optional `usage.estimate`. */
export type EvalJudgeRouter = Pick<Router, "completeObject"> & {
  /** Optional Router usage estimator used to price judge completions. */
  readonly usage?: Pick<RouterUsage, "estimate">;
};

/** Execution context supplied to every {@link EvalScorerFn}. */
export interface EvalScorerContext {
  /** Eval Case being scored, including its expected ground truth. */
  evalCase: EvalCase;
  /** Output produced by the Eval Target for this case. */
  output: EvalTargetOutput;
  /** Eval Scorer spec being applied, including its `config`, `threshold` and `hardFail` flag. */
  spec: EvalScorerSpec;
  /** Aborts when the run is cancelled or the case times out. */
  signal: AbortSignal;
  /** Identifier of the active Eval Run, omitted during standalone scorer previews. */
  runId?: string;
  /** Judge router from {@link CreateEvalEngineOptions.router}, when configured. */
  router?: EvalJudgeRouter;
  /** Free-form metadata for custom scorers; the Eval Engine does not set it. */
  metadata?: Record<string, unknown>;
}

/**
 * Synchronous or asynchronous Eval Scorer function that grades one case output on the `0..1` scale.
 *
 * @remarks Register custom scorers with {@link EvalScorerRegistry.register} or {@link CreateDefaultScorerRegistryOptions.customScorers}.
 */
export type EvalScorerFn = (
  ctx: EvalScorerContext,
) => Promise<EvalScorerResult> | EvalScorerResult;

/** Registry that resolves each Eval Scorer spec to a built-in or custom scorer function. */
export interface EvalScorerRegistry {
  /**
   * Registers a custom scorer under a spec id or kind, replacing any previous registration.
   *
   * @throws {@link EvalEngineError} with code `bad_request` when the key is empty.
   */
  register(kindOrId: string, scorer: EvalScorerFn): void;
  /**
   * Returns the scorer for a spec: custom by spec id, then custom by kind, then the built-in kind; `custom` specs try the spec id, then `config.customId`, never the kind.
   *
   * @throws {@link EvalEngineError} with code `bad_request` for an unknown kind or an unregistered `custom` scorer.
   */
  resolve(spec: EvalScorerSpec): EvalScorerFn;
  /** Returns whether a custom or built-in scorer is registered under the key. */
  has(kindOrId: string): boolean;
  /** Returns every built-in kind and custom key. */
  listKinds(): readonly string[];
}
