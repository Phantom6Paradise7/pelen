import { Show, type JSX } from "solid-js";
import { cn } from "../cn.js";
import { Badge } from "../primitives/badge.js";
import { formatCostUsd, formatTokenCount } from "./format-usage.js";

/** Props for {@link CostBadge}. */
export interface CostBadgeProps {
  /** Estimated USD spend to display; negative or non-finite values are ignored. */
  costUsd?: number;
  /** Token count to display compactly with exact full count in the accessible label. */
  tokens?: number;
  /** Marks the displayed cost as a partial estimate when pricing coverage is incomplete. */
  costIncomplete?: boolean;
  /** Additional classes merged onto the badge element. */
  class?: string;
}

function isUsableNonNegative(value: number | undefined): value is number {
  return value !== undefined && Number.isFinite(value) && value >= 0;
}

/**
 * Compact inline badge displaying estimated USD spend and/or token counts with tabular numerals.
 *
 * Preserves valid zero values (`$0.00` and `0 tok`), discloses exact token counts and partial
 * pricing estimates via `title` and `aria-label`, and renders nothing when neither measurement
 * is usable.
 *
 * @example
 * ```tsx
 * import { CostBadge } from "@pelen/kit/ui";
 *
 * export function PartialCostChip() {
 *   return <CostBadge costUsd={0.42} tokens={2_400} costIncomplete />;
 * }
 * ```
 */
export function CostBadge(props: CostBadgeProps): JSX.Element {
  const hasCost = (): boolean => isUsableNonNegative(props.costUsd);
  const hasTokens = (): boolean => isUsableNonNegative(props.tokens);

  const visibleLabel = (): string => {
    const parts: string[] = [];
    if (hasCost()) {
      const formattedCost = formatCostUsd(props.costUsd);
      parts.push(props.costIncomplete ? `~${formattedCost}` : formattedCost);
    }
    if (hasTokens()) {
      parts.push(`${formatTokenCount(props.tokens)} tok`);
    }
    return parts.join(" \u00b7 ");
  };

  const accessibleLabel = (): string => {
    const parts: string[] = [];
    if (hasCost()) {
      const formattedCost = formatCostUsd(props.costUsd);
      parts.push(
        props.costIncomplete
          ? `Estimated cost ${formattedCost} (partial estimate; pricing incomplete)`
          : `Estimated cost ${formattedCost}`,
      );
    } else if (props.costIncomplete) {
      parts.push("Partial estimate; pricing incomplete");
    }
    if (hasTokens()) {
      parts.push(`${formatTokenCount(props.tokens, { compact: false })} tokens`);
    }
    return parts.join(" \u00b7 ");
  };

  return (
    <Show when={hasCost() || hasTokens()}>
      <Badge
        variant="outline"
        title={accessibleLabel()}
        aria-label={accessibleLabel()}
        class={cn("font-mono tabular-nums text-muted-foreground", props.class)}
      >
        {visibleLabel()}
      </Badge>
    </Show>
  );
}
