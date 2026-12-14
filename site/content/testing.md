# Testing kit

`@pelen/kit/testing` makes every pelen seam deterministic so you can test your own fallback setup: scripted providers that throw real `PelenError`s, a Test Clock for cooldown expiry, framework-free route assertions, and fakes for cooldown stores, usage ledgers, sessions, system probes and eval judges. It always runs the *real* router (no router mocks) and works under Vitest, Jest, `bun:test` and `Deno.test` on Node, Bun and Deno. The Testing Kit is a [Web Entry Point](/runtimes) and is included in the edge bundle check.

```bash
npm install -D @pelen/kit
```

## A three-provider ladder with cooldown expiry

```ts
import { test } from "vitest"; // or bun:test, Jest, Deno.test
import { createTestRouter, expectRoutes, fail, reply, scriptedProvider } from "@pelen/kit/testing";

const ask = { messages: [{ role: "user" as const, content: "hi" }] };

test("falls down the ladder, then recovers when the cooldown expires", async () => {
  const t = createTestRouter({ providers: [
    scriptedProvider("opencode-go", [fail.rateLimited({ retryAfterMs: 30_000 }), reply.text("go is back")]),
    scriptedProvider("openai", [fail.unavailable()]),               // 60s default cooldown
    scriptedProvider("anthropic", [reply.text("claude"), reply.text("claude again")]),
  ] });
  expectRoutes(await t.router.complete(ask)).toHaveAttempted(["opencode-go", "openai", "anthropic"])
    .toHaveFailedWith("opencode-go", "rate_limited").toHaveSucceededOn("anthropic");
  t.clock.advance(29_999);                                          // both cooldowns still active
  expectRoutes(await t.router.complete(ask)).toHaveSkipped("opencode-go", "cooldown").toHaveSucceededOn("anthropic");
  t.clock.advance(1);                                               // the 30s Retry-After has elapsed
  expectRoutes(await t.router.complete(ask)).toHaveSucceededOn("opencode-go");
  t.verify();
});
```

`createTestRouter()` builds the real `createRouter()` with production defaults (policy, timeouts, ladder order) and wires a Test Clock, an inspectable cooldown store, a default `recordingUsageLedger()`, and an Attempt Recorder. `t.verify()` fails when a script recorded a violation, a traced call is still pending, a scripted call never settled, or a script still has unconsumed outcomes.

### Default usage ledger and `router.status()`

Because `createTestRouter()` attaches `recordingUsageLedger()` by default, every provider entry returned by `rig.router.status()` exposes an empty provider `usage` block (zero requests, tokens, and estimated spend) even before any requests complete. By contrast, a plain `createRouter()` without `usage` or `budget` omits empty `usage` blocks.

`recordingUsageLedger()` implements `QueryableUsageLedger`, so tests can assert against raw records (`rig.usage.records`, `rig.usage.forProvider(id)`), run scoped/windowed queries (`rig.usage.query(...)`), exercise the Router's query and cost-estimation facade (`rig.router.usage`), and reset state between phases (`rig.usage.clear()`):

```ts
import { createTestRouter, reply, scriptedProvider } from "@pelen/kit/testing";

const rig = createTestRouter({
  providers: [
    scriptedProvider("openai", [reply.text("ok", { usage: { inputTokens: 120, outputTokens: 30 } })], {
      defaultModel: "gpt-6-luna",
    }),
  ],
});

// Because recordingUsageLedger() is attached by default, status() includes an empty usage block before any requests.
const before = await rig.router.status();
console.log(before.providers[0]?.usage?.requests); // 0

await rig.router.complete({
  messages: [{ role: "user", content: "hi" }],
  attribution: { scope: "chat" },
});

const ledgerReport = await rig.usage.query({ scope: "chat" });
const routerReport = await rig.router.usage?.query({ scope: "chat" });
console.log(ledgerReport.totals.totalTokens, routerReport?.totals.requests); // 150 1

rig.usage.clear();
rig.verify();
```

Scripted Providers are recognised by their transport, so spread copies such as `{ ...scriptedProvider("openai"), timeoutMs: 5 }` still work with `t.provider("openai")`, `verify()` and strict mode. A caller-supplied `cooldowns` store must be built on the rig clock: `inspectableCooldownStore({ now: clock.now })`.

### Strict mode and script violations

A script violation is a misused script: a queue that ran dry (with the default `whenExhausted: "throw"`) or a script function that threw. The Scripted Provider records it as a `PelenScriptError` in `provider.violations`. The router masks that error as `internal`, so with `strict: true` (the default) the Test Router rethrows the `PelenScriptError` instead, but only when the call failed with a masked error on the violation's own route. Any other failure is rethrown unchanged, and violations on calls that still succeeded are reported by `verify()`.

## Script outcomes

Each `scriptedProvider(id, outcomes)` is a real `custom()` provider. Every outcome renders for both `complete()` and `stream()`.

| Outcome | Behaviour |
| --- | --- |
| `reply.text(text, { chunkSize? })` | Text, split into `text-delta` chunks when streamed |
| `reply.stream(chunks)` | Explicit text, `{ reasoning }` and `{ toolCall }` chunks |
| `reply.toolCalls(calls)` | Tool calls with `finishReason: "tool_calls"` |
| `reply.object(value)` / `reply.invalidJson(raw?)` | JSON (or malformed JSON) for `completeObject()`; your schema still validates it |
| `fail.rateLimited({ retryAfterMs? })` | `rate_limited`: falls back and cools down for `retryAfterMs` (else the policy default) |
| `fail.unavailable()` | `provider_unavailable`: falls back and cools down |
| `fail.timeout()` / `fail.hang()` | Instant timeout, or a call that settles only when the attempt deadline aborts it |
| `fail.auth()` / `fail.policy()` | Never fall back under the default policy |
| `fail.invalidOutput()` | A transport-raised `invalid_output`; the router never falls back on it |
| `fail.streamCut(partial?, { code? })` | A Stream Cut (see below) |
| `fail.error(value)` | Throws a `PelenError`, an error code, or any value (masked as `internal`) |

The status-carrying builders (`fail.rateLimited`, `unavailable`, `auth`, `policy`) throw a `RangeError` for a non-integer `status`.

`scriptedModel(model, outcomes)` gives a model its own queue and catalog entry; repeating a model id in one provider's `models` throws a `TypeError`. `provider.calls` records every request (cloned, frozen, without the signal).

## Time: what the Test Clock controls

`testClock()` starts at `TEST_EPOCH_MS` (2026-01-01T00:00:00Z) and moves when you call `advance(ms)` or `set(epochMs)` and, unless you pass `autoAdvance: false`, on every `sleep(ms)` (including router retry backoff), which advances it by `ms` and resolves at once. With `autoAdvance: false`, sleeps stay pending until `advance()`/`set()` reaches their wake time or their signal aborts. Through `RouterConfig.clock` it drives cooldown expiry, `router.status()` cooldown filtering, usage timestamps and retry backoff (`clock.sleeps` lists every backoff delay; an invalid `sleep(ms)` returns a rejected promise). Attempt deadlines and timeouts stay on real time: use `fail.timeout()` for an instant timeout, or `fail.hang()` with a small provider `timeoutMs`.

## Assertions

`expectRoutes(value)` accepts anything a traced router returned or threw (completion, structured result, stream, collected stream, error), a `RoutesExhaustedError` from any router, or a non-empty attempt array. Matchers: `toHaveAttempted`, `toHaveAttemptedTimes`, `toHaveSkipped`, `toHaveFailedWith`, `toHaveSucceededOn`, `toHaveSetCooldown`, `toHaveExhaustedRoutes`, and `.not`. Route matchers are `"provider"`, `"provider/model"` or a `Route`. `toHaveAttempted` collapses consecutive retries of one route and `.not.toHaveAttempted([...])` rejects only that one exact sequence, so prefer the positive `toHaveAttempted([...])` plus `toHaveAttemptedTimes` (or `provider.calls.length`) to pin retry counts. Failures throw `PelenAssertionError` with `expected`/`actual` (rich diffs in Vitest and Jest) and a numbered trace table rendered by `formatTrace(trace)`.

`expectRoutes` refuses inputs it cannot judge rather than passing vacuously:

- a call that is still pending (for example a stream you have not drained: use `collectStream`);
- an empty attempt array;
- `toHaveSetCooldown` on a plain attempt array or on a `RoutesExhaustedError` from an untraced router (neither carries cooldowns), and `toHaveExhaustedRoutes` on a plain attempt array (it carries no call outcome).

Traces come from router hooks, so they are exact only for calls that do not overlap. If you build your own `createRouter({ hooks: recorder.hooks })` instead of `createTestRouter()`, pair `attemptRecorder()` with `traceRouter(router, recorder)` to attach traces. Overlapping calls are detected and `expectRoutes` refuses them; await calls sequentially, or assert on `provider.calls` instead.

## Stream cuts

Any emitted event commits a stream. `fail.streamCut("partial")` emits text and then fails: the router records the failure (and a cooldown for `provider_unavailable`/`rate_limited`) and rethrows without falling back. `fail.streamCut([])` fails before the first event and falls back. `collectStream(stream)` never rejects; it returns the events, text and any `error`.

## Structured output

`reply.invalidJson()` and `reply.object(value)` rejected by your schema raise `invalid_output` exactly like a real model; the router never falls back on caller-owned validation.

## Chat end to end

`runChatTurn(handlerOrOptions, request)` posts to the real chat handler and returns the parsed Chat Events, text and session id, ready for `reduceChat`:

```ts
import { createTestRouter, fail, runChatTurn, scriptedProvider, testSessionStore } from "@pelen/kit/testing";

const chat = createTestRouter({ providers: [scriptedProvider("openai", [fail.streamCut("Hel")]), scriptedProvider("anthropic")] });
const turn = await runChatTurn({ router: chat.router, store: testSessionStore() }, { message: { content: "hi" } });
console.log(turn.text, turn.error?.code); // "Hel" "unavailable"
chat.verify();
```

When you pass handler options, the handler is cached per options object. For a multi-turn test pass the *same* object again (it reuses the handler and its default session store, so `sessionId: turn.sessionId` resolves); do not mutate it after the first call, pass a new object instead (a new object gets a new handler and an empty default store). With an abort `signal`, `runChatTurn` waits one macrotask after the abort so the server-side turn settles before you call `verify()`.

## Seam fakes

| Seam | Fake |
| --- | --- |
| `CooldownStore` | `inspectableCooldownStore({ now, seed, failOn })` with `writes`, `active()` |
| `UsageLedger` | `recordingUsageLedger()` (attached by default on `createTestRouter()`) with `records`, `forProvider()`, `query()`, and `clear()` |
| `ChatSessionStore` | `testSessionStore({ now })`: the real memory store with ids `session-1`, `session-2`, ... |
| `SystemProbe` | `scriptedSystemProbe(snapshots)` and the `systemSnapshot()` fixture |
| `EvalStore` | `recordingEvalStore(memoryEvalStore())` |
| Eval scorers and judges | `scriptedScorer([0.9, 0.2])`, `scriptedJudge([{ score: 0.8 }])` |

`recordingEvalStore` returns a plain object with one recording method per `EvalStore` method: replace a method to stub it (stubbed calls are recorded by your spy, not by `calls`).

`scriptedJudge` behaves like the router's `completeObject`: Script Outcome text goes through the router's JSON extraction (a single fenced JSON code block is unwrapped) and your `schema.validate`, so bad output raises `invalid_output`. An aborted `request.signal` rejects with `aborted`, and `request.timeoutMs` (real time, not the Test Clock) rejects a pending call with `timeout`.

## Runners

The kit imports no test framework. Use it with Vitest or Jest (`test`/`it`), `bun:test`, or `Deno.test` (Deno 2 resolves `@pelen/kit` from `node_modules`).
