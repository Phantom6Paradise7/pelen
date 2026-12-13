import { matchesModel, mergeHeaders, normalizeConfig } from "../config.js";
import type { NormalizedRouterConfig, NormalizedProviderConfig } from "../config.js";
import { memoryCooldownStore } from "../cooldowns/memory.js";
import {
  isNonResponseFormatCapabilityError,
  PelenError,
  markNonResponseFormatCapabilityError,
  ModelNotAllowedError,
  RoutesExhaustedError,
} from "../errors.js";
import { describeMissingCredential } from "../providers/credentials.js";
import { createRuntimeProvider } from "../providers/index.js";
import type { RuntimeProvider } from "../providers/index.js";
import { buildCatalog } from "../catalog.js";
import { createModelDiscovery } from "../discovery.js";
import { buildStatus } from "../status.js";
import { completeStructured } from "../structured/structured.js";
import type { StructuredCapabilityMemo } from "../structured/structured.js";
import type { ProviderRateLimits } from "../transports/rate-limits.js";
import type {
  AttemptFailure, Clock, Completion, CompletionRequest, Cooldown, CooldownStore, ErrorCode, FallbackEvent,
  ProviderId, RequestOptions, Route, Router, RouterConfig, RouterEvent, RouterHooks, StreamEvent,
  Transport, TransportRequest, Usage,
} from "../types.js";
import { normalizeUsageAttribution } from "../usage/attribution.js";
import {
  DEFAULT_MODEL_PRICING,
  evaluateProviderBudget,
  memoryUsageLedger,
  resolveUsageCostUsd,
} from "../usage/index.js";
import { createRouterUsage } from "../usage/reporting.js";
import type { ProviderPricingTable, UsageAttribution, UsageLedger } from "../usage/index.js";
import { cancellable, checkDeadline, createAttemptDeadline, requestDeadline } from "./deadline.js";
import type { Deadline } from "./deadline.js";
import { selectRoutes, validateLadder } from "./selection.js";

type SkipReason = "unconfigured" | "cooldown" | "budget";
type TransitionReason = ErrorCode | SkipReason;

class CooldownSkip {}

function safeRoute(route: Route): Route {
  return new PelenError("internal", { route }).route!;
}

function safeCooldown(cooldown: Cooldown): Cooldown {
  return { key: safeRoute({ provider: cooldown.key, model: "" }).provider,
    provider: safeRoute({ provider: cooldown.provider, model: "" }).provider,
    until: cooldown.until, reason: cooldown.reason };
}

function notify<T>(
  hooks: RouterHooks | undefined,
  invoke: (target: RouterHooks, event: T) => unknown,
  event: T,
): void {
  if (!hooks) return;
  try {
    Promise.resolve(invoke(hooks, structuredClone(event))).catch(() => {});
  } catch {
    // Observability must not interfere with routing.
  }
}

function cooldownReason(code: ErrorCode): code is Cooldown["reason"] {
  return code === "rate_limited" || code === "provider_unavailable" || code === "timeout";
}

function active(entry: Cooldown | undefined, now: number): entry is Cooldown {
  return entry !== undefined && Number.isFinite(entry.until) && entry.until > now;
}

function longer(a: Cooldown | undefined, b: Cooldown | undefined, now: number): Cooldown | undefined {
  if (!active(a, now)) return active(b, now) ? b : undefined;
  return active(b, now) && b.until > a.until ? b : a;
}

function wellFormed(entry: unknown): entry is Cooldown {
  return typeof entry === "object" && entry !== null && typeof (entry as { key?: unknown }).key === "string";
}

function protectedStore(external: CooldownStore, emit: (event: RouterEvent) => void, clock: Clock): CooldownStore {
  const local = memoryCooldownStore({ now: () => clock.now() });
  return {
    async get(key) {
      let stored: Cooldown | undefined;
      try { stored = await external.get(key); } catch { emit({ type: "cooldown-store-error", operation: "get" }); }
      return longer(await local.get(key), stored, clock.now());
    },
    async set(entry) {
      await local.set(entry);
      try { await external.set(entry); } catch { emit({ type: "cooldown-store-error", operation: "set" }); }
    },
    async list() {
      let stored: readonly Cooldown[] = [];
      try {
        const listed: readonly unknown[] = [...await external.list()];
        stored = listed.filter(wellFormed);
        if (stored.length !== listed.length) emit({ type: "cooldown-store-error", operation: "list" });
      } catch { emit({ type: "cooldown-store-error", operation: "list" }); }
      const remembered = await local.list();
      const now = clock.now();
      const entries = new Map<string, Cooldown>();
      for (const entry of [...stored, ...remembered]) {
        const merged = longer(entries.get(entry.key), entry, now);
        if (merged !== undefined) entries.set(entry.key, merged);
      }
      return [...entries.values()];
    },
  };
}

interface Candidate {
  route: Route;
  provider: NormalizedProviderConfig;
  runtime: RuntimeProvider;
  key: string;
}

interface Attempt {
  transport: Transport;
  request: TransportRequest;
}

class RequestRun {
  readonly deadline: Deadline;
  private readonly selection: ReturnType<typeof selectRoutes>;
  private readonly attribution: UsageAttribution | undefined;
  private readonly attempts: AttemptFailure[] = [];
  private count = 0;
  private reason: TransitionReason = "unconfigured";

  constructor(
    private readonly config: NormalizedRouterConfig,
    private readonly runtimes: ReadonlyMap<string, RuntimeProvider>,
    private readonly cooldowns: CooldownStore,
    private readonly options: RequestOptions,
    private readonly emit: (event: RouterEvent) => void,
    private readonly fallback: (event: FallbackEvent) => void,
    private readonly isBudgetBlocked: (provider: ProviderId) => Promise<boolean>,
    private readonly recordUsage: (
      route: Route,
      usage: Usage | undefined,
      attribution: UsageAttribution | undefined,
    ) => Promise<void>,
  ) {
    this.selection = selectRoutes(config, options);
    this.attribution = normalizeUsageAttribution(options.attribution);
    this.deadline = requestDeadline(options.timeoutMs ?? config.timeoutMs, options.signal);
  }

  dispose(): void { this.deadline.dispose(); }

  private check(route?: Route): void { checkDeadline(this.deadline, this.options.signal, route); }

  private async bounded<T>(operation: () => Promise<T>): Promise<T> {
    try {
      const result = await cancellable(operation, this.deadline.signal);
      this.check();
      return result;
    } catch (error) {
      this.check();
      throw error;
    }
  }

  private skip(route: Route, reason: SkipReason): void {
    this.reason = reason;
    this.attempts.push({ route, outcome: "skipped", reason });
    this.emit({ type: "route-skipped", route: safeRoute(route), reason });
  }

  async *candidates(): AsyncGenerator<Candidate> {
    let previous: Route | undefined;
    for (const route of this.selection.routes) {
      this.check(route);
      if (this.count >= this.config.policy.maxAttempts) break;
      const provider = this.config.providers.find(entry => entry.id === route.provider)!;
      if (!matchesModel(route.model, provider.allow)) throw new ModelNotAllowedError(route);
      if (previous) this.fallback({ from: safeRoute(previous), to: safeRoute(route), reason: this.reason });
      previous = route;
      const runtime = this.runtimes.get(route.provider)!;
      if (!await this.bounded(() => runtime.isConfigured())) {
        this.skip(route, "unconfigured");
        if (this.selection.pinned) {
          const env = this.config.env;
          throw new PelenError("auth", {
            route,
            hint: describeMissingCredential(runtime.config, env !== undefined ? { env } : undefined),
          });
        }
        continue;
      }
      const key = provider.quotaScope?.(route) ?? route.provider;
      if (await this.bounded(() => this.cooldowns.get(key))) {
        this.skip(route, "cooldown");
        continue;
      }
      if (await this.bounded(() => this.isBudgetBlocked(route.provider))) {
        this.skip(route, "budget");
        continue;
      }
      yield { route, provider, runtime, key };
    }
    throw new RoutesExhaustedError(this.attempts);
  }

  async failure(candidate: Candidate, error: unknown, deadline: Deadline): Promise<PelenError> {
    const { route, key } = candidate;
    const normalized = this.options.signal?.aborted
      ? new PelenError("aborted", { route })
      : deadline.remainingMs() <= 0 || this.deadline.remainingMs() <= 0
        ? new PelenError("timeout", { route })
        : error instanceof PelenError
          ? new PelenError(error.code, { route, status: error.status, retryAfterMs: error.retryAfterMs, hint: error.hint })
          : new PelenError("internal", { route });
    if (normalized.code === "unsupported_capability" && isNonResponseFormatCapabilityError(error)) {
      markNonResponseFormatCapabilityError(normalized);
    }
    this.reason = normalized.code;
    this.attempts.push({ route, outcome: "failed", code: normalized.code });
    this.emit({ type: "attempt-failed", route: safeRoute(route), code: normalized.code });
    if (cooldownReason(normalized.code) && this.config.policy.cooldownOn.includes(normalized.code) && this.deadline.remainingMs() > 0) {
      const hint = normalized.retryAfterMs;
      const duration = Math.min(hint !== undefined && Number.isFinite(hint) && hint >= 0 ? hint : this.config.policy.defaultCooldownMs,
        this.config.policy.maxCooldownMs);
      if (duration > 0) {
        const cooldown: Cooldown = { key, provider: route.provider, until: this.config.clock.now() + duration, reason: normalized.code };
        await this.bounded(() => this.cooldowns.set(cooldown));
        this.emit({ type: "cooldown-set", cooldown: safeCooldown(cooldown) });
      }
    }
    this.check(route);
    return normalized;
  }

  canFallback(error: unknown, route?: Route): boolean {
    this.check(route);
    if (!(error instanceof PelenError) || error.code === "aborted" || error.code === "model_not_allowed" ||
      error.code === "routes_exhausted" || error.code === "invalid_output" ||
      !this.config.policy.fallbackOn.includes(error.code)) return false;
    this.reason = error.code;
    return true;
  }

  async retry(candidate: Candidate, error: PelenError, retries: number): Promise<boolean> {
    const policy = this.config.policy;
    if (retries >= policy.retry.maxRetries || this.count >= policy.maxAttempts || !cooldownReason(error.code)) return false;
    if (await this.bounded(() => this.cooldowns.get(candidate.key))) return false;
    const delay = Math.min(policy.retry.baseDelayMs * 2 ** retries, policy.retry.maxDelayMs, this.deadline.remainingMs());
    if (delay > 0) {
      const signal = this.deadline.signal;
      const clock = this.config.clock;
      await this.bounded(() => clock.sleep !== undefined ? clock.sleep(delay, signal) : new Promise<void>(resolve => {
        const done = (): void => {
          clearTimeout(timer);
          signal.removeEventListener("abort", done);
          resolve();
        };
        const timer = setTimeout(done, delay);
        signal.addEventListener("abort", done, { once: true });
      }));
    }
    this.check(candidate.route);
    return !await this.bounded(() => this.cooldowns.get(candidate.key));
  }

  async recheckCooldown(candidate: Candidate): Promise<void> {
    this.check(candidate.route);
    if (this.count >= this.config.policy.maxAttempts) throw new RoutesExhaustedError(this.attempts);
    if (await this.bounded(() => this.cooldowns.get(candidate.key))) {
      this.skip(candidate.route, "cooldown");
      throw new CooldownSkip();
    }
  }

  start(candidate: Candidate): Deadline {
    this.check(candidate.route);
    if (this.count >= this.config.policy.maxAttempts) throw new RoutesExhaustedError(this.attempts);
    const deadline = createAttemptDeadline(this.deadline, candidate.provider.timeoutMs);
    this.emit({ type: "attempt-start", route: safeRoute(candidate.route), attempt: ++this.count });
    return deadline;
  }

  async prepare(candidate: Candidate, request: CompletionRequest, signal: AbortSignal): Promise<Attempt> {
    const { route, provider, runtime } = candidate;
    const transport = await cancellable(() => runtime.transportFor(route, provider.kind === "opencode-go" ? { session: request.session } : undefined), signal);
    const headers = mergeHeaders(this.config.headers, provider.headers, request.headers);
    // The transport owns authentication, only OpenCode Go owns a session, and attribution is local-only.
    const { session, ...rest } = request;
    const scopedRequest = { ...rest, ...(provider.kind === "opencode-go" && session !== undefined ? { session } : {}), headers };
    delete scopedRequest.attribution;
    return { transport, request: { route, request: scopedRequest, signal, headers } };
  }

  async complete(candidate: Candidate, request: CompletionRequest): Promise<Completion> {
    for (let retries = 0; ; retries++) {
      const deadline = this.start(candidate);
      let failure: PelenError;
      try {
        const { transport, request: prepared } = await this.prepare(candidate, request, deadline.signal);
        const completion = await cancellable(() => transport.complete(prepared), deadline.signal);
        checkDeadline(deadline, this.options.signal, candidate.route);
        const result: Completion = { ...completion, route: candidate.route };
        await this.recordUsage(result.route, result.usage, this.attribution);
        return result;
      } catch (error) {
        failure = await this.failure(candidate, error, deadline);
      } finally {
        deadline.dispose();
      }
      if (!await this.retry(candidate, failure, retries)) throw failure;
    }
  }

  async *stream(candidate: Candidate, request: CompletionRequest): AsyncGenerator<StreamEvent> {
    for (let retries = 0; ; retries++) {
      const deadline = this.start(candidate);
      const controller = new AbortController();
      const signal = AbortSignal.any([deadline.signal, controller.signal]);
      let iterator: AsyncIterator<StreamEvent> | undefined;
      let committed = false;
      let failure: PelenError;
      let finished = false;
      let drained = false;
      let usageRecorded = false;
      try {
        const prepared = await this.prepare(candidate, request, signal);
        iterator = prepared.transport.stream(prepared.request)[Symbol.asyncIterator]();
        while (true) {
          const next = await cancellable(() => iterator!.next(), signal);
          checkDeadline(deadline, this.options.signal, candidate.route);
          if (next.done) {
            drained = true;
            finished = true;
            if (committed && !usageRecorded) {
              usageRecorded = true;
              await this.recordUsage(candidate.route, undefined, this.attribution);
            }
            return;
          }
          committed = true;
          if (next.value.type === "finish") {
            finished = true;
            usageRecorded = true;
            deadline.dispose();
            this.dispose();
            await this.recordUsage(candidate.route, next.value.usage, this.attribution);
            yield next.value;
            return;
          }
          yield next.value;
        }
      } catch (error) {
        failure = await this.failure(candidate, error, deadline);
        if (committed) throw failure;
      } finally {
        if (!finished) {
          controller.abort();
        }
        if (!drained) {
          // A non-cooperative iterator may never settle return(); do not wait indefinitely.
          try { Promise.resolve(iterator?.return?.()).catch(() => {}); } catch { /* cleanup */ }
        }
        deadline.dispose();
      }
      if (!await this.retry(candidate, failure, retries)) throw failure;
    }
  }
}

/**
 * Creates a Router from a {@link RouterConfig}; equivalent to `pelen(config)`.
 *
 * @param input - Providers, Ladder, routing policy, stores and hooks.
 * @returns A ready Router.
 * @throws {@link PelenError} with `code` `"configuration"` when the config is invalid: no Providers,
 * duplicate Provider IDs, a default Model outside its Allowlist, an unknown or repeated Ladder
 * entry, or out-of-range policy, timeout, pricing or budget values.
 * @remarks The default clock uses wall time. The Router resolves credentials at request
 * time using the provided Env Source or the runtime environment. The config is
 * copied, so later mutation does not affect the Router. Without explicit stores the Router owns
 * an in-memory {@link CooldownStore} and {@link UsageLedger}.
 * @example
 * ```ts
 * import { anthropic, createRouter, memoryUsageLedger, opencodeGo } from "@pelen/kit/ai";
 *
 * const router = createRouter({
 *   providers: [
 *     opencodeGo({ defaultModel: "deepseek-v4.1-flash" }),
 *     anthropic({ defaultModel: "claude-sonnet-5-5" }),
 *   ],
 *   fallback: ["opencode-go", "anthropic"],
 *   policy: { maxAttempts: 4, retry: { maxRetries: 1, baseDelayMs: 500, maxDelayMs: 2_000 } },
 *   usage: memoryUsageLedger(),
 *   hooks: { onFallback: (event) => console.warn("fallback", event.reason) },
 * });
 *
 * for await (const event of router.stream({ messages: [{ role: "user", content: "Hi!" }] })) {
 *   if (event.type === "text-delta") process.stdout.write(event.text);
 * }
 * ```
 * @example Inject an Env Source and a Test Clock
 * ```ts
 * import { createRouter, openai } from "@pelen/kit/ai";
 * import { testClock } from "@pelen/kit/testing";
 *
 * const router = createRouter({
 *   providers: [openai({ defaultModel: "gpt-6-luna" })],
 *   env: { OPENAI_API_KEY: "sk-test-example" },
 *   clock: testClock(),
 * });
 * ```
 * @see {@link pelen}
 */
export function createRouter(input: RouterConfig): Router {
  const config = normalizeConfig(input);
  // One opaque OpenCode Go default session for this Router's lifetime, shared by
  // every Go registration; never regenerated on retry, fallback, error or call.
  const goDefaults = config.providers.some(provider => provider.kind === "opencode-go")
    ? { defaultSession: globalThis.crypto.randomUUID() }
    : undefined;
  const rateLimitsByProvider = new Map<ProviderId, ProviderRateLimits>();
  const providers = config.providers.map(provider => createRuntimeProvider({
    ...provider,
    headers: mergeHeaders(config.headers, provider.headers),
  }, {
    ...(provider.kind === "opencode-go" ? goDefaults : {}),
    ...(config.env !== undefined ? { env: config.env } : {}),
    onRateLimits: (limits) => {
      rateLimitsByProvider.set(provider.id, limits);
    },
  }));
  const runtimes = new Map(providers.map(provider => [provider.id, provider]));
  const listProviderModels = createModelDiscovery(runtimes, config.ladder, config.clock);
  const hooks = config.hooks;
  const emit = (event: RouterEvent): void => notify(hooks, (target, payload) => target.onEvent?.(payload), event);
  const fallback = (event: FallbackEvent): void => {
    notify(hooks, (target, payload) => target.onFallback?.(payload), event);
    emit({ type: "fallback", event });
  };
  const cooldowns = protectedStore(config.cooldowns ?? memoryCooldownStore({ now: () => config.clock.now() }), emit, config.clock);
  const usageLedger: UsageLedger = config.usage ?? memoryUsageLedger();
  const exposeEmptyUsage = config.usage !== undefined || config.budget !== undefined;
  const effectivePricing: ProviderPricingTable =
    config.pricing !== undefined
      ? { ...DEFAULT_MODEL_PRICING, ...config.pricing }
      : DEFAULT_MODEL_PRICING;
  const isBudgetBlocked = async (providerId: ProviderId): Promise<boolean> => {
    const budget = config.budget;
    if (budget === undefined || budget.mode !== "enforce") {
      return false;
    }
    const hasProviderCap =
      budget.providerCapsUsd !== undefined && Object.hasOwn(budget.providerCapsUsd, providerId);
    const hasTotalCap = budget.totalCapUsd !== undefined;
    if (!hasProviderCap && !hasTotalCap) {
      return false;
    }
    try {
      const [providerSummary, totalSummary] = await Promise.all([
        usageLedger.summary({ provider: providerId }),
        hasTotalCap ? usageLedger.summary() : Promise.resolve(undefined),
      ]);
      const evaluation = evaluateProviderBudget(
        budget,
        providerId,
        providerSummary.estimatedCostUsd,
        totalSummary?.estimatedCostUsd ?? providerSummary.estimatedCostUsd,
      );
      return evaluation.blocked;
    } catch {
      // Usage ledger failures must never block completions.
      return false;
    }
  };
  const recordUsage = async (
    route: Route,
    usage: Usage | undefined,
    attribution: UsageAttribution | undefined,
  ): Promise<void> => {
    const hasInputTokens =
      typeof usage?.inputTokens === "number" &&
      Number.isFinite(usage.inputTokens) &&
      usage.inputTokens >= 0;
    const hasOutputTokens =
      typeof usage?.outputTokens === "number" &&
      Number.isFinite(usage.outputTokens) &&
      usage.outputTokens >= 0;
    const tokensReported = hasInputTokens || hasOutputTokens;
    const inputTokens = hasInputTokens ? usage!.inputTokens! : 0;
    const outputTokens = hasOutputTokens ? usage!.outputTokens! : 0;
    const cachedInputTokens =
      typeof usage?.cachedInputTokens === "number" &&
      Number.isFinite(usage.cachedInputTokens) &&
      usage.cachedInputTokens >= 0
        ? usage.cachedInputTokens
        : undefined;
    const { costUsd: estimatedCostUsd, pricingKnown } = resolveUsageCostUsd(
      route.model,
      inputTokens,
      outputTokens,
      effectivePricing,
      cachedInputTokens,
    );
    try {
      await usageLedger.record({
        provider: route.provider,
        model: route.model,
        inputTokens,
        outputTokens,
        ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
        estimatedCostUsd,
        timestamp: config.clock.now(),
        ...(attribution !== undefined ? { attribution } : {}),
        pricingKnown,
        tokensReported,
      });
    } catch {
      // Usage ledger failures must never disrupt completions or streams.
    }
  };
  const routerUsage = createRouterUsage({
    ledger: usageLedger,
    pricing: effectivePricing,
    ...(config.budget !== undefined ? { budget: config.budget } : {}),
    clock: config.clock,
  });
  const memo: StructuredCapabilityMemo = new Map();
  const runFor = (options: RequestOptions): RequestRun =>
    new RequestRun(config, runtimes, cooldowns, options, emit, fallback, isBudgetBlocked, recordUsage);

  async function execute<T>(
    options: RequestOptions,
    operation: (run: RequestRun, candidate: Candidate) => Promise<T>,
    structured = false,
  ): Promise<T> {
    const run = runFor(options);
    try {
      for await (const candidate of run.candidates()) {
        try { return await operation(run, candidate); }
        catch (error) {
          if (error instanceof CooldownSkip) continue;
          if (structured && error instanceof PelenError && error.code === "invalid_request") throw error;
          if (!run.canFallback(error, candidate.route)) throw error;
        }
      }
      throw new PelenError("internal");
    } finally { run.dispose(); }
  }

  return {
    complete(request) {
      return execute(request, (run, candidate) => run.complete(candidate, request));
    },
    async *stream(request) {
      const run = runFor(request);
      try {
        for await (const candidate of run.candidates()) {
          let committed = false;
          try {
            for await (const event of run.stream(candidate, request)) {
              committed = true;
              yield event;
            }
            return;
          } catch (error) {
            if (committed || !run.canFallback(error, candidate.route)) throw error;
          }
        }
      } finally { run.dispose(); }
    },
    completeObject(request) {
      return completeStructured(request, operation => execute(request, (run, candidate) => {
        let attempted = false;
        return operation(candidate.route, async prepared => {
          if (attempted) await run.recheckCooldown(candidate);
          attempted = true;
          return run.complete(candidate, prepared);
        }, run.deadline);
      }, true), memo);
    },
    ladderSettings: {
      validateLadder(ladder) { validateLadder(config, ladder); },
      listProviderModels,
    },
    usage: routerUsage,
    listModels(options) { return buildCatalog(providers, { ...options, timeoutMs: options?.timeoutMs ?? config.timeoutMs }); },
    async status(options) {
      if (options?.ladder !== undefined) validateLadder(config, options.ladder);
      return buildStatus(
        providers,
        cooldowns,
        { ...options, timeoutMs: options?.timeoutMs ?? config.timeoutMs },
        config.ladder,
        {
          usage: usageLedger,
          ...(config.budget !== undefined ? { budget: config.budget } : {}),
          exposeEmptyUsage,
          rateLimits: rateLimitsByProvider,
          now: () => config.clock.now(),
        },
      );
    },
  };
}
