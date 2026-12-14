import { render, screen, waitFor } from "@solidjs/testing-library";
import { createRoot } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import type { EvalClient, EvalRun, EvalRunMetrics } from "../../src/eval/index.js";
import { formatCostUsd, formatTokenCount } from "../../src/ui/ai/format-usage.js";
import { createEvalLab } from "../../src/ui/eval/create-eval-lab.js";
import { EvalOverview } from "../../src/ui/eval/eval-overview.js";
import { EvalRunWorkspace } from "../../src/ui/eval/eval-run-workspace.js";

function baseMetrics(overrides: Partial<EvalRunMetrics> = {}): EvalRunMetrics {
  return {
    totalCases: 20,
    passCount: 17,
    failCount: 3,
    errorCount: 0,
    passRate: 0.85,
    wilson95: { lower: 0.64, upper: 0.948 },
    averageScore: 0.88,
    latencyMs: { p50: 320, p95: 780, mean: 410 },
    tokens: { input: 4_200, output: 1_850, total: 6_050 },
    costUsd: 0.042,
    byScorer: {},
    ...overrides,
  };
}

function runWith(metrics?: EvalRunMetrics, id = "run-1"): EvalRun {
  return {
    id,
    datasetId: "ds-1",
    datasetRevision: 1,
    targetId: "target-1",
    scorerIds: [],
    status: "completed",
    config: { concurrency: 4, passThreshold: 0.85, caseTimeoutMs: 15_000 },
    ...(metrics !== undefined ? { metrics } : {}),
    label: "Usage Run",
    createdAt: "2026-12-14T09:00:00.000Z",
    startedAt: "2026-12-14T09:00:01.000Z",
    completedAt: "2026-12-14T09:00:10.000Z",
  };
}

/** The Total Cost MetricCard exposes `data-tone` on its root. */
function costCard(): HTMLElement {
  const card = screen.getByText("Total Cost").closest<HTMLElement>("[data-tone]");
  if (card === null) {
    throw new Error("expected a Total Cost metric card");
  }
  return card;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Accepts compact (`6k`) and full (`6,050`) token rendering for one count. */
function expectTokens(text: string, value: number): void {
  const forms = [formatTokenCount(value), formatTokenCount(value, { compact: false })];
  const pattern = new RegExp(`(${forms.map(escapeRegExp).join("|")})\\s+(total\\s+)?(tok|tokens)\\b`);
  expect(text).toMatch(pattern);
}

function createRunClient(initialRun: EvalRun) {
  const state = { run: initialRun };
  const client = {
    listDatasets: vi.fn(async () => []),
    listScorers: vi.fn(async () => []),
    listTargets: vi.fn(async () => []),
    listRuns: vi.fn(async () => [state.run]),
    listCases: vi.fn(async () => []),
    getRun: vi.fn(async () => ({ run: state.run, results: [] })),
    compareRuns: vi.fn(async () => undefined),
  } as unknown as EvalClient;
  return { client, state };
}

describe("EvalOverview usage metrics", () => {
  it("formats target-only historical run metrics with the shared formatters", () => {
    const run = runWith(baseMetrics());
    render(() => <EvalOverview runs={[run]} selectedRun={run} />);

    const text = costCard().textContent ?? "";
    expect(text).toContain(formatCostUsd(0.042));
    expectTokens(text, 6_050);
  });

  it("selects combined usage when scorer usage exists and breaks out target and judge spend", () => {
    const run = runWith(
      baseMetrics({
        scorerUsage: { inputTokens: 800, outputTokens: 200, costUsd: 0.03 },
        combinedUsage: { inputTokens: 5_000, outputTokens: 2_050, costUsd: 0.072 },
      }),
    );
    render(() => <EvalOverview runs={[run]} selectedRun={run} />);

    const text = costCard().textContent ?? "";
    expect(text).toContain(formatCostUsd(0.072));
    expect(text).toContain(formatCostUsd(0.042));
    expect(text).toContain(formatCostUsd(0.03));
    expect(text).toMatch(/target/i);
    expect(text).toMatch(/judge/i);
  });

  it("discloses a partial combined estimate", () => {
    const run = runWith(
      baseMetrics({
        scorerUsage: { inputTokens: 800, outputTokens: 200, costIncomplete: true },
        combinedUsage: {
          inputTokens: 5_000,
          outputTokens: 2_050,
          costUsd: 0.042,
          costIncomplete: true,
        },
      }),
    );
    render(() => <EvalOverview runs={[run]} selectedRun={run} />);

    const text = costCard().textContent ?? "";
    expect(text).toContain(formatCostUsd(0.042));
    expect(text).toMatch(/partial|incomplete|~/i);
  });
});

describe("EvalRunWorkspace run usage summary", () => {
  it("shows a compact cost and token summary beside pass rate and latency", async () => {
    const run = runWith(baseMetrics());
    const { client } = createRunClient(run);
    let dispose!: () => void;
    const lab = createRoot((d) => {
      dispose = d;
      return createEvalLab({ client });
    });
    await lab.refresh();
    await lab.selectRun(run.id);

    const { container } = render(() => <EvalRunWorkspace controller={lab} />);

    const summary = container.querySelector("[data-eval-run-summary]");
    expect(summary).not.toBeNull();
    expect(summary?.textContent).toContain("17/20 passed");

    const cost = container.querySelector<HTMLElement>("[data-eval-run-cost]");
    expect(cost).not.toBeNull();
    const text = cost?.textContent ?? "";
    expect(text).toContain(formatCostUsd(0.042));
    expectTokens(text, 6_050);
    dispose();
  });

  it("does not fabricate zero usage for a run without metrics", async () => {
    const run = runWith(undefined);
    const { client } = createRunClient(run);
    let dispose!: () => void;
    const lab = createRoot((d) => {
      dispose = d;
      return createEvalLab({ client });
    });
    await lab.refresh();
    await lab.selectRun(run.id);

    const { container } = render(() => <EvalRunWorkspace controller={lab} />);

    expect(container.querySelector("[data-eval-run-cost]")).toBeNull();
    expect(container.textContent).not.toContain("$0.00");
    expect(container.textContent).not.toMatch(/\b0\s+(tok|tokens)\b/);
    dispose();
  });

  it("reacts when the selected run metrics update", async () => {
    const run = runWith(baseMetrics());
    const { client, state } = createRunClient(run);
    let dispose!: () => void;
    const lab = createRoot((d) => {
      dispose = d;
      return createEvalLab({ client });
    });
    await lab.refresh();
    await lab.selectRun(run.id);

    const { container } = render(() => <EvalRunWorkspace controller={lab} />);

    expect(container.querySelector("[data-eval-run-cost]")?.textContent).toContain(
      formatCostUsd(0.042),
    );

    state.run = runWith(
      baseMetrics({
        tokens: { input: 20_000, output: 10_000, total: 30_000 },
        costUsd: 0.5,
      }),
    );
    await lab.refresh();

    await waitFor(() => {
      const text = container.querySelector("[data-eval-run-cost]")?.textContent ?? "";
      expect(text).toContain(formatCostUsd(0.5));
      expectTokens(text, 30_000);
    });
    dispose();
  });
});
