import { describe, expect, it } from "vitest";
import { formatCostUsd, formatTokenCount } from "../../src/ui/ai/format-usage.js";
import * as kitUi from "../../src/ui/index.js";

const PLACEHOLDER = "\u2014";

describe("formatCostUsd", () => {
  it("returns the placeholder for undefined, non-finite and unsigned negative values", () => {
    expect(formatCostUsd(undefined)).toBe(PLACEHOLDER);
    expect(formatCostUsd(Number.NaN)).toBe(PLACEHOLDER);
    expect(formatCostUsd(Number.POSITIVE_INFINITY)).toBe(PLACEHOLDER);
    expect(formatCostUsd(Number.NEGATIVE_INFINITY)).toBe(PLACEHOLDER);
    expect(formatCostUsd(-0.01)).toBe(PLACEHOLDER);
    expect(formatCostUsd(-1)).toBe(PLACEHOLDER);
  });

  it("renders exact zero without a sign, even in signed mode", () => {
    expect(formatCostUsd(0)).toBe("$0.00");
    expect(formatCostUsd(-0)).toBe("$0.00");
    expect(formatCostUsd(0, { signed: true })).toBe("$0.00");
    expect(formatCostUsd(-0, { signed: true })).toBe("$0.00");
  });

  it("renders below-cent, sub-dollar and dollar amounts at the documented precision", () => {
    expect(formatCostUsd(0.00001)).toBe("<$0.0001");
    expect(formatCostUsd(0.0001)).toBe("$0.0001");
    expect(formatCostUsd(0.0099)).toBe("$0.0099");
    expect(formatCostUsd(0.01)).toBe("$0.010");
    expect(formatCostUsd(0.999)).toBe("$0.999");
    expect(formatCostUsd(1)).toBe("$1.00");
    expect(formatCostUsd(12.48)).toBe("$12.48");
  });

  it("prefixes nonzero signed deltas and keeps zero unsigned", () => {
    expect(formatCostUsd(0.125, { signed: true })).toBe("+$0.125");
    expect(formatCostUsd(1, { signed: true })).toBe("+$1.00");
    expect(formatCostUsd(-1.5, { signed: true })).toBe("-$1.50");
    expect(formatCostUsd(-1, { signed: true })).toBe("-$1.00");
    expect(formatCostUsd(-0.01, { signed: true })).toBe("-$0.010");
    expect(formatCostUsd(0.00001, { signed: true })).toBe("+<$0.0001");
    expect(formatCostUsd(-0.00001, { signed: true })).toBe("-<$0.0001");
  });
});

describe("formatTokenCount", () => {
  it("returns the placeholder for undefined, non-finite and negative counts", () => {
    expect(formatTokenCount(undefined)).toBe(PLACEHOLDER);
    expect(formatTokenCount(Number.NaN)).toBe(PLACEHOLDER);
    expect(formatTokenCount(Number.POSITIVE_INFINITY)).toBe(PLACEHOLDER);
    expect(formatTokenCount(Number.NEGATIVE_INFINITY)).toBe(PLACEHOLDER);
    expect(formatTokenCount(-1)).toBe(PLACEHOLDER);
  });

  it("keeps sub-thousand counts as plain integers", () => {
    expect(formatTokenCount(0)).toBe("0");
    expect(formatTokenCount(999)).toBe("999");
  });

  it("compacts thousands, millions and billions without redundant decimals", () => {
    expect(formatTokenCount(1_000)).toBe("1k");
    expect(formatTokenCount(1_200)).toBe("1.2k");
    expect(formatTokenCount(2_400)).toBe("2.4k");
    expect(formatTokenCount(1_000_000)).toBe("1M");
    expect(formatTokenCount(2_400_000)).toBe("2.4M");
    expect(formatTokenCount(1_100_000_000)).toBe("1.1B");
  });

  it("uses grouped exact integers in full mode", () => {
    expect(formatTokenCount(0, { compact: false })).toBe("0");
    expect(formatTokenCount(1_000, { compact: false })).toBe("1,000");
    expect(formatTokenCount(1_234_567, { compact: false })).toBe("1,234,567");
  });
});

describe("public exports", () => {
  it("exports both shared formatters from the ui entry point", () => {
    expect(typeof kitUi.formatCostUsd).toBe("function");
    expect(typeof kitUi.formatTokenCount).toBe("function");
  });
});
