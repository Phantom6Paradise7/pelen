import {
  createTRPCClient,
  httpBatchLink,
  httpBatchStreamLink,
  isTRPCClientError,
  splitLink,
  type HTTPHeaders,
  type TRPCClient,
  type TRPCLink,
} from "@trpc/client";
import type { AnyTRPCRouter } from "@trpc/server";
import {
  isChatEvent,
  isUsageSnapshot,
  type AiLadderWrite,
  type AiModelOverride,
  type AiSettingsClient,
  type ChatErrorCode,
  type ChatEvent,
  type ChatRequest,
  type ChatTransport,
  type UsageClient,
  type UsageSnapshot,
  type UsageSnapshotQuery,
} from "../chat/index.js";
import {
  isEvalEvent,
  type EvalBaselineComparison,
  type EvalCase,
  type EvalCaseDraft,
  type EvalClient,
  type EvalConcordanceMetrics,
  type EvalDataset,
  type EvalDatasetInput,
  type EvalEvent,
  type EvalHumanReview,
  type EvalHumanReviewInput,
  type EvalIngestionSummary,
  type EvalRun,
  type EvalRunDetail,
  type EvalScorerPreviewRequest,
  type EvalScorerPreviewResult,
  type EvalScorerSpec,
  type EvalStartRunRequest,
  type EvalTargetDescriptor,
} from "../eval/index.js";
import type { SystemSnapshot, SystemTelemetryClient } from "../system/index.js";
import type {
  AiSettingsTrpcClientLike,
  ChatTrpcClientLike,
  EvalTrpcClientLike,
  PelenRouter,
  SystemTelemetryTrpcClientLike,
  UsageTrpcClientLike,
} from "./types.js";
import { UsageSnapshotSchema } from "./usage-schemas.js";

export { zodStructuredSchema } from "./structured.js";

type HeaderSource = HeadersInit | HTTPHeaders;

/** Options for {@link createPelenClient}. */
export interface CreatePelenClientOptions {
  /** Absolute or relative URL of the RPC Fetch Handler endpoint, for example `/api/trpc`. */
  url: string;
  /**
   * Headers sent with every request, or a sync/async function resolving them per request.
   * @default undefined — no extra headers are sent.
   */
  headers?: HeaderSource | (() => HeaderSource | Promise<HeaderSource>);
  /** Fetch implementation used by both links; defaults to a bound `globalThis.fetch`. */
  fetch?: typeof globalThis.fetch;
  /**
   * Predicate deciding whether an operation routes through `httpBatchStreamLink` instead of
   * `httpBatchLink`; by default `chat.send`, `system.stream`, `eval.stream`, any `*.stream` path
   * and operations with `context.stream === true` stream.
   */
  isStreamProcedure?: (op: {
    path: string;
    type: string;
    context: Record<string, unknown>;
  }) => boolean;
}

function normalizeHeaders(source: HeaderSource | undefined): HTTPHeaders {
  if (source === undefined) {
    return {};
  }
  if (source instanceof Headers) {
    const record: Record<string, string> = {};
    source.forEach((value, key) => {
      record[key] = value;
    });
    return record;
  }
  if (Array.isArray(source)) {
    const record: Record<string, string> = {};
    for (const [key, value] of source) {
      record[key] = value;
    }
    return record;
  }
  return source;
}

function isAbortLike(err: unknown): boolean {
  if (typeof err !== "object" || err === null) {
    return false;
  }
  const record = err as { name?: unknown; cause?: unknown };
  if (record.name === "AbortError") {
    return true;
  }
  if (record.cause !== undefined && record.cause !== err) {
    return isAbortLike(record.cause);
  }
  return false;
}

const TRPC_CHAT_ERROR_MAP: Readonly<
  Record<string, { code: ChatErrorCode; message: string; retryable: boolean }>
> = {
  TOO_MANY_REQUESTS: { code: "rate_limited", message: "Too many chat requests. Please wait a moment and try again.", retryable: true },
  TIMEOUT: { code: "timeout", message: "The chat request timed out. Please try again.", retryable: true },
  UNAUTHORIZED: { code: "unauthorized", message: "You are not authorized to access this chat endpoint.", retryable: false },
  FORBIDDEN: { code: "unauthorized", message: "You are not authorized to access this chat endpoint.", retryable: false },
  BAD_REQUEST: { code: "bad_request", message: "The chat request could not be processed.", retryable: false },
  PAYLOAD_TOO_LARGE: { code: "bad_request", message: "The chat request could not be processed.", retryable: false },
  NOT_FOUND: { code: "bad_request", message: "Chat session not found.", retryable: false },
  PRECONDITION_FAILED: {
    code: "bad_request",
    message: "That message can no longer be regenerated.",
    retryable: false,
  },
  CONFLICT: { code: "bad_request", message: "Another message is currently being processed. Please try again.", retryable: true },
  SERVICE_UNAVAILABLE: { code: "unavailable", message: "The chat service is temporarily unavailable.", retryable: true },
};

function mapTrpcErrorToChatEvent(err: unknown): Extract<ChatEvent, { type: "error" }> {
  if (isTRPCClientError(err)) {
    const data = err.data as { code?: unknown } | undefined;
    const mapped = typeof data?.code === "string" ? TRPC_CHAT_ERROR_MAP[data.code] : undefined;
    if (mapped !== undefined) {
      return { type: "error", ...mapped };
    }
  }
  return {
    type: "error",
    code: "unavailable",
    message: "Unable to reach the chat service.",
    retryable: true,
  };
}

function defaultIsStreamProcedure(op: {
  path: string;
  type: string;
  context: Record<string, unknown>;
}): boolean {
  return (
    op.path === "chat.send" ||
    op.path === "system.stream" ||
    op.path === "eval.stream" ||
    op.path.endsWith(".stream") ||
    op.context.stream === true
  );
}

/**
 * Creates a typed tRPC v11 client for an RPC Router, streaming `chat.send`, `system.stream`,
 * `eval.stream` and other `*.stream` procedures over `httpBatchStreamLink`.
 *
 * Unary procedures go through `httpBatchLink`, which preserves HTTP status codes. Without a
 * custom `fetch`, calls use a bound `globalThis.fetch`, so the client works in browsers, SSR,
 * Node and Bun.
 *
 * @typeParam TRouter - Router type, usually your app router built with `createPelenRouter`.
 * @param options - Endpoint URL, headers, `fetch` and streaming predicate.
 * @returns A tRPC client typed by `TRouter`.
 * @remarks Requires the Optional Peers `@trpc/client` and `zod` (and `@trpc/server` for
 * types). Streamed procedures are sent one per request (`maxItems: 1`).
 * @example
 * ```ts
 * import { createPelenClient } from "@pelen/kit/rpc";
 *
 * const client = createPelenClient({
 *   url: "https://example.com/api/trpc",
 *   headers: () => ({ authorization: `Bearer ${process.env.APP_TOKEN ?? ""}` }),
 * });
 * ```
 */
export function createPelenClient<TRouter extends AnyTRPCRouter = PelenRouter>(
  options: CreatePelenClientOptions,
): TRPCClient<TRouter> {
  const fetchFn: typeof globalThis.fetch =
    options.fetch ?? ((input, init) => globalThis.fetch(input, init));

  const sharedLinkOptions = {
    url: options.url,
    fetch: fetchFn,
    ...(options.headers !== undefined
      ? {
          headers: async () => {
            const resolved =
              typeof options.headers === "function" ? await options.headers() : options.headers;
            return normalizeHeaders(resolved);
          },
        }
      : {}),
  };

  const isStream = options.isStreamProcedure ?? defaultIsStreamProcedure;

  const link = splitLink({
    condition: (op) => isStream(op),
    true: httpBatchStreamLink({ ...sharedLinkOptions, maxItems: 1 }),
    false: httpBatchLink(sharedLinkOptions),
  }) as unknown as TRPCLink<TRouter>;

  return createTRPCClient<TRouter>({
    links: [link],
  });
}

/**
 * Adapts a tRPC client's `chat.send` streaming mutation into a {@link ChatTransport}.
 *
 * The transport yields only valid Chat Events, ends with an `aborted` event when the signal
 * fires, and maps tRPC error codes to a safe `error` Chat Event (for example
 * `TOO_MANY_REQUESTS` becomes a retryable `rate_limited` error).
 *
 * @param client - tRPC client exposing `chat.send`, usually from {@link createPelenClient}.
 * @returns A Chat Transport for the chat client and `reduceChat`.
 * @remarks Never throws: connection and server failures become an `error` Chat Event, so the
 * client never sees raw provider errors.
 * @example
 * ```ts
 * import { trpcChatTransport } from "@pelen/kit/rpc";
 * import type { ChatTrpcClientLike } from "@pelen/kit/rpc";
 *
 * // Usually createPelenClient<AppRouter>(…) for a router with a chat sub-router.
 * declare const client: ChatTrpcClientLike;
 *
 * const transport = trpcChatTransport(client);
 * const controller = new AbortController();
 * for await (const event of transport({ message: { content: "Hello" } }, controller.signal)) {
 *   if (event.type === "delta") console.log(event.text);
 * }
 * ```
 */
export function trpcChatTransport(client: ChatTrpcClientLike): ChatTransport {
  return async function* (req: ChatRequest, signal: AbortSignal): AsyncIterable<ChatEvent> {
    if (signal.aborted) {
      yield { type: "aborted" };
      return;
    }

    let stream: AsyncIterable<unknown>;
    try {
      stream = await client.chat.send.mutate(req, { signal });
    } catch (err) {
      if (signal.aborted || isAbortLike(err)) {
        yield { type: "aborted" };
        return;
      }
      yield mapTrpcErrorToChatEvent(err);
      return;
    }

    let yieldedTerminal = false;
    try {
      for await (const rawEvent of stream) {
        if (signal.aborted) {
          if (!yieldedTerminal) {
            yield { type: "aborted" };
          }
          return;
        }
        const candidate =
          typeof rawEvent === "object" &&
          rawEvent !== null &&
          (rawEvent as { type?: unknown }).type === "tool_call" &&
          !Object.hasOwn(rawEvent, "args")
            ? { ...(rawEvent as Record<string, unknown>), args: undefined }
            : rawEvent;
        if (isChatEvent(candidate)) {
          if (
            candidate.type === "done" ||
            candidate.type === "error" ||
            candidate.type === "aborted"
          ) {
            yieldedTerminal = true;
          }
          yield candidate;
        }
      }
      if (signal.aborted && !yieldedTerminal) {
        yield { type: "aborted" };
      }
    } catch (err) {
      if (signal.aborted || isAbortLike(err)) {
        if (!yieldedTerminal) {
          yield { type: "aborted" };
        }
        return;
      }
      if (!yieldedTerminal) {
        yield mapTrpcErrorToChatEvent(err);
      }
    }
  };
}

/**
 * Adapts a tRPC client's `aiSettings` procedures into an {@link AiSettingsClient}.
 *
 * `save(null)` and `reset()` call `resetOverride`; `save(override)` calls `setOverride`.
 * When `client.aiSettings.ladder` is present, the returned client also exposes `ladder`
 * (`save`, `models` and `refreshModels`); otherwise `ladder` is omitted.
 *
 * @param client - tRPC client exposing the `aiSettings` procedures.
 * @returns An AI Settings Client for the AI Settings UI.
 * @remarks Server errors reject with the tRPC client error unchanged.
 * @example
 * ```ts
 * import { trpcAiSettingsClient } from "@pelen/kit/rpc";
 * import type { AiSettingsTrpcClientLike } from "@pelen/kit/rpc";
 *
 * declare const client: AiSettingsTrpcClientLike;
 *
 * const settings = trpcAiSettingsClient(client);
 * const snapshot = await settings.save({ provider: "anthropic", model: "claude-sonnet-5-5" });
 * console.log(snapshot.effective);
 * ```
 */
export function trpcAiSettingsClient(client: AiSettingsTrpcClientLike): AiSettingsClient {
  const result: AiSettingsClient = {
    get(signal?: AbortSignal) {
      return client.aiSettings.get.query(undefined, signal ? { signal } : undefined);
    },
    save(override: AiModelOverride | null, signal?: AbortSignal) {
      const opts = signal ? { signal } : undefined;
      if (override === null) {
        return client.aiSettings.resetOverride.mutate(undefined, opts);
      }
      return client.aiSettings.setOverride.mutate(override, opts);
    },
    reset(signal?: AbortSignal) {
      return client.aiSettings.resetOverride.mutate(undefined, signal ? { signal } : undefined);
    },
  };

  if (client.aiSettings.ladder !== undefined) {
    const ladderProc = client.aiSettings.ladder;
    result.ladder = {
      save(input: AiLadderWrite, signal?: AbortSignal) {
        return ladderProc.save.mutate(input, signal ? { signal } : undefined);
      },
      models(provider: string, signal?: AbortSignal) {
        return ladderProc.models.query({ provider }, signal ? { signal } : undefined);
      },
      refreshModels(provider: string, signal?: AbortSignal) {
        return ladderProc.refreshModels.mutate({ provider }, signal ? { signal } : undefined);
      },
    };
  }

  return result;
}

/**
 * Adapts a tRPC client's `usage.get` procedure into a {@link UsageClient}.
 *
 * Forwards the optional {@link UsageSnapshotQuery} and `AbortSignal`, and validates the returned
 * payload with {@link UsageSnapshotSchema} and `isUsageSnapshot`.
 *
 * @param client - tRPC client exposing `usage.get`, usually from {@link createPelenClient}.
 * @returns A Usage Client backed by tRPC.
 * @remarks Server and transport errors reject unchanged. Rejects with an `Error` if the
 * underlying client returns a payload that fails Usage Snapshot validation.
 * @example
 * ```ts
 * import { trpcUsageClient } from "@pelen/kit/rpc";
 * import type { UsageTrpcClientLike } from "@pelen/kit/rpc";
 *
 * declare const client: UsageTrpcClientLike;
 *
 * const usage = trpcUsageClient(client);
 * const snapshot = await usage.get({ scope: "chat" });
 * console.log(snapshot.totals.estimatedCostUsd);
 * ```
 */
export function trpcUsageClient(client: UsageTrpcClientLike): UsageClient {
  return {
    async get(
      query?: UsageSnapshotQuery,
      options?: { signal?: AbortSignal },
    ): Promise<UsageSnapshot> {
      const callOpts = options?.signal !== undefined ? { signal: options.signal } : undefined;
      const snapshot = await client.usage.get.query(query, callOpts);
      if (!UsageSnapshotSchema.safeParse(snapshot).success || !isUsageSnapshot(snapshot)) {
        throw new Error("Invalid usage snapshot payload");
      }
      return snapshot;
    },
  };
}

/**
 * Adapts a tRPC client's `system` procedures into a {@link SystemTelemetryClient}.
 *
 * `stream` is only defined when the client exposes `system.stream`; aborting its signal ends the
 * iteration quietly instead of throwing.
 *
 * @param client - tRPC client exposing `system.snapshot` and optionally `system.stream`.
 * @returns A System Telemetry Client.
 * @remarks Non-abort errors from the server are rethrown unchanged.
 * @example
 * ```ts
 * import { trpcSystemTelemetryClient } from "@pelen/kit/rpc";
 * import type { SystemTelemetryTrpcClientLike } from "@pelen/kit/rpc";
 *
 * declare const client: SystemTelemetryTrpcClientLike;
 *
 * const telemetry = trpcSystemTelemetryClient(client);
 * console.log((await telemetry.snapshot()).cpu.usagePercent);
 *
 * const controller = new AbortController();
 * setTimeout(() => controller.abort(), 10_000);
 * if (telemetry.stream) {
 *   for await (const snapshot of telemetry.stream(controller.signal)) {
 *     console.log(snapshot.memory.usedBytes);
 *   }
 * }
 * ```
 */
export function trpcSystemTelemetryClient(
  client: SystemTelemetryTrpcClientLike,
): SystemTelemetryClient {
  const result: SystemTelemetryClient = {
    snapshot(signal?: AbortSignal) {
      return client.system.snapshot.query(undefined, signal ? { signal } : undefined);
    },
  };

  if (client.system.stream !== undefined) {
    const streamProc = client.system.stream;
    result.stream = async function* (signal?: AbortSignal): AsyncIterable<SystemSnapshot> {
      if (signal?.aborted) {
        return;
      }
      let iterable: AsyncIterable<SystemSnapshot>;
      try {
        iterable = await streamProc.query(undefined, signal ? { signal } : undefined);
      } catch (err) {
        if (signal?.aborted || isAbortLike(err)) {
          return;
        }
        throw err;
      }
      try {
        for await (const snapshot of iterable) {
          if (signal?.aborted) {
            return;
          }
          yield snapshot;
        }
      } catch (err) {
        if (signal?.aborted || isAbortLike(err)) {
          return;
        }
        throw err;
      }
    };
  }

  return result;
}

/**
 * Adapts a tRPC client's `eval` sub-client (`client.eval`) into an {@link EvalClient}.
 *
 * Every method forwards its `AbortSignal`; `streamRun` yields only valid Eval Events and ends
 * quietly when the signal aborts.
 *
 * @param client - The `eval` sub-client of a tRPC client for an Eval RPC Router.
 * @returns An Eval Client backed by tRPC.
 * @remarks Non-abort errors from the server are rethrown unchanged.
 * @example
 * ```ts
 * import { trpcEvalClient } from "@pelen/kit/rpc";
 * import type { EvalTrpcClientLike } from "@pelen/kit/rpc";
 *
 * // Usually `createPelenClient<AppRouter>(…).eval`.
 * declare const evalProcedures: EvalTrpcClientLike;
 *
 * const evalClient = trpcEvalClient(evalProcedures);
 * const run = await evalClient.startRun({ datasetId: "support", targetId: "default" });
 * for await (const event of evalClient.streamRun(run.id)) {
 *   console.log(event.type);
 * }
 * ```
 */
export function trpcEvalClient(client: EvalTrpcClientLike): EvalClient {
  const callOpts = (signal?: AbortSignal) => (signal ? { signal } : undefined);

  async function* streamRun(runId: string, signal?: AbortSignal): AsyncIterable<EvalEvent> {
    if (signal?.aborted) {
      return;
    }
    let iterable: AsyncIterable<unknown>;
    try {
      iterable = await client.stream.query({ runId }, callOpts(signal));
    } catch (err) {
      if (signal?.aborted || isAbortLike(err)) {
        return;
      }
      throw err;
    }
    try {
      for await (const event of iterable) {
        if (signal?.aborted) {
          return;
        }
        if (isEvalEvent(event)) {
          yield event;
        }
      }
    } catch (err) {
      if (signal?.aborted || isAbortLike(err)) {
        return;
      }
      throw err;
    }
  }

  return {
    listDatasets(signal?: AbortSignal) {
      return client.listDatasets.query(undefined, callOpts(signal)) as Promise<EvalDataset[]>;
    },
    getDataset(datasetId: string, signal?: AbortSignal) {
      return client.getDataset.query({ datasetId }, callOpts(signal)) as Promise<EvalDataset>;
    },
    createDataset(input: EvalDatasetInput, signal?: AbortSignal) {
      return client.createDataset.mutate(
        input as Parameters<EvalTrpcClientLike["createDataset"]["mutate"]>[0],
        callOpts(signal),
      ) as Promise<EvalDataset>;
    },
    async deleteDataset(datasetId: string, signal?: AbortSignal) {
      await client.deleteDataset.mutate({ datasetId }, callOpts(signal));
    },
    listCases(datasetId: string, signal?: AbortSignal) {
      return client.listCases.query({ datasetId }, callOpts(signal)) as Promise<EvalCase[]>;
    },
    upsertCases(datasetId: string, cases: readonly EvalCaseDraft[], signal?: AbortSignal) {
      return client.upsertCases.mutate(
        {
          datasetId,
          cases: [...cases],
        } as Parameters<EvalTrpcClientLike["upsertCases"]["mutate"]>[0],
        callOpts(signal),
      ) as Promise<EvalCase[]>;
    },
    async deleteCase(datasetId: string, caseId: string, signal?: AbortSignal) {
      await client.deleteCase.mutate({ datasetId, caseId }, callOpts(signal));
    },
    importJsonl(datasetId: string, jsonl: string, signal?: AbortSignal) {
      return client.importJsonl.mutate({ datasetId, jsonl }, callOpts(signal)) as Promise<{
        dataset: EvalDataset;
        imported: number;
      }>;
    },
    exportJsonl(datasetId: string, signal?: AbortSignal) {
      return client.exportJsonl.query({ datasetId }, callOpts(signal));
    },
    ingest(datasetId: string, adapterId: string, source: unknown, signal?: AbortSignal) {
      return client.ingest.mutate(
        { datasetId, adapterId, source },
        callOpts(signal),
      ) as Promise<EvalIngestionSummary>;
    },
    listScorers(signal?: AbortSignal) {
      return client.listScorers.query(undefined, callOpts(signal)) as Promise<EvalScorerSpec[]>;
    },
    saveScorer(scorer: EvalScorerSpec, signal?: AbortSignal) {
      return client.saveScorer.mutate(
        scorer as Parameters<EvalTrpcClientLike["saveScorer"]["mutate"]>[0],
        callOpts(signal),
      ) as Promise<EvalScorerSpec>;
    },
    async deleteScorer(scorerId: string, signal?: AbortSignal) {
      await client.deleteScorer.mutate({ scorerId }, callOpts(signal));
    },
    previewScorer(request: EvalScorerPreviewRequest, signal?: AbortSignal) {
      return client.previewScorer.mutate(
        request as Parameters<EvalTrpcClientLike["previewScorer"]["mutate"]>[0],
        callOpts(signal),
      ) as Promise<EvalScorerPreviewResult>;
    },
    listTargets(signal?: AbortSignal) {
      return client.listTargets.query(undefined, callOpts(signal)) as Promise<
        EvalTargetDescriptor[]
      >;
    },
    listRuns(datasetId?: string, signal?: AbortSignal) {
      return client.listRuns.query(
        datasetId !== undefined ? { datasetId } : undefined,
        callOpts(signal),
      ) as Promise<EvalRun[]>;
    },
    getRun(runId: string, signal?: AbortSignal) {
      return client.getRun.query({ runId }, callOpts(signal)) as Promise<EvalRunDetail>;
    },
    startRun(request: EvalStartRunRequest, signal?: AbortSignal) {
      return client.startRun.mutate(
        request as Parameters<EvalTrpcClientLike["startRun"]["mutate"]>[0],
        callOpts(signal),
      ) as Promise<EvalRun>;
    },
    cancelRun(runId: string, signal?: AbortSignal) {
      return client.cancelRun.mutate({ runId }, callOpts(signal)) as Promise<EvalRun>;
    },
    streamRun,
    compareRuns(baselineRunId: string, candidateRunId: string, signal?: AbortSignal) {
      return client.compareRuns.query(
        { baselineRunId, candidateRunId },
        callOpts(signal),
      ) as Promise<EvalBaselineComparison>;
    },
    pinBaseline(datasetId: string, runId: string | null, signal?: AbortSignal) {
      return client.pinBaseline.mutate({ datasetId, runId }, callOpts(signal)) as Promise<EvalDataset>;
    },
    listReviews(runId: string, signal?: AbortSignal) {
      return client.listReviews.query({ runId }, callOpts(signal)) as Promise<EvalHumanReview[]>;
    },
    submitReview(runId: string, review: EvalHumanReviewInput, signal?: AbortSignal) {
      return client.submitReview.mutate(
        {
          runId,
          review,
        } as Parameters<EvalTrpcClientLike["submitReview"]["mutate"]>[0],
        callOpts(signal),
      ) as Promise<EvalHumanReview>;
    },
    getConcordance(runId: string, signal?: AbortSignal) {
      return client.getConcordance.query({ runId }, callOpts(signal)) as Promise<
        EvalConcordanceMetrics
      >;
    },
  };
}
