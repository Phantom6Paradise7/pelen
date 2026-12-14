import type { CredentialSource, EnvSource } from "./env.js";
import type { ModelId } from "./models.js";
import type { ProviderRateLimits } from "./transports/rate-limits.js";
import type {
  BudgetPolicy,
  ProviderPricingTable,
  ProviderUsageStatus,
  UsageLedger,
} from "./usage/types.js";

/**
 * Identifier of a registered Provider, unique within one Router.
 *
 * @remarks Defaults to the provider config's `kind` (for example `"openai"`) when
 * {@link SharedProviderConfig.id} is omitted.
 */
export type ProviderId = string;

/**
 * Wire Protocol supported by OpenCode Go: OpenAI Chat Completions or Anthropic Messages.
 */
export type OpenCodeGoProtocol = "openai-chat" | "anthropic-messages";

/**
 * Wire Protocol a Transport speaks: OpenAI Chat Completions, Anthropic Messages or Google Gemini.
 */
export type Protocol = OpenCodeGoProtocol | "google-gemini";

/**
 * Machine-readable failure category carried by every {@link PelenError}.
 *
 * @remarks
 * `rate_limited`, `provider_unavailable` and `timeout` are Fallback-eligible by default (see
 * {@link RoutingPolicy.fallbackOn}); `aborted`, `model_not_allowed`, `routes_exhausted` and
 * `invalid_output` never trigger Fallback. `configuration` reports an invalid {@link RouterConfig},
 * `route_unresolved` a request that names an unknown Provider or an ambiguous Model, and `internal`
 * an unexpected Transport failure.
 */
export type ErrorCode =
  | "rate_limited"
  | "provider_unavailable"
  | "timeout"
  | "aborted"
  | "auth"
  | "policy"
  | "invalid_request"
  | "unsupported_capability"
  | "model_not_allowed"
  | "route_unresolved"
  | "invalid_output"
  | "routes_exhausted"
  | "configuration"
  | "internal";

/**
 * Any value that survives a JSON round trip.
 */
export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | {
      /** Nested JSON value stored under this key. */
      [key: string]: JsonValue;
    };

/**
 * JSON Schema document describing tool input or Structured Output.
 */
export type JsonSchema = Record<string, unknown>;

/**
 * Allowlist rule matched against a Model ID.
 *
 * @remarks A string matches exactly, or as a glob anchored to the whole ID when it contains `*`
 * (for example `"claude-*"`). A `RegExp` is applied with `.test()` and is not anchored, so `/luna/`
 * also matches `"custom-luna-v1"`; write `/^gpt-6-luna$/` to match the full ID. A function returns
 * `true` to allow the Model.
 */
export type ModelMatcher = string | RegExp | ((model: string) => boolean);

/**
 * Provider and Model pair that a request is executed against.
 */
export interface Route {
  /** Provider that serves the request. */
  readonly provider: ProviderId;
  /** Model ID sent to the Provider, including any native namespace. */
  readonly model: string;
}

/** Ordered sequence of Routes for automatic routing, with at most one Route per Provider. */
export type RouteLadder = readonly Route[];

/**
 * Capabilities a Model is known to support, as listed in the Catalog.
 *
 * @remarks Only `temperature` and `promptCacheKey` change what the OpenAI Chat Transport sends;
 * the other flags are informational.
 */
export interface ModelCapabilities {
  /** Whether the Model enforces a native JSON Schema response format. */
  jsonSchema?: boolean;
  /** Whether the Model supports a JSON-object response format. */
  jsonObject?: boolean;
  /** Whether the Model supports tool calling. */
  tools?: boolean;
  /** Whether the Model accepts image input. */
  images?: boolean;
  /** Whether the Model accepts file input. */
  files?: boolean;
  /**
   * Whether the OpenAI Chat or Google Gemini Transport forwards `temperature`; when unset, OpenAI
   * drops it for reasoning Models (the GPT-6 and o-series families) and forwards it otherwise, while
   * Google Gemini forwards it unless explicitly set to `false`. The Anthropic Messages Transport
   * ignores this flag and always sends `temperature` when set.
   */
  temperature?: boolean;
  /** Whether {@link RequestOptions.promptCacheKey} is forwarded; when unset, it is forwarded. */
  promptCacheKey?: boolean;
}

/**
 * Model known to a Provider, declared in {@link SharedProviderConfig.models} or discovered by a
 * Transport.
 */
export interface ModelDefinition {
  /** Model ID as the Provider expects it. */
  id: string;
  /** Human-readable display name. */
  name?: string;
  /** Wire Protocol used for this Model; OpenCode Go uses it to pick the Transport. */
  protocol?: Protocol;
  /** Capabilities the Model supports. */
  capabilities?: ModelCapabilities;
}

/**
 * Catalog entry: a {@link ModelDefinition} with its Provider and Allowlist eligibility.
 */
export interface CatalogModel extends ModelDefinition {
  /** Provider that serves the Model. */
  provider: ProviderId;
  /** Whether the Provider's Allowlist permits the Model. */
  allowed: boolean;
}

/** Reason a Provider could not supply its full live inventory. */
export type ProviderModelDiscoveryIssue =
  | "unconfigured"
  | "unsupported"
  | "unauthorized"
  | "rate_limited"
  | "timeout"
  | "unavailable";

/** Options for {@link RouterLadderSettings.listProviderModels}. */
export interface ProviderModelDiscoveryOptions {
  /**
   * Whether to bypass a fresh cache entry, subject to refresh throttling and backoff.
   * @default false
   */
  refresh?: boolean;
  /**
   * Signal that cancels this caller's lookup and returns a Catalog fallback.
   * @default undefined
   */
  signal?: AbortSignal;
}

/** Eligible Model returned by discovery with its inventory source. */
export interface DiscoveredCatalogModel extends CatalogModel {
  /** Origin of the entry in the live inventory, stale cache or fallback Catalog. */
  source: "live" | "stale" | "catalog";
}

/** Eligible Models and discovery issues for a deployment Ladder Provider. */
export interface ProviderModelDiscovery {
  /** Provider whose Models were requested. */
  provider: ProviderId;
  /** Eligible Models ordered by their inventory or Catalog order. */
  models: readonly DiscoveredCatalogModel[];
  /** Issues encountered while retrieving the live inventory. */
  issues: readonly ProviderModelDiscoveryIssue[];
  /** ISO timestamp of the live inventory check, or null for a Catalog fallback. */
  checkedAt: string | null;
}

/** Router operations used to validate and edit a Route Ladder. */
export interface RouterLadderSettings {
  /**
   * Validates a Route Ladder against the deployment Ladder and routing policy.
   * @param ladder - Route Ladder to validate.
   * @throws {@link PelenError} with code `"invalid_request"` when the Ladder is invalid.
   */
  validateLadder(ladder: RouteLadder): void;
  /**
   * Discovers Eligible Models for a Provider on the deployment Ladder.
   * @param provider - Provider whose Models to list.
   * @param options - Refresh and cancellation options.
   * @returns Resolves to the Models and any discovery issues.
   * @throws {@link PelenError} with code `"invalid_request"` when the Provider is outside the deployment Ladder.
   */
  listProviderModels(
    provider: ProviderId,
    options?: ProviderModelDiscoveryOptions,
  ): Promise<ProviderModelDiscovery>;
}

/** Options for {@link Router.listModels}. */
export interface CatalogOptions {
  /**
   * Provider whose Models to list.
   * @default undefined — every registered Provider is listed.
   */
  provider?: ProviderId;
  /**
   * Whether to ask each configured Provider's Transport for its live model list.
   * @default false
   */
  refresh?: boolean;
  /**
   * Signal that aborts the listing.
   * @default undefined — only the timeout bounds the listing.
   */
  signal?: AbortSignal;
  /**
   * Deadline for the whole listing in milliseconds.
   * @default undefined — the Router's {@link RouterConfig.timeoutMs}.
   */
  timeoutMs?: number;
}

/**
 * Models known to a Router, returned by {@link Router.listModels}.
 */
export interface Catalog {
  /** Every known Model across the listed Providers. */
  models: readonly CatalogModel[];
}

/** Options for {@link Router.status}. */
export interface StatusOptions {
  /**
   * Route Ladder whose order and selected Models are reflected in the status snapshot.
   * @default undefined — uses the deployment Ladder and Provider defaults.
   */
  ladder?: RouteLadder;
  /**
   * Whether to probe each configured Provider's health through its Transport.
   * @default false
   */
  probe?: boolean;
  /**
   * Signal that aborts the status check.
   * @default undefined — only the timeout bounds the check.
   */
  signal?: AbortSignal;
  /**
   * Deadline for the whole status check in milliseconds.
   * @default undefined — the Router's {@link RouterConfig.timeoutMs}.
   */
  timeoutMs?: number;
}

/**
 * Time window during which a Quota Scope is skipped for automatic Route selection.
 */
export interface Cooldown {
  /** Quota Scope key: the Provider ID, or the value of {@link SharedProviderConfig.quotaScope}. */
  key: string;
  /** Provider that triggered the Cooldown. */
  provider: ProviderId;
  /** Epoch milliseconds at which the Cooldown expires. */
  until: number;
  /** Failure that started the Cooldown. */
  reason: "rate_limited" | "provider_unavailable" | "timeout";
}

/**
 * Persistence boundary that reads, records and lists active Cooldowns.
 *
 * @remarks Use {@link memoryCooldownStore} for one process or {@link fileCooldownStore} to share
 * Cooldowns between processes. The Router keeps a process-local copy, so a failing store never
 * blocks routing; failures are reported as `cooldown-store-error` {@link RouterEvent}s.
 */
export interface CooldownStore {
  /**
   * Reads the active Cooldown for a Quota Scope.
   * @param key - Quota Scope key.
   * @returns Resolves to the Cooldown, or `undefined` when none is active.
   */
  get(key: string): Promise<Cooldown | undefined>;
  /**
   * Records a Cooldown; implementations keep the later `until` when one is already active.
   * @param cooldown - Cooldown to store.
   */
  set(cooldown: Cooldown): Promise<void>;
  /**
   * Lists every active Cooldown.
   * @returns Resolves to the unexpired Cooldowns.
   */
  list(): Promise<readonly Cooldown[]>;
}

/**
 * Health, Cooldown and usage snapshot of one Provider.
 */
export interface ProviderStatus {
  /** Provider described by this entry. */
  provider: ProviderId;
  /** Whether a credential resolves for the Provider. */
  configured: boolean;
  /** Model the Provider uses when a request names none. */
  defaultModel: string;
  /** Active Cooldowns for the Provider or its default Model's Quota Scope. */
  cooldowns: readonly Cooldown[];
  /** Probe result; `"unknown"` unless {@link StatusOptions.probe} is set. */
  health: "ready" | "unreachable" | "unknown";
  /**
   * Recorded usage and Budget Policy state; present when the Provider has recorded requests or the
   * Router was given an explicit Usage Ledger or Budget Policy.
   */
  usage?: ProviderUsageStatus;
  /** Provider Rate Limits parsed from the most recent response headers. */
  rateLimits?: ProviderRateLimits;
}

/**
 * Snapshot of every Provider registered on a Router, returned by {@link Router.status}.
 */
export interface RouterStatus {
  /** Status of each registered Provider. */
  providers: readonly ProviderStatus[];
  /** Ladder order the Router walks for automatic selection. */
  ladder?: readonly ProviderId[];
}

/**
 * Route that did not produce a result, recorded on {@link RoutesExhaustedError.attempts}.
 */
export type AttemptFailure =
  | {
      /** Route that was attempted. */
      route: Route;
      outcome: "failed";
      /** Error code of the failed Attempt. */
      code: ErrorCode;
    }
  | {
      /** Route that was skipped without an Attempt. */
      route: Route;
      outcome: "skipped";
      /** Why the Route was skipped: no credential, an active Cooldown, or an exceeded Budget Policy. */
      reason: "unconfigured" | "cooldown" | "budget";
    };

/**
 * Transition from one Route to the next one on the Ladder.
 */
export interface FallbackEvent {
  /** Route that was left. */
  from: Route;
  /** Route that is tried next. */
  to: Route;
  /** Error code or skip reason that caused the Fallback. */
  reason: ErrorCode | "unconfigured" | "cooldown" | "budget";
}

/**
 * Routing lifecycle event delivered to {@link RouterHooks.onEvent}.
 */
export type RouterEvent =
  | {
      type: "attempt-start";
      /** Route being attempted. */
      route: Route;
      /** One-based Attempt number within the request, counting Retries and Fallbacks. */
      attempt: number;
    }
  | {
      type: "attempt-failed";
      /** Route whose Attempt failed. */
      route: Route;
      /** Normalized error code of the failure. */
      code: ErrorCode;
    }
  | {
      type: "route-skipped";
      /** Route that was skipped. */
      route: Route;
      /** Why the Route was skipped. */
      reason: "unconfigured" | "cooldown" | "budget";
    }
  | {
      type: "cooldown-set";
      /** Cooldown that was recorded. */
      cooldown: Cooldown;
    }
  | {
      type: "cooldown-store-error";
      /** {@link CooldownStore} method that threw. */
      operation: "get" | "set" | "list";
    }
  | {
      type: "fallback";
      /** Fallback that occurred. */
      event: FallbackEvent;
    };

/**
 * Observability callbacks for a Router.
 *
 * @remarks Hooks receive structured clones, run without being awaited, and any thrown error or
 * rejection is swallowed, so observability never affects routing.
 */
export interface RouterHooks {
  /**
   * Called when the Router falls back from one Route to the next.
   * @param event - The Fallback transition.
   */
  onFallback?(event: FallbackEvent): void;
  /**
   * Called for every routing lifecycle event.
   * @param event - The event.
   */
  onEvent?(event: RouterEvent): void;
}

/**
 * Time source for the Router.
 *
 * The Router reads `now()` for cooldown expiry (`Cooldown.until`), cooldown liveness, protected
 * local cooldown memory, `router.status()` cooldown filtering and usage timestamps, and awaits
 * `sleep()` (when present) for retry backoff. Deadlines and timeouts stay on real monotonic time.
 *
 * @example
 * ```ts
 * import { createRouter, openai, type Clock } from "@pelen/kit/ai";
 *
 * let current = Date.UTC(2026, 0, 1);
 * const clock: Clock = {
 *   now: () => current,
 *   async sleep(ms, signal) {
 *     if (!signal.aborted) current += ms;
 *   },
 * };
 * const router = createRouter({ providers: [openai({ defaultModel: "gpt-6.2-sol" })], clock });
 * ```
 */
export interface Clock {
  /**
   * Current wall-clock time.
   * @returns Unix epoch milliseconds.
   */
  now(): number;
  /**
   * Resolves after `ms` milliseconds, or as soon as `signal` aborts (it never rejects on abort).
   * Used only for retry backoff; when omitted the Router waits with `setTimeout`.
   * @param ms - Backoff delay in milliseconds (always greater than zero).
   * @param signal - Aborts when the request deadline expires or the caller cancels.
   */
  sleep?(ms: number, signal: AbortSignal): Promise<void>;
}

/**
 * Rules for Fallback, Cooldowns and Retries; pass a `Partial` to override individual fields.
 */
export interface RoutingPolicy {
  /**
   * Error codes that move the request to the next Route on the Ladder.
   *
   * @remarks `aborted`, `model_not_allowed`, `routes_exhausted` and `invalid_output` never fall back.
   * @default ["rate_limited", "provider_unavailable", "timeout"]
   */
  fallbackOn: readonly ErrorCode[];
  /**
   * Error codes that put the failing Route's Quota Scope into a Cooldown.
   *
   * @remarks Only `rate_limited`, `provider_unavailable` and `timeout` can start a Cooldown.
   * @default ["rate_limited", "provider_unavailable"]
   */
  cooldownOn: readonly ErrorCode[];
  /**
   * Cooldown length in milliseconds when the Provider sends no `Retry-After` hint.
   * @default 60000 — capped at `maxCooldownMs`.
   */
  defaultCooldownMs: number;
  /**
   * Upper bound for any Cooldown in milliseconds, including provider hints.
   * @default 86400000
   */
  maxCooldownMs: number;
  /**
   * Maximum Attempts per request across Retries and Fallbacks.
   * @default 8
   */
  maxAttempts: number;
  /** Retry settings for the same Route after a `rate_limited`, `provider_unavailable` or `timeout` failure. */
  retry: {
    /**
     * Retries per Route; a Route that entered a Cooldown is not retried.
     * @default 0
     */
    maxRetries: number;
    /**
     * Base delay in milliseconds, doubled on each Retry.
     * @default 250
     */
    baseDelayMs: number;
    /**
     * Upper bound for one Retry delay in milliseconds.
     * @default 2000
     */
    maxDelayMs: number;
  };
}

/**
 * Settings shared by every Provider config.
 */
export interface SharedProviderConfig {
  /**
   * Provider ID used in Routes, the Ladder and `provider/model` references.
   * @default undefined — the config's `kind`.
   */
  id?: ProviderId;
  /** Model used when a request names none; must pass the Allowlist. */
  defaultModel: string;
  /**
   * Allowlist of Models the Router may select for this Provider.
   * @default undefined — every Model is allowed; an empty array allows none.
   */
  allow?: readonly ModelMatcher[];
  /**
   * Extra headers sent with every request to this Provider.
   *
   * @default undefined — no extra headers.
   * @remarks `authorization`, `x-api-key`, `x-goog-api-key` and `x-opencode-session` are reserved and dropped.
   */
  headers?: HeadersInit;
  /**
   * Per-Attempt timeout in milliseconds, bounded by the request Deadline.
   * @default undefined — only the request Deadline applies.
   */
  timeoutMs?: number;
  /**
   * Models declared for the Catalog, with Protocol and Capabilities metadata.
   * @default undefined — the Catalog lists the default Model plus discovered Models.
   */
  models?: readonly ModelDefinition[];
  /** Fetch implementation used by the built-in Transports, for proxies and tests. */
  fetch?: typeof globalThis.fetch;
  /**
   * Maps a Route to the Quota Scope key under which its Cooldowns are stored; the Provider ID
   * is used when omitted.
   */
  quotaScope?: (route: Route) => string;
  /**
   * Env Source for this provider's key; overrides `RouterConfig.env`. When
   * set, it is authoritative and the Runtime environment is never read.
   *
   * @default the Router's `env`, else the detected Runtime environment
   * @example
   * ```ts
   * import { openai } from "@pelen/kit/ai";
   *
   * const provider = openai({ defaultModel: "gpt-6-luna", env: { OPENAI_API_KEY: "sk-test-example" } });
   * ```
   */
  env?: EnvSource;
  /**
   * Lazy {@link CredentialSource} for built-in Providers. A source that throws,
   * rejects or returns a blank string counts as "no key".
   *
   * @default undefined
   * @example
   * ```ts
   * import { anthropic } from "@pelen/kit/ai";
   *
   * const provider = anthropic({
   *   defaultModel: "claude-sonnet-5-5",
   *   credentialSource: async () => "sk-test-from-vault",
   * });
   * ```
   */
  credentialSource?: CredentialSource;
}

/**
 * Config for the OpenCode Go Provider, created by {@link opencodeGo}.
 */
export interface OpenCodeGoConfig extends SharedProviderConfig {
  /** Provider kind discriminant. */
  kind: "opencode-go";
  /** Model used when a request names none. Completes current OpenCode Go Known Model IDs; any string is accepted. */
  defaultModel: ModelId<"opencode-go">;
  /**
   * OpenCode Go API key.
   * @default undefined — use `OPENCODE_API_KEY` from the Env Source, then `credentialSource`.
   */
  apiKey?: string;
  /**
   * Former path to OpenCode's credentials file.
   * @deprecated The core never reads files. Use
   * `credentialSource: openCodeAuthFile({ path })` from `@pelen/kit/ai/fs`.
   * Passing it throws a `PelenError("configuration")` at router construction.
   */
  authFile?: never;
  /**
   * Base URL for Models served over the `openai-chat` Protocol.
   * @default "https://opencode.ai/inference/go/openai/v1"
   */
  openaiBaseURL?: string;
  /**
   * Base URL for Models served over the `anthropic-messages` Protocol.
   * @default "https://opencode.ai/inference/go/anthropic/v1"
   */
  anthropicBaseURL?: string;
  /**
   * Session sent as `x-opencode-session`; {@link RequestOptions.session} overrides it.
   * @default undefined — an opaque Session generated once per Router.
   */
  session?: string;
  /**
   * Protocol per Model ID, checked before `models[].protocol`.
   * @default undefined — Protocols come from `models`, else `claude-*` Models use
   * `anthropic-messages` and all others `openai-chat`.
   */
  protocols?: Readonly<Record<string, OpenCodeGoProtocol>>;
  /**
   * Whether a Model without an explicit Protocol fails instead of being inferred from its name.
   * @default false
   */
  strictProtocols?: boolean;
}

/**
 * Config for the OpenAI Provider, created by {@link openai}.
 */
export interface OpenAIConfig extends SharedProviderConfig {
  /** Provider kind discriminant. */
  kind: "openai";
  /** Model used when a request names none. Completes current OpenAI Known Model IDs; any string is accepted. */
  defaultModel: ModelId<"openai">;
  /**
   * OpenAI API key.
   * @default undefined — use `OPENAI_API_KEY` from the Env Source, then `credentialSource`.
   */
  apiKey?: string;
  /**
   * API base URL.
   * @default "https://api.openai.com/v1"
   */
  baseURL?: string;
}

/**
 * Config for the Anthropic Provider, created by {@link anthropic}.
 */
export interface AnthropicConfig extends SharedProviderConfig {
  /** Provider kind discriminant. */
  kind: "anthropic";
  /** Model used when a request names none. Completes current Anthropic Known Model IDs; any string is accepted. */
  defaultModel: ModelId<"anthropic">;
  /**
   * Anthropic API key.
   * @default undefined — use `ANTHROPIC_API_KEY` from the Env Source, then `credentialSource`.
   */
  apiKey?: string;
  /**
   * API base URL.
   * @default "https://api.anthropic.com/v1"
   */
  baseURL?: string;
  /**
   * Value of the `anthropic-version` header.
   * @default "2023-06-01"
   */
  anthropicVersion?: string;
}

/**
 * Config for the Google Gemini Provider, created by {@link gemini}.
 */
export interface GeminiConfig extends SharedProviderConfig {
  /** Provider kind discriminant. */
  readonly kind: "gemini";
  /** Model used when a request names none. Completes current Gemini Known Model IDs; any string is accepted. */
  readonly defaultModel: ModelId<"gemini">;
  /**
   * Google Gemini API key.
   * @default undefined — use `GEMINI_API_KEY`, then `GOOGLE_API_KEY` from the Env Source, then `credentialSource`.
   */
  readonly apiKey?: string;
  /**
   * API base URL.
   * @default "https://generativelanguage.googleapis.com/v1beta"
   */
  readonly baseURL?: string;
}

/**
 * Config for an OpenAI-compatible server, created by {@link openaiCompatible} or {@link lmstudio}.
 */
export interface CompatibleConfig extends SharedProviderConfig {
  /** Provider kind discriminant. */
  kind: "openai-compatible";
  /** Base URL of the server's OpenAI-compatible API, such as `http://127.0.0.1:1234/v1`. */
  baseURL: string;
  /**
   * API key for the server.
   * @default undefined — use `credentialSource`, then the placeholder key `local`.
   */
  apiKey?: string;
}

/**
 * Config for a Provider backed by your own {@link Transport}, created by {@link custom}.
 */
export interface CustomProviderConfig extends SharedProviderConfig {
  /** Provider kind discriminant. */
  kind: "custom";
  /** Provider ID; required because there is no built-in kind to fall back to. */
  id: ProviderId;
  /** Transport that executes every request for this Provider. */
  transport: Transport;
}

/**
 * Any Provider config accepted by {@link RouterConfig.providers} and {@link RouterBuilder.use}.
 */
export type ProviderConfig =
  | OpenCodeGoConfig
  | OpenAIConfig
  | AnthropicConfig
  | GeminiConfig
  | CompatibleConfig
  | CustomProviderConfig;

/**
 * Config for {@link createRouter} and the one-argument form of {@link pelen}.
 */
export interface RouterConfig {
  /** Providers to register; at least one, with unique IDs. */
  providers: readonly ProviderConfig[];
  /**
   * Ladder of Provider IDs for automatic selection; each must be registered and listed once.
   * @default undefined — `providers` in registration order.
   */
  fallback?: readonly ProviderId[];
  /**
   * Overrides for the routing policy.
   * @default undefined — the defaults documented on {@link RoutingPolicy}.
   */
  policy?: Partial<RoutingPolicy>;
  /**
   * Store that persists Cooldowns.
   * @default undefined — a {@link memoryCooldownStore} owned by the Router.
   */
  cooldowns?: CooldownStore;
  /**
   * Usage Ledger that records token counts and estimated spend.
   * @default undefined — a {@link memoryUsageLedger} owned by the Router.
   */
  usage?: UsageLedger;
  /**
   * Model prices merged over {@link DEFAULT_MODEL_PRICING} for cost estimates.
   * @default undefined — {@link DEFAULT_MODEL_PRICING} only.
   */
  pricing?: ProviderPricingTable;
  /**
   * Budget Policy evaluated before each Route; `enforce` mode skips Providers over their cap.
   * @default undefined — no spend caps.
   */
  budget?: BudgetPolicy;
  /**
   * Default request Deadline in milliseconds.
   * @default 30000
   */
  timeoutMs?: number;
  /**
   * Headers sent with every request to every Provider.
   * @default undefined — no shared headers.
   */
  headers?: HeadersInit;
  /**
   * Observability callbacks.
   * @default undefined — no hooks.
   */
  hooks?: RouterHooks;
  /**
   * Time source for cooldowns, status filtering, usage timestamps and retry backoff.
   *
   * An external `cooldowns` store decides liveness with its own time source, so it must share
   * this clock (for example `memoryCooldownStore({ now: () => clock.now() })`). `fileCooldownStore`
   * always uses wall time (`Date.now()`); combining it with a non-wall clock makes persisted
   * cooldowns inconsistent with the Router's view.
   * @default undefined — uses `Date.now()` for timestamps and `setTimeout` for retry delays.
   */
  clock?: Clock;
  /**
   * Env Source for provider keys (Cloudflare Workers: pass the `env`
   * binding). A provider's own `env` overrides it. When set, it is
   * authoritative and the Runtime environment is never read.
   *
   * @default the detected Runtime environment (`Deno.env`, `process.env`, `Bun.env`)
   * @example
   * ```ts
   * import { createRouter, openai } from "@pelen/kit/ai";
   *
   * const router = createRouter({
   *   providers: [openai({ defaultModel: "gpt-6-luna" })],
   *   env: { OPENAI_API_KEY: "sk-test-example" },
   * });
   * ```
   */
  env?: EnvSource;
}

/**
 * Fluent builder returned by `pelen()` that assembles a {@link RouterConfig} step by step.
 *
 * @remarks Every method except {@link RouterBuilder.build} returns the same builder. Values are
 * copied when passed, so later mutation of your objects does not affect the Router.
 */
export interface RouterBuilder {
  /**
   * Registers a Provider; call once per Provider.
   * @param provider - Provider config, usually from {@link openai}, {@link anthropic}, {@link gemini} or {@link opencodeGo}.
   * @returns The builder.
   */
  use(provider: ProviderConfig): RouterBuilder;
  /**
   * Sets the Ladder order, replacing any earlier call.
   * @param providers - Provider IDs in Fallback order.
   * @returns The builder.
   */
  fallback(...providers: ProviderId[]): RouterBuilder;
  /**
   * Merges routing policy overrides into those of earlier calls.
   * @param policy - Fields of {@link RoutingPolicy} to override.
   * @returns The builder.
   */
  policy(policy: Partial<RoutingPolicy>): RouterBuilder;
  /**
   * Sets the {@link CooldownStore}.
   * @param store - Store that persists Cooldowns.
   * @returns The builder.
   */
  cooldowns(store: CooldownStore): RouterBuilder;
  /**
   * Sets the {@link UsageLedger}.
   * @param ledger - Ledger that records usage.
   * @returns The builder.
   */
  usage(ledger: UsageLedger): RouterBuilder;
  /**
   * Sets Model prices merged over {@link DEFAULT_MODEL_PRICING}.
   * @param table - Prices keyed by Model ID.
   * @returns The builder.
   */
  pricing(table: ProviderPricingTable): RouterBuilder;
  /**
   * Sets the {@link BudgetPolicy}.
   * @param policy - Spend caps and mode.
   * @returns The builder.
   */
  budget(policy: BudgetPolicy): RouterBuilder;
  /**
   * Sets the default request Deadline.
   * @param ms - Deadline in milliseconds.
   * @returns The builder.
   */
  timeout(ms: number): RouterBuilder;
  /**
   * Sets headers sent to every Provider.
   * @param headers - Shared headers.
   * @returns The builder.
   */
  headers(headers: HeadersInit): RouterBuilder;
  /**
   * Sets the observability callbacks.
   * @param hooks - Router hooks.
   * @returns The builder.
   */
  hooks(hooks: RouterHooks): RouterBuilder;
  /**
   * Sets the Router's time source (see `RouterConfig.clock`).
   *
   * A store passed to `.cooldowns()` must share the same time source (for example
   * `memoryCooldownStore({ now: () => clock.now() })`); `fileCooldownStore` always uses wall time
   * (`Date.now()`), so pairing it with a non-wall clock makes persisted cooldowns inconsistent.
   * @param clock - Time source for cooldowns, status filtering, usage timestamps and retry backoff.
   * @returns The same builder, for chaining.
   * @remarks {@link RouterBuilder.build} throws {@link PelenError} with code `"configuration"`
   * if the clock lacks a callable `now` or provides a non-callable `sleep`.
   * @example
   * ```ts
   * import { memoryCooldownStore, openai, pelen } from "@pelen/kit/ai";
   *
   * const now = () => Date.UTC(2026, 0, 1);
   * const router = pelen()
   *   .use(openai({ defaultModel: "gpt-6.2-sol" }))
   *   .cooldowns(memoryCooldownStore({ now }))
   *   .clock({ now })
   *   .build();
   * ```
   */
  clock(clock: Clock): RouterBuilder;
  /**
   * Sets the Router's Env Source (`RouterConfig.env`) for provider keys.
   *
   * @param source - Record (`process.env`, Workers `env`) or lookup function.
   * @returns The same builder, for chaining.
   * @example
   * ```ts
   * import { openai, pelen } from "@pelen/kit/ai";
   *
   * const router = pelen()
   *   .use(openai({ defaultModel: "gpt-6-luna" }))
   *   .env({ OPENAI_API_KEY: "sk-test-example" })
   *   .build();
   * ```
   */
  env(source: EnvSource): RouterBuilder;
  /**
   * Validates the collected config and creates the Router.
   * @returns A ready Router.
   * @throws {@link PelenError} with `code` `"configuration"` when the collected config is invalid.
   */
  build(): Router;
}

/**
 * Per-request Route selection and transport options shared by every {@link Router} call.
 *
 * @remarks
 * With neither `provider` nor `model`, the Router walks the Ladder. A `model` of the form
 * `provider/model` selects that Provider; a bare `model` must belong to exactly one Provider on
 * the deployment Ladder (by default Model, declared `models`, Allowlist, or the Model selected in
 * `ladder`), otherwise the request fails with `route_unresolved`.
 */
export interface RequestOptions {
  /**
   * Ordered Routes for this request, using Providers from the deployment Ladder.
   * @default undefined — uses the deployment Ladder and Provider defaults.
   */
  ladder?: RouteLadder;
  /**
   * Provider to route to.
   * @default undefined — chosen from `model`, or the Ladder when `model` is also unset.
   */
  provider?: ProviderId;
  /**
   * Model to request, optionally prefixed with `provider/`.
   * Editors suggest current Known Model IDs and accept custom models and fine-tunes.
   * @default undefined — the selected Provider's Model in `ladder`, or its `defaultModel`.
   */
  model?: ModelId;
  /**
   * Whether Fallback to other Ladder Routes is allowed; `true` re-enables it for a Pinned Route
   * and `false` pins a Ladder request to its first Route.
   * @default undefined — pinned when `provider` or `model` is set, otherwise Fallback is allowed.
   */
  fallback?: boolean;
  /**
   * Signal that aborts the request with `code` `"aborted"`.
   * @default undefined — only the Deadline bounds the request.
   */
  signal?: AbortSignal;
  /**
   * Request Deadline in milliseconds, covering every Attempt and the full stream.
   * @default undefined — the Router's {@link RouterConfig.timeoutMs}.
   */
  timeoutMs?: number;
  /**
   * Headers for this request, merged over Router and Provider headers.
   * @default undefined — no extra headers.
   */
  headers?: HeadersInit;
  /**
   * OpenCode Go Session for this request; ignored by other Providers.
   * @default undefined — the Provider's configured `session`, else the Router's default Session.
   */
  session?: string;
  /**
   * Prompt cache key forwarded to OpenAI-compatible Providers that support it.
   * @default undefined — no cache key is sent.
   */
  promptCacheKey?: string;
}

/**
 * Binary content supplied inline as base64 or by URL.
 */
export type BinarySource =
  | {
      type: "base64";
      /** Base64-encoded bytes without a `data:` prefix. */
      data: string;
    }
  | {
      type: "url";
      /** URL the Provider fetches the content from. */
      url: string;
    };

/**
 * One part of multimodal message content: text, an image or a file.
 */
export type ContentPart =
  | {
      type: "text";
      /** Text content. */
      text: string;
    }
  | {
      type: "image";
      /** Image bytes or URL. */
      source: BinarySource;
      /** Image MIME type, such as `image/png`. */
      mediaType?: string;
    }
  | {
      type: "file";
      /** File bytes or URL. */
      source: BinarySource;
      /** File MIME type, such as `application/pdf`. */
      mediaType: string;
      /** File name shown to the Model. */
      filename?: string;
    };

/**
 * Tool the Model may call, described by a JSON Schema.
 */
export interface ToolDefinition {
  /** Tool name the Model uses in tool calls. */
  name: string;
  /** Description that tells the Model when to call the tool. */
  description?: string;
  /** JSON Schema of the tool arguments. */
  inputSchema: JsonSchema;
  /** Whether to request strict schema adherence from Providers that support it. */
  strict?: boolean;
}

/**
 * Server-side replay metadata attached to a {@link ToolCall} emitted by Google Gemini.
 */
export interface GeminiToolCallMetadata {
  /** Opaque thought signature echoed when replaying a Gemini tool-call turn. */
  readonly thoughtSignature?: string;
  /** Wire-level function call ID returned by Gemini; omitted when {@link ToolCall.id} was synthesized locally. */
  readonly wireId?: string;
}

/**
 * Provider-specific server-side replay metadata attached to a {@link ToolCall}.
 */
export interface ToolCallProviderMetadata {
  /** Google Gemini tool-call replay metadata. */
  readonly gemini?: GeminiToolCallMetadata;
}

/**
 * Tool call emitted by the Model.
 */
export interface ToolCall {
  /** Call ID to echo in the matching `tool` message. */
  id: string;
  /** Name of the called tool. */
  name: string;
  /** Tool arguments as a JSON string, not yet parsed or validated. */
  arguments: string;
  /** Optional provider-specific metadata preserved for multi-turn tool replay. */
  readonly providerMetadata?: ToolCallProviderMetadata;
}

/**
 * Chat message sent to the Model.
 */
export type Message =
  | {
      /** System instruction or user turn. */
      role: "system" | "user";
      /** Text or multimodal content. */
      content: string | readonly ContentPart[];
    }
  | {
      /** Prior assistant turn. */
      role: "assistant";
      /** Text or multimodal content of the turn. */
      content?: string | readonly ContentPart[];
      /** Tool calls the assistant made in this turn. */
      toolCalls?: readonly ToolCall[];
    }
  | {
      /** Tool result turn. */
      role: "tool";
      /** {@link ToolCall.id} this result answers. */
      toolCallId: string;
      /** Tool output. */
      content: string | readonly ContentPart[];
      /** Whether the tool failed. */
      isError?: boolean;
    };

/**
 * Whether and which tool the Model must call: `auto`, `none`, `required`, or one named tool.
 */
export type ToolChoice = "auto" | "none" | "required" | {
  /** Name of the tool the Model must call. */
  name: string;
};

/**
 * Response format requested from the Model.
 *
 * @remarks The Anthropic Messages Transport rejects anything but `text` with `code`
 * `"unsupported_capability"`; use {@link Router.completeObject} for portable Structured Output.
 */
export type ResponseFormat =
  | { type: "text" }
  | { type: "json_object" }
  | {
      type: "json_schema";
      /** Schema name sent to the Provider. */
      name: string;
      /** JSON Schema the output must match. */
      schema: JsonSchema;
      /** Whether to request strict schema enforcement. */
      strict?: boolean;
    };

/**
 * Generation request for {@link Router.complete} and {@link Router.stream}.
 */
export interface CompletionRequest extends RequestOptions {
  /** Conversation sent to the Model. */
  messages: readonly Message[];
  /** Tools the Model may call. */
  tools?: readonly ToolDefinition[];
  /** Tool-calling constraint. */
  toolChoice?: ToolChoice;
  /** Requested response format. */
  responseFormat?: ResponseFormat;
  /** Maximum output tokens; the Anthropic Messages Transport sends 4096 when unset. */
  maxTokens?: number;
  /**
   * Sampling temperature. The OpenAI Chat Transport (OpenAI, OpenAI-compatible and OpenCode Go
   * `openai-chat` Models) drops it when {@link ModelCapabilities.temperature} disables it; the
   * Google Gemini Transport omits it when {@link ModelCapabilities.temperature} is `false`; the
   * Anthropic Messages Transport (Anthropic and OpenCode Go `anthropic-messages` Models) always
   * sends it, and a custom {@link Transport} receives it unchanged.
   */
  temperature?: number;
  /**
   * Reasoning handling: `preserve` (default) keeps text as sent and reports dedicated reasoning;
   * `strip` removes inline `<think>` blocks and drops reasoning text.
   */
  reasoning?: "preserve" | "strip";
}

/**
 * Token counts reported by the Provider for one completion.
 */
export interface Usage {
  /** Prompt tokens. */
  inputTokens?: number;
  /** Generated tokens (for Google Gemini, includes `reasoningTokens` billed at the output rate). */
  outputTokens?: number;
  /** Total tokens. */
  totalTokens?: number;
  /** Prompt tokens served from the Provider's prompt cache. */
  cachedInputTokens?: number;
  /** Prompt tokens written to the Provider's prompt cache. */
  cacheWriteInputTokens?: number;
  /** Tokens spent on reasoning, when reported separately. */
  reasoningTokens?: number;
}

/**
 * Why the Model stopped generating.
 */
export type FinishReason = "stop" | "length" | "tool_calls" | "content_filter" | "unknown";

/**
 * Result of {@link Router.complete}.
 */
export interface Completion {
  /** Route that produced the completion. */
  route: Route;
  /** Generated text. */
  text: string;
  /** Dedicated reasoning text, when the Provider returns it and `reasoning` is `preserve`. */
  reasoning?: string;
  /** Tool calls the Model made. */
  toolCalls: readonly ToolCall[];
  /** Why generation stopped. */
  finishReason: FinishReason;
  /** Token usage, when reported. */
  usage?: Usage;
}

/**
 * Event yielded by {@link Router.stream} and {@link Transport.stream}.
 *
 * @remarks A stream yields `start`, then deltas and tool calls, and ends with `finish`.
 */
export type StreamEvent =
  | {
      type: "start";
      /** Route that serves the stream. */
      route: Route;
    }
  | {
      type: "text-delta";
      /** Next chunk of generated text. */
      text: string;
    }
  | {
      type: "reasoning-delta";
      /** Next chunk of reasoning text. */
      text: string;
    }
  | {
      type: "reasoning-activity";
      /** Whether the Model is currently reasoning. */
      active: boolean;
    }
  | {
      type: "tool-call-delta";
      /** Index of the tool call being assembled. */
      index: number;
      /** Tool call ID, when first known. */
      id?: string;
      /** Tool name, when first known. */
      name?: string;
      /** Next chunk of the JSON arguments string. */
      argumentsDelta?: string;
    }
  | {
      type: "tool-call";
      /** Fully assembled tool call. */
      toolCall: ToolCall;
    }
  | {
      type: "finish";
      /** Route that served the stream. */
      route: Route;
      /** Why generation stopped. */
      reason: FinishReason;
      /** Token usage, when reported. */
      usage?: Usage;
    };

/**
 * Structured Mode used to elicit Structured Output: native `json_schema`, `json_object`, or
 * prompt-guided `prompt` extraction.
 */
export type StructuredMode = "json_schema" | "json_object" | "prompt";

/**
 * Schema and validator for Structured Output.
 *
 * @typeParam T - Validated value type.
 */
export interface StructuredSchema<T> {
  /** Schema name sent with native `json_schema` requests. */
  name: string;
  /** JSON Schema the output must match. */
  jsonSchema: JsonSchema;
  /**
   * Validates the parsed JSON and returns the typed value; throw (or reject) to reject the output.
   * @param value - Parsed JSON output.
   * @returns The validated value.
   */
  validate(value: unknown): T | Promise<T>;
}

/**
 * Request for {@link Router.completeObject}.
 *
 * @typeParam T - Validated value type.
 */
export interface StructuredRequest<T>
  extends Omit<CompletionRequest, "responseFormat" | "tools" | "toolChoice"> {
  /** Schema and validator for the output. */
  schema: StructuredSchema<T>;
  /**
   * Structured Modes to try per Route, in order; a mode the Route rejects as unsupported is
   * remembered and skipped next time. Defaults to `["json_schema", "json_object", "prompt"]`.
   */
  modes?: readonly StructuredMode[];
}

/**
 * Result of {@link Router.completeObject}.
 *
 * @typeParam T - Validated value type.
 */
export interface StructuredCompletion<T> {
  /** Validated value. */
  value: T;
  /** Structured Mode that produced the value. */
  mode: StructuredMode;
  /** Underlying completion. */
  completion: Completion;
}

/**
 * Quota-aware LLM Router that walks Routes with Fallback, Retries and Cooldowns.
 *
 * @remarks Create one with {@link pelen} or {@link createRouter}. Resolve credentials on the server.
 * The default OpenCode Go Session uses Web Crypto.
 */
export interface Router {
  /**
   * Generates a completion, falling back along the Ladder when allowed.
   * @param request - Messages, tools and routing options.
   * @returns Resolves to the completion of the first successful Route.
   * @throws {@link ModelNotAllowedError} Rejects when a Model requested with `provider` or a
   * `provider/` prefix, or a bare ID found in a Provider's `models`, is outside that Provider's
   * Allowlist.
   * @throws {@link RoutesExhaustedError} Rejects when every Route was skipped or failed with a
   * Fallback-eligible error, or `policy.maxAttempts` was reached.
   * @throws {@link PelenError} Rejects when the request fails without Fallback, with `code`
   * `"invalid_request"` when `ladder` is invalid or `timeoutMs` is not a positive finite number,
   * `"route_unresolved"` when `provider` is unknown or `model` matches no single Provider, `"auth"` when the Pinned Route's
   * Provider is not configured, `"aborted"` when `signal` aborts, `"timeout"` when the request
   * Deadline elapses, or the Transport error's `code` when that error is not Fallback-eligible.
   */
  complete(request: CompletionRequest): Promise<Completion>;
  /**
   * Streams a completion; Fallback happens only before the first event is yielded.
   * @param request - Messages, tools and routing options.
   * @returns An async iterable of stream events ending with `finish`.
   * @throws {@link ModelNotAllowedError} Rejects when a Model requested with `provider` or a
   * `provider/` prefix, or a bare ID found in a Provider's `models`, is outside that Provider's
   * Allowlist.
   * @throws {@link RoutesExhaustedError} Rejects when every Route was skipped or failed with a
   * Fallback-eligible error before the first event, or `policy.maxAttempts` was reached.
   * @throws {@link PelenError} Rejects when the stream fails without Fallback, with `code`
   * `"invalid_request"` when `ladder` is invalid or `timeoutMs` is not a positive finite number,
   * `"route_unresolved"` when `provider` is unknown or `model` matches no single Provider, `"auth"` when the Pinned Route's
   * Provider is not configured, `"aborted"` when `signal` aborts, `"timeout"` when the request
   * Deadline elapses, or the Transport error's `code` when that error is not Fallback-eligible or
   * the stream breaks after the first event.
   */
  stream(request: CompletionRequest): AsyncIterable<StreamEvent>;
  /**
   * Generates Structured Output validated against a schema, trying each Structured Mode in turn.
   * The schema determines the validated value type `T`.
   * @param request - Messages, schema and routing options.
   * @returns Resolves to the validated value, the mode used and the completion.
   * @throws {@link ModelNotAllowedError} Rejects when a Model requested with `provider` or a
   * `provider/` prefix, or a bare ID found in a Provider's `models`, is outside that Provider's
   * Allowlist.
   * @throws {@link RoutesExhaustedError} Rejects when every Route was skipped or failed with a
   * Fallback-eligible error, or `policy.maxAttempts` was reached.
   * @throws {@link PelenError} Rejects when the request fails without Fallback, with `code`
   * `"invalid_output"` when the output is not valid JSON or fails `schema.validate`,
   * `"invalid_request"` when `ladder` is invalid, `modes` is empty or contains an unknown mode,
   * `timeoutMs` is not a positive finite number, or the Transport rejects the request as invalid, `"route_unresolved"`
   * when `provider` is unknown or `model` matches no single Provider, `"auth"` when the Pinned
   * Route's Provider is not configured, `"aborted"` when `signal` aborts, `"timeout"` when the
   * request Deadline elapses, `"unsupported_capability"` when the Route supports none of the
   * requested Structured Modes, or the Transport error's `code` when that error is not
   * Fallback-eligible.
   */
  completeObject<T>(request: StructuredRequest<T>): Promise<StructuredCompletion<T>>;
  /**
   * Lists the Catalog of known Models.
   * @param options - Provider filter, live refresh and Deadline.
   * @returns Resolves to the Catalog.
   * @throws {@link PelenError} Rejects when the listing fails, with `code` `"invalid_request"` when
   * `timeoutMs` is not a positive finite number, `"aborted"` when `signal` aborts, or `"timeout"`
   * when the listing Deadline elapses.
   */
  listModels(options?: CatalogOptions): Promise<Catalog>;
  /** Route Ladder validation and Eligible Model discovery, when implemented by the Router. */
  readonly ladderSettings?: RouterLadderSettings;
  /**
   * Reports configuration, health, Cooldowns, usage and Provider Rate Limits for every Provider.
   * @param options - Route Ladder, health probing and Deadline.
   * @returns Resolves to the Router status.
   * @throws {@link PelenError} Rejects when the status check fails, with `code` `"invalid_request"`
   * when `ladder` is invalid or `timeoutMs` is not a positive finite number, `"aborted"` when `signal` aborts, or
   * `"timeout"` when the status Deadline elapses.
   */
  status(options?: StatusOptions): Promise<RouterStatus>;
}

/**
 * Single-Route request handed to a {@link Transport}.
 */
export interface TransportRequest {
  /** Route to execute. */
  readonly route: Route;
  /** Request to send; `session` is present only for OpenCode Go. */
  readonly request: Readonly<CompletionRequest>;
  /** Attempt Deadline signal; abort the Provider call when it fires. */
  readonly signal: AbortSignal;
  /** Merged Router, Provider and request headers, lower-cased, without reserved auth headers. */
  readonly headers: Readonly<Record<string, string>>;
}

/**
 * Module boundary that executes one Route against a Provider and normalizes its results.
 *
 * @remarks Throw {@link PelenError} with a precise `code` so the Router can Retry, set Cooldowns
 * or fall back; any other error is treated as `internal`.
 */
export interface Transport {
  /**
   * Executes a request and returns the full completion.
   * @param request - Route, request, signal and headers.
   * @returns Resolves to the completion.
   */
  complete(request: TransportRequest): Promise<Completion>;
  /**
   * Executes a request as a stream of events.
   * @param request - Route, request, signal and headers.
   * @returns An async iterable of stream events.
   */
  stream(request: TransportRequest): AsyncIterable<StreamEvent>;
  /**
   * Lists the Provider's live Models for {@link CatalogOptions.refresh}.
   * @param options - Abort signal.
   * @returns Resolves to the discovered Models.
   */
  listModels?(options: { signal: AbortSignal }): Promise<readonly ModelDefinition[]>;
  /**
   * Checks Provider health for {@link StatusOptions.probe}.
   * @param options - Abort signal.
   * @returns Resolves to the health state.
   */
  probe?(options: { signal: AbortSignal }): Promise<"ready" | "unreachable" | "unknown">;
}
