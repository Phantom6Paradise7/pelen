import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  Show,
  type JSX,
} from "solid-js";
import type {
  EvalArtifact,
  EvalCaseDelta,
  EvalCaseResult,
  EvalTargetOutput,
} from "../../eval/index.js";
import { formatCostUsd } from "../ai/format-usage.js";
import { cn } from "../cn.js";
import { BarChart, type BarChartItem, type BarChartSeries } from "../data/bar-chart.js";
import { CompareBar, DiffView, type DiffViewMode } from "../data/diff-view.js";
import { Badge, type BadgeProps } from "../primitives/badge.js";
import { Button } from "../primitives/button.js";
import { Card, CardContent, CardHeader, CardTitle } from "../primitives/card.js";
import { EmptyState } from "../primitives/empty-state.js";
import { Select, type SelectOption } from "../primitives/select.js";
import type { EvalLabController } from "./create-eval-lab.js";
import { EvalArtifactPreview } from "./eval-artifact-preview.js";

/** Props for {@link EvalCompareView}. */
export interface EvalCompareViewProps {
  /** Reactive Evaluation Lab controller managing runs and baseline comparisons. */
  controller: EvalLabController;
  /** Optional preloaded baseline run case results for inline output diffs and artifact comparison. */
  baselineResults?: readonly EvalCaseResult[];
  /** Optional preloaded candidate run case results for inline output diffs and artifact comparison. */
  candidateResults?: readonly EvalCaseResult[];
  /** Optional async loader used to fetch run case results when not supplied via props. */
  loadRunResults?: (runId: string) => Promise<readonly EvalCaseResult[]>;
  /** Additional classes merged onto the root container. */
  class?: string;
}

type DeltaFilter = "all" | "regressed" | "improved" | "unchanged";

const EMPTY_RUN_OPTION = "__pelen_empty_run__";

const SCORER_COMPARE_SERIES: readonly BarChartSeries[] = [
  { key: "baseline", label: "Baseline", color: "var(--chart-0)" },
  { key: "candidate", label: "Candidate", color: "var(--chart-1)" },
];

function formatScoreDelta(delta: number): string {
  if (!Number.isFinite(delta) || delta === 0) return "0.00";
  return `${delta > 0 ? "+" : ""}${delta.toFixed(2)}`;
}

function formatLatencyDelta(deltaMs: number): string {
  if (!Number.isFinite(deltaMs) || deltaMs === 0) return "0 ms";
  return `${deltaMs > 0 ? "+" : ""}${Math.round(deltaMs)} ms`;
}

function classificationBadgeVariant(
  classification: EvalCaseDelta["classification"],
): BadgeProps["variant"] {
  if (classification === "regression") return "destructive";
  if (classification === "improvement") return "success";
  return "secondary";
}

function extractDiffPayload(output: EvalTargetOutput | undefined, error?: string): {
  content: string;
  format: "text" | "json";
} {
  if (!output) {
    return { content: error ? `Error: ${error}` : "", format: "text" };
  }
  if (output.text !== undefined) {
    return { content: output.text, format: "text" };
  }
  if (output.json !== undefined) {
    try {
      return { content: JSON.stringify(output.json, null, 2), format: "json" };
    } catch {
      return { content: String(output.json), format: "text" };
    }
  }
  return { content: "", format: "text" };
}

/**
 * Side-by-side Eval Baseline vs. candidate comparison with KPI CompareBars, grouped scorer BarChart, and inline DiffView.
 *
 * @remarks
 * Changing either run selection calls {@link EvalLabController.compareSelectedRuns}. Total Cost
 * deltas use {@link formatCostUsd} with `{ signed: true }` while preserving historical target-cost
 * comparison semantics. Per-case output diffs need case results: pass `baselineResults` and
 * `candidateResults`, or a `loadRunResults` loader that fetches them.
 * @example
 * ```tsx
 * import { onMount } from "solid-js";
 * import type { EvalClient } from "@pelen/kit/eval";
 * import { createEvalLab, EvalCompareView } from "@pelen/kit/ui";
 *
 * declare const client: EvalClient;
 *
 * export function ComparePanel() {
 *   const lab = createEvalLab({ client, initialTab: "compare" });
 *   onMount(() => void lab.refresh());
 *   return (
 *     <EvalCompareView
 *       controller={lab}
 *       loadRunResults={async (runId) => (await client.getRun(runId)).results}
 *     />
 *   );
 * }
 * ```
 */
export function EvalCompareView(props: EvalCompareViewProps): JSX.Element {
  const [deltaFilter, setDeltaFilter] = createSignal<DeltaFilter>("all");
  const [selectedCaseId, setSelectedCaseId] = createSignal<string | undefined>(undefined);
  const [diffMode, setDiffMode] = createSignal<DiffViewMode>("unified");
  const [comparing, setComparing] = createSignal(false);

  const baselineOptions = createMemo<SelectOption[]>(() => [
    { value: EMPTY_RUN_OPTION, label: "Select baseline run…" },
    ...props.controller.runs().map((run) => ({
      value: run.id,
      label: run.label ?? run.id,
    })),
  ]);

  const candidateOptions = createMemo<SelectOption[]>(() => [
    { value: EMPTY_RUN_OPTION, label: "Select candidate run…" },
    ...props.controller.runs().map((run) => ({
      value: run.id,
      label: run.label ?? run.id,
    })),
  ]);

  const [fetchedBaselineResults, setFetchedBaselineResults] = createSignal<
    readonly EvalCaseResult[]
  >([]);
  const [fetchedCandidateResults, setFetchedCandidateResults] = createSignal<
    readonly EvalCaseResult[]
  >([]);

  let fetchSeq = 0;
  let compareUiSeq = 0;

  onCleanup(() => {
    fetchSeq += 1;
    compareUiSeq += 1;
  });

  const triggerCompare = async (baseId?: string, candId?: string): Promise<void> => {
    const seq = ++compareUiSeq;
    const resolvedBase = baseId !== undefined ? baseId : props.controller.baselineRunId();
    const resolvedCand = candId !== undefined ? candId : props.controller.candidateRunId();
    setComparing(Boolean(resolvedBase && resolvedCand));
    try {
      await props.controller.compareSelectedRuns(resolvedBase, resolvedCand);
    } finally {
      if (seq === compareUiSeq) {
        setComparing(false);
      }
    }
  };

  const handleBaselineChange = (nextBase: string): void => {
    const value = nextBase || undefined;
    props.controller.setBaselineRunId(value);
    void triggerCompare(value, props.controller.candidateRunId());
  };

  const handleCandidateChange = (nextCand: string): void => {
    const value = nextCand || undefined;
    props.controller.setCandidateRunId(value);
    void triggerCompare(props.controller.baselineRunId(), value);
  };

  createEffect(() => {
    const comp = props.controller.comparison();
    const loader = props.loadRunResults;
    const seq = ++fetchSeq;
    setFetchedBaselineResults([]);
    setFetchedCandidateResults([]);
    if (!comp || !loader || (props.baselineResults && props.candidateResults)) {
      return;
    }
    const basePromise = props.baselineResults
      ? Promise.resolve(props.baselineResults)
      : loader(comp.baselineRunId);
    const candPromise = props.candidateResults
      ? Promise.resolve(props.candidateResults)
      : loader(comp.candidateRunId);

    void Promise.all([basePromise, candPromise])
      .then(([baseRes, candRes]) => {
        if (seq !== fetchSeq) return;
        setFetchedBaselineResults(baseRes);
        setFetchedCandidateResults(candRes);
      })
      .catch(() => {
        // Non-fatal: comparison metrics remain visible even without detailed outputs.
      });
  });

  const effectiveBaselineResults = createMemo<readonly EvalCaseResult[]>(
    () => props.baselineResults ?? fetchedBaselineResults(),
  );

  const effectiveCandidateResults = createMemo<readonly EvalCaseResult[]>(
    () => props.candidateResults ?? fetchedCandidateResults(),
  );

  const baselineMap = createMemo(() => {
    const map = new Map<string, EvalCaseResult>();
    for (const item of effectiveBaselineResults()) {
      map.set(item.caseId, item);
    }
    return map;
  });

  const candidateMap = createMemo(() => {
    const map = new Map<string, EvalCaseResult>();
    for (const item of effectiveCandidateResults()) {
      map.set(item.caseId, item);
    }
    return map;
  });

  const candidateByExternalId = createMemo(() => {
    const baseIds = baselineMap();
    const map = new Map<string, EvalCaseResult>();
    for (const item of effectiveCandidateResults()) {
      if (!baseIds.has(item.caseId) && item.externalId && item.externalId.length > 0) {
        map.set(item.externalId, item);
      }
    }
    return map;
  });

  const caseLabelMap = createMemo(() => {
    const map = new Map<string, string>();
    for (const item of props.controller.cases()) {
      if (item.externalId) map.set(item.id, item.externalId);
    }
    for (const item of effectiveBaselineResults()) {
      if (item.externalId) map.set(item.caseId, item.externalId);
    }
    for (const item of effectiveCandidateResults()) {
      if (item.externalId) map.set(item.caseId, item.externalId);
    }
    return map;
  });

  const allDeltas = createMemo<EvalCaseDelta[]>(() => {
    const comp = props.controller.comparison();
    if (!comp) return [];
    return [...comp.regressions, ...comp.improvements, ...comp.unchanged];
  });

  const visibleDeltas = createMemo<EvalCaseDelta[]>(() => {
    const comp = props.controller.comparison();
    if (!comp) return [];
    switch (deltaFilter()) {
      case "regressed":
        return [...comp.regressions];
      case "improved":
        return [...comp.improvements];
      case "unchanged":
        return [...comp.unchanged];
      default:
        return allDeltas();
    }
  });

  const scorerChartData = createMemo<BarChartItem[]>(() => {
    const comp = props.controller.comparison();
    if (!comp) return [];
    return comp.scorerDeltas.map((delta) => ({
      id: delta.scorerId,
      label: delta.scorerName,
      values: {
        baseline: Number.isFinite(delta.baselinePassRate) ? delta.baselinePassRate * 100 : 0,
        candidate: Number.isFinite(delta.candidatePassRate) ? delta.candidatePassRate * 100 : 0,
      },
    }));
  });

  const activeDelta = createMemo<EvalCaseDelta | undefined>(() => {
    const id = selectedCaseId();
    if (!id) return undefined;
    return visibleDeltas().find((item) => item.caseId === id);
  });

  const activeDiff = createMemo(() => {
    const delta = activeDelta();
    if (!delta) return undefined;
    const baseRes = baselineMap().get(delta.caseId);
    const deltaExternalId = (delta as EvalCaseDelta & { externalId?: string }).externalId;
    const externalId = baseRes?.externalId ?? deltaExternalId ?? caseLabelMap().get(delta.caseId);
    const candRes =
      candidateMap().get(delta.caseId) ??
      (externalId ? candidateByExternalId().get(externalId) : undefined);
    const before = extractDiffPayload(baseRes?.output, baseRes?.error);
    const after = extractDiffPayload(candRes?.output, candRes?.error);
    const format: "text" | "json" =
      before.format === "json" && after.format === "json" ? "json" : "text";
    return {
      delta,
      before: before.content,
      after: after.content,
      format,
      baselineArtifacts: (baseRes?.output?.artifacts ?? []) as readonly EvalArtifact[],
      candidateArtifacts: (candRes?.output?.artifacts ?? []) as readonly EvalArtifact[],
      hasResults: Boolean(baseRes || candRes),
    };
  });

  const filterChips: readonly { value: DeltaFilter; label: string; count: () => number }[] = [
    { value: "all", label: "All", count: () => allDeltas().length },
    {
      value: "regressed",
      label: "Regressions",
      count: () => props.controller.comparison()?.regressions.length ?? 0,
    },
    {
      value: "improved",
      label: "Improvements",
      count: () => props.controller.comparison()?.improvements.length ?? 0,
    },
    {
      value: "unchanged",
      label: "Unchanged",
      count: () => props.controller.comparison()?.unchanged.length ?? 0,
    },
  ];

  return (
    <div class={cn("@container flex flex-col gap-4", props.class)}>
      {/* Run pickers */}
      <Card>
        <CardContent class="grid grid-cols-1 items-end gap-3 p-4 sm:grid-cols-12">
          <Select
            label="Baseline run"
            options={baselineOptions()}
            value={props.controller.baselineRunId() || EMPTY_RUN_OPTION}
            onChange={(next) => handleBaselineChange(next === EMPTY_RUN_OPTION ? "" : next)}
            placeholder="Select baseline run…"
            class="sm:col-span-5"
          />

          <Select
            label="Candidate run"
            options={candidateOptions()}
            value={props.controller.candidateRunId() || EMPTY_RUN_OPTION}
            onChange={(next) => handleCandidateChange(next === EMPTY_RUN_OPTION ? "" : next)}
            placeholder="Select candidate run…"
            class="sm:col-span-5"
          />

          <div class="sm:col-span-2">
            <Button
              type="button"
              loading={comparing()}
              disabled={!props.controller.baselineRunId() || !props.controller.candidateRunId()}
              onClick={() => void triggerCompare()}
              class="w-full"
            >
              Compare
            </Button>
          </div>
        </CardContent>
      </Card>

      <Show
        when={props.controller.comparison()}
        fallback={
          <EmptyState
            title="Select two runs to compare"
            description="Choose a baseline run and a candidate run to inspect pass-rate deltas, scorer breakdowns, regressions, and output diffs."
          />
        }
      >
        {(comp) => (
          <>
            {/* KPI CompareBars */}
            <Card>
              <CardHeader class="p-4 pb-2">
                <CardTitle class="text-sm">Run KPI Deltas</CardTitle>
              </CardHeader>
              <CardContent class="grid grid-cols-1 gap-4 p-4 pt-2 sm:grid-cols-2 lg:grid-cols-4">
                <CompareBar
                  label="Pass Rate"
                  delta={comp().passRateDelta}
                  maxAbsDelta={1}
                />
                <CompareBar
                  label="Mean Score"
                  delta={comp().averageScoreDelta}
                  maxAbsDelta={1}
                  formatDelta={formatScoreDelta}
                />
                <CompareBar
                  label="p50 Latency"
                  delta={comp().latencyP50DeltaMs}
                  maxAbsDelta={Math.max(100, Math.abs(comp().latencyP50DeltaMs))}
                  invertTone
                  formatDelta={formatLatencyDelta}
                />
                <CompareBar
                  label="Total Cost"
                  delta={comp().costUsdDelta}
                  maxAbsDelta={Math.max(0.01, Math.abs(comp().costUsdDelta))}
                  invertTone
                  formatDelta={(delta) => formatCostUsd(delta, { signed: true })}
                />
              </CardContent>
            </Card>

            {/* Grouped per-scorer BarChart */}
            <Show when={scorerChartData().length > 0}>
              <BarChart
                title="Per-Scorer Pass Rate Comparison"
                ariaLabel="Per-scorer baseline vs candidate comparison"
                data={scorerChartData()}
                series={SCORER_COMPARE_SERIES}
                maxValue={100}
                formatValue={(value) => `${Math.round(value)}%`}
              />
            </Show>

            {/* Case deltas & inline output diff */}
            <div data-eval-compare-grid class="grid grid-cols-1 items-start gap-4 @5xl:grid-cols-12">
              <Card class="flex min-w-0 flex-col @5xl:col-span-5">
                <CardHeader class="flex flex-col gap-2 p-4 pb-2">
                  <CardTitle class="text-sm">Case Comparisons</CardTitle>
                  <div
                    role="group"
                    aria-label="Filter case comparisons"
                    class="flex flex-wrap items-center gap-1.5"
                  >
                    <For each={filterChips}>
                      {(chip) => {
                        const active = () => deltaFilter() === chip.value;
                        return (
                          <button
                            type="button"
                            aria-pressed={active()}
                            onClick={() => setDeltaFilter(chip.value)}
                            class={cn(
                              "inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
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

                <CardContent class="flex max-h-96 flex-col gap-1.5 overflow-y-auto p-4 pt-2">
                  <Show
                    when={visibleDeltas().length > 0}
                    fallback={
                      <EmptyState
                        title="No matching cases"
                        description="No cases fall under the selected comparison classification."
                      />
                    }
                  >
                    <For each={visibleDeltas()}>
                      {(delta) => {
                        const isSelected = () => activeDelta()?.caseId === delta.caseId;
                        const label = () => caseLabelMap().get(delta.caseId) ?? delta.caseId;

                        return (
                          <button
                            type="button"
                            aria-current={isSelected() ? "true" : undefined}
                            onClick={() => setSelectedCaseId(delta.caseId)}
                            class={cn(
                              "flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                              isSelected()
                                ? "border-primary bg-primary/10 text-foreground"
                                : "border-border/80 bg-background text-foreground hover:bg-accent/50",
                            )}
                          >
                            <div class="flex min-w-0 flex-col gap-0.5">
                              <span class="truncate font-mono text-xs font-semibold text-foreground">
                                {label()}
                              </span>
                              <span class="text-[11px] text-muted-foreground">
                                {`${delta.baselineStatus} → ${delta.candidateStatus}`}
                              </span>
                            </div>

                            <div class="flex shrink-0 items-center gap-1.5">
                              <span
                                class={cn(
                                  "font-mono text-xs font-medium tabular-nums",
                                  delta.scoreDelta > 0
                                    ? "text-success"
                                    : delta.scoreDelta < 0
                                      ? "text-destructive"
                                      : "text-muted-foreground",
                                )}
                              >
                                {formatScoreDelta(delta.scoreDelta)}
                              </span>
                              <Badge
                                variant={classificationBadgeVariant(delta.classification)}
                                class="text-[10px]"
                              >
                                {delta.classification}
                              </Badge>
                            </div>
                          </button>
                        );
                      }}
                    </For>
                  </Show>
                </CardContent>
              </Card>

              <Card class="flex min-w-0 flex-col @5xl:col-span-7">
                <CardHeader class="flex flex-row flex-wrap items-center justify-between gap-2 p-4 pb-2">
                  <CardTitle class="text-sm">Output Comparison</CardTitle>
                  <div class="inline-flex items-center gap-1 rounded-md border border-border bg-muted/40 p-0.5">
                    <button
                      type="button"
                      aria-pressed={diffMode() === "unified"}
                      onClick={() => setDiffMode("unified")}
                      class={cn(
                        "cursor-pointer rounded px-2 py-0.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        diffMode() === "unified"
                          ? "bg-background text-foreground shadow-xs"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      Unified
                    </button>
                    <button
                      type="button"
                      aria-pressed={diffMode() === "split"}
                      onClick={() => setDiffMode("split")}
                      class={cn(
                        "cursor-pointer rounded px-2 py-0.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        diffMode() === "split"
                          ? "bg-background text-foreground shadow-xs"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      Split
                    </button>
                  </div>
                </CardHeader>

                <CardContent class="flex flex-col gap-4 p-4 pt-2">
                  <Show
                    when={activeDiff()}
                    fallback={
                      <EmptyState
                        title="Select a case to compare"
                        description="Click any case on the left to inspect its baseline vs. candidate output diff."
                      />
                    }
                  >
                    {(diff) => (
                      <>
                        <div class="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                          <span class="font-mono font-semibold text-foreground">
                            {caseLabelMap().get(diff().delta.caseId) ?? diff().delta.caseId}
                          </span>
                          <Badge
                            variant={classificationBadgeVariant(diff().delta.classification)}
                          >
                            {diff().delta.classification}
                          </Badge>
                          <span class="font-mono tabular-nums">
                            {`Score ${diff().delta.baselineScore.toFixed(2)} → ${diff().delta.candidateScore.toFixed(2)}`}
                          </span>
                          <span class="font-mono tabular-nums">
                            {`Latency ${formatLatencyDelta(diff().delta.latencyDeltaMs)}`}
                          </span>
                        </div>

                        <Show
                          when={diff().hasResults}
                          fallback={
                            <p class="text-xs text-muted-foreground">
                              Detailed baseline and candidate output payloads are unavailable for
                              this case.
                            </p>
                          }
                        >
                          <DiffView
                            before={diff().before}
                            after={diff().after}
                            format={diff().format}
                            mode={diffMode()}
                            beforeLabel="Baseline"
                            afterLabel="Candidate"
                          />

                          <Show
                            when={
                              diff().baselineArtifacts.length > 0 ||
                              diff().candidateArtifacts.length > 0
                            }
                          >
                            <div class="grid grid-cols-1 gap-3 border-t border-border/70 pt-3 md:grid-cols-2">
                              <div class="flex flex-col gap-2">
                                <span class="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                                  Baseline Artifacts
                                </span>
                                <Show
                                  when={diff().baselineArtifacts.length > 0}
                                  fallback={
                                    <p class="text-xs text-muted-foreground">No artifacts</p>
                                  }
                                >
                                  <For each={diff().baselineArtifacts}>
                                    {(artifact) => (
                                      <EvalArtifactPreview artifact={artifact} compact />
                                    )}
                                  </For>
                                </Show>
                              </div>
                              <div class="flex flex-col gap-2">
                                <span class="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                                  Candidate Artifacts
                                </span>
                                <Show
                                  when={diff().candidateArtifacts.length > 0}
                                  fallback={
                                    <p class="text-xs text-muted-foreground">No artifacts</p>
                                  }
                                >
                                  <For each={diff().candidateArtifacts}>
                                    {(artifact) => (
                                      <EvalArtifactPreview artifact={artifact} compact />
                                    )}
                                  </For>
                                </Show>
                              </div>
                            </div>
                          </Show>
                        </Show>
                      </>
                    )}
                  </Show>
                </CardContent>
              </Card>
            </div>
          </>
        )}
      </Show>
    </div>
  );
}
