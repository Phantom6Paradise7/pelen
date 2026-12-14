import { createMemo, For, Show, type JSX } from "solid-js";
import {
  computeCaseUsage,
  type EvalCase,
  type EvalCaseResult,
  type EvalCaseStatus,
  type EvalHumanReview,
  type EvalHumanReviewInput,
  type EvalScorerResult,
  type EvalUsageMetrics,
} from "../../eval/index.js";
import { CostBadge } from "../ai/cost-badge.js";
import { formatCostUsd, formatTokenCount } from "../ai/format-usage.js";
import { cn } from "../cn.js";
import { CodeBlock } from "../code/code-block.js";
import { IconAlert, IconSparkles } from "../icons.js";
import { Badge, type BadgeProps } from "../primitives/badge.js";
import { Button } from "../primitives/button.js";
import { Card, CardContent, CardHeader, CardTitle } from "../primitives/card.js";
import { EmptyState } from "../primitives/empty-state.js";
import { EvalArtifactPreview } from "./eval-artifact-preview.js";
import { formatLatency } from "./eval-format.js";
import { EvalHumanReviewForm } from "./eval-human-review-form.js";

/** Props for {@link EvalCaseInspector}. */
export interface EvalCaseInspectorProps {
  /** Evaluation case definition containing input and expected reference. */
  evalCase?: EvalCase;
  /** Execution and scorer result for this case. */
  result?: EvalCaseResult;
  /** Optional existing human review for this case. */
  review?: EvalHumanReview;
  /** Handler invoked when the embedded {@link EvalHumanReviewForm} is submitted. */
  onSubmitReview?: (input: EvalHumanReviewInput) => void | Promise<void>;
  /** Optional handler wired to the "Diagnose failure" action button (for example Eval Copilot). */
  onDiagnose?: (result: EvalCaseResult) => void;
  /** Additional classes merged onto the outer container. */
  class?: string;
}

function statusBadgeVariant(status: EvalCaseStatus): BadgeProps["variant"] {
  if (status === "passed") return "success";
  return "destructive";
}

function formatScalar(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function formatJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2) ?? "null";
  } catch {
    return String(value);
  }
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

function formatUsageSegment(label: string, usage: EvalUsageMetrics | undefined): string | undefined {
  if (usage === undefined) return undefined;
  if (isUsableNonNegative(usage.costUsd)) {
    return `${label} ${usage.costIncomplete ? "~" : ""}${formatCostUsd(usage.costUsd)}`;
  }
  const tokens = sumUsageTokens(usage);
  if (tokens !== undefined) {
    return `${label} ${formatTokenCount(tokens)} tok${usage.costIncomplete ? " (unpriced)" : ""}`;
  }
  return undefined;
}

function formatCaseUsageBreakdown(
  targetUsage: EvalUsageMetrics | undefined,
  scorerUsage: EvalUsageMetrics | undefined,
): string | undefined {
  const parts = [
    formatUsageSegment("Target", targetUsage),
    formatUsageSegment("Judge", scorerUsage),
  ].filter((part): part is string => part !== undefined);
  return parts.length > 0 ? parts.join(" \u00b7 ") : undefined;
}

function ScorerBreakdownRow(props: { scorer: EvalScorerResult }): JSX.Element {
  const isHardFailure = () => props.scorer.hardFail && !props.scorer.passed;
  const scorerCostUsd = () =>
    isUsableNonNegative(props.scorer.usage?.costUsd) ? props.scorer.usage?.costUsd : undefined;
  const scorerTokens = () => sumUsageTokens(props.scorer.usage);

  return (
    <div
      data-eval-scorer-row
      data-scorer-id={props.scorer.scorerId}
      class={cn(
        "flex flex-col gap-2 rounded-lg border",
        props.scorer.passed ? "p-2.5" : "p-3",
        isHardFailure()
          ? "border-destructive/50 bg-destructive/5"
          : "border-border bg-muted/25",
      )}
    >
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex min-w-0 flex-wrap items-center gap-1.5">
          <span class="truncate text-sm font-semibold text-foreground">
            {props.scorer.scorerName}
          </span>
          <Badge variant="outline" class="font-mono text-[10px]">
            {props.scorer.kind}
          </Badge>
          <Show when={isHardFailure()}>
            <Badge variant="destructive">Hard Fail</Badge>
          </Show>
          <Show when={props.scorer.hardFail && props.scorer.passed}>
            <Badge variant="secondary">Hard Fail</Badge>
          </Show>
        </div>

        <div class="flex min-w-0 flex-wrap items-center gap-1.5">
          <Show when={props.scorer.panelSpread !== undefined && Number.isFinite(props.scorer.panelSpread)}>
            <Badge variant="secondary" class="font-mono tabular-nums">
              {`Spread ${props.scorer.panelSpread!.toFixed(2)}`}
            </Badge>
          </Show>
          <Show
            when={
              props.scorer.panelAgreement !== undefined &&
              Number.isFinite(props.scorer.panelAgreement)
            }
          >
            <Badge variant="outline" class="font-mono tabular-nums">
              {`Agreement ${Math.round(props.scorer.panelAgreement! * 100)}%`}
            </Badge>
          </Show>
          <Show when={scorerCostUsd() !== undefined || scorerTokens() !== undefined}>
            <CostBadge
              {...(scorerCostUsd() !== undefined ? { costUsd: scorerCostUsd() } : {})}
              {...(scorerTokens() !== undefined ? { tokens: scorerTokens() } : {})}
              {...(props.scorer.usage?.costIncomplete ? { costIncomplete: true } : {})}
            />
          </Show>
          <span class="whitespace-nowrap font-mono text-xs text-muted-foreground tabular-nums">
            {formatLatency(props.scorer.latencyMs)}
          </span>
          <Badge
            variant={props.scorer.passed ? "success" : "destructive"}
            class="font-mono tabular-nums"
          >
            {`${props.scorer.passed ? "Pass" : "Fail"} · ${props.scorer.score.toFixed(2)}`}
          </Badge>
        </div>
      </div>

      <Show when={props.scorer.reason}>
        <p
          class={cn(
            "text-xs leading-relaxed text-muted-foreground",
            props.scorer.passed && "line-clamp-2",
          )}
          title={props.scorer.passed ? props.scorer.reason : undefined}
        >
          {props.scorer.reason}
        </p>
      </Show>

      <Show when={props.scorer.panelVotes && props.scorer.panelVotes.length > 0}>
        <div class="flex flex-col gap-1.5 border-t border-border/60 pt-2">
          <span class="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
            Judge Panel Votes
          </span>
          <div class="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
            <For each={props.scorer.panelVotes}>
              {(vote) => (
                <div class="flex items-start justify-between gap-2 rounded-md border border-border/70 bg-background px-2.5 py-1.5 text-xs">
                  <div class="min-w-0">
                    <div class="truncate font-mono font-medium text-foreground">
                      {`${vote.provider}/${vote.model}`}
                    </div>
                    <Show when={vote.error || vote.reason}>
                      <p
                        class={cn(
                          "truncate text-[11px]",
                          vote.error ? "text-destructive" : "text-muted-foreground",
                        )}
                      >
                        {vote.error ?? vote.reason}
                      </p>
                    </Show>
                  </div>
                  <Badge
                    variant={vote.passed ? "success" : "destructive"}
                    class="shrink-0 font-mono tabular-nums"
                  >
                    {vote.score.toFixed(2)}
                  </Badge>
                </div>
              )}
            </For>
          </div>
        </div>
      </Show>
    </div>
  );
}

/**
 * Detailed inspector panel displaying an Eval Case's input, target output, expected reference, scorer breakdown, and Human Review form.
 *
 * Uses `computeCaseUsage` and {@link CostBadge} to guard token counts and estimated costs against
 * non-finite or negative payloads, preserve valid `$0.00` and `0 tok` measurements, distinguish
 * target and judge spend when Eval Scorers report usage, and mark partial pricing coverage.
 *
 * @example
 * ```tsx
 * import type { EvalCase, EvalCaseResult, EvalClient } from "@pelen/kit/eval";
 * import { EvalCaseInspector } from "@pelen/kit/ui";
 *
 * declare const client: EvalClient;
 * declare const evalCase: EvalCase;
 * declare const result: EvalCaseResult;
 *
 * const inspector = (
 *   <EvalCaseInspector
 *     evalCase={evalCase}
 *     result={result}
 *     onSubmitReview={async (input) => {
 *       await client.submitReview(result.runId, input);
 *     }}
 *   />
 * );
 * ```
 */
export function EvalCaseInspector(props: EvalCaseInspectorProps): JSX.Element {
  const hasContent = createMemo(() => Boolean(props.evalCase || props.result));
  const resolvedCaseId = createMemo(() => props.result?.caseId ?? props.evalCase?.id);
  const displayId = createMemo(
    () =>
      props.result?.externalId ??
      props.evalCase?.externalId ??
      props.result?.caseId ??
      props.evalCase?.id ??
      "Case",
  );

  const variableEntries = createMemo(() =>
    props.evalCase?.input.variables ? Object.entries(props.evalCase.input.variables) : [],
  );

  const sortedScorers = createMemo<EvalScorerResult[]>(() => {
    const rank = (s: EvalScorerResult): number => (s.passed ? 2 : s.hardFail ? 0 : 1);
    return (props.result?.scorerResults ?? [])
      .map((scorer, index) => ({ scorer, index }))
      .sort((a, b) => rank(a.scorer) - rank(b.scorer) || a.index - b.index)
      .map((entry) => entry.scorer);
  });
  const failedScorers = createMemo(() => sortedScorers().filter((s) => !s.passed));
  const passedCount = createMemo(() => sortedScorers().length - failedScorers().length);
  const caseUsage = createMemo(() => (props.result ? computeCaseUsage(props.result) : {}));
  const combinedUsage = createMemo(() => caseUsage().combinedUsage);
  const combinedTokens = createMemo(() => sumUsageTokens(combinedUsage()));
  const usageBreakdown = createMemo(() =>
    caseUsage().scorerUsage
      ? formatCaseUsageBreakdown(caseUsage().targetUsage, caseUsage().scorerUsage)
      : undefined,
  );

  return (
    <Show
      when={hasContent()}
      fallback={
        <EmptyState
          title="No case selected"
          description="Choose a case from the run results table to inspect its inputs, multimodal artifacts, scorer breakdown, and human review."
          class={props.class}
        />
      }
    >
      <div class={cn("@container flex flex-col gap-4", props.class)}>
        {/* Case header */}
        <div
          data-eval-case-header
          class="flex flex-col gap-2 rounded-xl border border-border bg-card px-4 py-3 text-card-foreground shadow-xs"
        >
          <div class="flex items-center justify-between gap-3">
            <div class="flex min-w-0 items-center gap-2">
              <h3 class="truncate font-mono text-sm font-semibold text-foreground" title={displayId()}>
                {displayId()}
              </h3>
              <Show when={props.result}>
                {(res) => (
                  <Badge variant={statusBadgeVariant(res().status)} class="shrink-0">
                    {res().status}
                  </Badge>
                )}
              </Show>
            </div>
            <Show when={props.onDiagnose && props.result}>
              <Button
                variant="secondary"
                size="sm"
                class="shrink-0"
                onClick={() => {
                  if (props.result) props.onDiagnose?.(props.result);
                }}
              >
                <IconSparkles size={14} />
                <span>Diagnose failure</span>
              </Button>
            </Show>
          </div>

          <div class="flex flex-wrap items-center gap-1.5">
            <Show when={props.result}>
              {(res) => (
                <>
                  <Badge variant="secondary" class="font-mono tabular-nums">
                    {`Score ${res().score.toFixed(2)}`}
                  </Badge>
                  <Badge variant="outline" class="whitespace-nowrap font-mono tabular-nums">
                    {formatLatency(res().latencyMs)}
                  </Badge>
                </>
              )}
            </Show>
            <Show when={combinedUsage()}>
              {(usage) => (
                <CostBadge
                  {...(usage().costUsd !== undefined ? { costUsd: usage().costUsd } : {})}
                  {...(combinedTokens() !== undefined ? { tokens: combinedTokens() } : {})}
                  {...(usage().costIncomplete ? { costIncomplete: true } : {})}
                />
              )}
            </Show>
            <Show when={usageBreakdown()}>
              {(breakdown) => (
                <Badge
                  variant="outline"
                  class="whitespace-nowrap font-mono text-[11px] text-muted-foreground tabular-nums"
                >
                  {breakdown()}
                </Badge>
              )}
            </Show>
            <For each={failedScorers().slice(0, 3)}>
              {(scorer) => (
                <Badge
                  variant="outline"
                  title={scorer.scorerName}
                  class="max-w-full overflow-hidden border-destructive/50 text-[11px] text-destructive"
                >
                  <span class="truncate">{scorer.scorerName}</span>
                </Badge>
              )}
            </For>
            <Show when={failedScorers().length > 3}>
              <Badge variant="outline" class="border-destructive/50 text-[11px] text-destructive">
                {`+${failedScorers().length - 3}`}
              </Badge>
            </Show>
            <For each={props.evalCase?.tags ?? []}>
              {(tag) => (
                <Badge variant="outline" title={tag} class="max-w-full overflow-hidden text-[11px]">
                  <span class="truncate">{tag}</span>
                </Badge>
              )}
            </For>
          </div>
        </div>

        {/* Input & Expected Reference */}
        <div class="grid grid-cols-1 gap-4 @3xl:grid-cols-2">
          <Show when={props.evalCase}>
            {(evalCase) => (
              <Card class="min-w-0">
                <CardHeader class="p-4 pb-2">
                  <CardTitle class="text-sm">Input</CardTitle>
                </CardHeader>
                <CardContent class="flex flex-col gap-3 p-4 pt-2">
                  <Show when={evalCase().input.systemPrompt}>
                    {(sys) => (
                      <div class="flex flex-col gap-1">
                        <span class="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                          System prompt
                        </span>
                        <p class="whitespace-pre-wrap rounded-md border border-border/70 bg-muted/40 p-2.5 text-xs text-muted-foreground">
                          {sys()}
                        </p>
                      </div>
                    )}
                  </Show>

                  <Show when={evalCase().input.prompt}>
                    {(prompt) => (
                      <div class="flex flex-col gap-1">
                        <span class="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                          Prompt
                        </span>
                        <p class="whitespace-pre-wrap rounded-md border border-border/70 bg-muted/40 p-3 text-sm text-foreground">
                          {prompt()}
                        </p>
                      </div>
                    )}
                  </Show>

                  <Show when={evalCase().input.messages && evalCase().input.messages!.length > 0}>
                    <div class="flex flex-col gap-1.5">
                      <span class="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                        Messages
                      </span>
                      <div class="flex flex-col gap-1.5">
                        <For each={evalCase().input.messages}>
                          {(msg) => (
                            <div class="rounded-md border border-border/70 bg-muted/30 px-2.5 py-1.5 text-xs">
                              <span class="mr-2 font-mono font-semibold uppercase text-muted-foreground">
                                {msg.role}
                              </span>
                              <span class="text-foreground">{msg.content}</span>
                            </div>
                          )}
                        </For>
                      </div>
                    </div>
                  </Show>

                  <Show when={variableEntries().length > 0}>
                    <div class="flex flex-col gap-1.5">
                      <span class="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                        Variables
                      </span>
                      <dl class="flex flex-wrap gap-1.5">
                        <For each={variableEntries()}>
                          {([key, val]) => (
                            <div class="inline-flex items-center gap-1 rounded-md border border-border bg-muted/40 px-2 py-0.5 font-mono text-xs">
                              <dt class="text-muted-foreground">{key}:</dt>
                              <dd class="text-foreground">{formatScalar(val)}</dd>
                            </div>
                          )}
                        </For>
                      </dl>
                    </div>
                  </Show>

                  <Show when={evalCase().input.artifacts && evalCase().input.artifacts!.length > 0}>
                    <div class="flex flex-col gap-2">
                      <span class="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                        Input Artifacts
                      </span>
                      <For each={evalCase().input.artifacts}>
                        {(artifact) => <EvalArtifactPreview artifact={artifact} compact />}
                      </For>
                    </div>
                  </Show>
                </CardContent>
              </Card>
            )}
          </Show>

          <Show when={props.result}>
            {(res) => (
              <Card class="min-w-0">
                <CardHeader class="p-4 pb-2">
                  <div class="flex items-center justify-between gap-2">
                    <CardTitle class="text-sm">Actual Output</CardTitle>
                    <Show when={res().output?.refused}>
                      <Badge variant="warning">Refused</Badge>
                    </Show>
                  </div>
                </CardHeader>
                <CardContent class="flex flex-col gap-3 p-4 pt-2">
                  <Show when={res().error}>
                    {(err) => (
                      <div
                        role="alert"
                        class="flex items-center gap-2 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive"
                      >
                        <IconAlert size={14} class="shrink-0" />
                        <span>{err()}</span>
                      </div>
                    )}
                  </Show>

                  <Show when={res().output?.text !== undefined}>
                    <pre class="m-0 whitespace-pre-wrap break-words rounded-md border border-border/70 bg-muted/40 p-3 font-sans text-sm leading-relaxed text-foreground">
                      {res().output?.text}
                    </pre>
                  </Show>

                  <Show when={res().output?.json !== undefined}>
                    <CodeBlock
                      code={formatJson(res().output?.json)}
                      language="json"
                      filename="output.json"
                      maxHeight={240}
                    />
                  </Show>

                  <Show when={res().output?.artifacts && res().output!.artifacts!.length > 0}>
                    <div class="flex flex-col gap-2">
                      <span class="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                        Output Artifacts
                      </span>
                      <For each={res().output?.artifacts}>
                        {(artifact) => <EvalArtifactPreview artifact={artifact} compact />}
                      </For>
                    </div>
                  </Show>

                  <Show when={res().output?.toolCalls && res().output!.toolCalls!.length > 0}>
                    <div class="flex flex-col gap-1.5">
                      <span class="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                        Tool Calls
                      </span>
                      <For each={res().output?.toolCalls}>
                        {(tc) => (
                          <div class="flex items-center justify-between gap-2 rounded-md border border-border/70 bg-muted/30 px-2.5 py-1.5 font-mono text-xs">
                            <span class="truncate text-foreground">{tc.name}</span>
                            <Show when={tc.ok !== undefined}>
                              <Badge variant={tc.ok ? "success" : "destructive"}>
                                {tc.ok ? "ok" : "error"}
                              </Badge>
                            </Show>
                          </div>
                        )}
                      </For>
                    </div>
                  </Show>
                </CardContent>
              </Card>
            )}
          </Show>
        </div>

        {/* Expected Reference */}
        <Show when={props.evalCase?.expected}>
          {(expected) => (
            <Card>
              <CardHeader class="p-4 pb-2">
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <CardTitle class="text-sm">Expected Reference</CardTitle>
                  <div class="flex flex-wrap items-center gap-1.5">
                    <Show when={expected().label}>
                      {(lbl) => <Badge variant="secondary">{`Label: ${lbl()}`}</Badge>}
                    </Show>
                    <Show when={expected().shouldRefuse !== undefined}>
                      <Badge variant={expected().shouldRefuse ? "warning" : "outline"}>
                        {expected().shouldRefuse ? "Should refuse" : "Should answer"}
                      </Badge>
                    </Show>
                    <Show
                      when={
                        expected().maxLatencyMs !== undefined &&
                        Number.isFinite(expected().maxLatencyMs)
                      }
                    >
                      <Badge variant="outline" class="font-mono tabular-nums">
                        {`Max latency: ${formatLatency(expected().maxLatencyMs)}`}
                      </Badge>
                    </Show>
                    <Show
                      when={
                        isUsableNonNegative(expected().maxCostUsd)
                          ? expected().maxCostUsd
                          : undefined
                      }
                    >
                      {(maxCost) => (
                        <Badge variant="outline" class="font-mono tabular-nums">
                          {`Max cost: ${formatCostUsd(maxCost())}`}
                        </Badge>
                      )}
                    </Show>
                  </div>
                </div>
              </CardHeader>
              <CardContent class="flex flex-col gap-3 p-4 pt-2">
                <Show when={expected().text}>
                  {(text) => (
                    <p class="whitespace-pre-wrap rounded-md border border-border/70 bg-muted/40 p-3 text-sm text-foreground">
                      {text()}
                    </p>
                  )}
                </Show>

                <Show when={expected().rubric}>
                  {(rubric) => (
                    <div class="flex flex-col gap-1">
                      <span class="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                        Rubric
                      </span>
                      <p class="text-xs leading-relaxed text-muted-foreground">{rubric()}</p>
                    </div>
                  )}
                </Show>

                <Show
                  when={
                    expected().requiredSubstrings && expected().requiredSubstrings!.length > 0
                  }
                >
                  <div class="flex flex-col gap-1.5">
                    <span class="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                      Required substrings
                    </span>
                    <div class="flex flex-wrap gap-1.5">
                      <For each={expected().requiredSubstrings}>
                        {(substr) => (
                          <Badge variant="success" class="font-mono text-[11px]">
                            {substr}
                          </Badge>
                        )}
                      </For>
                    </div>
                  </div>
                </Show>

                <Show
                  when={
                    expected().forbiddenSubstrings && expected().forbiddenSubstrings!.length > 0
                  }
                >
                  <div class="flex flex-col gap-1.5">
                    <span class="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                      Forbidden substrings
                    </span>
                    <div class="flex flex-wrap gap-1.5">
                      <For each={expected().forbiddenSubstrings}>
                        {(substr) => (
                          <Badge variant="destructive" class="font-mono text-[11px]">
                            {substr}
                          </Badge>
                        )}
                      </For>
                    </div>
                  </div>
                </Show>

                <Show when={expected().regex}>
                  {(pattern) => (
                    <div class="flex flex-col gap-1">
                      <span class="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                        Regex
                      </span>
                      <code class="w-fit rounded-md border border-border/70 bg-muted/40 px-2.5 py-1 font-mono text-xs text-foreground">
                        {pattern()}
                      </code>
                    </div>
                  )}
                </Show>

                <Show when={expected().json !== undefined}>
                  <CodeBlock
                    code={formatJson(expected().json)}
                    language="json"
                    filename="expected.json"
                    maxHeight={220}
                  />
                </Show>

                <Show when={expected().artifacts && expected().artifacts!.length > 0}>
                  <div class="flex flex-col gap-2">
                    <For each={expected().artifacts}>
                      {(artifact) => <EvalArtifactPreview artifact={artifact} compact />}
                    </For>
                  </div>
                </Show>
              </CardContent>
            </Card>
          )}
        </Show>

        {/* Scorer Breakdown */}
        <Show when={props.result && props.result.scorerResults.length > 0}>
          <Card>
            <CardHeader class="flex flex-row flex-wrap items-center justify-between gap-2 p-4 pb-2">
              <CardTitle class="text-sm">Scorer Breakdown</CardTitle>
              <div class="flex items-center gap-1.5">
                <Show when={failedScorers().length > 0}>
                  <Badge variant="destructive" class="text-[10px]">
                    {`${failedScorers().length} failed`}
                  </Badge>
                </Show>
                <Badge
                  variant={failedScorers().length > 0 ? "secondary" : "success"}
                  class="text-[10px]"
                >
                  {`${passedCount()} passed`}
                </Badge>
              </div>
            </CardHeader>
            <CardContent class="flex flex-col gap-2.5 p-4 pt-2">
              <For each={sortedScorers()}>{(scorer) => <ScorerBreakdownRow scorer={scorer} />}</For>
            </CardContent>
          </Card>
        </Show>

        {/* Embedded Human Review Form */}
        <Show when={props.onSubmitReview && resolvedCaseId()}>
          {(caseId) => (
            <Show when={props.result?.runId || "__no_run__"} keyed>
              <EvalHumanReviewForm
                caseId={caseId()}
                initialReview={props.review}
                onSubmit={props.onSubmitReview!}
              />
            </Show>
          )}
        </Show>
      </div>
    </Show>
  );
}
