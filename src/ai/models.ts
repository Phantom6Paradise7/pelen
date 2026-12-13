/**
 * Known Models: the static lifecycle table pelen ships for provider model IDs.
 *
 * Pure data plus helpers with zero imports, so it runs unchanged in Node, Bun, Deno,
 * edge workers and browsers. It is unrelated to the runtime Catalog (models a provider
 * reports at run time); Known Models only records what pelen documents and suggests.
 *
 * @module
 */

/**
 * Lifecycle of a Known Model as pelen documents it.
 *
 * - `"current"`: recommended; editors suggest it through {@link ModelId}.
 * - `"deprecated"`: still served, with a `replacement` and possibly a `retiresOn` date.
 * - `"retired"`: no longer served; kept so tooling can name the `replacement`.
 */
export type ModelLifecycle = "current" | "deprecated" | "retired";

/**
 * Static lifecycle metadata for one model ID inside a {@link KNOWN_MODELS} provider table.
 *
 * @typeParam L - Lifecycle literal of the entry.
 */
export interface KnownModelEntry<L extends ModelLifecycle = ModelLifecycle> {
  /** Lifecycle status. */
  readonly lifecycle: L;
  /** Human-readable model name. */
  readonly label: string;
  /** Family used for replacement suggestions, e.g. `"sonnet"` or `"luna"`. */
  readonly family?: string;
  /** Suggested current model ID when `lifecycle` is not `"current"`. */
  readonly replacement?: string;
  /** ISO date (`YYYY-MM-DD`) the vendor deprecated the model. */
  readonly deprecatedOn?: string;
  /** ISO date (`YYYY-MM-DD`) the vendor retires, or retired, the model. */
  readonly retiresOn?: string;
  /** Free-form caveat, e.g. access restrictions. */
  readonly note?: string;
}

/** OpenAI model IDs with their pelen lifecycle. */
export interface OpenAIKnownModels {
  /** GPT-6.2 Sol, the flagship model. */
  readonly "gpt-6.2-sol": KnownModelEntry<"current">;
  /** GPT-6.2 Astra. */
  readonly "gpt-6.2-astra": KnownModelEntry<"current">;
  /** GPT-6.1 Sol. */
  readonly "gpt-6.1-sol": KnownModelEntry<"current">;
  /** GPT-6.1 Terra. */
  readonly "gpt-6.1-terra": KnownModelEntry<"current">;
  /** GPT-6 Astra. */
  readonly "gpt-6-astra": KnownModelEntry<"current">;
  /** GPT-6 Luna, the small and fast model. */
  readonly "gpt-6-luna": KnownModelEntry<"current">;
  /**
   * GPT-4o lifecycle metadata.
   * @deprecated Use `gpt-6.2-sol`.
   */
  readonly "gpt-4o": KnownModelEntry<"deprecated">;
  /**
   * GPT-4.1 lifecycle metadata.
   * @deprecated Use `gpt-6.2-sol`.
   */
  readonly "gpt-4.1": KnownModelEntry<"deprecated">;
  /**
   * GPT-5 lifecycle metadata.
   * @deprecated Use `gpt-6.2-sol`.
   */
  readonly "gpt-5": KnownModelEntry<"deprecated">;
  /**
   * GPT-4o mini lifecycle metadata.
   * @deprecated Use `gpt-6-luna`.
   */
  readonly "gpt-4o-mini": KnownModelEntry<"deprecated">;
  /**
   * GPT-4.1 mini lifecycle metadata.
   * @deprecated Use `gpt-6-luna`.
   */
  readonly "gpt-4.1-mini": KnownModelEntry<"deprecated">;
  /**
   * GPT-4.1 nano lifecycle metadata.
   * @deprecated Use `gpt-6-luna`.
   */
  readonly "gpt-4.1-nano": KnownModelEntry<"deprecated">;
  /**
   * o3-mini lifecycle metadata.
   * @deprecated Use `gpt-6-luna`.
   */
  readonly "o3-mini": KnownModelEntry<"deprecated">;
  /**
   * o4-mini lifecycle metadata.
   * @deprecated Use `gpt-6-luna`.
   */
  readonly "o4-mini": KnownModelEntry<"deprecated">;
  /**
   * GPT-5 mini lifecycle metadata.
   * @deprecated Use `gpt-6-luna`.
   */
  readonly "gpt-5-mini": KnownModelEntry<"deprecated">;
}

/** Anthropic model IDs with their pelen lifecycle. */
export interface AnthropicKnownModels {
  /** Claude Fable 5.2. */
  readonly "claude-fable-5-2": KnownModelEntry<"current">;
  /** Claude Fable 5.1. */
  readonly "claude-fable-5-1": KnownModelEntry<"current">;
  /** Claude Fable 5. */
  readonly "claude-fable-5": KnownModelEntry<"current">;
  /** Claude Mythos 5.2 (verified organizations only). */
  readonly "claude-mythos-5-2": KnownModelEntry<"current">;
  /** Claude Mythos 5.1 (verified organizations only). */
  readonly "claude-mythos-5-1": KnownModelEntry<"current">;
  /** Claude Mythos 5 (verified organizations only). */
  readonly "claude-mythos-5": KnownModelEntry<"current">;
  /** Claude Opus 5.5. */
  readonly "claude-opus-5-5": KnownModelEntry<"current">;
  /** Claude Opus 5. */
  readonly "claude-opus-5": KnownModelEntry<"current">;
  /** Claude Opus 4.8. */
  readonly "claude-opus-4-8": KnownModelEntry<"current">;
  /** Claude Opus 4.7. */
  readonly "claude-opus-4-7": KnownModelEntry<"current">;
  /** Claude Opus 4.6. */
  readonly "claude-opus-4-6": KnownModelEntry<"current">;
  /** Claude Sonnet 5.5. */
  readonly "claude-sonnet-5-5": KnownModelEntry<"current">;
  /** Claude Sonnet 5. */
  readonly "claude-sonnet-5": KnownModelEntry<"current">;
  /** Claude Sonnet 4.6. */
  readonly "claude-sonnet-4-6": KnownModelEntry<"current">;
  /** Claude Haiku 5.5. */
  readonly "claude-haiku-5-5": KnownModelEntry<"current">;
  /** Claude Haiku 4.5. */
  readonly "claude-haiku-4-5": KnownModelEntry<"current">;
  /**
   * Claude Opus 4.5 lifecycle metadata.
   * @deprecated Use `claude-opus-5-5`. Retires 2027-01-22.
   */
  readonly "claude-opus-4-5": KnownModelEntry<"deprecated">;
  /**
   * Claude Sonnet 4.5 lifecycle metadata.
   * @deprecated Retired 2026-11-30. Use `claude-sonnet-5-5`.
   */
  readonly "claude-sonnet-4-5": KnownModelEntry<"retired">;
  /**
   * Claude Opus 4.1 lifecycle metadata.
   * @deprecated Retired. Use `claude-opus-5-5`.
   */
  readonly "claude-opus-4-1": KnownModelEntry<"retired">;
  /**
   * Claude Opus 4 lifecycle metadata.
   * @deprecated Retired. Use `claude-opus-5-5`.
   */
  readonly "claude-opus-4-0": KnownModelEntry<"retired">;
  /**
   * Claude Opus 4 lifecycle metadata.
   * @deprecated Retired. Use `claude-opus-5-5`.
   */
  readonly "claude-opus-4": KnownModelEntry<"retired">;
  /**
   * Claude 3 Opus lifecycle metadata.
   * @deprecated Retired. Use `claude-opus-5-5`.
   */
  readonly "claude-3-opus": KnownModelEntry<"retired">;
  /**
   * Claude Sonnet 4 lifecycle metadata.
   * @deprecated Retired. Use `claude-sonnet-5-5`.
   */
  readonly "claude-sonnet-4-0": KnownModelEntry<"retired">;
  /**
   * Claude Sonnet 4 lifecycle metadata.
   * @deprecated Retired. Use `claude-sonnet-5-5`.
   */
  readonly "claude-sonnet-4": KnownModelEntry<"retired">;
  /**
   * Claude 3.7 Sonnet lifecycle metadata.
   * @deprecated Retired. Use `claude-sonnet-5-5`.
   */
  readonly "claude-3-7-sonnet-latest": KnownModelEntry<"retired">;
  /**
   * Claude 3.5 Sonnet lifecycle metadata.
   * @deprecated Retired. Use `claude-sonnet-5-5`.
   */
  readonly "claude-3-5-sonnet-latest": KnownModelEntry<"retired">;
  /**
   * Claude 3.5 Haiku lifecycle metadata.
   * @deprecated Retired. Use `claude-haiku-5-5`.
   */
  readonly "claude-3-5-haiku-latest": KnownModelEntry<"retired">;
  /**
   * Claude 3 Haiku lifecycle metadata.
   * @deprecated Retired. Use `claude-haiku-5-5`.
   */
  readonly "claude-3-haiku": KnownModelEntry<"retired">;
}

/** OpenCode Go model IDs (including proxied OpenAI/Anthropic IDs) with their pelen lifecycle. */
export interface OpenCodeGoKnownModels {
  /** GLM 5.4. */
  readonly "glm-5.4": KnownModelEntry<"current">;
  /** GLM 5.3. */
  readonly "glm-5.3": KnownModelEntry<"current">;
  /** GLM 5.3 Flash. */
  readonly "glm-5.3-flash": KnownModelEntry<"current">;
  /** DeepSeek V4 Pro. */
  readonly "deepseek-v4-pro": KnownModelEntry<"current">;
  /** DeepSeek V4.1 Flash. */
  readonly "deepseek-v4.1-flash": KnownModelEntry<"current">;
  /** Kimi K3.1 Pro. */
  readonly "kimi-k3.1-pro": KnownModelEntry<"current">;
  /** Kimi K3. */
  readonly "kimi-k3": KnownModelEntry<"current">;
  /** MiniMax M3. */
  readonly "minimax-m3": KnownModelEntry<"current">;
  /** Qwen 3.8 Max. */
  readonly "qwen3.8-max": KnownModelEntry<"current">;
  /** Qwen 3.8 Flash. */
  readonly "qwen3.8-flash": KnownModelEntry<"current">;
  /** MiMo V2.6 Pro. */
  readonly "mimo-v2.6-pro": KnownModelEntry<"current">;
  /** Hunyuan 4 Flash. */
  readonly "hy4-flash": KnownModelEntry<"current">;
  /** GPT-6 Luna proxied through OpenCode Go. */
  readonly "gpt-6-luna": KnownModelEntry<"current">;
  /** Claude Haiku 5.5 proxied through OpenCode Go. */
  readonly "claude-haiku-5-5": KnownModelEntry<"current">;
  /**
   * GLM 5 lifecycle metadata.
   * @deprecated Use `glm-5.4`.
   */
  readonly "glm-5": KnownModelEntry<"deprecated">;
  /**
   * GLM 5.2 lifecycle metadata.
   * @deprecated Use `glm-5.4`.
   */
  readonly "glm-5.2": KnownModelEntry<"deprecated">;
}

/** Google Gemini model IDs with their pelen lifecycle. */
export interface GeminiKnownModels {
  /** Gemini 4 Carbon, flagship reasoning model. */
  readonly "gemini-4-carbon": KnownModelEntry<"current">;
  /** Gemini 4 Hydrogen, fast general-purpose and coding model. */
  readonly "gemini-4-hydrogen": KnownModelEntry<"current">;
  /** Gemini 3.8 Flash, 1M-context workhorse model. */
  readonly "gemini-3.8-flash": KnownModelEntry<"current">;
  /** Gemini 3.5 Flash. */
  readonly "gemini-3.5-flash": KnownModelEntry<"current">;
  /**
   * Gemini 4 Argon lifecycle metadata.
   * @deprecated Use `gemini-4-carbon`. Retires 2026-12-15.
   */
  readonly "gemini-4-argon": KnownModelEntry<"deprecated">;
  /**
   * Gemini 2.5 Pro lifecycle metadata.
   * @deprecated Use `gemini-4-carbon`.
   */
  readonly "gemini-2.5-pro": KnownModelEntry<"deprecated">;
  /**
   * Gemini 2.5 Flash lifecycle metadata.
   * @deprecated Use `gemini-4-hydrogen`.
   */
  readonly "gemini-2.5-flash": KnownModelEntry<"deprecated">;
  /**
   * Gemini 2.5 Flash Lite lifecycle metadata.
   * @deprecated Use `gemini-3.8-flash`.
   */
  readonly "gemini-2.5-flash-lite": KnownModelEntry<"deprecated">;
  /**
   * Gemini 2.0 Flash lifecycle metadata.
   * @deprecated Use `gemini-3.8-flash`.
   */
  readonly "gemini-2.0-flash": KnownModelEntry<"deprecated">;
}

/** Shape of {@link KNOWN_MODELS}: one lifecycle table per provider kind. */
export interface KnownModelsTable {
  /** OpenAI (`openai()` provider). */
  readonly openai: OpenAIKnownModels;
  /** Anthropic (`anthropic()` provider). */
  readonly anthropic: AnthropicKnownModels;
  /** OpenCode Go (`opencodeGo()` provider). */
  readonly "opencode-go": OpenCodeGoKnownModels;
  /** Google Gemini (`gemini()` provider). */
  readonly gemini: GeminiKnownModels;
}

/** Provider kinds that have a Known Models table. */
export type KnownModelProvider = keyof KnownModelsTable;

/** Every model ID in the table for `P`, any lifecycle. */
export type KnownModelId<P extends KnownModelProvider = KnownModelProvider> = P extends KnownModelProvider
  ? Extract<keyof KnownModelsTable[P], string>
  : never;

/** Only `lifecycle: "current"` IDs for `P`: the set editors complete. */
export type CurrentModelId<P extends KnownModelProvider = KnownModelProvider> = P extends KnownModelProvider
  ? Extract<
      {
        [K in keyof KnownModelsTable[P]]: KnownModelsTable[P][K] extends KnownModelEntry<"current"> ? K : never;
      }[keyof KnownModelsTable[P]],
      string
    >
  : never;

/**
 * A model ID for provider `P`. It accepts any string (fine-tunes, self-hosted and brand-new
 * IDs keep compiling), but editors complete only {@link CurrentModelId} values.
 */
export type ModelId<P extends KnownModelProvider = KnownModelProvider> = CurrentModelId<P> | (string & {});

/** A {@link KnownModelEntry} together with the provider and ID it is keyed by. */
export interface KnownModel extends KnownModelEntry {
  /** Provider table the entry belongs to. */
  readonly provider: KnownModelProvider;
  /** Provider model ID, without a `<provider>/` prefix. */
  readonly id: string;
}

const OPENAI: OpenAIKnownModels = {
  "gpt-6.2-sol": { lifecycle: "current", label: "GPT-6.2 Sol", family: "sol", note: "Flagship." },
  "gpt-6.2-astra": { lifecycle: "current", label: "GPT-6.2 Astra", family: "astra" },
  "gpt-6.1-sol": { lifecycle: "current", label: "GPT-6.1 Sol", family: "sol" },
  "gpt-6.1-terra": { lifecycle: "current", label: "GPT-6.1 Terra", family: "terra" },
  "gpt-6-astra": { lifecycle: "current", label: "GPT-6 Astra", family: "astra" },
  "gpt-6-luna": { lifecycle: "current", label: "GPT-6 Luna", family: "luna", note: "Small and fast." },
  "gpt-4o": { lifecycle: "deprecated", label: "GPT-4o", replacement: "gpt-6.2-sol" },
  "gpt-4.1": { lifecycle: "deprecated", label: "GPT-4.1", replacement: "gpt-6.2-sol" },
  "gpt-5": { lifecycle: "deprecated", label: "GPT-5", replacement: "gpt-6.2-sol" },
  "gpt-4o-mini": { lifecycle: "deprecated", label: "GPT-4o mini", replacement: "gpt-6-luna" },
  "gpt-4.1-mini": { lifecycle: "deprecated", label: "GPT-4.1 mini", replacement: "gpt-6-luna" },
  "gpt-4.1-nano": { lifecycle: "deprecated", label: "GPT-4.1 nano", replacement: "gpt-6-luna" },
  "o3-mini": { lifecycle: "deprecated", label: "o3-mini", replacement: "gpt-6-luna" },
  "o4-mini": { lifecycle: "deprecated", label: "o4-mini", replacement: "gpt-6-luna" },
  "gpt-5-mini": { lifecycle: "deprecated", label: "GPT-5 mini", replacement: "gpt-6-luna" },
};

const MYTHOS_NOTE = "verified organizations only";
const ANTHROPIC: AnthropicKnownModels = {
  "claude-fable-5-2": { lifecycle: "current", label: "Claude Fable 5.2", family: "fable" },
  "claude-fable-5-1": { lifecycle: "current", label: "Claude Fable 5.1", family: "fable" },
  "claude-fable-5": { lifecycle: "current", label: "Claude Fable 5", family: "fable" },
  "claude-mythos-5-2": { lifecycle: "current", label: "Claude Mythos 5.2", family: "mythos", note: MYTHOS_NOTE },
  "claude-mythos-5-1": { lifecycle: "current", label: "Claude Mythos 5.1", family: "mythos", note: MYTHOS_NOTE },
  "claude-mythos-5": { lifecycle: "current", label: "Claude Mythos 5", family: "mythos", note: MYTHOS_NOTE },
  "claude-opus-5-5": { lifecycle: "current", label: "Claude Opus 5.5", family: "opus" },
  "claude-opus-5": { lifecycle: "current", label: "Claude Opus 5", family: "opus" },
  "claude-opus-4-8": { lifecycle: "current", label: "Claude Opus 4.8", family: "opus" },
  "claude-opus-4-7": { lifecycle: "current", label: "Claude Opus 4.7", family: "opus" },
  "claude-opus-4-6": { lifecycle: "current", label: "Claude Opus 4.6", family: "opus" },
  "claude-sonnet-5-5": { lifecycle: "current", label: "Claude Sonnet 5.5", family: "sonnet" },
  "claude-sonnet-5": { lifecycle: "current", label: "Claude Sonnet 5", family: "sonnet" },
  "claude-sonnet-4-6": { lifecycle: "current", label: "Claude Sonnet 4.6", family: "sonnet" },
  "claude-haiku-5-5": { lifecycle: "current", label: "Claude Haiku 5.5", family: "haiku" },
  "claude-haiku-4-5": { lifecycle: "current", label: "Claude Haiku 4.5", family: "haiku" },
  "claude-opus-4-5": { lifecycle: "deprecated", label: "Claude Opus 4.5", family: "opus", replacement: "claude-opus-5-5", retiresOn: "2027-01-22" },
  "claude-sonnet-4-5": { lifecycle: "retired", label: "Claude Sonnet 4.5", family: "sonnet", replacement: "claude-sonnet-5-5", retiresOn: "2026-11-30" },
  "claude-opus-4-1": { lifecycle: "retired", label: "Claude Opus 4.1", family: "opus", replacement: "claude-opus-5-5" },
  "claude-opus-4-0": { lifecycle: "retired", label: "Claude Opus 4", family: "opus", replacement: "claude-opus-5-5" },
  "claude-opus-4": { lifecycle: "retired", label: "Claude Opus 4", family: "opus", replacement: "claude-opus-5-5" },
  "claude-3-opus": { lifecycle: "retired", label: "Claude 3 Opus", family: "opus", replacement: "claude-opus-5-5" },
  "claude-sonnet-4-0": { lifecycle: "retired", label: "Claude Sonnet 4", family: "sonnet", replacement: "claude-sonnet-5-5" },
  "claude-sonnet-4": { lifecycle: "retired", label: "Claude Sonnet 4", family: "sonnet", replacement: "claude-sonnet-5-5" },
  "claude-3-7-sonnet-latest": { lifecycle: "retired", label: "Claude 3.7 Sonnet", family: "sonnet", replacement: "claude-sonnet-5-5" },
  "claude-3-5-sonnet-latest": { lifecycle: "retired", label: "Claude 3.5 Sonnet", family: "sonnet", replacement: "claude-sonnet-5-5" },
  "claude-3-5-haiku-latest": { lifecycle: "retired", label: "Claude 3.5 Haiku", family: "haiku", replacement: "claude-haiku-5-5" },
  "claude-3-haiku": { lifecycle: "retired", label: "Claude 3 Haiku", family: "haiku", replacement: "claude-haiku-5-5" },
};

const OPENCODE_GO: OpenCodeGoKnownModels = {
  "glm-5.4": { lifecycle: "current", label: "GLM 5.4", family: "glm" },
  "glm-5.3": { lifecycle: "current", label: "GLM 5.3", family: "glm" },
  "glm-5.3-flash": { lifecycle: "current", label: "GLM 5.3 Flash", family: "glm" },
  "deepseek-v4-pro": { lifecycle: "current", label: "DeepSeek V4 Pro", family: "deepseek" },
  "deepseek-v4.1-flash": { lifecycle: "current", label: "DeepSeek V4.1 Flash", family: "deepseek" },
  "kimi-k3.1-pro": { lifecycle: "current", label: "Kimi K3.1 Pro", family: "kimi" },
  "kimi-k3": { lifecycle: "current", label: "Kimi K3", family: "kimi" },
  "minimax-m3": { lifecycle: "current", label: "MiniMax M3", family: "minimax" },
  "qwen3.8-max": { lifecycle: "current", label: "Qwen 3.8 Max", family: "qwen" },
  "qwen3.8-flash": { lifecycle: "current", label: "Qwen 3.8 Flash", family: "qwen" },
  "mimo-v2.6-pro": { lifecycle: "current", label: "MiMo V2.6 Pro", family: "mimo" },
  "hy4-flash": { lifecycle: "current", label: "Hunyuan 4 Flash", family: "hy" },
  "gpt-6-luna": { lifecycle: "current", label: "GPT-6 Luna (via OpenCode Go)", family: "luna" },
  "claude-haiku-5-5": { lifecycle: "current", label: "Claude Haiku 5.5 (via OpenCode Go)", family: "haiku" },
  "glm-5": { lifecycle: "deprecated", label: "GLM 5", family: "glm", replacement: "glm-5.4" },
  "glm-5.2": { lifecycle: "deprecated", label: "GLM 5.2", family: "glm", replacement: "glm-5.4" },
};

const GEMINI: GeminiKnownModels = {
  "gemini-4-carbon": { lifecycle: "current", label: "Gemini 4 Carbon", family: "gemini-4", note: "Flagship reasoning." },
  "gemini-4-hydrogen": { lifecycle: "current", label: "Gemini 4 Hydrogen", family: "gemini-4", note: "Fast general-purpose and coding." },
  "gemini-3.8-flash": { lifecycle: "current", label: "Gemini 3.8 Flash", family: "gemini-3", note: "1M-context workhorse." },
  "gemini-3.5-flash": { lifecycle: "current", label: "Gemini 3.5 Flash", family: "gemini-3" },
  "gemini-4-argon": { lifecycle: "deprecated", label: "Gemini 4 Argon", family: "gemini-4", replacement: "gemini-4-carbon", retiresOn: "2026-12-15" },
  "gemini-2.5-pro": { lifecycle: "deprecated", label: "Gemini 2.5 Pro", family: "gemini-2.5", replacement: "gemini-4-carbon" },
  "gemini-2.5-flash": { lifecycle: "deprecated", label: "Gemini 2.5 Flash", family: "gemini-2.5", replacement: "gemini-4-hydrogen" },
  "gemini-2.5-flash-lite": { lifecycle: "deprecated", label: "Gemini 2.5 Flash Lite", family: "gemini-2.5", replacement: "gemini-3.8-flash" },
  "gemini-2.0-flash": { lifecycle: "deprecated", label: "Gemini 2.0 Flash", family: "gemini-2.0", replacement: "gemini-3.8-flash" },
};

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

/**
 * Static lifecycle tables for every model ID pelen documents, keyed by provider kind and model ID.
 * Deep-frozen. Hover a key to see its `@deprecated` replacement.
 *
 * @example
 * ```ts
 * import { KNOWN_MODELS } from "@pelen/kit/ai";
 *
 * const luna = KNOWN_MODELS.openai["gpt-6-luna"];
 * console.log(luna.lifecycle); // "current"
 * ```
 */
export const KNOWN_MODELS: KnownModelsTable = deepFreeze({ openai: OPENAI, anthropic: ANTHROPIC, "opencode-go": OPENCODE_GO, gemini: GEMINI });

/** Provider kinds in KNOWN_MODELS key order; derived so a new provider table can never be skipped. */
const PROVIDERS: readonly KnownModelProvider[] = Object.freeze(Object.keys(KNOWN_MODELS) as KnownModelProvider[]);

/**
 * Per-provider patterns that recognise model-ID-shaped strings (non-global RegExps; clone with
 * the `g` flag before using `matchAll`). `docs:check` uses them to find model IDs in docs.
 * Every match ends on a word character, so sentence punctuation is never captured
 * (`"Use gpt-6-luna."` matches `gpt-6-luna`).
 *
 * @example
 * ```ts
 * import { KNOWN_MODEL_PATTERNS } from "@pelen/kit/ai";
 *
 * const looksLikeOpenAI = KNOWN_MODEL_PATTERNS.openai.some((pattern) => pattern.test("gpt-6-luna"));
 * ```
 */
export const KNOWN_MODEL_PATTERNS: Readonly<Record<KnownModelProvider, readonly RegExp[]>> = Object.freeze({
  openai: Object.freeze([/\bgpt-\d(?:[\w.-]*\w)?/, /\bo[134](?:-mini|-pro)?\b/]),
  anthropic: Object.freeze([/\bclaude-(?:opus|sonnet|haiku|fable|mythos|\d)(?:[\w.-]*\w)?/]),
  "opencode-go": Object.freeze([
    /\bglm-\d(?:[\w.-]*\w)?/, /\bdeepseek-[\w.-]*\w/, /\bkimi-[\w.-]*\w/, /\bhy\d+-[\w.-]*\w/,
    /\bqwen\d(?:[\w.-]*\w)?/, /\bminimax-m\d(?:[\w.-]*\w)?/, /\bmimo-v\d(?:[\w.-]*\w)?/,
  ]),
  gemini: Object.freeze([/\bgemini-\d(?:[\w.-]*\w)?/]),
});

const ALL: readonly KnownModel[] = Object.freeze(
  PROVIDERS.flatMap((provider) =>
    Object.entries(KNOWN_MODELS[provider] as unknown as Readonly<Record<string, KnownModelEntry>>).map(([id, entry]) =>
      Object.freeze({ provider, id, ...entry }),
    ),
  ),
);
const BY_KEY = new Map<string, KnownModel>(ALL.map((model) => [`${model.provider}\u0000${model.id}`, model] as const));

/**
 * Looks up one Known Model. A leading `"<provider>/"` prefix on `id` is ignored.
 *
 * @param provider - Provider kind, e.g. `"openai"`. Unknown providers return `undefined`.
 * @param id - Model ID, optionally prefixed with `"<provider>/"`.
 * @returns The entry with `provider` and `id`, or `undefined` when pelen does not know the ID.
 * @example
 * ```ts
 * import { getKnownModel } from "@pelen/kit/ai";
 *
 * const info = getKnownModel("anthropic", "claude-sonnet-5-5");
 * if (info?.lifecycle !== "current") console.warn(`use ${info?.replacement}`);
 * ```
 */
export function getKnownModel(provider: string, id: string): KnownModel | undefined {
  const bare = id.startsWith(`${provider}/`) ? id.slice(provider.length + 1) : id;
  return BY_KEY.get(`${provider}\u0000${bare}`);
}

/**
 * Finds every provider table that lists `id` (OpenCode Go proxies OpenAI and Anthropic IDs).
 * A leading `"<known provider>/"` prefix is ignored.
 *
 * @param id - Model ID, optionally prefixed with a Known Model provider.
 * @returns Matching entries in provider order (`openai`, `anthropic`, `opencode-go`, `gemini`); empty when unknown.
 * @example
 * ```ts
 * import { findKnownModels } from "@pelen/kit/ai";
 *
 * const providers = findKnownModels("gpt-6-luna").map((model) => model.provider); // ["openai", "opencode-go"]
 * ```
 */
export function findKnownModels(id: string): readonly KnownModel[] {
  const slash = id.indexOf("/");
  const bare = slash > 0 && PROVIDERS.includes(id.slice(0, slash) as KnownModelProvider) ? id.slice(slash + 1) : id;
  return Object.freeze(ALL.filter((model) => model.id === bare));
}

/**
 * Checks whether `id` is a current Known Model ID for `provider` (no prefix stripping).
 *
 * @param provider - Provider kind.
 * @param id - Model ID to test.
 * @returns `true` when the ID is listed for `provider` with `lifecycle: "current"`; narrows `id`.
 * @example
 * ```ts
 * import { isCurrentModelId } from "@pelen/kit/ai";
 *
 * const ok = isCurrentModelId("openai", "gpt-6-luna"); // true
 * ```
 */
export function isCurrentModelId<P extends KnownModelProvider>(provider: P, id: string): id is CurrentModelId<P> {
  return BY_KEY.get(`${provider}\u0000${id}`)?.lifecycle === "current";
}

/**
 * Lists Known Models in table order, optionally filtered.
 *
 * @param filter - Restrict results by Provider, by one or more lifecycle states, or both.
 * Omit the filter to list every Known Model.
 * @returns A frozen array of matches, empty if no entries match or the lifecycle list is empty.
 * @example
 * ```ts
 * import { listKnownModels } from "@pelen/kit/ai";
 *
 * const current = listKnownModels({ provider: "anthropic", lifecycle: "current" }).map((model) => model.id);
 * ```
 */
export function listKnownModels(
  filter: {
    /** Only this provider's table. @default undefined — all Providers. */
    provider?: KnownModelProvider;
    /** One lifecycle or a list of lifecycles. @default undefined — every lifecycle. */
    lifecycle?: ModelLifecycle | readonly ModelLifecycle[];
  } = {},
): readonly KnownModel[] {
  const lifecycles = filter.lifecycle === undefined ? undefined : typeof filter.lifecycle === "string" ? [filter.lifecycle] : filter.lifecycle;
  return Object.freeze(
    ALL.filter((model) => (filter.provider === undefined || model.provider === filter.provider) && (lifecycles === undefined || lifecycles.includes(model.lifecycle))),
  );
}
