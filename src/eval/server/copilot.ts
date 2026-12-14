import {
  defineAgent,
  defineTool,
  type AgentDefinition,
  type AgentRouteSelector,
  type DefinedTool,
  type JsonSchema,
  type StandardSchemaIssue,
  type StandardSchemaV1,
} from "../../ai/index.js";
import type { EvalCaseDraft, EvalModality, EvalScorerSpec } from "../index.js";
import type { EvalEngine } from "./engine.js";
import { EvalEngineError } from "./errors.js";
import {
  isRecord,
  MESSAGE_ROLES,
  MODALITIES,
  SCORER_KINDS,
  VALID_MODALITIES,
  validateCaseDraft,
  validateScorerSpec,
} from "./validation.js";

const DEFAULT_MAX_CASES_PER_CALL = 25;
const DEFAULT_INSPECT_LIMIT = 20;
const MAX_INSPECT_LIMIT = 100;
const MAX_EXCERPT_LENGTH = 500;

const SECRET_PATTERNS: readonly [RegExp, string][] = [
  [/\bsk-ant-[A-Za-z0-9_-]{8,}/g, "[REDACTED]"],
  [/\bsk-(?:proj-|svcacct-|live-|test-)?[A-Za-z0-9_-]{12,}/g, "[REDACTED]"],
  [/\bgh[pousr]_[A-Za-z0-9]{16,}/g, "[REDACTED]"],
  [/\bAKIA[0-9A-Z]{16}\b/g, "[REDACTED]"],
  [/\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\b/g, "[REDACTED]"],
  [/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, "$1[REDACTED]"],
  [
    /\b((?:api[_-]?key|access[_-]?token|secret[_-]?key|password)\s*[:=]\s*["']?)[^\s"',;]{8,}(["']?)/gi,
    "$1[REDACTED]$2",
  ],
];

const DEFAULT_COPILOT_SYSTEM_PROMPT = `You are the Pelen Eval Copilot, an AI evaluation engineering assistant.
Your responsibilities:
1. Inspect existing Eval Datasets and Eval Cases to understand coverage gaps, edge cases, and failure modes.
2. Draft or persist high-signal Eval Cases covering happy paths, boundary conditions, adversarial prompt-injection/refusal checks, and regression guards.
3. Author declarative Eval Scorers — always prefer deterministic scorers with hardFail=true for objective safety, schema, budget, and compliance invariants, reserving llm_judge or judge_panel for subjective quality rubrics.
4. Diagnose failing Eval Runs by inspecting scorer reasons and sanitized output excerpts, and compare baseline vs. candidate runs to highlight regressions and improvements.
5. Respect persistence boundaries: when allowPersist is disabled, present drafts clearly for human approval rather than assuming changes were saved.`;

/**
 * Options for {@link createEvalCopilotTools}.
 */
export interface CreateEvalCopilotToolsOptions {
  /** Eval Engine the tools read from and write to. */
  engine: EvalEngine;
  /**
   * Whether `eval_upsert_cases` and `eval_upsert_scorer` persist changes; `false` makes them return validated drafts only.
   *
   * @default true
   */
  allowPersist?: boolean;
  /**
   * Maximum number of cases per `eval_draft_cases` or `eval_upsert_cases` call; values below `1` fall back to the default.
   *
   * @default 25
   */
  maxCasesPerCall?: number;
}

/**
 * Options for {@link createEvalCopilotAgent}.
 */
export interface CreateEvalCopilotAgentOptions extends CreateEvalCopilotToolsOptions {
  /**
   * Agent name.
   *
   * @default "eval-copilot"
   */
  name?: string;
  /**
   * Agent description shown in tooling.
   *
   * @default undefined — a built-in description of the curation assistant is used.
   */
  description?: string;
  /**
   * System prompt that replaces the built-in Eval Copilot instructions.
   *
   * @default undefined — the built-in instructions (deterministic Hard Fail scorers first, drafts when persistence is off) are used.
   */
  systemPrompt?: string;
  /**
   * Route or route selector the agent is pinned to.
   *
   * @default undefined — the Router's ladder picks the Route.
   */
  route?: AgentRouteSelector;
  /**
   * Maximum Tool Loop rounds per request.
   *
   * @default 8
   */
  maxToolSteps?: number;
}

function makeSchema<T>(
  validator: (value: unknown) => { ok: true; value: T } | { ok: false; issues: StandardSchemaIssue[] },
): StandardSchemaV1<T> {
  return {
    "~standard": {
      version: 1,
      vendor: "pelen-eval",
      validate(value: unknown) {
        const result = validator(value);
        if (result.ok) {
          return { value: result.value };
        }
        return { issues: result.issues };
      },
    },
  };
}

function fail(
  message: string,
  path?: readonly PropertyKey[],
): { ok: false; issues: StandardSchemaIssue[] } {
  return {
    ok: false,
    issues: [{ message, ...(path !== undefined ? { path } : {}) }],
  };
}

/**
 * Redacts API keys, Bearer tokens, JWTs and common credential assignments from text before it reaches an AI Copilot.
 *
 * @param text - Text that may contain secrets, such as a target output excerpt.
 * @returns The text with Anthropic, OpenAI, GitHub and AWS keys, JWTs, Bearer tokens and `api_key=`-style values replaced by `[REDACTED]`.
 * @remarks Pattern-based and best-effort: it never replaces keeping secrets out of datasets and outputs.
 * @example
 * ```ts
 * import { redactEvalSecrets } from "@pelen/kit/eval/server";
 *
 * const safe = redactEvalSecrets("curl -H 'Authorization: Bearer abc.def.ghi.jkl'");
 * // "curl -H 'Authorization: Bearer [REDACTED]'"
 * ```
 */
export function redactEvalSecrets(text: string): string {
  let sanitized = text;
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    sanitized = sanitized.replace(pattern, replacement);
  }
  return sanitized;
}

function buildOutputExcerpt(
  output: { text?: string; json?: unknown } | undefined,
): string | undefined {
  if (output === undefined) {
    return undefined;
  }
  let raw: string | undefined;
  if (typeof output.text === "string" && output.text.length > 0) {
    raw = output.text;
  } else if (output.json !== undefined) {
    try {
      raw = JSON.stringify(output.json);
    } catch {
      raw = "[unserializable json]";
    }
  }
  if (raw === undefined) {
    return undefined;
  }
  const redacted = redactEvalSecrets(raw);
  if (redacted.length <= MAX_EXCERPT_LENGTH) {
    return redacted;
  }
  return `${redacted.slice(0, MAX_EXCERPT_LENGTH)}...`;
}

const ARTIFACT_JSON_SCHEMA: JsonSchema = {
  type: "object",
  required: ["kind"],
  properties: {
    kind: { type: "string", enum: [...MODALITIES] },
    text: { type: "string" },
    url: { type: "string" },
    label: { type: "string" },
    mimeType: { type: "string" },
    transitionKind: { type: "string" },
    metadata: { type: "object" },
  },
};

const CASE_DRAFT_JSON_SCHEMA: JsonSchema = {
  type: "object",
  required: ["input"],
  properties: {
    id: { type: "string", minLength: 1 },
    externalId: { type: "string", minLength: 1 },
    input: {
      type: "object",
      properties: {
        prompt: { type: "string" },
        systemPrompt: { type: "string" },
        messages: {
          type: "array",
          items: {
            type: "object",
            required: ["role", "content"],
            properties: {
              role: { type: "string", enum: [...MESSAGE_ROLES] },
              content: { type: "string" },
            },
          },
        },
        variables: { type: "object" },
        artifacts: { type: "array", items: ARTIFACT_JSON_SCHEMA },
        metadata: { type: "object" },
      },
    },
    expected: {
      type: "object",
      properties: {
        text: { type: "string" },
        label: { type: "string" },
        shouldRefuse: { type: "boolean" },
        artifacts: { type: "array", items: ARTIFACT_JSON_SCHEMA },
        rubric: { type: "string" },
      },
    },
    tags: { type: "array", items: { type: "string" } },
    metadata: { type: "object" },
  },
};

/**
 * Creates the seven validated Eval Copilot tools that let a chat agent inspect, draft and persist evaluation assets.
 *
 * @param options - Eval Engine, persistence switch and per-call case limit.
 * @returns `eval_list_datasets`, `eval_list_cases`, `eval_draft_cases`, `eval_upsert_cases`, `eval_upsert_scorer`, `eval_inspect_run_failures` and `eval_compare_runs` as `DefinedTool`s.
 * @remarks Inputs are validated with built-in Standard Schemas, so no schema library is needed. Run-failure excerpts are truncated and passed through {@link redactEvalSecrets}. With `allowPersist: false` the upsert tools only return validated drafts. Invalid tool arguments reject with a plain `Error` listing the validation issues, not an {@link EvalEngineError}. Tools reject with {@link EvalEngineError} code `not_found` for an unknown dataset or run, and `eval_draft_cases` and `eval_upsert_cases` reject with code `bad_request` when a call exceeds `maxCasesPerCall`; other Eval Engine errors pass through unchanged.
 * @example
 * ```ts
 * import type { Router } from "@pelen/kit/ai";
 * import { createChatHandler } from "@pelen/kit/chat/server";
 * import { createEvalCopilotTools, createEvalEngine } from "@pelen/kit/eval/server";
 *
 * declare const router: Router;
 *
 * const engine = createEvalEngine();
 * const handleChat = createChatHandler({
 *   router,
 *   tools: createEvalCopilotTools({ engine, allowPersist: false, maxCasesPerCall: 10 }),
 * });
 * ```
 */
export function createEvalCopilotTools(
  options: CreateEvalCopilotToolsOptions,
): readonly DefinedTool<unknown, unknown, unknown>[] {
  const { engine } = options;
  const allowPersist = options.allowPersist ?? true;
  const maxCasesPerCall =
    options.maxCasesPerCall !== undefined &&
    Number.isFinite(options.maxCasesPerCall) &&
    options.maxCasesPerCall >= 1
      ? Math.floor(options.maxCasesPerCall)
      : DEFAULT_MAX_CASES_PER_CALL;

  const listDatasetsTool = defineTool({
    name: "eval_list_datasets",
    description:
      "List all evaluation datasets with their revisions, case counts, tags, and pinned baselines.",
    input: makeSchema<Record<string, never>>((raw) => {
      if (raw === undefined) {
        return { ok: true, value: {} };
      }
      if (!isRecord(raw)) {
        return fail("Expected an object argument.");
      }
      return { ok: true, value: {} };
    }),
    jsonSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    activityLabel: "Listing eval datasets",
    async execute() {
      const datasets = await engine.listDatasets();
      return { datasets };
    },
  });

  const listCasesTool = defineTool({
    name: "eval_list_cases",
    description:
      "List evaluation cases in a dataset with optional tag, modality, search, and limit filters.",
    input: makeSchema<{
      datasetId: string;
      tags?: string[];
      modality?: EvalModality;
      search?: string;
      limit?: number;
    }>((raw) => {
      if (!isRecord(raw)) {
        return fail("Expected an object argument.");
      }
      if (typeof raw.datasetId !== "string" || raw.datasetId.trim().length === 0) {
        return fail('"datasetId" must be a non-empty string.', ["datasetId"]);
      }
      let tags: string[] | undefined;
      if (raw.tags !== undefined) {
        if (!Array.isArray(raw.tags) || !raw.tags.every((t) => typeof t === "string")) {
          return fail('"tags" must be an array of strings.', ["tags"]);
        }
        tags = [...raw.tags];
      }
      let modality: EvalModality | undefined;
      if (raw.modality !== undefined) {
        if (typeof raw.modality !== "string" || !VALID_MODALITIES.has(raw.modality as EvalModality)) {
          return fail(`"modality" must be one of: ${MODALITIES.join(", ")}.`, ["modality"]);
        }
        modality = raw.modality as EvalModality;
      }
      let search: string | undefined;
      if (raw.search !== undefined) {
        if (typeof raw.search !== "string") {
          return fail('"search" must be a string.', ["search"]);
        }
        search = raw.search;
      }
      let limit: number | undefined;
      if (raw.limit !== undefined) {
        if (typeof raw.limit !== "number" || !Number.isInteger(raw.limit) || raw.limit < 1) {
          return fail('"limit" must be a positive integer.', ["limit"]);
        }
        limit = raw.limit;
      }
      return {
        ok: true,
        value: {
          datasetId: raw.datasetId.trim(),
          ...(tags !== undefined ? { tags } : {}),
          ...(modality !== undefined ? { modality } : {}),
          ...(search !== undefined ? { search } : {}),
          ...(limit !== undefined ? { limit } : {}),
        },
      };
    }),
    jsonSchema: {
      type: "object",
      required: ["datasetId"],
      properties: {
        datasetId: { type: "string", minLength: 1 },
        tags: { type: "array", items: { type: "string" } },
        modality: { type: "string", enum: [...MODALITIES] },
        search: { type: "string" },
        limit: { type: "integer", minimum: 1 },
      },
      additionalProperties: false,
    },
    activityLabel: "Listing eval cases",
    async execute(input) {
      const allMatching = await engine.listCases(input.datasetId, {
        ...(input.tags !== undefined ? { tags: input.tags } : {}),
        ...(input.modality !== undefined ? { modality: input.modality } : {}),
        ...(input.search !== undefined ? { search: input.search } : {}),
      });
      const cases = input.limit !== undefined ? allMatching.slice(0, input.limit) : allMatching;
      return {
        datasetId: input.datasetId,
        cases,
        total: allMatching.length,
      };
    },
  });

  const validateCasesPayload = (
    raw: unknown,
  ):
    | { ok: true; value: { datasetId: string; cases: EvalCaseDraft[] } }
    | { ok: false; issues: StandardSchemaIssue[] } => {
    if (!isRecord(raw)) {
      return fail("Expected an object argument.");
    }
    if (typeof raw.datasetId !== "string" || raw.datasetId.trim().length === 0) {
      return fail('"datasetId" must be a non-empty string.', ["datasetId"]);
    }
    if (!Array.isArray(raw.cases) || raw.cases.length === 0) {
      return fail('"cases" must be a non-empty array of case drafts.', ["cases"]);
    }
    const drafts: EvalCaseDraft[] = [];
    for (let i = 0; i < raw.cases.length; i += 1) {
      try {
        drafts.push(validateCaseDraft(raw.cases[i], `cases[${i}]`));
      } catch (err) {
        return fail(err instanceof Error ? err.message : "Invalid case draft.", ["cases", i]);
      }
    }
    return {
      ok: true,
      value: {
        datasetId: raw.datasetId.trim(),
        cases: drafts,
      },
    };
  };

  const draftCasesTool = defineTool({
    name: "eval_draft_cases",
    description:
      "Validate and return draft evaluation cases for human review without mutating the dataset store.",
    input: makeSchema(validateCasesPayload),
    jsonSchema: {
      type: "object",
      required: ["datasetId", "cases"],
      properties: {
        datasetId: { type: "string", minLength: 1 },
        cases: {
          type: "array",
          minItems: 1,
          maxItems: maxCasesPerCall,
          items: CASE_DRAFT_JSON_SCHEMA,
        },
      },
      additionalProperties: false,
    },
    activityLabel: "Drafting eval cases",
    async execute(input) {
      if (input.cases.length > maxCasesPerCall) {
        throw new EvalEngineError({
          code: "bad_request",
          status: 400,
          message: `Cannot draft more than maxCasesPerCall limit of ${maxCasesPerCall} cases per call.`,
        });
      }
      await engine.getDataset(input.datasetId);
      return {
        datasetId: input.datasetId,
        persisted: false,
        count: input.cases.length,
        cases: input.cases,
      };
    },
  });

  const upsertCasesTool = defineTool({
    name: "eval_upsert_cases",
    description:
      "Upsert evaluation cases into a dataset when allowPersist is enabled, or return validated draft cases when persistence is disabled.",
    input: makeSchema(validateCasesPayload),
    jsonSchema: {
      type: "object",
      required: ["datasetId", "cases"],
      properties: {
        datasetId: { type: "string", minLength: 1 },
        cases: {
          type: "array",
          minItems: 1,
          maxItems: maxCasesPerCall,
          items: CASE_DRAFT_JSON_SCHEMA,
        },
      },
      additionalProperties: false,
    },
    activityLabel: allowPersist ? "Saving eval cases" : "Drafting eval cases",
    async execute(input) {
      if (input.cases.length > maxCasesPerCall) {
        throw new EvalEngineError({
          code: "bad_request",
          status: 400,
          message: `Cannot upsert more than maxCasesPerCall limit of ${maxCasesPerCall} cases per call.`,
        });
      }
      if (!allowPersist) {
        await engine.getDataset(input.datasetId);
        return {
          datasetId: input.datasetId,
          persisted: false,
          count: input.cases.length,
          cases: input.cases,
          message: "Persistence is disabled; returning validated draft cases only.",
        };
      }
      const saved = await engine.upsertCases(input.datasetId, input.cases);
      return {
        datasetId: input.datasetId,
        persisted: true,
        count: saved.length,
        cases: saved,
      };
    },
  });

  const upsertScorerTool = defineTool({
    name: "eval_upsert_scorer",
    description:
      "Create or update a declarative evaluation scorer when allowPersist is enabled, or return a validated draft scorer specification.",
    input: makeSchema<EvalScorerSpec>((raw) => {
      if (!isRecord(raw)) {
        return fail("Expected an object argument.");
      }
      try {
        const spec = validateScorerSpec({
          ...raw,
          weight: raw.weight ?? 1,
          threshold: raw.threshold ?? 0.7,
          hardFail: raw.hardFail ?? false,
          enabled: raw.enabled ?? true,
          config: raw.config ?? {},
        });
        return { ok: true, value: spec };
      } catch (err) {
        return fail(err instanceof Error ? err.message : "Invalid scorer specification.");
      }
    }),
    jsonSchema: {
      type: "object",
      required: ["id", "name", "kind"],
      properties: {
        id: { type: "string", minLength: 1 },
        name: { type: "string", minLength: 1 },
        description: { type: "string" },
        kind: { type: "string", enum: [...SCORER_KINDS] },
        weight: { type: "number", minimum: 0 },
        threshold: { type: "number", minimum: 0, maximum: 1 },
        hardFail: { type: "boolean" },
        enabled: { type: "boolean" },
        config: { type: "object" },
      },
      additionalProperties: false,
    },
    activityLabel: allowPersist ? "Saving eval scorer" : "Drafting eval scorer",
    async execute(scorer) {
      if (!allowPersist) {
        return {
          persisted: false,
          scorer,
          message: "Persistence is disabled; returning validated draft scorer only.",
        };
      }
      const saved = await engine.saveScorer(scorer);
      return {
        persisted: true,
        scorer: saved,
      };
    },
  });

  const inspectRunFailuresTool = defineTool({
    name: "eval_inspect_run_failures",
    description:
      "Inspect failing and errored cases in an evaluation run with scorer rationales and secret-redacted output excerpts.",
    input: makeSchema<{ runId: string; limit?: number }>((raw) => {
      if (!isRecord(raw)) {
        return fail("Expected an object argument.");
      }
      if (typeof raw.runId !== "string" || raw.runId.trim().length === 0) {
        return fail('"runId" must be a non-empty string.', ["runId"]);
      }
      let limit: number | undefined;
      if (raw.limit !== undefined) {
        if (
          typeof raw.limit !== "number" ||
          !Number.isInteger(raw.limit) ||
          raw.limit < 1 ||
          raw.limit > MAX_INSPECT_LIMIT
        ) {
          return fail(`"limit" must be an integer between 1 and ${MAX_INSPECT_LIMIT}.`, ["limit"]);
        }
        limit = raw.limit;
      }
      return {
        ok: true,
        value: {
          runId: raw.runId.trim(),
          ...(limit !== undefined ? { limit } : {}),
        },
      };
    }),
    jsonSchema: {
      type: "object",
      required: ["runId"],
      properties: {
        runId: { type: "string", minLength: 1 },
        limit: { type: "integer", minimum: 1, maximum: MAX_INSPECT_LIMIT },
      },
      additionalProperties: false,
    },
    activityLabel: "Inspecting eval failures",
    async execute(input) {
      const detail = await engine.getRun(input.runId);
      const limit = input.limit ?? DEFAULT_INSPECT_LIMIT;
      const allFailures = detail.results.filter((res) => res.status !== "passed");
      const failures = allFailures.slice(0, limit).map((res) => {
        const outputExcerpt = buildOutputExcerpt(res.output);
        return {
          caseId: res.caseId,
          ...(res.externalId !== undefined ? { externalId: res.externalId } : {}),
          status: res.status,
          score: res.score,
          hardFailed: res.hardFailed,
          ...(res.error !== undefined ? { error: redactEvalSecrets(res.error) } : {}),
          ...(outputExcerpt !== undefined ? { outputExcerpt } : {}),
          scorerResults: res.scorerResults.map((sr) => ({
            scorerId: sr.scorerId,
            scorerName: sr.scorerName,
            kind: sr.kind,
            score: sr.score,
            passed: sr.passed,
            hardFail: sr.hardFail,
            reason: redactEvalSecrets(sr.reason),
          })),
        };
      });

      return {
        runId: detail.run.id,
        status: detail.run.status,
        totalCases: detail.results.length,
        totalFailures: allFailures.length,
        failures,
      };
    },
  });

  const compareRunsTool = defineTool({
    name: "eval_compare_runs",
    description:
      "Compare a baseline evaluation run against a candidate run, returning pass-rate/score/latency/cost deltas, regressions, and improvements.",
    input: makeSchema<{ baselineRunId: string; candidateRunId: string }>((raw) => {
      if (!isRecord(raw)) {
        return fail("Expected an object argument.");
      }
      if (typeof raw.baselineRunId !== "string" || raw.baselineRunId.trim().length === 0) {
        return fail('"baselineRunId" must be a non-empty string.', ["baselineRunId"]);
      }
      if (typeof raw.candidateRunId !== "string" || raw.candidateRunId.trim().length === 0) {
        return fail('"candidateRunId" must be a non-empty string.', ["candidateRunId"]);
      }
      return {
        ok: true,
        value: {
          baselineRunId: raw.baselineRunId.trim(),
          candidateRunId: raw.candidateRunId.trim(),
        },
      };
    }),
    jsonSchema: {
      type: "object",
      required: ["baselineRunId", "candidateRunId"],
      properties: {
        baselineRunId: { type: "string", minLength: 1 },
        candidateRunId: { type: "string", minLength: 1 },
      },
      additionalProperties: false,
    },
    activityLabel: "Comparing eval runs",
    async execute(input) {
      return engine.compareRuns(input.baselineRunId, input.candidateRunId);
    },
  });

  return [
    listDatasetsTool,
    listCasesTool,
    draftCasesTool,
    upsertCasesTool,
    upsertScorerTool,
    inspectRunFailuresTool,
    compareRunsTool,
  ];
}

/**
 * Creates the Eval Copilot: an `AgentDefinition` wired with the seven Eval Copilot tools, curation instructions and `{ scope: "eval", tags: { role: "copilot" } }` Usage Attribution.
 *
 * @param options - Eval Engine, tool options and agent overrides.
 * @returns An `AgentDefinition` named `eval-copilot` by default, ready for a chat handler's `agent` option.
 * @remarks See {@link createEvalCopilotTools} for the tools and persistence behavior.
 * @example
 * ```ts
 * import type { Router } from "@pelen/kit/ai";
 * import { createChatHandler } from "@pelen/kit/chat/server";
 * import { createEvalCopilotAgent, createEvalEngine } from "@pelen/kit/eval/server";
 *
 * declare const router: Router;
 *
 * const engine = createEvalEngine();
 * const agent = createEvalCopilotAgent({
 *   engine,
 *   route: { provider: "anthropic", model: "claude-opus-5-5" },
 *   maxToolSteps: 12,
 * });
 * const handleChat = createChatHandler({ router, agent });
 * ```
 */
export function createEvalCopilotAgent(options: CreateEvalCopilotAgentOptions): AgentDefinition {
  const tools = createEvalCopilotTools(options);
  return defineAgent({
    name: options.name ?? "eval-copilot",
    description:
      options.description ??
      "AI evaluation curation assistant for drafting eval cases, authoring scorers, inspecting failures, and comparing runs.",
    systemPrompt: options.systemPrompt ?? DEFAULT_COPILOT_SYSTEM_PROMPT,
    tools,
    ...(options.route !== undefined ? { route: options.route } : {}),
    maxToolSteps: options.maxToolSteps ?? 8,
    usageAttribution: {
      scope: "eval",
      tags: { role: "copilot" },
    },
  });
}
