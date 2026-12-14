import type { AnyTRPCRouter, inferRouterInputs, inferRouterOutputs } from "@trpc/server";
import type { z } from "zod";
import type {
  AiLadderWrite,
  AiModelOverride,
  AiProviderModels,
  AiSettingsSnapshot,
  ChatRequest,
  UsageSnapshot,
  UsageSnapshotQuery,
} from "../chat/index.js";
import type {
  EvalBaselineComparison,
  EvalCase,
  EvalConcordanceMetrics,
  EvalDataset,
  EvalEvent,
  EvalHumanReview,
  EvalIngestionSummary,
  EvalRun,
  EvalRunDetail,
  EvalScorerPreviewResult,
  EvalScorerSpec,
  EvalTargetDescriptor,
} from "../eval/index.js";
import type { SystemSnapshot } from "../system/index.js";
import type {
  EvalCompareRunsInputSchema,
  EvalDatasetIdInputSchema,
  EvalDatasetInputSchema,
  EvalDeleteCaseInputSchema,
  EvalImportJsonlInputSchema,
  EvalIngestInputSchema,
  EvalListCasesInputSchema,
  EvalListRunsInputSchema,
  EvalPinBaselineInputSchema,
  EvalRunIdInputSchema,
  EvalScorerIdInputSchema,
  EvalScorerPreviewInputSchema,
  EvalScorerSpecSchema,
  EvalStartRunInputSchema,
  EvalSubmitReviewInputSchema,
  EvalUpsertCasesInputSchema,
} from "./eval-schemas.js";

export type { inferRouterInputs, inferRouterOutputs };

/**
 * Type-only alias for any RPC Router composed with `createPelenRouter` or extended with
 * application procedures.
 *
 * @remarks Keeps `@pelen/kit/rpc` free of runtime `@trpc/server` imports; the Optional Peer
 * `@trpc/server` is only needed for types.
 */
export type PelenRouter = AnyTRPCRouter;

/** Per-call options forwarded to a tRPC procedure call. */
export interface TrpcCallOptions {
  /**
   * Abort signal cancelling the call.
   * @default undefined — the call cannot be cancelled.
   */
  signal?: AbortSignal;
}

/**
 * Structural shape of a tRPC client exposing the `chat.send` streaming mutation of a
 * Chat RPC Router.
 */
export interface ChatTrpcClientLike {
  /** Chat sub-client. */
  chat: {
    /** Streaming mutation procedure sending one chat turn. */
    send: {
      /** Sends a {@link ChatRequest} and resolves to an async iterable of raw Chat Events. */
      mutate(input: ChatRequest, opts?: TrpcCallOptions): Promise<AsyncIterable<unknown>>;
    };
  };
}

/** Structural shape of a tRPC client exposing the `aiSettings` procedures. */
export interface AiSettingsTrpcClientLike {
  /** AI Settings sub-client. */
  aiSettings: {
    /** Query procedure reading the AI Settings Snapshot. */
    get: {
      /** Resolves to the current {@link AiSettingsSnapshot}. */
      query(input?: void, opts?: TrpcCallOptions): Promise<AiSettingsSnapshot>;
    };
    /** Mutation procedure saving a Model Override. */
    setOverride: {
      /** Saves the Model Override and resolves to the updated snapshot. */
      mutate(input: AiModelOverride, opts?: TrpcCallOptions): Promise<AiSettingsSnapshot>;
    };
    /** Mutation procedure clearing the Model Override. */
    resetOverride: {
      /** Clears the Model Override and resolves to the updated snapshot. */
      mutate(input?: void, opts?: TrpcCallOptions): Promise<AiSettingsSnapshot>;
    };
    /** Optional nested Ladder sub-client for editing the Route Ladder and listing Eligible Models. */
    ladder?: {
      /** Mutation procedure saving or clearing the principal Ladder Override. */
      save: {
        /** Saves or clears the Ladder Override and resolves to the updated {@link AiSettingsSnapshot}. */
        mutate(input: AiLadderWrite, opts?: TrpcCallOptions): Promise<AiSettingsSnapshot>;
      };
      /** Query procedure listing Eligible Models for one provider. */
      models: {
        /** Resolves to the Eligible Models and discovery metadata for `input.provider`. */
        query(input: { provider: string }, opts?: TrpcCallOptions): Promise<AiProviderModels>;
      };
      /** Mutation procedure refreshing Eligible Models for one provider. */
      refreshModels: {
        /** Refreshes live model discovery for `input.provider` and resolves to {@link AiProviderModels}. */
        mutate(input: { provider: string }, opts?: TrpcCallOptions): Promise<AiProviderModels>;
      };
    };
  };
}

/** Structural shape of a tRPC client exposing the `usage.get` procedure. */
export interface UsageTrpcClientLike {
  /** Usage reporting sub-client. */
  usage: {
    /** Query procedure reading a validated Usage Snapshot. */
    get: {
      /** Resolves to a {@link UsageSnapshot} matching `input`. */
      query(input?: UsageSnapshotQuery, opts?: TrpcCallOptions): Promise<UsageSnapshot>;
    };
  };
}

/** Structural shape of a tRPC client exposing the `system` telemetry procedures. */
export interface SystemTelemetryTrpcClientLike {
  /** System telemetry sub-client. */
  system: {
    /** Query procedure sampling one System Snapshot. */
    snapshot: {
      /** Resolves to a fresh {@link SystemSnapshot}. */
      query(input?: void, opts?: TrpcCallOptions): Promise<SystemSnapshot>;
    };
    /** Streamed query procedure emitting System Snapshots, when the server router exposes it. */
    stream?: {
      /** Resolves to an async iterable of System Snapshots emitted every `intervalMs`. */
      query(
        input?: { intervalMs?: number },
        opts?: TrpcCallOptions,
      ): Promise<AsyncIterable<SystemSnapshot>>;
    };
  };
}

type TrpcSerialized<T> = T extends readonly (infer U)[]
  ? readonly TrpcSerialized<U>[]
  : T extends object
    ? {
        [K in keyof T as undefined extends T[K] ? never : K]: TrpcSerialized<T[K]>;
      } & {
        [K in keyof T as undefined extends T[K] ? K : never]?: TrpcSerialized<T[K]>;
      }
    : T;

/**
 * Structural shape of the `eval` sub-client (`client.eval`) of a tRPC client for an Eval
 * RPC Router.
 *
 * @remarks Results are typed as their JSON-serialized form: optional fields may be absent.
 */
export interface EvalTrpcClientLike {
  /** Query procedure listing every Eval Dataset. */
  listDatasets: {
    /** Lists every Eval Dataset. */
    query(input?: void, opts?: TrpcCallOptions): Promise<TrpcSerialized<EvalDataset[]>>;
  };
  /** Query procedure reading one Eval Dataset. */
  getDataset: {
    /** Reads one Eval Dataset by `datasetId`. */
    query(
      input: z.input<typeof EvalDatasetIdInputSchema>,
      opts?: TrpcCallOptions,
    ): Promise<TrpcSerialized<EvalDataset>>;
  };
  /** Mutation procedure creating an Eval Dataset. */
  createDataset: {
    /** Creates an Eval Dataset. */
    mutate(
      input: z.input<typeof EvalDatasetInputSchema>,
      opts?: TrpcCallOptions,
    ): Promise<TrpcSerialized<EvalDataset>>;
  };
  /** Mutation procedure deleting an Eval Dataset. */
  deleteDataset: {
    /** Deletes an Eval Dataset by `datasetId`. */
    mutate(input: z.input<typeof EvalDatasetIdInputSchema>, opts?: TrpcCallOptions): Promise<unknown>;
  };
  /** Query procedure listing the Eval Cases of a dataset. */
  listCases: {
    /** Lists the Eval Cases of a dataset, optionally filtered. */
    query(
      input: z.input<typeof EvalListCasesInputSchema>,
      opts?: TrpcCallOptions,
    ): Promise<TrpcSerialized<EvalCase[]>>;
  };
  /** Mutation procedure creating or updating Eval Cases. */
  upsertCases: {
    /** Creates or updates a batch of Eval Cases in a dataset. */
    mutate(
      input: z.input<typeof EvalUpsertCasesInputSchema>,
      opts?: TrpcCallOptions,
    ): Promise<TrpcSerialized<EvalCase[]>>;
  };
  /** Mutation procedure deleting one Eval Case. */
  deleteCase: {
    /** Deletes one Eval Case from a dataset. */
    mutate(input: z.input<typeof EvalDeleteCaseInputSchema>, opts?: TrpcCallOptions): Promise<unknown>;
  };
  /** Mutation procedure importing JSONL Eval Cases. */
  importJsonl: {
    /** Imports JSONL Eval Cases and resolves to the updated dataset and the imported count. */
    mutate(
      input: z.input<typeof EvalImportJsonlInputSchema>,
      opts?: TrpcCallOptions,
    ): Promise<{ dataset: TrpcSerialized<EvalDataset>; imported: number }>;
  };
  /** Query procedure exporting an Eval Dataset as JSONL. */
  exportJsonl: {
    /** Exports a dataset's Eval Cases as JSONL text. */
    query(input: z.input<typeof EvalDatasetIdInputSchema>, opts?: TrpcCallOptions): Promise<string>;
  };
  /** Mutation procedure running an Eval Ingestion Adapter. */
  ingest: {
    /** Ingests cases from `source` through the Eval Ingestion Adapter named by `adapterId`. */
    mutate(
      input: z.input<typeof EvalIngestInputSchema>,
      opts?: TrpcCallOptions,
    ): Promise<TrpcSerialized<EvalIngestionSummary>>;
  };
  /** Query procedure listing saved Eval Scorers. */
  listScorers: {
    /** Lists saved Eval Scorers. */
    query(input?: void, opts?: TrpcCallOptions): Promise<TrpcSerialized<EvalScorerSpec[]>>;
  };
  /** Mutation procedure saving an Eval Scorer. */
  saveScorer: {
    /** Creates or replaces an Eval Scorer. */
    mutate(
      input: z.input<typeof EvalScorerSpecSchema>,
      opts?: TrpcCallOptions,
    ): Promise<TrpcSerialized<EvalScorerSpec>>;
  };
  /** Mutation procedure deleting an Eval Scorer. */
  deleteScorer: {
    /** Deletes an Eval Scorer by `scorerId`. */
    mutate(input: z.input<typeof EvalScorerIdInputSchema>, opts?: TrpcCallOptions): Promise<unknown>;
  };
  /** Mutation procedure previewing an unsaved Eval Scorer. */
  previewScorer: {
    /** Scores one case draft and target output with an unsaved Eval Scorer. */
    mutate(
      input: z.input<typeof EvalScorerPreviewInputSchema>,
      opts?: TrpcCallOptions,
    ): Promise<TrpcSerialized<EvalScorerPreviewResult>>;
  };
  /** Query procedure listing registered Eval Targets. */
  listTargets: {
    /** Lists registered Eval Targets. */
    query(input?: void, opts?: TrpcCallOptions): Promise<TrpcSerialized<EvalTargetDescriptor[]>>;
  };
  /** Query procedure listing Eval Runs. */
  listRuns: {
    /** Lists Eval Runs, optionally for one dataset. */
    query(
      input?: z.input<typeof EvalListRunsInputSchema>,
      opts?: TrpcCallOptions,
    ): Promise<TrpcSerialized<EvalRun[]>>;
  };
  /** Query procedure reading one Eval Run. */
  getRun: {
    /** Reads an Eval Run with its case results. */
    query(
      input: z.input<typeof EvalRunIdInputSchema>,
      opts?: TrpcCallOptions,
    ): Promise<TrpcSerialized<EvalRunDetail>>;
  };
  /** Mutation procedure starting an Eval Run. */
  startRun: {
    /** Starts an Eval Run and resolves to the new run, already `running`. */
    mutate(
      input: z.input<typeof EvalStartRunInputSchema>,
      opts?: TrpcCallOptions,
    ): Promise<TrpcSerialized<EvalRun>>;
  };
  /** Mutation procedure cancelling an Eval Run. */
  cancelRun: {
    /** Cancels an Eval Run and resolves to the updated run. */
    mutate(
      input: z.input<typeof EvalRunIdInputSchema>,
      opts?: TrpcCallOptions,
    ): Promise<TrpcSerialized<EvalRun>>;
  };
  /** Streamed query procedure yielding the Eval Events of a run. */
  stream: {
    /** Resolves to an async iterable of the run's Eval Events. */
    query(
      input: z.input<typeof EvalRunIdInputSchema>,
      opts?: TrpcCallOptions,
    ): Promise<AsyncIterable<TrpcSerialized<EvalEvent>>>;
  };
  /** Query procedure comparing two Eval Runs. */
  compareRuns: {
    /** Compares a candidate Eval Run against a baseline run. */
    query(
      input: z.input<typeof EvalCompareRunsInputSchema>,
      opts?: TrpcCallOptions,
    ): Promise<TrpcSerialized<EvalBaselineComparison>>;
  };
  /** Mutation procedure pinning an Eval Baseline. */
  pinBaseline: {
    /** Pins (or clears with `null`) the Eval Baseline run of a dataset. */
    mutate(
      input: z.input<typeof EvalPinBaselineInputSchema>,
      opts?: TrpcCallOptions,
    ): Promise<TrpcSerialized<EvalDataset>>;
  };
  /** Query procedure listing the Human Reviews of a run. */
  listReviews: {
    /** Lists the Human Reviews of an Eval Run. */
    query(
      input: z.input<typeof EvalRunIdInputSchema>,
      opts?: TrpcCallOptions,
    ): Promise<TrpcSerialized<EvalHumanReview[]>>;
  };
  /** Mutation procedure submitting a Human Review. */
  submitReview: {
    /** Submits a Human Review for one case of an Eval Run. */
    mutate(
      input: z.input<typeof EvalSubmitReviewInputSchema>,
      opts?: TrpcCallOptions,
    ): Promise<TrpcSerialized<EvalHumanReview>>;
  };
  /** Query procedure computing Judge-Human Concordance. */
  getConcordance: {
    /** Computes Judge-Human Concordance metrics for an Eval Run. */
    query(
      input: z.input<typeof EvalRunIdInputSchema>,
      opts?: TrpcCallOptions,
    ): Promise<TrpcSerialized<EvalConcordanceMetrics>>;
  };
}

/**
 * Structured Output schema built from a Zod v4 schema, structurally compatible with
 * {@link StructuredSchema} without importing `@pelen/kit/ai` into the isomorphic Entry Point.
 *
 * @typeParam T - Validated output type.
 */
export interface ZodStructuredSchema<T> {
  /** Schema name sent to the provider. */
  readonly name: string;
  /** Draft-07 JSON Schema generated from the Zod schema's input type. */
  readonly jsonSchema: Record<string, unknown>;
  /** Validates raw model output and returns the parsed value, throwing the `ZodError` on failure. */
  validate(raw: unknown): T;
}
