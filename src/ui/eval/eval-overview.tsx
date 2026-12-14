import { createMemo, For, Show, type JSX } from "solid-js";
import {
  mergeEvalUsage,
  type EvalConcordanceMetrics,
  type EvalDataset,
  type EvalRun,
  type EvalRunStreamState,
  type EvalUsageMetrics,
} from "../../eval/index.js";
import { formatCostUsd, formatTokenCount } from "../ai/format-usage.js";
import { cn } from "../cn.js";
import { BarChart, type BarChartItem } from "../data/bar-chart.js";
import { MetricCard } from "../data/metric-card.js";
import { Badge } from "../primitives/badge.js";
import { Button } from "../primitives/button.js";
import { Card, CardContent, CardHeader, CardTitle } from "../primitives/card.js";
import { EmptyState } from "../primitives/empty-state.js";
import { ProgressBar, type ProgressSegment } from "../primitives/progress-bar.js";
import type { HardwareTone } from "../system/hardware-card.js";
import {
  formatLatency,
  formatPercent,
  formatTimestamp,
  runStatusVariant,
  shortId,
} from "./eval-format.js";

/** Props for {@link EvalOverview}. */
export interface EvalOverviewProps {
  /** Evaluation runs to summarize. */
  runs: readonly EvalRun[];
  /** Focused evaluation run whose metrics populate the KPI cards and scorer chart. */
  selectedRun?: EvalRun;
  /** Optional dataset catalog used to resolve dataset names and baseline pins. */
  datasets?: readonly EvalDataset[];
  /** Optional Judge-Human Concordance summary for the focused run. */
  concordance?: EvalConcordanceMetrics;
  /** Optional active stream state for live run progress display. */
  streamState?: EvalRunStreamState;
  /** Invoked when a run in the recent runs list is selected. */
  onSelectRun?: (runId: string) => void;
  /** Optional action callback for launching a new evaluation run. */
  onLaunchRun?: () => void;
  /** Additional classes merged onto the root container. */
  class?: string;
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

function passRateTone(passRate: number | undefined, threshold: number): HardwareTone {
  if (passRate === undefined || !Number.isFinite(passRate)) return "normal";
  if (passRate >= threshold) return "normal";
  if (passRate >= threshold - 0.15) return "warning";
  return "critical";
}

/**
 * Eval Lab overview dashboard composing KPI `MetricCard`s, outcome `ProgressBar`, scorer `BarChart`, and recent Eval Runs list.
 *
 * The Total Cost card selects `combinedUsage` when Eval Scorer usage is present, breaking out
 * target and judge spend (and marking partial pricing estimates) in the subtitle while retaining
 * the historical target-only `metrics.costUsd` and `metrics.tokens` fallback.
 *
 * @example
 * ```tsx
 * import { onMount } from "solid-js";
 * import type { EvalClient } from "@pelen/kit/eval";
 * import { createEvalLab, EvalOverview } from "@pelen/kit/ui";
 *
 * declare const client: EvalClient;
 *
 * export function OverviewPanel() {
 *   const lab = createEvalLab({ client });
 *   onMount(() => void lab.refresh());
 *   return (
 *     <EvalOverview
 *       runs={lab.runs()}
 *       selectedRun={lab.runs().find((run) => run.id === lab.selectedRunId())}
 *       datasets={lab.datasets()}
 *       concordance={lab.concordance()}
 *       onSelectRun={(runId) => void lab.selectRun(runId)}
 *     />
 *   );
 * }
 * ```
 */
export function EvalOverview(props: EvalOverviewProps): JSX.Element {
  const focusRun = createMemo<EvalRun | undefined>(() => props.selectedRun ?? props.runs[0]);

  const metrics = createMemo(() => {
    const stream = props.streamState;
    const focus = focusRun();
    if (stream && focus && stream.runId === focus.id && stream.liveMetrics) {
      return stream.liveMetrics;
    }
    return focus?.metrics;
  });

  const thresholdRatio = createMemo(() => {
    const raw = focusRun()?.config.passThreshold;
    return raw !== undefined && Number.isFinite(raw) ? Math.min(1, Math.max(0, raw)) : 0.85;
  });

  const datasetMap = createMemo(() => {
    const map = new Map<string, EvalDataset>();
    for (const ds of props.datasets ?? []) {
      map.set(ds.id, ds);
    }
    return map;
  });

  const passRateSubtitle = createMemo(() => {
    const m = metrics();
    if (!m) return "No completed cases yet";
    return `95% CI ${formatPercent(m.wilson95.lower)} – ${formatPercent(m.wilson95.upper)}`;
  });

  const passRateTrend = createMemo<readonly number[] | undefined>(() => {
    const focus = focusRun();
    const candidates = props.runs
      .filter((r) => (!focus || r.datasetId === focus.datasetId) && r.metrics !== undefined)
      .sort((a, b) => {
        const ta = Date.parse(a.createdAt);
        const tb = Date.parse(b.createdAt);
        if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) {
          return ta - tb;
        }
        return a.createdAt.localeCompare(b.createdAt);
      })
      .map((r) => r.metrics!.passRate * 100)
      .filter((v) => Number.isFinite(v));
    return candidates.length >= 2 ? candidates : undefined;
  });

  const latencySubtitle = createMemo(() => {
    const m = metrics();
    if (!m) return "Awaiting telemetry";
    return `p95 ${formatLatency(m.latencyMs.p95)} · mean ${formatLatency(m.latencyMs.mean)}`;
  });

  const resolvedCombinedUsage = createMemo<EvalUsageMetrics | undefined>(() => {
    const m = metrics();
    if (!m || m.scorerUsage === undefined) return undefined;
    if (m.combinedUsage !== undefined) return m.combinedUsage;
    return mergeEvalUsage(
      {
        ...(isUsableNonNegative(m.tokens?.input) ? { inputTokens: m.tokens.input } : {}),
        ...(isUsableNonNegative(m.tokens?.output) ? { outputTokens: m.tokens.output } : {}),
        ...(isUsableNonNegative(m.costUsd) ? { costUsd: m.costUsd } : {}),
      },
      m.scorerUsage,
    );
  });

  const costValue = createMemo(() => {
    const m = metrics();
    if (!m) return formatCostUsd(undefined);
    const combined = resolvedCombinedUsage();
    if (combined !== undefined) {
      if (!isUsableNonNegative(combined.costUsd)) {
        return formatCostUsd(undefined);
      }
      const formatted = formatCostUsd(combined.costUsd);
      return combined.costIncomplete ? `~${formatted}` : formatted;
    }
    return formatCostUsd(m.costUsd);
  });

  const costSubtitle = createMemo(() => {
    const m = metrics();
    if (!m) return "No token usage recorded";
    if (m.scorerUsage !== undefined) {
      const combined = resolvedCombinedUsage();
      const targetCost = formatCostUsd(m.costUsd);
      const judgeCost = isUsableNonNegative(m.scorerUsage.costUsd)
        ? `${m.scorerUsage.costIncomplete ? "~" : ""}${formatCostUsd(m.scorerUsage.costUsd)}`
        : "unpriced";
      const parts = [`Target ${targetCost}`, `Judge ${judgeCost}`];
      if (combined?.costIncomplete) {
        parts.push("partial estimate");
      }
      const combinedTokens = sumUsageTokens(combined);
      if (combinedTokens !== undefined) {
        parts.push(`${formatTokenCount(combinedTokens)} tok`);
      }
      return parts.join(" \u00b7 ");
    }
    const total = isUsableNonNegative(m.tokens?.total) ? m.tokens.total : undefined;
    if (total === undefined) return "No token usage recorded";
    return `${formatTokenCount(total, { compact: false })} total tokens`;
  });

  const concordanceValue = createMemo(() => {
    const c = props.concordance;
    if (!c || c.totalReviewed <= 0 || !Number.isFinite(c.agreementRate)) return "—";
    return formatPercent(c.agreementRate);
  });

  const concordanceSubtitle = createMemo(() => {
    const c = props.concordance;
    if (!c || c.totalReviewed <= 0) return "No human reviews yet";
    const kappa = Number.isFinite(c.cohensKappa) ? c.cohensKappa.toFixed(2) : "—";
    return `κ ${kappa} · ${c.totalReviewed} reviewed`;
  });

  const scorerChartData = createMemo<BarChartItem[]>(() => {
    const m = metrics();
    if (!m) return [];
    const threshold = thresholdRatio();
    return Object.values(m.byScorer)
      .map((summary, index) => ({
        summary,
        index,
        rate: Number.isFinite(summary.passRate) ? summary.passRate : 0,
      }))
      .sort((a, b) => a.rate - b.rate || a.index - b.index)
      .map(({ summary, rate }) => ({
        id: summary.scorerId,
        label: summary.scorerName,
        value: rate * 100,
        color: rate >= threshold ? "var(--success)" : "var(--destructive)",
      }));
  });

  const outcomeSegments = createMemo<ProgressSegment[]>(() => {
    const m = metrics();
    if (!m || m.totalCases <= 0) return [];
    const segments: ProgressSegment[] = [
      { label: "Passed", value: m.passCount, tone: "success" },
      { label: "Failed", value: m.failCount, tone: "destructive" },
    ];
    if (m.errorCount > 0) {
      segments.push({ label: "Error", value: m.errorCount, tone: "warning" });
    }
    return segments;
  });

  const isStreamingActive = createMemo(() => {
    const s = props.streamState;
    const focus = focusRun();
    return Boolean(
      s && focus && s.runId === focus.id && (s.status === "running" || s.status === "queued"),
    );
  });

  return (
    <Show
      when={props.runs.length > 0 || props.selectedRun !== undefined}
      fallback={
        <EmptyState
          title="No evaluation runs yet"
          description="Launch an evaluation run to inspect pass rates, Wilson 95% confidence intervals, latency percentiles, and scorer breakdowns."
          action={
            props.onLaunchRun ? (
              <Button size="sm" onClick={() => props.onLaunchRun?.()}>
                Launch run
              </Button>
            ) : undefined
          }
          class={props.class}
        />
      }
    >
      <div class={cn("@container flex flex-col gap-4", props.class)}>
        {/* KPI Metric Cards */}
        <div data-eval-overview-kpis class="grid grid-cols-1 gap-4 @xl:grid-cols-2 @4xl:grid-cols-4">
          <MetricCard
            label="Pass Rate"
            value={formatPercent(metrics()?.passRate)}
            subtitle={passRateSubtitle()}
            tone={passRateTone(metrics()?.passRate, thresholdRatio())}
            trend={passRateTrend()}
          />
          <MetricCard
            label="Latency (p50)"
            value={formatLatency(metrics()?.latencyMs.p50)}
            subtitle={latencySubtitle()}
          />
          <MetricCard
            label="Total Cost"
            value={costValue()}
            subtitle={costSubtitle()}
          />
          <MetricCard
            label="Concordance"
            value={concordanceValue()}
            subtitle={concordanceSubtitle()}
          />
        </div>

        {/* Scorer Pass-Rate BarChart, Case Outcomes / Active Progress, & Recent Runs */}
        <div data-eval-overview-grid class="grid grid-cols-1 items-start gap-4 @4xl:grid-cols-5">
          <div class="min-w-0 @4xl:col-span-3">
            <Show
              when={scorerChartData().length > 0}
              fallback={
                <Card class="flex items-center justify-center p-6 text-sm text-muted-foreground">
                  No per-scorer metrics available for this run.
                </Card>
              }
            >
              <BarChart
                title="Scorer Performance"
                ariaLabel="Scorer performance"
                data={scorerChartData()}
                maxValue={100}
                thresholdLine={{
                  value: thresholdRatio() * 100,
                  label: `Threshold ${Math.round(thresholdRatio() * 100)}%`,
                }}
                formatValue={(value) => `${Math.round(value)}%`}
              />
            </Show>
          </div>

          <div class="flex min-w-0 flex-col gap-4 @4xl:col-span-2">
            {/* Live run progress or completed case outcome breakdown */}
            <Show
              when={isStreamingActive()}
              fallback={
                <Show when={outcomeSegments().length > 0}>
                  <Card class="p-4">
                    <ProgressBar
                      label="Case Outcomes"
                      showValue
                      segments={outcomeSegments()}
                    />
                  </Card>
                </Show>
              }
            >
              <Card class="p-4">
                <ProgressBar
                  label="Active Run Progress"
                  value={props.streamState?.completedCases ?? 0}
                  max={Math.max(1, props.streamState?.totalCases ?? 1)}
                  showValue
                  tone="primary"
                  formatValue={(val, max) => `${val} / ${max} cases`}
                />
              </Card>
            </Show>

            <Card class="flex flex-col">
              <CardHeader class="p-4 pb-2">
                <CardTitle class="text-sm">Recent Runs</CardTitle>
              </CardHeader>
              <CardContent class="flex max-h-[28rem] flex-col gap-1.5 overflow-y-auto p-4 pt-2">
                <For each={props.runs}>
                  {(run) => {
                    const isSelected = () => focusRun()?.id === run.id;
                    const dataset = () => datasetMap().get(run.datasetId);
                    const isBaseline = () => dataset()?.baselineRunId === run.id;

                    return (
                      <button
                        type="button"
                        onClick={() => props.onSelectRun?.(run.id)}
                        aria-current={isSelected() ? "true" : undefined}
                        class={cn(
                          "flex w-full cursor-pointer flex-col gap-2 rounded-lg border px-3 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:flex-row sm:items-center sm:justify-between",
                          isSelected()
                            ? "border-primary bg-primary/10 text-foreground"
                            : "border-border/70 bg-background text-foreground hover:bg-accent/50",
                        )}
                      >
                        <div class="flex min-w-0 flex-col gap-0.5">
                          <span
                            title={run.id}
                            class="break-words text-xs font-semibold text-foreground sm:truncate"
                          >
                            {run.label ?? shortId(run.id)}
                          </span>
                          <span class="truncate text-[11px] text-muted-foreground">
                            {dataset()?.name ?? run.datasetId}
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
              </CardContent>
            </Card>
          </div>
        </div>
      </div>
    </Show>
  );
}
