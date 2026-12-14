---
name: pelen-testing
description: Use when writing tests for code built on @pelen/kit (fallback ladders, cooldowns, retries, stream cuts, structured output, chat handlers, eval scorers or system probes) with @pelen/kit/testing scripted providers, the Test Clock and expectRoutes.
---

# @pelen/kit/testing

`@pelen/kit/testing` is a framework-free Testing Kit. It runs the real router against Scripted Providers (real `custom()` transports that throw real `PelenError`s), drives cooldowns and retry backoff with a Test Clock, records an Attempt Trace per call, and ships fakes for every pelen seam. It works with Vitest, Jest, `bun:test` and `Deno.test` on Node, Bun and Deno. This Web Entry Point is included in the edge bundle check described at https://pelen.dev/runtimes.

## When to use

API reference: `https://pelen.dev/docs/api/testing.md`.

Use it to test your own fallback configuration, cooldown expiry, retry policy, committed stream cuts, `completeObject` validation, chat handlers end to end, eval scorers/judges and system telemetry without network calls, API keys or real waiting.

## Install

```bash
npm install -D @pelen/kit
```

No peers are required. Import only from `@pelen/kit/testing` (plus the Entry Points under test).

## Core API

- `createTestRouter({ providers, policy?, clock?, cooldowns?, usage?, strict? })` returns `{ router, clock, cooldowns, usage, trace, provider(id), verify() }`. It is the real `createRouter()` with production defaults, and attaches `recordingUsageLedger()` by default so `rig.router.status()` exposes an empty provider `usage` block (zero requests/tokens/cost) even before any requests complete (whereas plain `createRouter()` without `usage` or `budget` omits it). Inspect usage via `rig.usage.records`, `rig.usage.forProvider(id)`, `rig.usage.query(filter)`, `rig.usage.clear()`, or `rig.router.usage.query(filter)` before calling `rig.verify()`. Scripted Providers are identified by their transport, so spread copies (`{ ...scriptedProvider("openai"), timeoutMs: 5 }`) are still tracked. A custom `cooldowns` store must use the rig clock (`inspectableCooldownStore({ now: clock.now })`).
- `strict` (default `true`): when a call fails with an error the router masked as `internal` on the route of a new script violation (an exhausted queue or a throwing script function), the `PelenScriptError` is thrown instead. Other errors pass through unchanged; violations on calls that still succeeded surface in `verify()`.
- `verify()` throws the first script violation, then fails on a pending traced call, an unsettled scripted call, or unconsumed outcomes.
- `scriptedProvider(id, outcomes, options?)` queues outcomes; `scriptedModel(model, outcomes)` adds per-model queues (a repeated model id throws `TypeError`). Successes: `reply.text`, `reply.stream`, `reply.toolCalls`, `reply.object`, `reply.invalidJson`. Failures: `fail.rateLimited({ retryAfterMs })`, `fail.unavailable`, `fail.timeout`, `fail.hang`, `fail.auth`, `fail.policy`, `fail.invalidOutput`, `fail.streamCut(partial)`, `fail.error(value)`. A non-integer `status` throws `RangeError`. `provider.calls` records cloned, frozen requests.
- `testClock({ start?, autoAdvance? })` starts at `TEST_EPOCH_MS`; `advance(ms)`/`set(epochMs)` move time forward only; `sleeps` lists retry backoff delays (an invalid `sleep(ms)` rejects, it does not throw). It controls cooldowns, status filtering, usage timestamps and backoff, not attempt deadlines.
- `expectRoutes(resultOrError)` matchers: `toHaveAttempted`, `toHaveAttemptedTimes`, `toHaveSkipped`, `toHaveFailedWith`, `toHaveSucceededOn`, `toHaveSetCooldown`, `toHaveExhaustedRoutes`, `.not`. Failures throw `PelenAssertionError` with `expected`/`actual` and a `formatTrace(trace)` table. `toHaveAttempted` collapses consecutive retries of one route and `.not.toHaveAttempted([...])` rejects only one exact sequence: prefer the positive `toHaveAttempted([...])` plus `toHaveAttemptedTimes` or `provider.calls.length`. It throws on pending calls (undrained streams), overlapping calls and empty attempt arrays; `toHaveSetCooldown` and `toHaveExhaustedRoutes` refuse plain attempt arrays.
- Tracing a custom `createRouter({ hooks: recorder.hooks })`: wrap it with `traceRouter(router, recorder)` using `attemptRecorder()`.
- `collectStream(stream)` drains a stream and never rejects (`error` holds the failure).
- Seam fakes: `inspectableCooldownStore`, `recordingUsageLedger` (`QueryableUsageLedger`: `records`, `forProvider()`, `query()`, `clear()`), `testSessionStore`, `sequentialIds`, `recordingEvalStore(inner)`, `scriptedSystemProbe`, `systemSnapshot`, `scriptedScorer`, `scriptedJudge`.
- Chat: `runChatTurn(handlerOrOptions, request)` and `readChatEvents(response)`.

```ts
import { collectStream, createTestRouter, expectRoutes, fail, reply, scriptedProvider } from "@pelen/kit/testing";

const question = { messages: [{ role: "user" as const, content: "hi" }] };
const ladder = createTestRouter({
  providers: [
    scriptedProvider("openai", [fail.rateLimited({ retryAfterMs: 30_000 }), reply.text("back")]),
    scriptedProvider("anthropic", [reply.text("claude"), fail.streamCut("par")]),
  ],
});
expectRoutes(await ladder.router.complete(question))
  .toHaveFailedWith("openai", "rate_limited")
  .toHaveSetCooldown("openai", { forMs: 30_000 })
  .toHaveSucceededOn("anthropic");
const cut = await collectStream(ladder.router.stream(question)); // openai still cooling down
expectRoutes(cut).toHaveSkipped("openai", "cooldown").toHaveFailedWith("anthropic", "provider_unavailable");
ladder.clock.advance(30_000);
expectRoutes(await ladder.router.complete(question)).toHaveSucceededOn("openai");
ladder.verify();
```

```ts
import { createTestRouter, reply, runChatTurn, scriptedJudge, scriptedProvider, testSessionStore } from "@pelen/kit/testing";
import { createLlmJudgeScorer } from "@pelen/kit/eval/server";

const chatRig = createTestRouter({ providers: [scriptedProvider("openai", [reply.text("Hello"), reply.text("Again")])] });
const chatOptions = { router: chatRig.router, store: testSessionStore() };
const turn = await runChatTurn(chatOptions, { message: { content: "hi" } });
const next = await runChatTurn(chatOptions, { sessionId: turn.sessionId, message: { content: "more" } });
console.log(turn.text, turn.sessionId, next.text); // "Hello" "session-1" "Again"

const judgeScorer = createLlmJudgeScorer({ router: scriptedJudge([{ score: 0.9, reason: "Polite." }]) });
void judgeScorer;
```

## Composition rules

- Keep production defaults: configure `policy`, `timeoutMs` and ladder order exactly as in your app so tests exercise the real behaviour.
- Await router calls sequentially when asserting with `expectRoutes`; overlapping calls are detected and refused. Drain streams (`collectStream`) before asserting. For concurrency tests assert on `provider.calls` or `RoutesExhaustedError.attempts`.
- Call `t.verify()` at the end of each test so unconsumed outcomes and misused scripts fail loudly.
- Share one `testClock()` between `createTestRouter`, `testSessionStore({ now })` and `createSystemSampler({ probe, now })` when a test spans several seams.
- Test timeouts with `fail.timeout()` (instant) or `fail.hang()` plus a small provider `timeoutMs`; the Test Clock does not drive deadlines.
- `runChatTurn` caches the handler per options object: reuse the same object across turns of one conversation and never mutate it after the first call (pass a new object instead). With an aborted `signal` it waits one macrotask so the server-side turn settles before `verify()`.
- `scriptedJudge` parses Script Outcome text like the router (JSON extraction, then `schema.validate`), maps an aborted signal to `aborted` and `request.timeoutMs` (real time) to `timeout`.
- `recordingEvalStore` needs an inner store, e.g. `memoryEvalStore()` from `@pelen/kit/eval/server`; it is a plain object, so assigning a method stubs it (stubbed calls are not recorded in `calls`).

## Anti-patterns

- Mocking the router or `fetch` instead of using Scripted Providers.
- `vi.useFakeTimers()`/`vi.setSystemTime()` for cooldowns: pass the Test Clock through `RouterConfig.clock`.
- Asserting on wall-clock windows (`until >= before + n`) instead of `toHaveSetCooldown(provider, { forMs })`.
- Expecting a fallback after partial stream output: a Stream Cut after the first event is committed and rethrown.
- Expecting the router to retry or fall back on `invalid_output`: structured-output validation belongs to the caller.
- Running `expectRoutes` on results of `Promise.all` router calls.
