import { render } from "@solidjs/testing-library";
import { describe, expect, it } from "vitest";
import type {
  EvalCase,
  EvalCaseResult,
  EvalScorerResult,
  EvalTargetOutput,
} from "../../src/eval/index.js";
import { formatTokenCount } from "../../src/ui/ai/format-usage.js";
import { EvalCaseInspector } from "../../src/ui/eval/eval-case-inspector.js";

function evalCaseWithExpected(expected: EvalCase["expected"]): EvalCase {
  return {
    id: "case-1",
    datasetId: "ds-1",
    input: { prompt: "hi" },
    expected,
    tags: [],
    createdAt: "2026-12-14T00:00:00.000Z",
    updatedAt: "2026-12-14T00:00:00.000Z",
  };
}

function caseResult(
  output: EvalTargetOutput,
  scorerResults: EvalScorerResult[] = [],
  overrides: Partial<EvalCaseResult> = {},
): EvalCaseResult {
  return {
    runId: "run-1",
    caseId: "case-1",
    status: "passed",
    score: 1,
    hardFailed: false,
    output,
    scorerResults,
    latencyMs: 12,
    completedAt: "2026-12-14T00:00:00.000Z",
    ...overrides,
  };
}

function judge(scorerId: string, name: string, usage?: EvalScorerResult["usage"]): EvalScorerResult {
  return {
    scorerId,
    scorerName: name,
    kind: "llm_judge",
    score: 0.9,
    passed: true,
    hardFail: false,
    reason: "Looks good.",
    latencyMs: 8,
    ...(usage !== undefined ? { usage } : {}),
  };
}

function caseHeader(container: HTMLElement): HTMLElement {
  const el = container.querySelector<HTMLElement>("[data-eval-case-header]");
  if (el === null) {
    throw new Error("expected an Eval Case header");
  }
  return el;
}

/** Header text plus descendant accessible labels, so badge-based rendering is covered too. */
function usageText(header: HTMLElement): string {
  const labels = Array.from(header.querySelectorAll("[aria-label]")).map(
    (node) => node.getAttribute("aria-label") ?? "",
  );
  const titles = Array.from(header.querySelectorAll("[title]")).map(
    (node) => node.getAttribute("title") ?? "",
  );
  return [header.textContent ?? "", ...labels, ...titles].join(" ");
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function expectTokens(header: HTMLElement, value: number): void {
  const text = usageText(header);
  if (value === 0) {
    expect(text).toMatch(/(^|[\s(])0([\s)]|$|\s+(tok|tokens))/);
    return;
  }
  const forms = [formatTokenCount(value), formatTokenCount(value, { compact: false })];
  const pattern = new RegExp(`(${forms.map(escapeRegExp).join("|")})\\s+(total\\s+)?(tok|tokens)\\b`);
  expect(text).toMatch(pattern);
}

describe("EvalCaseInspector issue #54", () => {
  it("renders $0.00 alongside finite tokens when costUsd is zero", () => {
    const { container } = render(() => (
      <EvalCaseInspector
        result={caseResult({ text: "ok", latencyMs: 12, inputTokens: 120, outputTokens: 30, costUsd: 0 })}
      />
    ));

    const header = caseHeader(container);
    expect(usageText(header)).toContain("$0.00");
    expectTokens(header, 150);
  });

  it("renders explicit zero tokens and zero cost", () => {
    const { container } = render(() => (
      <EvalCaseInspector
        result={caseResult({ text: "ok", latencyMs: 12, inputTokens: 0, outputTokens: 0, costUsd: 0 })}
      />
    ));

    const header = caseHeader(container);
    expect(usageText(header)).toContain("$0.00");
    expectTokens(header, 0);
  });

  it("renders Max cost: $0.00 when expected.maxCostUsd is zero and hides invalid values", () => {
    const zero = render(() => (
      <EvalCaseInspector evalCase={evalCaseWithExpected({ maxCostUsd: 0 })} />
    ));
    expect(zero.container.textContent).toContain("Max cost: $0.00");
    zero.unmount();

    const nan = render(() => (
      <EvalCaseInspector evalCase={evalCaseWithExpected({ maxCostUsd: Number.NaN })} />
    ));
    expect(nan.container.textContent).not.toContain("Max cost:");
    nan.unmount();

    const negative = render(() => (
      <EvalCaseInspector evalCase={evalCaseWithExpected({ maxCostUsd: -1 })} />
    ));
    expect(negative.container.textContent).not.toContain("Max cost:");
    negative.unmount();
  });
});

describe("EvalCaseInspector guarded usage", () => {
  it("keeps a single reported token count instead of rendering NaN", () => {
    const { container } = render(() => (
      <EvalCaseInspector result={caseResult({ text: "ok", latencyMs: 12, inputTokens: 120 })} />
    ));

    const header = caseHeader(container);
    expectTokens(header, 120);
    expect(usageText(header)).not.toContain("NaN");
  });

  it("ignores negative token and cost values", () => {
    const { container } = render(() => (
      <EvalCaseInspector
        result={caseResult({ text: "ok", latencyMs: 12, inputTokens: -5, costUsd: -0.5 })}
      />
    ));

    const header = caseHeader(container);
    const text = usageText(header);
    expect(text).not.toContain("NaN");
    expect(text).not.toContain("Infinity");
    expect(text).not.toMatch(/-5\s+(tok|tokens)\b/);
    expect(text).not.toMatch(/-\$/);
  });

  it("guards NaN independently so a valid sibling count survives", () => {
    const { container } = render(() => (
      <EvalCaseInspector
        result={caseResult({ text: "ok", latencyMs: 12, inputTokens: Number.NaN, outputTokens: 10 })}
      />
    ));

    const header = caseHeader(container);
    expectTokens(header, 10);
    expect(usageText(header)).not.toContain("NaN");
  });

  it("never renders Infinity or negative Infinity", () => {
    const positive = render(() => (
      <EvalCaseInspector
        result={caseResult({ text: "ok", latencyMs: 12, inputTokens: Infinity, costUsd: Infinity })}
      />
    ));
    expect(usageText(caseHeader(positive.container))).not.toContain("Infinity");
    expect(usageText(caseHeader(positive.container))).not.toContain("NaN");
    positive.unmount();

    const negative = render(() => (
      <EvalCaseInspector
        result={caseResult({ text: "ok", latencyMs: 12, inputTokens: -Infinity, outputTokens: Infinity })}
      />
    ));
    expect(usageText(caseHeader(negative.container))).not.toContain("Infinity");
    expect(usageText(caseHeader(negative.container))).not.toContain("NaN");
  });

  it("clamps an overflowing token sum instead of rendering NaN", () => {
    const { container } = render(() => (
      <EvalCaseInspector
        result={caseResult({
          text: "ok",
          latencyMs: 12,
          inputTokens: Number.MAX_VALUE,
          outputTokens: Number.MAX_VALUE,
        })}
      />
    ));

    const text = usageText(caseHeader(container));
    expect(text).not.toContain("NaN");
    expect(text).not.toContain("Infinity");
  });

  it("renders cost only when tokens are absent", () => {
    const { container } = render(() => (
      <EvalCaseInspector result={caseResult({ text: "ok", latencyMs: 12, costUsd: 0.005 })} />
    ));

    const header = caseHeader(container);
    expect(usageText(header)).toContain("$0.0050");
    expect(usageText(header)).not.toMatch(/(tok|tokens)\b/);
  });

  it("renders tokens only when cost is absent", () => {
    const { container } = render(() => (
      <EvalCaseInspector
        result={caseResult({ text: "ok", latencyMs: 12, inputTokens: 60, outputTokens: 60 })}
      />
    ));

    const header = caseHeader(container);
    expectTokens(header, 120);
    expect(usageText(header)).not.toContain("$");
  });
});

describe("EvalCaseInspector target, judge and combined usage", () => {
  it("shows combined spend with target and judge breakdown", () => {
    const { container } = render(() => (
      <EvalCaseInspector
        result={caseResult(
          { text: "ok", latencyMs: 12, inputTokens: 100, outputTokens: 50, costUsd: 0.02 },
          [judge("sc-judge", "Quality Judge", { inputTokens: 800, outputTokens: 200, costUsd: 0.03 })],
        )}
      />
    ));

    const text = usageText(caseHeader(container));
    expect(text).toContain("$0.050");
    expect(text).toContain("$0.020");
    expect(text).toContain("$0.030");
    expect(text).toMatch(/target/i);
    expect(text).toMatch(/judge/i);
    expectTokens(caseHeader(container), 1_150);
  });

  it("marks a partial estimate when judge usage lacks pricing", () => {
    const { container } = render(() => (
      <EvalCaseInspector
        result={caseResult(
          { text: "ok", latencyMs: 12, inputTokens: 100, outputTokens: 50, costUsd: 0.02 },
          [judge("sc-judge", "Quality Judge", { inputTokens: 100, outputTokens: 20 })],
        )}
      />
    ));

    const text = usageText(caseHeader(container));
    expect(text).toContain("$0.020");
    expect(text).toMatch(/partial|incomplete|~/i);
  });
});
