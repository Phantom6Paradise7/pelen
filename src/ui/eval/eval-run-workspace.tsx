import { createEffect, createMemo, createSignal, For, on, Show, type JSX } from "solid-js";
import {
  mergeEvalUsage,
  type EvalCase,
  type EvalCaseResult,
  type EvalCaseStatus,
  type EvalHumanReview,
  type EvalRun,
  type EvalRunMetrics,
  type EvalUsageMetrics,
} from "../../eval/index.js";
import { CostBadge } from "../ai/cost-badge.js";
import { cn } from "../cn.js";
import { DataTable, type DataTableColumn } from "../data/data-table.js";
import { IconPin, IconPlay, IconSquare } from "../icons.js";
import { Badge, type BadgeProps } from "../primitives/badge.js";
import { Button } from "../primitives/button.js";
import { Card, CardContent, CardHeader, CardTitle } from "../primitives/card.js";
import { EmptyState } from "../primitives/empty-state.js";
import { ProgressBar } from "../primitives/progress-bar.js";
import type { EvalLabController } from "./create-eval-lab.js";
import { EvalCaseInspector } from "./eval-case-inspector.js";
import {
  formatLatency,
  formatPercent,
  formatTimestamp,
  runStatusVariant,
  shortId,
  stripSharedPrefix,
} from "./eval-format.js";
import { EvalRunLaunchDialog } from "./eval-run-launch-dialog.js";

/** Props for {@link EvalRunWorkspace}. */
export interface EvalRunWorkspaceProps {
  /** Reactive Evaluation Lab controller managing runs, live streams, case results, and human reviews. */
  controller: EvalLabController;
  /** Optional handler wired to the case inspector's "Diagnose failure" action (for example Eval Copilot). */
  onDiagnose?: (result: EvalCaseResult) => void;
  /** Additional classes merged onto the root container. */
  class?: string;
}

type StatusFilter = "all" | EvalCaseStatus;

function caseStatusVariant(status: EvalCaseStatus): BadgeProps["variant"] {
  if (status === "passed") return "success";
  return "destructive";
}

function isUsableNonNegative(value: number | undefined): value is number {
  return value !== undefined && Number.isFinite(value) && value >= 0;
}

function sumUsageTokens(usage: EvalUsageMetrics | undefined): number | undefined {
  if (usage === undefined) return undefined;
  const hasInput = isUsableNonNegative(usage.inputTokens);
  const hasOutput = isUsableNonNegative(usage.outputTokens);
  if (!hasInput && !hasOutput) return undefined;
  if (hasInput && hasOutput) {
    const sum = usage.inputTokens! + usage.outputTokens!;
    return Number.isFinite(sum) ? sum : Number.MAX_VALUE;
  }
  return hasInput ? usage.inputTokens : usage.outputTokens;
}

function resolveRunUsageDisplay(
  metrics: EvalRunMetrics | undefined,
): { costUsd?: number; tokens?: number; costIncomplete?: boolean } | undefined {
  if (metrics === undefined) return undefined;
  if (metrics.scorerUsage !== undefined) {
    const combined =
      metrics.combinedUsage ??
      mergeEvalUsage(
        {
          ...(isUsableNonNegative(metrics.tokens?.input)
            ? { inputTokens: metrics.tokens.input }
            : {}),
          ...(isUsableNonNegative(metrics.tokens?.output)
            ? { outputTokens: metrics.tokens.output }
            : {}),
          ...(isUsableNonNegative(metrics.costUsd) ? { costUsd: metrics.costUsd } : {}),
        },
        metrics.scorerUsage,
      );
    const costUsd = isUsableNonNegative(combined?.costUsd) ? combined.costUsd : undefined;
    const tokens = sumUsageTokens(combined);
    if (costUsd === undefined && tokens === undefined) return undefined;
    return {
      ...(costUsd !== undefined ? { costUsd } : {}),
      ...(tokens !== undefined ? { tokens } : {}),
      ...(combined?.costIncomplete ? { costIncomplete: true } : {}),
    };
  }
  const costUsd = isUsableNonNegative(metrics.costUsd) ? metrics.costUsd : undefined;
  const tokens = isUsableNonNegative(metrics.tokens?.total) ? metrics.tokens.total : undefined;
  if (costUsd === undefined && tokens === undefined) return undefined;
  return {
    ...(costUsd !== undefined ? { costUsd } : {}),
    ...(tokens !== undefined ? { tokens } : {}),
  };
}

/**
 * Eval Run history, live SSE progress tracking, status filter chips, split case results table, and case inspector.
 *
 * Surfaces a compact {@link CostBadge} run cost and token summary beside pass rate and latency
 * in the selected run header whenever metrics are available, without fabricating zeros for runs
 * that have not reported metrics.
 *
 * @example
 * ```tsx
 * import { onMount } from "solid-js";
 * import type { EvalClient } from "@pelen/kit/eval";
 * import { createEvalLab, EvalRunWorkspace } from "@pelen/kit/ui";
 *
 * declare const client: EvalClient;
 *
 * export function RunsPanel() {
 *   const lab = createEvalLab({
 *     client,
 *     initialTab: "runs",
 *     initialDatasetId: "support-faq",
 *     initialRunId: "run-7",
 *   });
 *   onMount(async () => {
 *     await lab.refresh(); // loads the Eval Cases of `initialDatasetId` for the inspector
 *     await lab.selectRun("run-7");
 *   });
 *   return <EvalRunWorkspace controller={lab} />;
 * }
 * ```
 */
export function EvalRunWorkspace(props: EvalRunWorkspaceProps): JSX.Element {
  const [statusFilter, setStatusFilter] = createSignal<StatusFilter>("all");
  const [launchOpen, setLaunchOpen] = createSignal(false);
  const [pinning, setPinning] = createSignal(false);
  const [cancelling, setCancelling] = createSignal(false);

  createEffect(
    on(
      () => props.controller.selectedRunId(),
      () => {
        setStatusFilter("all");
      },
      { defer: true },
    ),
  );

  const selectedRun = createMemo<EvalRun | undefined>(() => {
    const id = props.controller.selectedRunId();
    return props.controller.runs().find((r) => r.id === id);
  });

  const selectedRunMetrics = createMemo<EvalRunMetrics | undefined>(() => {
    const run = selectedRun();
    if (!run) return undefined;
    const stream = props.controller.streamState();
    if (stream && stream.runId === run.id && stream.liveMetrics) {
      return stream.liveMetrics;
    }
    return run.metrics;
  });

  const runUsageDisplay = createMemo(() => resolveRunUsageDisplay(selectedRunMetrics()));

  const activeDataset = createMemo(() => {
    const dsId = selectedRun()?.datasetId ?? props.controller.selectedDatasetId();
    return props.controller.datasets().find((d) => d.id === dsId);
  });

  const isSelectedRunBaseline = createMemo(() => {
    const run = selectedRun();
    const ds = activeDataset();
    return Boolean(run && ds && ds.baselineRunId === run.id);
  });

  const activeStream = createMemo(() => {
    const stream = props.controller.streamState();
    return stream && (stream.status === "running" || stream.status === "queued")
      ? stream
      : undefined;
  });

  const isStreaming = createMemo(() => {
    const run = selectedRun();
    const runActive = Boolean(run && (run.status === "running" || run.status === "queued"));
    return Boolean(activeStream()) || runActive;
  });

  const streamingRunLabel = createMemo(() => {
    const stream = activeStream();
    return (
      props.controller.runs().find((r) => r.id === stream?.runId)?.label ??
      stream?.runId ??
      selectedRun()?.label ??
      "Active run"
    );
  });

  const streamProgress = createMemo(() => {
    const stream = activeStream();
    if (stream) {
      return {
        value: stream.completedCases,
        max: Math.max(1, stream.totalCases),
      };
    }
    const run = selectedRun();
    const metrics = run?.metrics;
    const runResultCount = run
      ? props.controller.caseResults().filter((r) => r.runId === run.id).length
      : 0;
    const completed = metrics
      ? metrics.passCount + metrics.failCount + metrics.errorCount
      : runResultCount;
    const rawTotal =
      metrics?.totalCases ??
      run?.config.caseIds?.length ??
      activeDataset()?.caseCount ??
      runResultCount;
    return {
      value: completed,
      max: Math.max(1, completed, rawTotal),
    };
  });

  const runCaseResults = createMemo<readonly EvalCaseResult[]>(() => {
    const runId = props.controller.selectedRunId();
    const all = props.controller.caseResults();
    return runId ? all.filter((item) => item.runId === runId) : all;
  });

  const statusCounts = createMemo(() => {
    const list = runCaseResults();
    let passed = 0;
    let failed = 0;
    let error = 0;
    for (const item of list) {
      if (item.status === "passed") passed += 1;
      else if (item.status === "failed") failed += 1;
      else error += 1;
    }
    return { all: list.length, passed, failed, error };
  });

  const filteredResults = createMemo<EvalCaseResult[]>(() => {
    const filter = statusFilter();
    const all = runCaseResults();
    if (filter === "all") return [...all];
    return all.filter((item) => item.status === filter);
  });

  const selectedResult = createMemo<EvalCaseResult | undefined>(() => {
    const id = props.controller.selectedCaseId();
    if (!id) return undefined;
    return runCaseResults().find((r) => r.caseId === id);
  });

  const selectedCase = createMemo<EvalCase | undefined>(() => {
    const res = selectedResult();
    if (!res) return undefined;
    return props.controller.cases().find((c) => c.id === res.caseId);
  });

  const selectedReview = createMemo<EvalHumanReview | undefined>(() => {
    const res = selectedResult();
    if (!res) return undefined;
    return props.controller
      .reviews()
      .find((r) => r.caseId === res.caseId && r.runId === res.runId);
  });

  const handlePinBaseline = async (): Promise<void> => {
    const run = selectedRun();
    if (!run || pinning()) return;
    setPinning(true);
    try {
      await props.controller.pinBaseline(
        run.datasetId,
        isSelectedRunBaseline() ? null : run.id,
      );
    } finally {
      setPinning(false);
    }
  };

  const handleCancelRun = async (): Promise<void> => {
    if (cancelling()) return;
    setCancelling(true);
    try {
      await props.controller.cancelActiveRun();
    } finally {
      setCancelling(false);
    }
  };

  const displayCaseId = createMemo(() =>
    stripSharedPrefix(runCaseResults().map((r) => r.externalId ?? r.caseId)),
  );

  const resultColumns: readonly DataTableColumn<EvalCaseResult>[] = [
    {
      key: "caseId",
      header: "Case",
      sortable: true,
      accessor: (row) => row.externalId ?? row.caseId,
      cell: (row) => {
        const fullId = row.externalId ?? row.caseId;
        return (
          <span
            title={fullId}
            class={cn(
              "line-clamp-2 break-all font-mono text-xs",
              props.controller.selectedCaseId() === row.caseId
                ? "font-semibold text-primary"
                : "font-medium text-foreground",
            )}
          >
            {displayCaseId()(fullId)}
          </span>
        );
      },
    },
    {
      key: "status",
      header: "Status",
      sortable: true,
      accessor: (row) => row.status,
      cell: (row) => (
        <div class="flex items-center gap-1">
          <Badge variant={caseStatusVariant(row.status)} class="text-[10px]">
            {row.status}
          </Badge>
          <Show when={row.hardFailed}>
            <Badge variant="destructive" class="text-[10px]">
              Hard
            </Badge>
          </Show>
        </div>
      ),
    },
    {
      key: "score",
      header: "Score",
      sortable: true,
      align: "right",
      accessor: (row) => row.score,
      cell: (row) => (
        <span class="whitespace-nowrap font-mono text-xs text-foreground tabular-nums">
          {row.score.toFixed(2)}
        </span>
      ),
    },
    {
      key: "latencyMs",
      header: "Latency",
      sortable: true,
      align: "right",
      accessor: (row) => row.latencyMs,
      cell: (row) => (
        <span class="whitespace-nowrap font-mono text-xs text-muted-foreground tabular-nums">
          {formatLatency(row.latencyMs)}
        </span>
      ),
    },
  ];

  const filterChips: readonly { value: StatusFilter; label: string; count: () => number }[] = [
    { value: "all", label: "All", count: () => statusCounts().all },
    { value: "passed", label: "Passed", count: () => statusCounts().passed },
    { value: "failed", label: "Failed", count: () => statusCounts().failed },
    { value: "error", label: "Error", count: () => statusCounts().error },
  ];

  return (
    <div class={cn("@container flex flex-col gap-4", props.class)}>
      <Show when={isStreaming()}>
        <Card class="p-4">
          <div class="flex flex-col gap-3">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="flex items-center gap-2">
                <Badge variant="info">
                  {activeStream()?.status ?? selectedRun()?.status ?? "running"}
                </Badge>
                <span class="text-xs font-medium text-foreground">
                  {streamingRunLabel()}
                </span>
              </div>
              <Button
                variant="destructive"
                size="sm"
                loading={cancelling()}
                onClick={() => void handleCancelRun()}
              >
                <IconSquare size={12} />
                <span>Cancel Run</span>
              </Button>
            </div>
            <ProgressBar
              label="Live Run Progress"
              value={streamProgress().value}
              max={streamProgress().max}
              showValue
              tone="primary"
              formatValue={(val, max) => `${val} / ${max} cases`}
            />
          </div>
        </Card>
      </Show>

      <div
        data-eval-runs-grid
        class="grid grid-cols-1 items-start gap-4 @5xl:grid-cols-12"
      >
        {/* Left column: Runs + Case Results */}
        <div class="flex min-w-0 flex-col gap-4 @5xl:col-span-5 @7xl:col-span-4">
          <Card class="flex flex-col">
            <CardHeader class="flex flex-row items-center justify-between gap-2 p-4 pb-2">
              <CardTitle class="text-sm">Runs</CardTitle>
              <Button size="sm" onClick={() => setLaunchOpen(true)}>
                <IconPlay size={14} />
                <span>New Run</span>
              </Button>
            </CardHeader>

            <CardContent class="flex max-h-64 flex-col gap-1.5 overflow-y-auto p-4 pt-2">
              <Show
                when={props.controller.runs().length > 0}
                fallback={
                  <EmptyState
                    title="No runs yet"
                    description="Use New Run to launch an evaluation and stream live case results."
                  />
                }
              >
                <For each={props.controller.runs()}>
                  {(run) => {
                    const isSelected = () => props.controller.selectedRunId() === run.id;
                    const isBaseline = () => {
                      const ds = props.controller.datasets().find((d) => d.id === run.datasetId);
                      return ds?.baselineRunId === run.id;
                    };
                    return (
                      <button
                        type="button"
                        aria-current={isSelected() ? "true" : undefined}
                        onClick={() => void props.controller.selectRun(run.id)}
                        class={cn(
                          "flex w-full cursor-pointer flex-col gap-2 rounded-lg border px-3 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:flex-row sm:items-center sm:justify-between",
                          isSelected()
                            ? "border-primary bg-primary/10 text-foreground"
                            : "border-border/80 bg-background text-foreground hover:bg-accent/50",
                        )}
                      >
                        <div class="flex min-w-0 flex-col gap-0.5">
                          <span
                            title={run.id}
                            class="break-words text-xs font-semibold text-foreground sm:truncate"
                          >
                            {run.label ?? shortId(run.id)}
                          </span>
                          <span class="truncate font-mono text-[11px] text-muted-foreground">
                            {`v${run.datasetRevision} · ${run.targetId}`}
                          </span>
                          <Show when={formatTimestamp(run.completedAt ?? run.createdAt)}>
                            {(stamp) => (
                              <time
                                datetime={run.completedAt ?? run.createdAt}
                                class="text-[11px] text-muted-foreground"
                              >
                                {stamp()}
                              </time>
                            )}
                          </Show>
                        </div>

                        <div class="flex flex-wrap items-center gap-1.5 sm:shrink-0 sm:justify-end">
                          <Show when={isBaseline()}>
                            <Badge variant="outline" class="text-[10px]">
                              Baseline
                            </Badge>
                          </Show>
                          <Show when={run.metrics}>
                            {(m) => (
                              <>
                                <span class="whitespace-nowrap font-mono text-[11px] text-muted-foreground tabular-nums">
                                  {`${m().passCount}/${m().totalCases}`}
                                </span>
                                <span class="font-mono text-xs font-medium text-foreground tabular-nums">
                                  {formatPercent(m().passRate)}
                                </span>
                              </>
                            )}
                          </Show>
                          <Badge variant={runStatusVariant(run.status)} class="text-[10px]">
                            {run.status}
                          </Badge>
                        </div>
                      </button>
                    );
                  }}
                </For>
              </Show>
            </CardContent>
          </Card>

          <Show
            when={selectedRun() || runCaseResults().length > 0}
            fallback={
              <EmptyState
                title="Select a run"
                description="Choose a run from the list or use New Run to inspect case outcomes."
              />
            }
          >
            <Card class="flex flex-col">
              <CardHeader class="flex flex-col gap-3 p-4 pb-2">
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <div class="flex min-w-0 flex-wrap items-center gap-2">
                    <CardTitle class="text-sm">Case Results</CardTitle>
                    <Show when={selectedRun()}>
                      {(run) => (
                        <>
                          <Badge variant="outline" title={run().id} class="font-mono text-[11px]">
                            {shortId(run().id)}
                          </Badge>
                          <Badge variant={runStatusVariant(run().status)}>{run().status}</Badge>
                          <Show when={isSelectedRunBaseline()}>
                            <Badge variant="info">Pinned Baseline</Badge>
                          </Show>
                        </>
                      )}
                    </Show>
                  </div>

                  <Show when={selectedRun()}>
                    <Button
                      variant="outline"
                      size="sm"
                      class="shrink-0"
                      loading={pinning()}
                      onClick={() => void handlePinBaseline()}
                    >
                      <IconPin size={14} />
                      <span>
                        {isSelectedRunBaseline() ? "Unpin Baseline" : "Pin as Baseline"}
                      </span>
                    </Button>
                  </Show>
                </div>

                <Show when={selectedRun()?.metrics || runUsageDisplay()}>
                  <div class="flex flex-wrap items-center justify-between gap-2">
                    <Show when={selectedRun()?.metrics}>
                      {(m) => (
                        <p
                          data-eval-run-summary
                          class="font-mono text-xs text-muted-foreground tabular-nums"
                        >
                          {`${m().passCount}/${m().totalCases} passed · ${formatPercent(m().passRate)} · p50 ${formatLatency(m().latencyMs.p50)}`}
                        </p>
                      )}
                    </Show>
                    <Show when={runUsageDisplay()}>
                      {(usage) => (
                        <span data-eval-run-cost class="inline-flex shrink-0 items-center">
                          <CostBadge
                            {...(usage().costUsd !== undefined ? { costUsd: usage().costUsd } : {})}
                            {...(usage().tokens !== undefined ? { tokens: usage().tokens } : {})}
                            {...(usage().costIncomplete ? { costIncomplete: true } : {})}
                          />
                        </span>
                      )}
                    </Show>
                  </div>
                </Show>

                {/* Status filter chips */}
                <div
                  role="group"
                  aria-label="Filter case results by status"
                  class="flex flex-wrap items-center gap-1.5"
                >
                  <For each={filterChips}>
                    {(chip) => {
                      const active = () => statusFilter() === chip.value;
                      return (
                        <button
                          type="button"
                          aria-pressed={active()}
                          onClick={() => setStatusFilter(chip.value)}
                          class={cn(
                            "inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                            active()
                              ? "border-primary bg-primary text-primary-foreground"
                              : "border-border bg-background text-muted-foreground hover:bg-accent hover:text-accent-foreground",
                          )}
                        >
                          <span>{chip.label}</span>
                          <span class="font-mono text-[11px] tabular-nums opacity-80">
                            {chip.count()}
                          </span>
                        </button>
                      );
                    }}
                  </For>
                </div>
              </CardHeader>

              <CardContent class="max-h-[28rem] overflow-y-auto p-4 pt-2">
                <DataTable
                  rows={filteredResults()}
                  columns={resultColumns}
                  getRowId={(row) => row.caseId}
                  density="compact"
                  stickyHeader
                  onRowClick={(row) => props.controller.setSelectedCaseId(row.caseId)}
                  emptyState={
                    <EmptyState
                      title="No matching case results"
                      description="No case results match the active status filter."
                    />
                  }
                />
              </CardContent>
            </Card>
          </Show>
        </div>

        {/* Right column: Case Inspector */}
        <div class="min-w-0 @5xl:col-span-7 @7xl:col-span-8">
          <EvalCaseInspector
            evalCase={selectedCase()}
            result={selectedResult()}
            review={selectedReview()}
            onSubmitReview={async (input) => {
              const saved = await props.controller.submitHumanReview(input);
              if (!saved) {
                throw new Error(props.controller.error() ?? "Failed to save human review.");
              }
            }}
            onDiagnose={props.onDiagnose}
          />
        </div>
      </div>

      <EvalRunLaunchDialog
        open={launchOpen()}
        onOpenChange={setLaunchOpen}
        datasets={props.controller.datasets()}
        targets={props.controller.targets()}
        scorers={props.controller.scorers()}
        defaultDatasetId={props.controller.selectedDatasetId()}
        onLaunch={(request) => {
          void props.controller.launchRun(request);
        }}
      />
    </div>
  );
}
