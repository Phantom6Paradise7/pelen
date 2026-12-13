import type { PromptTemplate } from "../prompts/frontmatter.js";
import type { DefinedTool } from "../tools/define-tool.js";
import type { Route } from "../types.js";
import { normalizeUsageAttribution } from "../usage/attribution.js";
import type { UsageAttribution } from "../usage/types.js";
import type { InputGuardrail, OutputGuardrail, ToolGuardrail } from "./guardrails.js";

type MaybePromise<T> = T | Promise<T>;

/**
 * System prompt of an Agent Definition: a string, a Prompt Template (its `body` is used), or a
 * function resolving either from the per-request context.
 *
 * @typeParam Ctx - Per-request context type.
 */
export type AgentSystemPrompt<Ctx = unknown> =
  | string
  | PromptTemplate
  | ((ctx: Ctx) => MaybePromise<string | PromptTemplate | undefined>);

/**
 * Route an Agent Definition pins, or a function choosing one per request (`null` or `undefined`
 * leaves routing to the Router).
 *
 * @typeParam Ctx - Per-request context type.
 */
export type AgentRouteSelector<Ctx = unknown> =
  | Route
  | ((ctx: Ctx) => MaybePromise<Route | null | undefined>);

/**
 * Guardrails of an Agent Definition, grouped by where they run.
 *
 * @typeParam Ctx - Per-request context type.
 */
export interface AgentGuardrails<Ctx = unknown> {
  /** Guardrails applied to the user message before the Model runs. */
  readonly input?: readonly InputGuardrail<Ctx>[];
  /** Guardrails applied to the assistant output. */
  readonly output?: readonly OutputGuardrail<Ctx>[];
  /** Guardrails applied before and after each tool call. */
  readonly tool?: readonly ToolGuardrail<Ctx>[];
}

/**
 * Options for {@link defineAgent}.
 *
 * @typeParam Ctx - Per-request context type.
 */
export interface AgentDefinitionOptions<Ctx = unknown> {
  /** Agent name; must be non-empty. */
  name: string;
  /**
   * Human-readable description of the agent.
   * @default undefined — no description.
   */
  description?: string;
  /** System prompt sent with every turn. */
  systemPrompt: AgentSystemPrompt<Ctx>;
  /**
   * Defined Tools the agent may call.
   * @default []
   */
  tools?: readonly DefinedTool<unknown, unknown, Ctx>[];
  /**
   * Input, output and tool Guardrails.
   * @default undefined — no Guardrails.
   */
  guardrails?: AgentGuardrails<Ctx>;
  /**
   * Route to pin, or a per-request selector.
   * @default undefined — the Router picks the Route.
   */
  route?: AgentRouteSelector<Ctx>;
  /**
   * Maximum tool-calling rounds per turn; must be a non-negative integer.
   * @default undefined — the Chat Engine's `maxToolSteps`, which defaults to `8`.
   */
  maxToolSteps?: number;
  /**
   * Default Usage Attribution recorded for LLM requests initiated by this agent.
   * @default undefined — no default Usage Attribution.
   */
  usageAttribution?: UsageAttribution;
}

/** Declarative, reusable Agent Definition consumed by `createChatEngine` and `createChatHandler`. */
export interface AgentDefinition<Ctx = unknown> {
  /** Agent name. */
  readonly name: string;
  /** Human-readable description. */
  readonly description?: string;
  /** System prompt sent with every turn. */
  readonly systemPrompt: AgentSystemPrompt<Ctx>;
  /** Defined Tools the agent may call. */
  readonly tools: readonly DefinedTool<unknown, unknown, Ctx>[];
  /** Guardrails, with every group present. */
  readonly guardrails: {
    /** Input Guardrails. */
    readonly input: readonly InputGuardrail<Ctx>[];
    /** Output Guardrails. */
    readonly output: readonly OutputGuardrail<Ctx>[];
    /** Tool Guardrails. */
    readonly tool: readonly ToolGuardrail<Ctx>[];
  };
  /** Pinned Route or per-request selector. */
  readonly route?: AgentRouteSelector<Ctx>;
  /** Maximum tool-calling rounds per turn. */
  readonly maxToolSteps?: number;
  /** Normalized default Usage Attribution attached to this agent. */
  readonly usageAttribution?: UsageAttribution;
}

/**
 * Defines a structured, reusable AI agent bundling a system prompt, validated tools, guardrails,
 * optional route pinning, and tool-step bounds.
 *
 * @typeParam Ctx - Per-request context passed to tools, Guardrails and selectors.
 * @param opts - Name, system prompt, tools, Guardrails, Route and tool-step limit.
 * @returns An Agent Definition for the `agent` option of `createChatEngine` or `createChatHandler`;
 * the tool and Guardrail lists are copied.
 * @remarks Throws a `TypeError` when `name` is empty and a `RangeError` when `maxToolSteps` is not
 * a non-negative integer. Explicit `system`, `tools`, `route` and `maxToolSteps` options on the
 * Chat Engine take precedence over the agent's.
 * @example
 * ```ts
 * import { defineAgent, defineTool, piiRedactGuardrail, stripThinkTagsGuardrail } from "@pelen/kit/ai";
 * import { z } from "zod";
 *
 * const lookupOrder = defineTool({
 *   name: "lookup_order",
 *   input: z.object({ orderId: z.string() }),
 *   execute: async ({ orderId }) => ({ orderId, status: "shipped" }),
 * });
 *
 * const support = defineAgent({
 *   name: "support",
 *   systemPrompt: "You are a concise support agent.",
 *   tools: [lookupOrder],
 *   guardrails: { input: [piiRedactGuardrail()], output: [stripThinkTagsGuardrail()] },
 *   route: { provider: "anthropic", model: "claude-sonnet-5-5" },
 *   maxToolSteps: 4,
 * });
 * ```
 */
export function defineAgent<Ctx = unknown>(
  opts: AgentDefinitionOptions<Ctx>,
): AgentDefinition<Ctx> {
  if (typeof opts.name !== "string" || opts.name.trim().length === 0) {
    throw new TypeError("defineAgent requires a non-empty agent name.");
  }
  if (
    opts.maxToolSteps !== undefined &&
    (!Number.isInteger(opts.maxToolSteps) || opts.maxToolSteps < 0)
  ) {
    throw new RangeError("maxToolSteps must be a non-negative integer.");
  }

  const usageAttribution = normalizeUsageAttribution(opts.usageAttribution);

  return {
    name: opts.name,
    ...(opts.description !== undefined ? { description: opts.description } : {}),
    systemPrompt: opts.systemPrompt,
    tools: [...(opts.tools ?? [])],
    guardrails: {
      input: [...(opts.guardrails?.input ?? [])],
      output: [...(opts.guardrails?.output ?? [])],
      tool: [...(opts.guardrails?.tool ?? [])],
    },
    ...(opts.route !== undefined ? { route: opts.route } : {}),
    ...(opts.maxToolSteps !== undefined ? { maxToolSteps: opts.maxToolSteps } : {}),
    ...(usageAttribution !== undefined ? { usageAttribution } : {}),
  };
}
