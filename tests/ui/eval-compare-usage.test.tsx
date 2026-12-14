import { render, screen, waitFor } from "@solidjs/testing-library";
import { createRoot } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import type { EvalBaselineComparison, EvalClient, EvalRun } from "../../src/eval/index.js";
import { createEvalLab } from "../../src/ui/eval/create-eval-lab.js";
import { EvalCompareView } from "../../src/ui/eval/eval-compare-view.js";

function run(id: string, label: string): EvalRun {
  return {
    id,
    datasetId: "ds-1",
    datasetRevision: 1,
    targetId: "target-1",
    scorerIds: [],
    status: "completed",
    config: { concurrency: 4, passThreshold: 0.85, caseTimeoutMs: 15_000 },
    label,
    createdAt: "2026-12-14T09:00:00.000Z",
    startedAt: "2026-12-14T09:00:01.000Z",
    completedAt: "2026-12-14T09:00:10.000Z",
  };
}

function comparison(costUsdDelta: number): EvalBaselineComparison {
  return {
    baselineRunId: "run-base",
    candidateRunId: "run-cand",
    passRateDelta: 0.1,
    averageScoreDelta: 0.07,
    latencyP50DeltaMs: -40,
    costUsdDelta,
    regressions: [],
    improvements: [],
    unchanged: [],
    onlyInBaseline: [],
    onlyInCandidate: [],
    scorerDeltas: [],
  };
}

function createCompareClient(costUsdDelta: number) {
  const base = run("run-base", "Baseline");
  const candidate = run("run-cand", "Candidate");
  const client = {
    listDatasets: vi.fn(async () => []),
    listScorers: vi.fn(async () => []),
    listTargets: vi.fn(async () => []),
    listRuns: vi.fn(async () => [base, candidate]),
    listCases: vi.fn(async () => []),
    getRun: vi.fn(async (runId: string) => ({
      run: runId === "run-cand" ? candidate : base,
      results: [],
    })),
    compareRuns: vi.fn(async () => comparison(costUsdDelta)),
  } as unknown as EvalClient;
  return client;
}

async function renderCostDelta(costUsdDelta: number): Promise<{
  text: string;
  dispose: () => void;
}> {
  const client = createCompareClient(costUsdDelta);
  let dispose!: () => void;
  const lab = createRoot((d) => {
    dispose = d;
    return createEvalLab({ client });
  });
  await lab.refresh();
  await lab.compareSelectedRuns("run-base", "run-cand");

  const { container } = render(() => <EvalCompareView controller={lab} />);
  await waitFor(() => {
    expect(container.querySelector("[data-eval-compare-grid]")).not.toBeNull();
  });

  const bar = screen.getByText("Total Cost").closest<HTMLElement>("[data-tone]");
  if (bar === null) {
    throw new Error("expected a Total Cost CompareBar");
  }
  return { text: bar.textContent ?? "", dispose };
}

const POSITIVE_CASES: ReadonlyArray<readonly [number, string]> = [
  [0.05, "+$0.050"],
  [1.25, "+$1.25"],
  [0.042, "+$0.042"],
];

const TINY_CASES: ReadonlyArray<readonly [number, string]> = [
  [0.00002, "+<$0.0001"],
  [-0.00002, "-<$0.0001"],
];

describe("EvalCompareView cost deltas", () => {
  it.each(POSITIVE_CASES)("renders a positive signed cost delta for %s", async (delta, expected) => {
    const { text, dispose } = await renderCostDelta(delta);

    expect(text).toContain(expected);
    expect(text).not.toContain("$-");
    dispose();
  });

  it("renders a negative signed cost delta", async () => {
    const { text, dispose } = await renderCostDelta(-0.025);

    expect(text).toContain("-$0.025");
    expect(text).not.toContain("$-");
    dispose();
  });

  it.each(TINY_CASES)("renders a tiny signed cost delta for %s", async (delta, expected) => {
    const { text, dispose } = await renderCostDelta(delta);

    expect(text).toContain(expected);
    dispose();
  });

  it("renders an unsigned cost for a zero delta", async () => {
    const { text, dispose } = await renderCostDelta(0);

    expect(text).toContain("$0.00");
    expect(text).not.toContain("+$");
    expect(text).not.toContain("-$");
    dispose();
  });
});
