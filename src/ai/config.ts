import type { EnvSource } from "./env.js";
import { PelenError } from "./errors.js";
import type {
  Clock,
  CooldownStore,
  ModelDefinition,
  ModelMatcher,
  OpenCodeGoProtocol,
  ProviderConfig,
  ProviderId,
  RouterConfig,
  RouterHooks,
  RoutingPolicy,
} from "./types.js";
import type {
  BudgetPolicy,
  ModelPricing,
  ProviderPricingTable,
  UsageLedger,
} from "./usage/types.js";

const DEFAULT_TIMEOUT_MS = 30_000;

const RESERVED_HEADERS = new Set([
  "authorization",
  "x-api-key",
  "x-goog-api-key",
  "x-opencode-session",
]);

export const DEFAULT_ROUTING_POLICY: RoutingPolicy = {
  fallbackOn: ["rate_limited", "provider_unavailable", "timeout"],
  cooldownOn: ["rate_limited", "provider_unavailable"],
  defaultCooldownMs: 60_000,
  maxCooldownMs: 86_400_000,
  maxAttempts: 8,
  retry: {
    maxRetries: 0,
    baseDelayMs: 250,
    maxDelayMs: 2_000,
  },
};

/** The default Router time source: wall-clock `Date.now()`; retry backoff falls back to `setTimeout`. */
export const SYSTEM_CLOCK: Clock = Object.freeze({ now: (): number => Date.now() });

export type NormalizedProviderConfig<T extends ProviderConfig = ProviderConfig> =
  T extends ProviderConfig
    ? Omit<T, "id" | "headers"> & {
        readonly id: ProviderId;
        readonly headers: Readonly<Record<string, string>>;
      }
    : never;

export interface NormalizedRouterConfig {
  readonly providers: readonly NormalizedProviderConfig[];
  readonly ladder: readonly ProviderId[];
  readonly policy: RoutingPolicy;
  readonly timeoutMs: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly cooldowns?: CooldownStore;
  readonly usage?: UsageLedger;
  readonly pricing?: ProviderPricingTable;
  readonly budget?: BudgetPolicy;
  readonly hooks?: RouterHooks;
  readonly clock: Clock;
  readonly env?: EnvSource;
}

function wildcardToRegExp(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`);
}

export function matchesModel(model: string, allow?: readonly ModelMatcher[]): boolean {
  if (allow === undefined) {
    return true;
  }

  if (allow.length === 0) {
    return false;
  }

  for (const matcher of allow) {
    if (typeof matcher === "string") {
      if (matcher.includes("*")) {
        if (wildcardToRegExp(matcher).test(model)) {
          return true;
        }
      } else if (matcher === model) {
        return true;
      }
      continue;
    }

    if (matcher instanceof RegExp) {
      if (matcher.global || matcher.sticky) {
        const copy = new RegExp(matcher.source, matcher.flags);
        copy.lastIndex = 0;
        if (copy.test(model)) {
          return true;
        }
      } else if (matcher.test(model)) {
        return true;
      }
      continue;
    }

    if (matcher(model)) {
      return true;
    }
  }

  return false;
}

export function providerId(config: ProviderConfig): ProviderId {
  return config.id ?? config.kind;
}

function setHeaderEntry(result: Record<string, string>, rawKey: string, value: string): void {
  const key = rawKey.trim().toLowerCase();
  if (key.length === 0 || RESERVED_HEADERS.has(key) || key === "__proto__") {
    return;
  }
  Object.defineProperty(result, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

export function mergeHeaders(...sources: (HeadersInit | undefined)[]): Record<string, string> {
  const result: Record<string, string> = {};

  for (const source of sources) {
    if (source === undefined) {
      continue;
    }

    if (source instanceof Headers) {
      source.forEach((value, key) => {
        setHeaderEntry(result, key, value);
      });
      continue;
    }

    if (Array.isArray(source)) {
      for (const entry of source) {
        const [key, value] = entry;
        setHeaderEntry(result, key, value);
      }
      continue;
    }

    for (const [key, value] of Object.entries(source)) {
      setHeaderEntry(result, key, value);
    }
  }

  return result;
}

function snapshotHeadersInit(headers: HeadersInit): HeadersInit {
  if (headers instanceof Headers) {
    return new Headers(headers);
  }
  if (Array.isArray(headers)) {
    return headers.map(([key, value]): [string, string] => [key, value]);
  }
  return { ...headers };
}

function snapshotModelDefinition(model: ModelDefinition): ModelDefinition {
  const copy: ModelDefinition = { ...model };
  if (model.capabilities !== undefined) {
    copy.capabilities = { ...model.capabilities };
  }
  return copy;
}

function snapshotProvider(provider: ProviderConfig): ProviderConfig {
  const base: ProviderConfig = { ...provider };

  if (provider.allow !== undefined) {
    base.allow = [...provider.allow];
  }
  if (provider.headers !== undefined) {
    base.headers = snapshotHeadersInit(provider.headers);
  }
  if (provider.models !== undefined) {
    base.models = provider.models.map(snapshotModelDefinition);
  }
  if (provider.kind === "opencode-go" && provider.protocols !== undefined) {
    (base as Extract<ProviderConfig, { kind: "opencode-go" }>).protocols = {
      ...provider.protocols,
    };
  }

  return base;
}

function snapshotPolicy(policy: Partial<RoutingPolicy>): Partial<RoutingPolicy> {
  const copy: Partial<RoutingPolicy> = { ...policy };

  if (policy.fallbackOn !== undefined) {
    copy.fallbackOn = [...policy.fallbackOn];
  }
  if (policy.cooldownOn !== undefined) {
    copy.cooldownOn = [...policy.cooldownOn];
  }
  if (policy.retry !== undefined) {
    copy.retry = { ...policy.retry };
  }

  return copy;
}

function snapshotPricing(pricing: ProviderPricingTable): ProviderPricingTable {
  const copy: Record<string, ModelPricing> = {};
  for (const [model, entry] of Object.entries(pricing)) {
    if (model === "__proto__") {
      continue;
    }
    Object.defineProperty(copy, model, {
      value: { ...entry },
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return copy;
}

function snapshotBudget(budget: BudgetPolicy): BudgetPolicy {
  const copy: {
    providerCapsUsd?: Record<ProviderId, number>;
    totalCapUsd?: number;
    mode?: BudgetPolicy["mode"];
  } = {};
  if (budget.providerCapsUsd !== undefined) {
    const caps: Record<ProviderId, number> = {};
    for (const [id, cap] of Object.entries(budget.providerCapsUsd)) {
      if (id === "__proto__") {
        continue;
      }
      Object.defineProperty(caps, id, {
        value: cap,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    copy.providerCapsUsd = caps;
  }
  if (budget.totalCapUsd !== undefined) {
    copy.totalCapUsd = budget.totalCapUsd;
  }
  if (budget.mode !== undefined) {
    copy.mode = budget.mode;
  }
  return copy;
}

export function snapshotConfig(config: RouterConfig): RouterConfig {
  const snapshot: RouterConfig = {
    providers: config.providers.map(snapshotProvider),
  };

  if (config.fallback !== undefined) {
    snapshot.fallback = [...config.fallback];
  }
  if (config.policy !== undefined) {
    snapshot.policy = snapshotPolicy(config.policy);
  }
  if (config.cooldowns !== undefined) {
    snapshot.cooldowns = config.cooldowns;
  }
  if (config.usage !== undefined) {
    snapshot.usage = config.usage;
  }
  if (config.pricing !== undefined) {
    snapshot.pricing = snapshotPricing(config.pricing);
  }
  if (config.budget !== undefined) {
    snapshot.budget = snapshotBudget(config.budget);
  }
  if (config.timeoutMs !== undefined) {
    snapshot.timeoutMs = config.timeoutMs;
  }
  if (config.headers !== undefined) {
    snapshot.headers = snapshotHeadersInit(config.headers);
  }
  if (config.hooks !== undefined) {
    snapshot.hooks = config.hooks;
  }
  if (config.clock !== undefined) {
    snapshot.clock = config.clock;
  }
  if (config.env !== undefined) {
    // Kept by reference so rotated bindings (Workers `env`) are seen.
    snapshot.env = config.env;
  }

  return snapshot;
}

function assertPositiveFinite(value: number): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new PelenError("configuration");
  }
}

function assertNonNegativeFinite(value: number): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new PelenError("configuration");
  }
}

function isOpenCodeGoProtocol(value: unknown): value is OpenCodeGoProtocol {
  return value === "openai-chat" || value === "anthropic-messages";
}

function assertValidHttpBaseURL(baseURL: unknown): void {
  if (typeof baseURL !== "string") {
    throw new PelenError("configuration");
  }
  const trimmed = baseURL.trim();
  if (trimmed.length === 0 || trimmed.includes("?") || trimmed.includes("#")) {
    throw new PelenError("configuration");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new PelenError("configuration");
  }
  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    parsed.username.length > 0 ||
    parsed.password.length > 0 ||
    parsed.search.length > 0 ||
    parsed.hash.length > 0
  ) {
    throw new PelenError("configuration");
  }
}

function normalizePolicy(partial?: Partial<RoutingPolicy>): RoutingPolicy {
  const policy: RoutingPolicy = {
    fallbackOn:
      partial?.fallbackOn !== undefined
        ? [...partial.fallbackOn]
        : [...DEFAULT_ROUTING_POLICY.fallbackOn],
    cooldownOn:
      partial?.cooldownOn !== undefined
        ? [...partial.cooldownOn]
        : [...DEFAULT_ROUTING_POLICY.cooldownOn],
    defaultCooldownMs: partial?.defaultCooldownMs ?? Math.min(
      DEFAULT_ROUTING_POLICY.defaultCooldownMs,
      partial?.maxCooldownMs ?? DEFAULT_ROUTING_POLICY.maxCooldownMs,
    ),
    maxCooldownMs: partial?.maxCooldownMs ?? DEFAULT_ROUTING_POLICY.maxCooldownMs,
    maxAttempts: partial?.maxAttempts ?? DEFAULT_ROUTING_POLICY.maxAttempts,
    retry: {
      maxRetries: partial?.retry?.maxRetries ?? DEFAULT_ROUTING_POLICY.retry.maxRetries,
      baseDelayMs: partial?.retry?.baseDelayMs ?? DEFAULT_ROUTING_POLICY.retry.baseDelayMs,
      maxDelayMs: partial?.retry?.maxDelayMs ?? DEFAULT_ROUTING_POLICY.retry.maxDelayMs,
    },
  };

  if (!Number.isInteger(policy.maxAttempts) || policy.maxAttempts <= 0) {
    throw new PelenError("configuration");
  }

  assertNonNegativeFinite(policy.defaultCooldownMs);
  assertPositiveFinite(policy.maxCooldownMs);
  if (policy.defaultCooldownMs > policy.maxCooldownMs) {
    throw new PelenError("configuration");
  }

  if (!Number.isInteger(policy.retry.maxRetries) || policy.retry.maxRetries < 0) {
    throw new PelenError("configuration");
  }

  assertNonNegativeFinite(policy.retry.baseDelayMs);
  assertNonNegativeFinite(policy.retry.maxDelayMs);
  if (policy.retry.baseDelayMs > policy.retry.maxDelayMs) {
    throw new PelenError("configuration");
  }

  return policy;
}

const AUTH_FILE_MIGRATION_HINT =
  'OpenCodeGoConfig.authFile was removed; use credentialSource: openCodeAuthFile({ path }) from "@pelen/kit/ai/fs"';

export function normalizeConfig(config: RouterConfig): NormalizedRouterConfig {
  const snapshot = snapshotConfig(config);

  if (snapshot.providers.length === 0) {
    throw new PelenError("configuration");
  }

  const timeoutMs = snapshot.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  assertPositiveFinite(timeoutMs);

  const policy = normalizePolicy(snapshot.policy);

  const seenIds = new Set<ProviderId>();
  const normalizedProviders: NormalizedProviderConfig[] = [];

  for (const provider of snapshot.providers) {
    const id = providerId(provider);
    if (typeof id !== "string" || id.trim().length === 0 || seenIds.has(id)) {
      throw new PelenError("configuration");
    }
    seenIds.add(id);

    // Removed in 0.x: the core never reads files. The hint is static and never echoes the path.
    if (provider.kind === "opencode-go" && (provider as { authFile?: unknown }).authFile !== undefined) {
      throw new PelenError("configuration", { hint: AUTH_FILE_MIGRATION_HINT });
    }

    if (provider.kind === "opencode-go") {
      if (provider.protocols !== undefined) {
        for (const protocol of Object.values(provider.protocols)) {
          if (!isOpenCodeGoProtocol(protocol)) {
            throw new PelenError("configuration");
          }
        }
      }
      if (provider.models !== undefined) {
        for (const model of provider.models) {
          if (model.protocol !== undefined && !isOpenCodeGoProtocol(model.protocol)) {
            throw new PelenError("configuration");
          }
        }
      }
    }

    if (typeof provider.defaultModel !== "string" || provider.defaultModel.trim().length === 0) {
      throw new PelenError("configuration");
    }

    if (!matchesModel(provider.defaultModel, provider.allow)) {
      throw new PelenError("configuration");
    }

    if (provider.timeoutMs !== undefined) {
      assertPositiveFinite(provider.timeoutMs);
    }

    if (
      provider.kind === "openai-compatible" &&
      (typeof provider.baseURL !== "string" || provider.baseURL.trim().length === 0)
    ) {
      throw new PelenError("configuration");
    }

    if (provider.kind === "gemini") {
      if (provider.baseURL !== undefined) {
        assertValidHttpBaseURL(provider.baseURL);
      }
      if (provider.models !== undefined) {
        for (const model of provider.models) {
          if (model.protocol !== undefined && model.protocol !== "google-gemini") {
            throw new PelenError("configuration");
          }
        }
      }
    }

    normalizedProviders.push({
      ...provider,
      id,
      headers: mergeHeaders(provider.headers),
    } as NormalizedProviderConfig);
  }

  let ladder: ProviderId[];
  if (snapshot.fallback !== undefined) {
    if (snapshot.fallback.length === 0) {
      throw new PelenError("configuration");
    }
    const ladderSeen = new Set<ProviderId>();
    ladder = [];
    for (const id of snapshot.fallback) {
      if (!seenIds.has(id) || ladderSeen.has(id)) {
        throw new PelenError("configuration");
      }
      ladderSeen.add(id);
      ladder.push(id);
    }
  } else {
    ladder = normalizedProviders.map((provider) => provider.id);
  }

  if (snapshot.pricing !== undefined) {
    for (const entry of Object.values(snapshot.pricing)) {
      assertNonNegativeFinite(entry.inputPerMillionUsd);
      assertNonNegativeFinite(entry.outputPerMillionUsd);
      if (entry.cachedInputPerMillionUsd !== undefined) {
        assertNonNegativeFinite(entry.cachedInputPerMillionUsd);
      }
    }
  }

  if (snapshot.budget !== undefined) {
    if (
      snapshot.budget.mode !== undefined &&
      snapshot.budget.mode !== "warn" &&
      snapshot.budget.mode !== "enforce"
    ) {
      throw new PelenError("configuration");
    }
    if (snapshot.budget.totalCapUsd !== undefined) {
      assertNonNegativeFinite(snapshot.budget.totalCapUsd);
    }
    if (snapshot.budget.providerCapsUsd !== undefined) {
      for (const cap of Object.values(snapshot.budget.providerCapsUsd)) {
        assertNonNegativeFinite(cap);
      }
    }
  }

  const clock = snapshot.clock === undefined ? SYSTEM_CLOCK : snapshot.clock;
  if (
    typeof clock !== "object" ||
    clock === null ||
    typeof clock.now !== "function" ||
    (clock.sleep !== undefined && typeof clock.sleep !== "function")
  ) {
    throw new PelenError("configuration");
  }

  const normalized: NormalizedRouterConfig = {
    providers: normalizedProviders,
    ladder,
    policy,
    timeoutMs,
    headers: mergeHeaders(snapshot.headers),
    clock,
    ...(snapshot.cooldowns !== undefined ? { cooldowns: snapshot.cooldowns } : {}),
    ...(snapshot.usage !== undefined ? { usage: snapshot.usage } : {}),
    ...(snapshot.pricing !== undefined ? { pricing: snapshot.pricing } : {}),
    ...(snapshot.budget !== undefined ? { budget: snapshot.budget } : {}),
    ...(snapshot.hooks !== undefined ? { hooks: snapshot.hooks } : {}),
    ...(snapshot.env !== undefined ? { env: snapshot.env } : {}),
  };

  return normalized;
}
