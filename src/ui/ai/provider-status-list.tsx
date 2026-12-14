import { createMemo, For, Show, type JSX } from "solid-js";
import type { AiProviderRateLimits, AiProviderStatus, AiProviderUsage } from "../../chat/index.js";
import { cn } from "../cn.js";
import { IconRefresh } from "../icons.js";
import { Badge } from "../primitives/badge.js";
import { Button } from "../primitives/button.js";
import { Spinner } from "../primitives/spinner.js";
import { formatCostUsd, formatTokenCount } from "./format-usage.js";

/** Props for {@link ProviderStatusList}. */
export interface ProviderStatusListProps {
  /** Provider readiness records reported by the AI Settings Snapshot. */
  providers: AiProviderStatus[];
  /** Provider ids in fallback Ladder order. */
  ladder: string[];
  /** Optional callback for the "Refresh" button. */
  onRefresh?: () => void | Promise<void>;
  /** Disables the refresh button and displays a spinner while refreshing. */
  refreshing?: boolean;
  /** Additional classes merged onto the root container. */
  class?: string;
}

/**
 * Formats an ISO Cooldown timestamp as local `HH:MM`, falling back to the raw string if invalid.
 *
 * @param iso - ISO 8601 timestamp, such as a provider's `cooldownUntil`.
 * @returns The local hour and minute in the runtime's locale, or `iso` unchanged when it does not parse.
 * @example
 * ```ts
 * import { formatCooldownTime } from "@pelen/kit/ui";
 *
 * formatCooldownTime("2026-12-10T14:30:00Z"); // "14:30" or "02:30 PM", depending on locale (UTC time zone)
 * formatCooldownTime("soon"); // "soon"
 * ```
 */
export function formatCooldownTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return new Intl.DateTimeFormat(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function formatCredits(credits: number): string {
  const formatted = Number.isInteger(credits) ? String(credits) : credits.toFixed(2);
  return `${formatted} ${credits === 1 ? "credit" : "credits"}`;
}

function buildRateLimitChips(limits: AiProviderRateLimits): string[] {
  const chips: string[] = [];
  if (limits.remainingRequests !== undefined) {
    if (limits.limitRequests !== undefined) {
      chips.push(`${Math.round(limits.remainingRequests)}/${Math.round(limits.limitRequests)} req`);
    } else {
      chips.push(`${Math.round(limits.remainingRequests)} req left`);
    }
  }
  if (limits.remainingTokens !== undefined) {
    if (limits.limitTokens !== undefined) {
      chips.push(
        `${formatTokenCount(limits.remainingTokens)}/${formatTokenCount(limits.limitTokens)} tok`,
      );
    } else {
      chips.push(`${formatTokenCount(limits.remainingTokens)} tok left`);
    }
  }
  if (limits.remainingCredits !== undefined) {
    chips.push(formatCredits(limits.remainingCredits));
  }
  if (limits.balanceUsd !== undefined) {
    chips.push(`Balance ${formatCostUsd(limits.balanceUsd)}`);
  }
  return chips;
}

function hasConfiguredCap(usage: AiProviderUsage): boolean {
  return usage.capUsd !== undefined && Number.isFinite(usage.capUsd) && usage.capUsd >= 0;
}

function computeBudgetProgress(usage: AiProviderUsage): {
  showBar: boolean;
  percent: number;
  widthPercent: number;
  exceeded: boolean;
  warning: boolean;
} {
  const hasCap = hasConfiguredCap(usage);
  const hasUtilization = usage.utilization !== undefined && Number.isFinite(usage.utilization);
  const showBar = hasCap || hasUtilization;
  const zeroCapExceeded =
    hasCap && usage.capUsd === 0 && (usage.estimatedCostUsd > 0 || usage.exceeded === true);
  const rawRatio = zeroCapExceeded
    ? 1
    : hasUtilization
      ? usage.utilization!
      : hasCap
        ? usage.capUsd === 0
          ? 0
          : usage.estimatedCostUsd / usage.capUsd!
        : 0;
  const safeRatio = Number.isFinite(rawRatio) ? Math.max(0, rawRatio) : 0;
  const rawPercent = Math.round(safeRatio * 100);
  const clampedPercent = Math.min(100, rawPercent);
  const exceeded = usage.exceeded === true || zeroCapExceeded || safeRatio >= 1;
  const warning = !exceeded && safeRatio >= 0.8;
  return {
    showBar,
    percent: clampedPercent,
    widthPercent: clampedPercent,
    exceeded,
    warning,
  };
}

/**
 * Displays configured AI providers ordered by fallback Ladder with readiness, usage, rate-limit, and Cooldown badges.
 *
 * @example
 * ```tsx
 * import { ProviderStatusList } from "@pelen/kit/ui";
 * import type { AiSettingsSnapshot } from "@pelen/kit/chat";
 *
 * declare const snapshot: AiSettingsSnapshot;
 *
 * const view = <ProviderStatusList providers={snapshot.providers} ladder={snapshot.ladder} />;
 * ```
 */
export function ProviderStatusList(props: ProviderStatusListProps): JSX.Element {
  const sortedProviders = createMemo(() => {
    const ladderOrder = new Map<string, number>();
    props.ladder.forEach((id, index) => {
      if (!ladderOrder.has(id)) {
        ladderOrder.set(id, index);
      }
    });
    return props.providers
      .map((provider, originalIndex) => ({
        provider,
        originalIndex,
        rank: ladderOrder.get(provider.id) ?? provider.ladderIndex ?? Number.POSITIVE_INFINITY,
      }))
      .sort((a, b) => (a.rank !== b.rank ? a.rank - b.rank : a.originalIndex - b.originalIndex))
      .map((entry) => entry.provider);
  });

  return (
    <div class={cn("flex flex-col gap-3", props.class)}>
      <Show when={props.onRefresh}>
        {(onRefresh) => (
          <div class="flex justify-end">
            <Button
              variant="outline"
              size="sm"
              aria-label="Refresh"
              disabled={props.refreshing}
              onClick={() => void onRefresh()()}
            >
              <Show when={props.refreshing} fallback={<IconRefresh size={14} />}>
                <Spinner size={14} label="Refreshing" />
              </Show>
              Refresh
            </Button>
          </div>
        )}
      </Show>

      <ul class="divide-y divide-border rounded-md border border-border">
        <For each={sortedProviders()}>
          {(provider) => {
            const chips = (): string[] =>
              provider.rateLimits ? buildRateLimitChips(provider.rateLimits) : [];
            const hasDetails = (): boolean => provider.usage !== undefined || chips().length > 0;

            return (
              <li class="flex flex-col gap-2 px-3 py-2.5 text-sm">
                <div class="flex flex-wrap items-center justify-between gap-3">
                  <div class="flex min-w-0 flex-col">
                    <span class="truncate font-medium text-foreground">
                      {provider.label ?? provider.id}
                    </span>{" "}
                    <Show when={provider.label && provider.label !== provider.id}>
                      <span class="truncate font-mono text-xs text-muted-foreground">
                        {provider.id}
                      </span>
                    </Show>
                  </div>
                  <div class="flex flex-wrap items-center gap-2">
                    <Show when={provider.state === "ready"}>
                      <Badge variant="success">ready</Badge>
                    </Show>
                    <Show when={provider.state === "cooldown"}>
                      <Badge variant="warning">cooldown</Badge>
                      <Show when={provider.cooldownUntil}>
                        {(until) => (
                          <span class="text-xs text-muted-foreground">
                            {"until "}
                            <time datetime={until()}>{formatCooldownTime(until())}</time>
                          </span>
                        )}
                      </Show>
                    </Show>
                    <Show when={provider.state === "unconfigured"}>
                      <Badge variant="outline">unconfigured</Badge>
                    </Show>
                  </div>
                </div>

                <Show when={hasDetails()}>
                  <div class="flex flex-col gap-2">
                    <Show when={provider.usage}>
                      {(usage) => {
                        const progress = () => computeBudgetProgress(usage());
                        return (
                          <div class="flex flex-col gap-1">
                            <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
                              <span
                                class={cn(
                                  "font-mono",
                                  progress().exceeded
                                    ? "font-medium text-destructive"
                                    : progress().warning
                                      ? "font-medium text-warning"
                                      : "text-muted-foreground",
                                )}
                              >
                                {hasConfiguredCap(usage())
                                  ? `${formatCostUsd(usage().estimatedCostUsd)} / ${formatCostUsd(usage().capUsd!)}`
                                  : formatCostUsd(usage().estimatedCostUsd)}
                              </span>
                              <Show when={progress().exceeded}>
                                <Badge variant="destructive">cap exceeded</Badge>
                              </Show>
                            </div>
                            <Show when={progress().showBar}>
                              <div
                                role="progressbar"
                                aria-label={`${provider.label ?? provider.id} budget usage`}
                                aria-valuemin={0}
                                aria-valuemax={100}
                                aria-valuenow={progress().percent}
                                class="h-1.5 w-full overflow-hidden rounded-full bg-muted"
                              >
                                <div
                                  class={cn(
                                    "h-full rounded-full transition-all",
                                    progress().exceeded
                                      ? "bg-destructive"
                                      : progress().warning
                                        ? "bg-warning"
                                        : "bg-primary",
                                  )}
                                  style={{ width: `${progress().widthPercent}%` }}
                                />
                              </div>
                            </Show>
                          </div>
                        );
                      }}
                    </Show>

                    <Show when={chips().length > 0}>
                      <div class="flex flex-wrap items-center gap-1.5">
                        <For each={chips()}>
                          {(chip) => (
                            <span class="inline-flex items-center rounded-md border border-border bg-muted/50 px-2 py-0.5 font-mono text-[11px] text-muted-foreground">
                              {chip}
                            </span>
                          )}
                        </For>
                      </div>
                    </Show>
                  </div>
                </Show>
              </li>
            );
          }}
        </For>
      </ul>
    </div>
  );
}
