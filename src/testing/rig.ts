import { createRouter } from "../ai/router/router.js";
import type { ProviderConfig, ProviderId, Router, RouterConfig } from "../ai/types.js";
import { testClock, type TestClock } from "./clock.js";
import { PelenAssertionError, PelenScriptError } from "./errors.js";
import { scriptedProviderOf, type ScriptedProvider } from "./provider.js";
import { inspectableCooldownStore, recordingUsageLedger, type InspectableCooldownStore, type RecordingUsageLedger } from "./stores.js";
import { attemptRecorder, instrumentRouter, type AttemptRecorder } from "./trace.js";

/**
 * Options for {@link createTestRouter}: a `RouterConfig` whose time, cooldown and usage seams default to
 * inspectable fakes. Every other `RouterConfig` field (policy, timeouts, ladder order, hooks) keeps its
 * production default.
 */
export interface TestRouterOptions extends Omit<RouterConfig, "providers" | "clock" | "cooldowns" | "usage"> {
  /**
   * Providers in ladder order. Scripted Providers (including spread copies such as
   * `{ ...scriptedProvider("openai"), timeoutMs: 5 }`, identified by their Transport) are tracked by
   * `provider()`, `verify()` and `strict`.
   */
  readonly providers: readonly ProviderConfig[];
  /**
   * Test Clock driving cooldowns, status, usage timestamps and retry backoff. A caller-supplied
   * `cooldowns` store must be built on this same clock (see `cooldowns`). @default testClock()
   */
  readonly clock?: TestClock;
  /**
   * Inspectable Cooldown store sharing the Test Clock.
   * Pass `clock.now` to a custom store so `active()` and the Router agree on expiry.
   * @default inspectableCooldownStore({ now: clock.now })
   */
  readonly cooldowns?: InspectableCooldownStore;
  /**
   * Recording Usage Ledger wired to the Router. Attaching a ledger makes an empty provider `usage`
   * block observable on `router.status()` even before requests complete.
   * @default recordingUsageLedger()
   */
  readonly usage?: RecordingUsageLedger;
  /**
   * Rethrow a new script violation when the Router masks it as an `internal` error on the same Route.
   * Violations on successful calls are still reported by `verify()`.
   * @default true
   */
  readonly strict?: boolean;
}

/** A Test Router: a real Router plus every fake it is wired to. */
export interface TestRouter {
  /** The traced Router (real routing, fallback, cooldown and retry logic). */
  readonly router: Router;
  /** The Test Clock. */
  readonly clock: TestClock;
  /** The cooldown store. */
  readonly cooldowns: InspectableCooldownStore;
  /** The usage ledger. */
  readonly usage: RecordingUsageLedger;
  /** The Attempt Recorder (`trace.last()`, `trace.calls`). */
  readonly trace: AttemptRecorder;
  /**
   * Returns the Scripted Provider registered under `id` (the original, even when a spread copy was passed).
   * @param id - Provider id.
   * @returns The Scripted Provider.
   * @throws {@link PelenScriptError} When no Scripted Provider has that id.
   */
  provider(id: ProviderId): ScriptedProvider;
  /**
   * Asserts the test left nothing behind: no script violation, no pending traced call, no unsettled
   * scripted call, and every queued outcome consumed.
   * @throws {@link PelenScriptError} The first recorded script violation.
   * @throws {@link PelenAssertionError} For pending calls, unsettled calls or unconsumed outcomes.
   */
  verify(): void;
}

/**
 * Creates a Test Router: the real `createRouter()` wired to a Test Clock, an inspectable cooldown
 * store, a Recording Usage Ledger and an Attempt Recorder, with results registered for `expectRoutes`.
 * Production defaults (policy, timeouts, ladder order) are kept; `strict` is the one deliberate difference.
 *
 * Because a default {@link recordingUsageLedger} is attached automatically, every provider entry in
 * `rig.router.status()` exposes an empty `usage` block even before any requests complete (whereas
 * `createRouter()` without `usage` or `budget` omits empty `usage` blocks). Use `rig.usage` to
 * inspect raw records or query breakdowns directly through the {@link RecordingUsageLedger} seam,
 * and `rig.router.usage` to exercise the Router's query and cost-estimation facade.
 *
 * @param options - Router configuration plus optional fakes.
 * @returns The Test Router.
 * @throws {@link PelenError} with code `configuration` for invalid Router configuration.
 * @example Fallback and Test Clock progression
 * ```ts
 * import { createTestRouter, expectRoutes, fail, reply, scriptedProvider } from "@pelen/kit/testing";
 *
 * const t = createTestRouter({
 *   providers: [scriptedProvider("openai", [fail.rateLimited({ retryAfterMs: 30_000 })]), scriptedProvider("anthropic", [reply.text("ok")])],
 * });
 * expectRoutes(await t.router.complete({ messages: [{ role: "user", content: "hi" }] })).toHaveSucceededOn("anthropic");
 * t.clock.advance(30_000);
 * t.verify();
 * ```
 * @example Querying recorded usage through the Test Router
 * ```ts
 * import { createTestRouter, reply, scriptedProvider } from "@pelen/kit/testing";
 *
 * const rig = createTestRouter({
 *   providers: [
 *     scriptedProvider("openai", [reply.text("ok", { usage: { inputTokens: 120, outputTokens: 30 } })], {
 *       defaultModel: "gpt-6.2-sol",
 *     }),
 *   ],
 * });
 * await rig.router.complete({
 *   messages: [{ role: "user", content: "hi" }],
 *   attribution: { scope: "chat" },
 * });
 * const report = await rig.usage.query({ scope: "chat" });
 * console.log(report.totals.totalTokens); // 150
 * rig.verify();
 * ```
 */
export function createTestRouter(options: TestRouterOptions): TestRouter {
  const { providers, clock = testClock(), cooldowns: cooldownOption, usage: usageOption, strict = true, hooks, ...config } = options;
  const cooldowns = cooldownOption ?? inspectableCooldownStore({ now: clock.now });
  const usage = usageOption ?? recordingUsageLedger();
  const trace = attemptRecorder({ now: clock.now, ...(hooks !== undefined ? { hooks } : {}) });
  const scriptedById = new Map<ProviderId, ScriptedProvider>();
  for (const config of providers) {
    const owner = scriptedProviderOf(config);
    if (owner !== undefined) scriptedById.set(config.id ?? owner.id, owner);
  }
  const scripted = [...new Set(scriptedById.values())];
  const violations = (): readonly PelenScriptError[] => scripted.flatMap((provider) => provider.violations);
  const base = createRouter({ ...config, providers, clock, cooldowns, usage, hooks: trace.hooks });
  const router = instrumentRouter(base, trace, strict ? { violations } : {});

  return {
    router,
    clock,
    cooldowns,
    usage,
    trace,
    provider(id) {
      const found = scriptedById.get(id);
      if (found === undefined) {
        throw new PelenScriptError(
          `createTestRouter has no scripted provider "${id}" (scripted providers: ${[...scriptedById.keys()].join(", ") || "none"})`,
          { providerId: id },
        );
      }
      return found;
    },
    verify() {
      const violation = violations()[0];
      if (violation !== undefined) throw violation;
      const pending = trace.calls.find((call) => call.status === "pending");
      if (pending !== undefined) {
        throw new PelenAssertionError({
          message: `call #${pending.id} ${pending.method} is still pending; await it (or drain its stream) before verify()`,
          operator: "verify",
          actual: "pending",
          expected: "settled",
          trace: pending,
        });
      }
      for (const provider of scripted) {
        const unsettled = provider.calls.find((call) => !call.settled);
        if (unsettled !== undefined) {
          throw new PelenAssertionError({
            message: `scripted provider "${provider.id}" call #${unsettled.index + 1} (${unsettled.method}) has not settled; drain or abort it before verify()`,
            operator: "verify",
            actual: "unsettled",
            expected: "settled",
          });
        }
      }
      for (const provider of scripted) provider.assertConsumed();
    },
  };
}
