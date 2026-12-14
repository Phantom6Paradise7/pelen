const PLACEHOLDER = "\u2014";

function formatCompactUnit(value: number, divisor: number, suffix: string): string {
  const scaled = value / divisor;
  return `${scaled.toFixed(1).replace(/\.0$/, "")}${suffix}`;
}

/**
 * Formats an estimated US dollar cost with adaptive decimal precision.
 *
 * Returns `"—"` for `undefined`, non-finite numbers and unsigned negative values. Exact zero
 * (`0` or `-0`) always renders as `"$0.00"` without a sign. Nonzero values below `$0.0001` render
 * as `"<$0.0001"`, values below `$0.01` use four decimals, values below `$1` use three decimals
 * and values at or above `$1` use two decimals.
 *
 * @param value - Cost in US dollars, or `undefined` when unavailable.
 * @param options - Formatting options; pass `{ signed: true }` to prefix nonzero deltas with `+` or `-`.
 * @returns The formatted USD string, or `"—"` when `value` is not usable.
 * @example
 * ```ts
 * import { formatCostUsd } from "@pelen/kit/ui";
 *
 * formatCostUsd(0.0042); // "$0.0042"
 * formatCostUsd(0.125, { signed: true }); // "+$0.125"
 * formatCostUsd(12.48); // "$12.48"
 * ```
 */
export function formatCostUsd(
  value: number | undefined,
  options?: { signed?: boolean },
): string {
  if (value === undefined || !Number.isFinite(value)) {
    return PLACEHOLDER;
  }
  const signed = options?.signed === true;
  if (value < 0 && !signed) {
    return PLACEHOLDER;
  }
  if (value === 0) {
    return "$0.00";
  }
  const abs = Math.abs(value);
  const sign = signed ? (value < 0 ? "-" : "+") : "";
  if (abs < 0.0001) {
    return `${sign}<$0.0001`;
  }
  if (abs < 0.01) {
    return `${sign}$${abs.toFixed(4)}`;
  }
  if (abs < 1) {
    return `${sign}$${abs.toFixed(3)}`;
  }
  return `${sign}$${abs.toFixed(2)}`;
}

/**
 * Formats a non-negative token count in compact (`k`, `M`, `B`) or grouped integer form.
 *
 * Returns `"—"` for `undefined`, non-finite numbers and negative counts.
 *
 * @param value - Token count, or `undefined` when unavailable.
 * @param options - Formatting options; defaults to `{ compact: true }`. Pass `{ compact: false }` for grouped integers.
 * @returns The formatted token count, or `"—"` when `value` is not usable.
 * @example
 * ```ts
 * import { formatTokenCount } from "@pelen/kit/ui";
 *
 * formatTokenCount(2_400); // "2.4k"
 * formatTokenCount(1_234_567, { compact: false }); // "1,234,567"
 * ```
 */
export function formatTokenCount(
  value: number | undefined,
  options?: { compact?: boolean },
): string {
  if (value === undefined || !Number.isFinite(value) || value < 0) {
    return PLACEHOLDER;
  }
  const rounded = Math.round(value) || 0;
  if (options?.compact === false) {
    return rounded.toLocaleString("en-US");
  }
  if (rounded >= 1_000_000_000) {
    return formatCompactUnit(rounded, 1_000_000_000, "B");
  }
  if (rounded >= 1_000_000) {
    if (rounded >= 999_950_000) {
      return formatCompactUnit(rounded, 1_000_000_000, "B");
    }
    return formatCompactUnit(rounded, 1_000_000, "M");
  }
  if (rounded >= 1_000) {
    if (rounded >= 999_950) {
      return formatCompactUnit(rounded, 1_000_000, "M");
    }
    return formatCompactUnit(rounded, 1_000, "k");
  }
  return String(rounded);
}
