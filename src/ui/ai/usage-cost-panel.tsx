import { createMemo, createSignal, For, Match, Show, Switch, untrack, type JSX } from "solid-js";
import type {
  UsageSnapshot,
  UsageSnapshotBudget,
  UsageSnapshotCap,
  UsageSnapshotRow,
} from "../../chat/index.js";
import { usePelenApi } from "../api/pelen-api.js";
import { cn } from "../cn.js";
import { MetricCard } from "../data/metric-card.js";
import { IconAlert, IconRefresh } from "../icons.js";
import { Alert, AlertDescription, AlertTitle } from "../primitives/alert.js";
import { Badge } from "../primitives/badge.js";
import { Button } from "../primitives/button.js";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "../primitives/card.js";
import { EmptyState } from "../primitives/empty-state.js";
import { ProgressBar, type ProgressTone } from "../primitives/progress-bar.js";
import { Select, type SelectOption } from "../primitives/select.js";
import { Skeleton } from "../primitives/skeleton.js";
import { Spinner } from "../primitives/spinner.js";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../primitives/table.js";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../primitives/tabs.js";
import {
  createUsageCost,
  type CreateUsageCostOptions,
  type UsageCostController,
  type UsageCostRange,
} from "./create-usage-cost.js";
import { formatCostUsd, formatTokenCount } from "./format-usage.js";

/** Props for {@link UsageCostPanel}. */
export interface UsageCostPanelProps extends CreateUsageCostOptions {
  /**
   * Optional externally managed {@link UsageCostController}. When provided, the panel renders
   * directly from it without creating a second client or issuing a duplicate load.
   */
  controller?: UsageCostController;
  /** Additional classes merged onto the root container. */
  class?: string;
}

const RANGE_OPTIONS: SelectOption[] = [
  { value: "24h", label: "Last 24 hours" },
  { value: "7d", label: "Last 7 days" },
  { value: "30d", label: "Last 30 days" },
  { value: "all", label: "All time" },
];

type BreakdownTabId = "providers" | "models" | "scopes";

interface BreakdownTab {
  id: BreakdownTabId;
  label: string;
  keyHeader: string;
  rows: readonly UsageSnapshotRow[];
}

function rangeLabel(range: UsageCostRange): string {
  return RANGE_OPTIONS.find((opt) => opt.value === range)?.label ?? range;
}

function formatUpdatedIso(epochMs: number): string | undefined {
  const date = new Date(epochMs);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

function formatUpdatedTime(epochMs: number): string {
  const date = new Date(epochMs);
  if (Number.isNaN(date.getTime())) {
    return "\u2014";
  }
  return new Intl.DateTimeFormat(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function sortBreakdownRows(rows: readonly UsageSnapshotRow[]): UsageSnapshotRow[] {
  return [...rows].sort((a, b) => {
    if (b.estimatedCostUsd !== a.estimatedCostUsd) {
      return b.estimatedCostUsd - a.estimatedCostUsd;
    }
    if (b.totalTokens !== a.totalTokens) {
      return b.totalTokens - a.totalTokens;
    }
    if (b.requests !== a.requests) {
      return b.requests - a.requests;
    }
    if (a.key === b.key) {
      return 0;
    }
    if (a.key === null) {
      return 1;
    }
    if (b.key === null) {
      return -1;
    }
    return a.key.localeCompare(b.key);
  });
}

function computeCapMetrics(cap: UsageSnapshotCap): {
  clampedPercent: number;
  percentLabel: string;
  tone: ProgressTone;
} {
  let rawRatio: number;
  if (cap.utilization !== undefined && Number.isFinite(cap.utilization) && cap.utilization >= 0) {
    rawRatio = cap.utilization;
  } else if (
    Number.isFinite(cap.capUsd) &&
    cap.capUsd > 0 &&
    Number.isFinite(cap.spentUsd) &&
    cap.spentUsd >= 0
  ) {
    rawRatio = cap.spentUsd / cap.capUsd;
  } else if (cap.capUsd === 0 && (cap.spentUsd > 0 || cap.exceeded || cap.blocked)) {
    rawRatio = 1;
  } else {
    rawRatio = 0;
  }
  const actualPercent = Number.isFinite(rawRatio) ? Math.max(0, rawRatio * 100) : 0;
  const clampedPercent = Math.min(100, Math.round(actualPercent));
  const roundedOneDecimal = Math.round(actualPercent * 10) / 10;
  const percentLabel = Number.isInteger(roundedOneDecimal)
    ? `${roundedOneDecimal}%`
    : `${roundedOneDecimal.toFixed(1)}%`;
  const tone: ProgressTone =
    cap.blocked || cap.exceeded ? "destructive" : actualPercent >= 80 ? "warning" : "primary";
  return { clampedPercent, percentLabel, tone };
}

function hasBudgetCaps(budget: UsageSnapshotBudget | undefined): budget is UsageSnapshotBudget {
  return budget !== undefined && (budget.total !== undefined || budget.providers.length > 0);
}

function BudgetCapRow(props: { label: string; cap: UsageSnapshotCap }): JSX.Element {
  const metrics = createMemo(() => computeCapMetrics(props.cap));
  return (
    <div class="flex flex-col gap-1.5">
      <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div class="flex min-w-0 items-center gap-2">
          <span class="truncate font-medium text-foreground">{props.label}</span>
          <Show when={props.cap.blocked}>
            <Badge variant="destructive">Blocked</Badge>
          </Show>
          <Show when={props.cap.exceeded && !props.cap.blocked}>
            <Badge variant="destructive">Exceeded</Badge>
          </Show>
        </div>
        <span class="shrink-0 font-mono text-muted-foreground tabular-nums">
          {formatCostUsd(props.cap.spentUsd)} / {formatCostUsd(props.cap.capUsd)} (
          {metrics().percentLabel})
        </span>
      </div>
      <ProgressBar
        ariaLabel={`${props.label} budget utilization`}
        value={metrics().clampedPercent}
        max={100}
        tone={metrics().tone}
        size="sm"
      />
    </div>
  );
}

/**
 * Displays a {@link UsageSnapshot} with time-range filtering, spend and token KPIs, Budget Policy
 * utilization and provider, model and scope breakdowns.
 *
 * When `controller` is omitted, the panel creates its own {@link createUsageCost} controller and
 * loads the initial snapshot on mount. Target precedence is `controller` > `client` > `endpoint` >
 * `apiBase` > the nearest {@link PelenApiProvider} > default `usageEndpoints()`.
 *
 * @example
 * ```tsx
 * import { PelenApiProvider, UsageCostPanel } from "@pelen/kit/ui";
 *
 * export function UsagePage() {
 *   return (
 *     <PelenApiProvider apiBase="/api">
 *       <UsageCostPanel />
 *     </PelenApiProvider>
 *   );
 * }
 * ```
 * @example
 * ```tsx
 * import { createUsageClient } from "@pelen/kit/chat";
 * import { UsageCostPanel } from "@pelen/kit/ui";
 *
 * const client = createUsageClient({ endpoint: "https://example.com/api/ai/usage" });
 *
 * export function StandaloneUsage() {
 *   return <UsageCostPanel client={client} initialRange="24h" />;
 * }
 * ```
 */
export function UsageCostPanel(props: UsageCostPanelProps): JSX.Element {
  const api = usePelenApi();
  const [selectedTab, setSelectedTab] = createSignal<BreakdownTabId>("providers");

  const internalController = createMemo<UsageCostController | undefined>(() => {
    if (props.controller !== undefined) {
      return undefined;
    }
    const initialRange = props.initialRange;
    const rangeOpt = initialRange !== undefined ? { initialRange } : {};
    const client = props.client;
    if (client !== undefined) {
      return untrack(() => {
        const ctrl = createUsageCost({ client, ...rangeOpt });
        void ctrl.refresh();
        return ctrl;
      });
    }
    const endpoint = props.endpoint;
    if (endpoint !== undefined) {
      return untrack(() => {
        const ctrl = createUsageCost({ endpoint, ...rangeOpt });
        void ctrl.refresh();
        return ctrl;
      });
    }
    const apiBase = props.apiBase ?? api?.apiBase;
    return untrack(() => {
      const ctrl = createUsageCost({
        ...(apiBase !== undefined ? { apiBase } : {}),
        ...rangeOpt,
      });
      void ctrl.refresh();
      return ctrl;
    });
  });

  const controller = (): UsageCostController => props.controller ?? internalController()!;
  const snapshot = (): UsageSnapshot | undefined => controller().snapshot();
  const isBusy = (): boolean => controller().loading() || controller().refreshing();

  const availableTabs = createMemo<BreakdownTab[]>(() => {
    const snap = snapshot();
    if (!snap) {
      return [];
    }
    const tabs: BreakdownTab[] = [];
    if (snap.byProvider !== undefined) {
      tabs.push({
        id: "providers",
        label: "Providers",
        keyHeader: "Provider",
        rows: snap.byProvider,
      });
    }
    if (snap.byModel !== undefined) {
      tabs.push({
        id: "models",
        label: "Models",
        keyHeader: "Model",
        rows: snap.byModel,
      });
    }
    if (snap.byScope !== undefined) {
      tabs.push({
        id: "scopes",
        label: "Scopes",
        keyHeader: "Scope",
        rows: snap.byScope,
      });
    }
    return tabs;
  });

  const activeTabId = createMemo<BreakdownTabId | undefined>(() => {
    const tabs = availableTabs();
    if (tabs.length === 0) {
      return undefined;
    }
    const current = selectedTab();
    return tabs.some((tab) => tab.id === current) ? current : tabs[0]!.id;
  });

  const statusAnnouncement = createMemo<string>(() => {
    const ctrl = controller();
    if (ctrl.loading()) {
      return `Loading usage for ${rangeLabel(ctrl.range())}.`;
    }
    if (ctrl.refreshing()) {
      return `Refreshing usage for ${rangeLabel(ctrl.range())}.`;
    }
    const err = ctrl.error();
    if (err) {
      return `Failed to load usage: ${err.message}`;
    }
    const snap = ctrl.snapshot();
    if (snap) {
      return `Showing usage for ${rangeLabel(ctrl.range())}, updated ${formatUpdatedTime(snap.generatedAt)}.`;
    }
    return `Usage ready for ${rangeLabel(ctrl.range())}.`;
  });

  return (
    <div aria-busy={isBusy() ? "true" : undefined} class={cn("flex flex-col gap-4", props.class)}>
      <div role="status" aria-live="polite" class="sr-only">
        {statusAnnouncement()}
      </div>

      <div class="flex flex-wrap items-end justify-between gap-3">
        <div class="flex min-w-0 flex-col gap-0.5">
          <h2 class="text-lg font-semibold tracking-tight text-foreground">Usage &amp; cost</h2>
          <p class="text-xs text-muted-foreground">
            Estimated spend, token consumption and budget utilization.
          </p>
        </div>

        <div class="flex flex-wrap items-end gap-2">
          <Select
            label="Time range"
            labelClass="sr-only"
            class="w-44"
            options={RANGE_OPTIONS}
            value={controller().range()}
            onChange={(value) => controller().setRange(value as UsageCostRange)}
          />
          <Button
            variant="outline"
            size="sm"
            class="h-9"
            disabled={isBusy()}
            onClick={() => void controller().refresh()}
          >
            <Show when={isBusy()} fallback={<IconRefresh size={14} />}>
              <Spinner size={14} label="Refreshing" />
            </Show>
            Refresh
          </Button>
        </div>
      </div>

      <Show when={controller().error()}>
        {(err) => (
          <Alert variant="destructive">
            <IconAlert size={16} />
            <AlertTitle>Could not load usage</AlertTitle>
            <AlertDescription class="flex flex-wrap items-center justify-between gap-3">
              <span>{err().message}</span>
              <Button
                variant="outline"
                size="sm"
                disabled={isBusy()}
                onClick={() => void controller().refresh()}
              >
                Retry
              </Button>
            </AlertDescription>
          </Alert>
        )}
      </Show>

      <Switch>
        <Match when={snapshot()}>
          {(snap) => {
            const budget = () => snap().budget;
            const unpriced = () => snap().totals.unpricedRequests ?? 0;
            const unreported = () => snap().totals.unreportedRequests ?? 0;

            return (
              <div class="flex flex-col gap-4">
                <Show
                  when={snap().totals.requests > 0}
                  fallback={
                    <EmptyState
                      title="No usage recorded"
                      description="No AI requests were recorded in the selected time range."
                    />
                  }
                >
                  <div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    <MetricCard
                      label="Estimated spend"
                      value={formatCostUsd(snap().totals.estimatedCostUsd)}
                      subtitle={
                        unpriced() > 0 ? "Partial estimate (unpriced requests)" : "Configured rates"
                      }
                    />
                    <MetricCard
                      label="Requests"
                      value={formatTokenCount(snap().totals.requests, { compact: false })}
                      subtitle={rangeLabel(controller().range())}
                    />
                    <MetricCard
                      label="Total tokens"
                      value={formatTokenCount(snap().totals.totalTokens)}
                      subtitle={`${formatTokenCount(snap().totals.inputTokens)} in \u00b7 ${formatTokenCount(snap().totals.outputTokens)} out tokens`}
                      title={`${formatTokenCount(snap().totals.totalTokens, { compact: false })} total tokens`}
                    />
                    <MetricCard
                      label="Cached input"
                      value={formatTokenCount(snap().totals.cachedInputTokens)}
                      subtitle={
                        snap().totals.cachedInputTokens === undefined
                          ? "Unavailable"
                          : "Prompt cache hits"
                      }
                    />
                  </div>
                </Show>

                <Show when={hasBudgetCaps(budget()) ? budget() : undefined}>
                  {(activeBudget) => (
                    <Card>
                      <CardHeader class="pb-3">
                        <div class="flex flex-wrap items-center justify-between gap-2">
                          <div class="flex flex-col gap-1">
                            <CardTitle class="text-base">Budget</CardTitle>
                            <CardDescription>Across retained usage</CardDescription>
                          </div>
                          <Badge
                            variant={activeBudget().mode === "warn" ? "warning" : "secondary"}
                          >
                            {activeBudget().mode === "warn" ? "Warn only" : "Enforcing"}
                          </Badge>
                        </div>
                      </CardHeader>
                      <CardContent class="flex flex-col gap-4">
                        <Show when={activeBudget().total}>
                          {(totalCap) => <BudgetCapRow label="Total spend" cap={totalCap()} />}
                        </Show>
                        <For each={activeBudget().providers}>
                          {(providerCap) => (
                            <BudgetCapRow label={providerCap.provider} cap={providerCap} />
                          )}
                        </For>
                      </CardContent>
                    </Card>
                  )}
                </Show>

                <Show when={snap().totals.requests > 0}>
                  <Card>
                    <CardHeader class="pb-3">
                      <CardTitle class="text-base">Breakdown</CardTitle>
                      <CardDescription>
                        Spend and token totals grouped by supported dimensions.
                      </CardDescription>
                    </CardHeader>
                    <CardContent>
                      <Show
                        when={availableTabs().length > 0 && activeTabId()}
                        fallback={
                          <p class="rounded-md border border-dashed border-border p-4 text-sm text-muted-foreground">
                            Breakdowns are unavailable for this aggregate-only usage ledger.
                          </p>
                        }
                      >
                        {(currentTab) => (
                          <Tabs
                            value={currentTab()}
                            onChange={(val) => setSelectedTab(val as BreakdownTabId)}
                          >
                            <TabsList>
                              <For each={availableTabs()}>
                                {(tab) => <TabsTrigger value={tab.id}>{tab.label}</TabsTrigger>}
                              </For>
                            </TabsList>
                            <For each={availableTabs()}>
                              {(tab) => {
                                const sorted = createMemo(() => sortBreakdownRows(tab.rows));
                                return (
                                  <TabsContent value={tab.id}>
                                    <Show
                                      when={sorted().length > 0}
                                      fallback={
                                        <p class="py-4 text-sm text-muted-foreground">
                                          No entries recorded for this breakdown.
                                        </p>
                                      }
                                    >
                                      <Table>
                                        <TableHeader>
                                          <TableRow>
                                            <TableHead>{tab.keyHeader}</TableHead>
                                            <TableHead class="text-right">Requests</TableHead>
                                            <TableHead class="text-right">Tokens</TableHead>
                                            <TableHead class="text-right">Est. spend</TableHead>
                                          </TableRow>
                                        </TableHeader>
                                        <TableBody>
                                          <For each={sorted()}>
                                            {(row) => {
                                              const rowUnpriced = (): boolean =>
                                                (row.unpricedRequests ?? 0) > 0;
                                              return (
                                                <TableRow>
                                                  <TableCell
                                                    class={cn(
                                                      "font-mono text-xs",
                                                      row.key === null &&
                                                        "italic text-muted-foreground",
                                                    )}
                                                  >
                                                    {row.key === null ? "Unscoped" : row.key}
                                                  </TableCell>
                                                  <TableCell class="text-right font-mono text-xs tabular-nums">
                                                    {formatTokenCount(row.requests, {
                                                      compact: false,
                                                    })}
                                                  </TableCell>
                                                  <TableCell
                                                    class="text-right font-mono text-xs tabular-nums"
                                                    title={`${formatTokenCount(row.totalTokens, { compact: false })} tokens (${formatTokenCount(row.inputTokens, { compact: false })} in, ${formatTokenCount(row.outputTokens, { compact: false })} out)`}
                                                  >
                                                    {formatTokenCount(row.totalTokens)}
                                                  </TableCell>
                                                  <TableCell class="text-right font-mono text-xs tabular-nums">
                                                    {rowUnpriced()
                                                      ? `~${formatCostUsd(row.estimatedCostUsd)}`
                                                      : formatCostUsd(row.estimatedCostUsd)}
                                                  </TableCell>
                                                </TableRow>
                                              );
                                            }}
                                          </For>
                                        </TableBody>
                                      </Table>
                                    </Show>
                                  </TabsContent>
                                );
                              }}
                            </For>
                          </Tabs>
                        )}
                      </Show>
                    </CardContent>
                    <CardFooter class="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3 text-xs text-muted-foreground">
                      <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
                        <span>Estimated using configured rates</span>
                        <span>
                          Updated{" "}
                          <time datetime={formatUpdatedIso(snap().generatedAt)}>
                            {formatUpdatedTime(snap().generatedAt)}
                          </time>
                        </span>
                      </div>
                      <Show when={unpriced() > 0 || unreported() > 0 || snap().truncated}>
                        <div class="flex flex-wrap items-center gap-1.5">
                          <Show when={unpriced() > 0}>
                            <Badge variant="warning">
                              Incomplete pricing: {formatTokenCount(unpriced(), { compact: false })}{" "}
                              unpriced
                            </Badge>
                          </Show>
                          <Show when={unreported() > 0}>
                            <Badge variant="secondary">
                              {formatTokenCount(unreported(), { compact: false })} unreported token
                              counts
                            </Badge>
                          </Show>
                          <Show when={snap().truncated}>
                            <Badge variant="warning">History truncated</Badge>
                          </Show>
                        </div>
                      </Show>
                    </CardFooter>
                  </Card>
                </Show>

                <Show when={snap().totals.requests === 0}>
                  <div class="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                    <span>Estimated using configured rates</span>
                    <span>
                      Updated{" "}
                      <time datetime={formatUpdatedIso(snap().generatedAt)}>
                        {formatUpdatedTime(snap().generatedAt)}
                      </time>
                    </span>
                  </div>
                </Show>
              </div>
            );
          }}
        </Match>

        <Match when={controller().loading()}>
          <div class="flex flex-col gap-4">
            <div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Skeleton class="h-24 w-full" />
              <Skeleton class="h-24 w-full" />
              <Skeleton class="h-24 w-full" />
              <Skeleton class="h-24 w-full" />
            </div>
            <Card>
              <CardHeader>
                <Skeleton class="h-5 w-32" />
                <Skeleton class="h-4 w-56" />
              </CardHeader>
              <CardContent class="flex flex-col gap-2">
                <Skeleton class="h-9 w-full" />
                <Skeleton class="h-9 w-full" />
                <Skeleton class="h-9 w-full" />
              </CardContent>
            </Card>
          </div>
        </Match>
      </Switch>
    </div>
  );
}
