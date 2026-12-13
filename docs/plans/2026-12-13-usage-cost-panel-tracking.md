# Usage & Cost Panel UI and Global & Scoped AI Cost Tracking Implementation Plan

> **For agentic workers:** REQUIRED SKILL: invoke the dispatch skill via the skill tool to implement this plan task-by-task. Execution is subagent-driven only: never execute inline. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver read-only global and scoped usage reporting, estimated USD costs, cached token accounting, opt-in Chat usage visibility, complete Eval target and judge accounting, and an accessible Usage Cost Panel across the existing 18 Entry Points.

**Auto-approved:** auto-approve: true

**Architecture:** Extend the existing Usage Ledger with optional aggregate queries and expose the Router's merged pricing through `Router.usage`. Project domain reports into client-safe Usage Snapshots through an independent Usage Service. Share that service between Fetch and tRPC transports. Preserve Chat protocol v1, historical Eval artifacts, legacy custom ledgers, Web-standard Core boundaries, and existing Budget Policy enforcement.

**Tech Stack:** Strict TypeScript, SolidJS 1.9, Kobalte, Tailwind CSS v4, Fetch-standard handlers, Zod v4, tRPC v11, Vitest with Node and jsdom/Solid projects, and the existing `@pelen/kit/testing` framework-free testing seams.

**Specification:** `docs/specs/2026-12-13-usage-cost-panel-tracking-design.md`

**Architecture decision:** `docs/adr/0021-scoped-usage-accounting-and-reporting.md`

**Risk tier:** T2

**Related issues:** Fixes `#54` and `#104`. Preserves and documents the behavior discussed in `#95`.

---

## Execution contract

- Every task begins with a fresh `tester` writing uncommitted failing tests. Confirm the failure demonstrates the missing behavior before dispatching production implementation.
- Dispatch a fresh `implementer` or `implementer-deep` for each task. The implementer owns production changes, green verification and the task commit, including the tester's tests.
- Run the listed focused Vitest command at red and green. Use `--project node` for `tests/**/*.test.ts`, `--project ui` for `tests/ui/**/*.test.tsx`, and `--project dom` only for `*.dom.test.ts`. The Solid project resolves public Chat and Eval imports through `dist/`, so rebuild before testing UI integrations.
- Where tests exercise built package exports or declarations, run `npm run build` before the corresponding test command. Keep new unit tests focused on source modules until the public API snapshot task.
- Follow `docs/tsdoc-style.md` for every changed public export. Document public fields, methods, defaults, units, optional values, errors and generic parameters. Compile every `@example` against public `@pelen/kit/*` specifiers. Use current `KNOWN_MODELS` IDs such as `claude-sonnet-5-5`, `gpt-6-luna` and `glm-5.4`.
- Preserve all existing import-direction restrictions, optional peer boundaries, database-agnostic seams and Web-standard Core requirements. Do not add a package Entry Point, dependency, version bump, release or deployment.
- Keep estimates distinct from vendor invoices. Unknown pricing, missing token reporting, known zero prices and actual zero usage are separate states.
- Before committing, inspect the scoped diff and run `git diff --check`. Commit only the task's files and its tests.
- Run the task review and final verification required by the active harness. Preserve red/green evidence and author metadata for each task.

## Dependency order

| Task | Depends on | Implementation seat |
|---|---|---|
| 1. AI accounting | Existing Router and Usage Ledger | `implementer-deep` |
| 2. Testing Kit | 1 | `implementer` |
| 3. Chat client and hydration | Approved protocol contract | `implementer-deep` |
| 4. Usage Service and Chat Engine | 1–3 | `implementer-deep` |
| 5. Eval accounting | 1–2 | `implementer-deep` |
| 6. Pelen Server | 4 | `implementer-deep` |
| 7. RPC | 3–5 | `implementer-deep` |
| 8. Shared UI and panel | 3 | `implementer-deep` |
| 9. Chat and Eval UI | 3–5, 8 | `implementer-deep` |
| 10. Demo, docs and public surface | 1–9 | `implementer-deep` |

Execute in numbered order for a shared checkout. Tasks 1 and 3, then Tasks 4 and 5, then Tasks 6, 7 and 8 have independently owned implementation files and can run in isolated worktrees when their dependencies are committed. Serialize generated artifacts, shared builds, public snapshots and final verification.

## File structure

Paths are relative to the repository root. Brace groups enumerate individual files.

| Area | Create | Modify | Responsibility |
|---|---|---|---|
| AI | `src/ai/usage/{attribution,reporting}.ts` | `src/ai/usage/{types,memory-ledger,pricing,index}.ts`, `src/ai/{types,index}.ts`, `src/ai/router/router.ts`, `src/ai/agents/define-agent.ts` | Attribution, query aggregation, pricing coverage, budget reporting and Router integration |
| Testing | — | `src/testing/{stores,trace,rig}.ts` | Queryable Recording Usage Ledger and Router instrumentation |
| Chat | `src/chat/{usage,usage-aggregation}.ts` | `src/chat/{protocol,stored-types,reducer,index}.ts`, `src/chat/server/message-mapper.ts` | Usage Snapshot protocol, Fetch client, Chat usage aggregation and hydration |
| Chat Server | `src/chat/server/{usage-service,usage-handler}.ts` | `src/chat/server/{chat-engine,router-adapter,tool-loop,handler,index}.ts`, `src/chat/server/stores/memory.ts` | Tenant-safe reporting, HTTP handling, attribution, turn persistence and session totals |
| Eval | `src/eval/server/usage.ts` | `src/eval/{types,stats,protocol,index}.ts`, `src/eval/server/{targets,run-executor,engine,validation,copilot}.ts`, `src/eval/server/scorers/{types,llm-judge}.ts` | Target and judge accounting, finite aggregation and run attribution |
| Pelen Server | `src/server/features/usage.ts` | `src/server/{types,create-pelen-server,index}.ts` | Independent read-only usage feature |
| RPC | `src/rpc/usage-schemas.ts`, `src/rpc/server/routers/usage.ts` | `src/rpc/{schemas,eval-schemas,types,client,index}.ts`, `src/rpc/server/{router,index}.ts` | Strict schemas, adapter, procedure and context inference |
| Shared UI | `src/ui/ai/{format-usage,create-usage-cost}.ts`, `src/ui/ai/{cost-badge,usage-cost-panel}.tsx` | `src/ui/ai/provider-status-list.tsx`, `src/ui/api/pelen-api.tsx`, `src/ui/index.ts` | Formatters, controller, badge, endpoints and panel |
| Chat UI | — | `src/ui/chat/create-pelen-chat.ts`, `src/ui/chat/{chat-renderers,chat-sidebar,chat-panel,chat-thread,chat-message}.tsx` | Reactive session totals and inherited opt-in visibility |
| Eval UI | — | `src/ui/eval/{eval-case-inspector,eval-overview,eval-run-workspace,eval-compare-view}.tsx` | Finite rendering, combined usage and signed comparisons |
| Demo | `demo/client/pages/usage.tsx` | `demo/server/app.ts`, `demo/server/eval/setup.ts`, `demo/client/{app.tsx,trpc.ts}`, `demo/client/pages/assistant.tsx` | Shared accounting service, navigation, transport and Chat opt-in |
| Documentation | — | `site/content/{ai,agents,chat,eval,server,rpc,testing}.md`, `site/content/components.json`, `skills/pelen-{ai,chat,eval,testing,ui}/SKILL.md`, `skills/pelen/SKILL.md`, `src/skills/data.ts`, `GLOSSARY.md`, `docs/adr/0021-scoped-usage-accounting-and-reporting.md` | Consumer documentation, issue examples, component catalog and generated skills |
| Public API | — | `tests/public-api.test.ts`, `tests/__snapshots__/public-api.test.ts.snap` | Explicit export assertions and reviewed runtime export snapshots |

Each task below names its new tests. The existing `tests/boundaries.test.ts` and `tests/server/runtime-agnostic.test.ts` remain enforcement gates throughout.

---

## Task 1 — AI attribution, queryable usage accounting and Router reporting

**Seat:** `implementer-deep`

**Glossary and seams:** Router, Transport, Usage Ledger, Usage Attribution, Usage Scope, Budget Policy, Provider, Model, Route, Agent Definition, Web-standard Core.

**Files**

- Create `src/ai/usage/attribution.ts`, `src/ai/usage/reporting.ts`.
- Modify `src/ai/usage/types.ts`, `src/ai/usage/memory-ledger.ts`, `src/ai/usage/pricing.ts`, `src/ai/usage/index.ts`, `src/ai/types.ts`, `src/ai/router/router.ts`, `src/ai/agents/define-agent.ts`, `src/ai/index.ts`.
- Create `tests/ai/usage-query.test.ts`, `tests/ai/router-usage.test.ts`, `tests/ai/usage-attribution.test.ts`.

### Red

- [ ] Dispatch `tester` first. Build deterministic fixtures with fixed timestamps, two providers, three models, scoped and unscoped records, cached tokens, known free pricing, unknown pricing and unreported usage.
- [ ] Assert `query()` combines provider, model, scope, session ID and every requested tag using AND. Exercise inclusive `since`, exclusive `until`, empty results, empty tags, exact model IDs and records without attribution.
- [ ] Assert totals and breakdowns sum input, output, cached input, estimated cost, unpriced and unreported requests. Cached input contributes once to `totalTokens`. Exercise equal-cost and equal-request group ordering, including `null` scope.
- [ ] With `maxEntries: 2`, record three entries. Assert only the latest two contribute and all later reports expose `truncated: true`, including filtered reports. Preserve the existing `summary()` shape.
- [ ] Test own-property normalization, inherited keys, forbidden prototype keys, whitespace, empty strings, 64/256-character limits, 16-tag limit, request mutation after start and mutation after direct ledger recording.
- [ ] Capture actual transport requests for `complete`, `stream`, fallback and structured-output retries. Assert `attribution` is absent, `session` survives, and recorded usage retains the original frozen attribution.
- [ ] Assert pricing recognizes a configured zero rate, cached discounts, unknown models and invalid token inputs. Verify legacy two-method ledgers support `{provider, since}` and reject each unsupported filter with `unsupported_usage_query`.
- [ ] Exercise budget reporting using spend outside the requested window, a zero cap, warn/enforce modes and provider/total caps. Verify ledger write failures remain non-blocking and reporting failures reject.
- [ ] Run:

```bash
npx vitest run --project node tests/ai/usage-query.test.ts tests/ai/router-usage.test.ts tests/ai/usage-attribution.test.ts
```

### Green

- [ ] Define the domain types in `src/ai/usage/types.ts` with readonly properties:

```ts
export type UsageScope = "chat" | "eval" | (string & {});

export interface UsageAttribution {
  readonly scope?: UsageScope;
  readonly sessionId?: string;
  readonly tags?: Readonly<Record<string, string>>;
}

export interface UsageWindow {
  readonly since?: number;
  readonly until?: number;
}

export interface UsageQuery extends UsageWindow, UsageAttribution {
  readonly provider?: ProviderId;
  readonly model?: string;
}

export interface UsageTotals extends UsageSummary {
  readonly cachedInputTokens?: number;
  readonly totalTokens: number;
  readonly unpricedRequests?: number;
  readonly unreportedRequests?: number;
}

export interface UsageBreakdownRow extends UsageTotals {
  readonly key: string | null;
}

export interface UsageReport {
  readonly totals: UsageTotals;
  readonly byProvider?: readonly UsageBreakdownRow[];
  readonly byModel?: readonly UsageBreakdownRow[];
  readonly byScope?: readonly UsageBreakdownRow[];
  readonly truncated?: boolean;
}

export interface QueryableUsageLedger extends UsageLedger {
  query(filter?: UsageQuery): Promise<UsageReport>;
}
```

- [ ] Add optional `attribution?: UsageAttribution`, `pricingKnown?: boolean`, `tokensReported?: boolean` to `UsageRecord` and optional `query?(filter?: UsageQuery): Promise<UsageReport>` to `UsageLedger`.
- [ ] Implement internal `normalizeUsageAttribution(value?: UsageAttribution): UsageAttribution | undefined`. Copy own string values, trim and bound them, discard empty values and dangerous keys, cap accepted tags at 16, and freeze the copied attribution and nested tags. Never mutate the caller's object.
- [ ] Extend the memory ledger's existing explicit sanitized record construction to retain normalized attribution and coverage flags. Keep the 10,000-entry default and sanitized numeric fields. Return `QueryableUsageLedger`.
- [ ] Aggregate matching records in one traversal using `Map` instances. Count only explicit `false` coverage flags. Preserve reported cached zero. Sort by descending estimated cost, descending requests, then deterministic ascending key with `null` last. Return newly allocated reports.
- [ ] Implement `resolveUsageCostUsd(model: string, inputTokens: number, outputTokens: number, pricing: ProviderPricingTable = DEFAULT_MODEL_PRICING, cachedInputTokens?: number): { costUsd: number; pricingKnown: boolean }`. Reuse own-property pricing lookup, existing numeric sanitization and cached-input clamping. Keep `estimateUsageCostUsd()` numeric by delegating to the helper.
- [ ] Define `UsageBudgetStatus extends BudgetEvaluation` with required `spentUsd` and `capUsd`. Define `UsageBudgetSnapshot` with `mode`, optional `total`, and `providers: readonly (UsageBudgetStatus & { readonly provider: ProviderId })[]`. Define `RouterUsageReport extends UsageReport` with `generatedAt: number` and optional `budget`.
- [ ] Define and export:

```ts
export interface RouterUsage {
  query(filter?: UsageQuery): Promise<RouterUsageReport>;
  estimate(
    model: string,
    usage: Pick<Usage, "inputTokens" | "outputTokens" | "cachedInputTokens">,
  ): number | undefined;
}
```

- [ ] Add `readonly usage?: RouterUsage` to `Router`, `attribution?: UsageAttribution` to `RequestOptions`, and optional `usageAttribution?: UsageAttribution` to both `AgentDefinitionOptions` and `AgentDefinition`. Preserve the option in `defineAgent()`.
- [ ] Implement `UnsupportedUsageQueryError extends Error` with readonly `code = "unsupported_usage_query"` in `reporting.ts`. Implement the reporting factory around the configured ledger, merged pricing, Budget Policy and Router clock.
- [ ] Delegate queryable ledger requests directly. For legacy ledgers, reject `until`, `model`, `scope`, `sessionId` and non-empty tags before calling `summary`. Derive `totalTokens` from the returned summary and omit unsupported breakdowns.
- [ ] Compute budget status from unfiltered total and configured-provider summaries with `evaluateProviderBudget()`. Evaluate the total against the total cap independently. Respect zero caps and existing provider blocking semantics. Use the Router clock for `generatedAt`.
- [ ] Return `undefined` from `estimate` for missing required counts, non-finite or negative counts, invalid supplied cached counts, or unknown pricing. Preserve a valid numeric zero.
- [ ] In `RequestRun`, capture normalized attribution once and carry it into the existing `recordUsage` callback for every successful completion and stream finish. Strip attribution from the actual completion, stream and prepared structured transport requests. Preserve OpenCode Go `session` and existing retry/deadline behavior.
- [ ] Record pricing coverage before substituting numeric zero and token coverage before sanitizing absent usage. Preserve the existing committed-stream fallback recording behavior and swallow ledger write errors only on the completion path.
- [ ] Export the new types, reporting error and pricing helper through both AI barrels. Document half-open windows, retention, cost coverage, safe attribution, legacy query limitations and independent budget accounting. Include a compiling `memoryUsageLedger().query({ scope: "chat" })` example.
- [ ] Re-run the focused tests, then run `npm run typecheck` and `npm run build`.

**Commit:** `feat(ai): add scoped usage queries, pricing coverage and router reporting`

---

## Task 2 — Testing Kit query support and issue #95

**Seat:** `implementer`

**Glossary and seams:** Testing Kit, Test Router, Recording Usage Ledger, Attempt Trace, Scripted Provider, Test Clock.

**Files**

- Modify `src/testing/stores.ts`, `src/testing/trace.ts`, `src/testing/rig.ts`.
- Create `tests/testing/usage-reporting.test.ts`.

### Red

- [ ] Dispatch `tester` first. Assert `recordingUsageLedger({ maxEntries: 2 })` supports scoped queries, retained records, `forProvider()`, summary consistency and eviction truncation.
- [ ] After `clear()`, assert empty records, empty summaries, zero query totals, empty breakdowns and no truncation. Record another entry and verify subsequent queries use the replacement ledger.
- [ ] Create a Test Router with a Scripted Provider and no explicit ledger. Assert `rig.router.status()` exposes the existing empty provider usage block before requests, `rig.usage.records` is empty, and `rig.router.usage` exists.
- [ ] Complete an attributed request. Compare `rig.usage.query()` with `rig.router.usage?.query()`, verify pricing estimates, assert Attempt Trace remains correct and call `rig.verify()`.
- [ ] Run:

```bash
npx vitest run --project node tests/testing/usage-reporting.test.ts
```

### Green

- [ ] Make `RecordingUsageLedger` extend `QueryableUsageLedger`. Implement `query(filter?: UsageQuery): Promise<UsageReport>` by delegating to the current inner `memoryUsageLedger`.
- [ ] Preserve the existing ledger replacement in `clear()` so eviction history also resets. Copy nested attribution for inspectable records and prevent caller mutation from changing recorded history.
- [ ] Forward optional `router.usage` in the object returned by `instrumentRouter`. Preserve method receiver behavior and avoid generating completion traces for reporting calls.
- [ ] Update `createTestRouter()` TSDoc to explain that attaching a default `recordingUsageLedger()` makes empty usage observable on `rig.router.status()`, while `rig.usage` exposes the recording seam. Include an example using `scriptedProvider`, `reply.text`, `rig.router.complete` and `rig.usage.query`.
- [ ] Re-run the focused command and `npx vitest run --project node tests/testing`, then `npm run typecheck`.

**Commit:** `feat(testing): expose queryable usage and document test router defaults (#95)`

---

## Task 3 — Chat Usage Snapshot protocol, Fetch client and hydration

**Seat:** `implementer-deep`

**Glossary and seams:** Usage Snapshot, Chat Protocol, Chat Event, Chat Session, Chat Transport, Endpoint Helpers, API Base.

**Files**

- Create `src/chat/usage.ts`, `src/chat/usage-aggregation.ts`.
- Modify `src/chat/protocol.ts`, `src/chat/stored-types.ts`, `src/chat/reducer.ts`, `src/chat/index.ts`, `src/chat/server/message-mapper.ts`.
- Create `tests/chat/usage-client.test.ts`, `tests/chat/usage-reducer.test.ts`, `tests/chat/usage-hydration.test.ts`.

### Red

- [ ] Dispatch `tester` first. Test default, custom, absolute, root and trailing-slash API bases. Reject query and fragment suffixes. Assert `chatEndpoints()` retains its original three keys.
- [ ] Test valid global, scoped and legacy Usage Snapshots, including zero values, null scope rows and omitted breakdowns. Reject negative, non-finite and malformed fields, invalid budget modes, malformed nested rows, unsafe timestamps and private query keys.
- [ ] Use injected Fetch to check encoded query strings, signals, headers, credentials, GET/no-store behavior, HTTP failures, malformed JSON and invalid successful payloads.
- [ ] Exercise `session` → `delta` → `done` twice, consecutive completed turns, user messages, abort, error, reset, `truncate_from` and `load`. Assert completed assistant totals are counted once and that the previous completed turn survives aborted or failed turns.
- [ ] Round-trip legacy persisted rows and modern assistant/tool/assistant rows through `storedToUiMessages` and `reduceChat({ type: "load" })`. Assert cloned `usage` and `route` survive display snapshots and tool-row merging.
- [ ] Run:

```bash
npx vitest run --project node tests/chat/usage-client.test.ts tests/chat/usage-reducer.test.ts tests/chat/usage-hydration.test.ts
```

### Green

- [ ] Define JSON-safe `UsageSnapshotQuery` with optional numeric `since` and `until`, and optional string `provider`, `model` and `scope`. Exclude session IDs and tags.
- [ ] Define `UsageSnapshotTotals` with required `requests`, `inputTokens`, `outputTokens`, `totalTokens`, `estimatedCostUsd`, and optional `cachedInputTokens`, `unpricedRequests`, `unreportedRequests`. `UsageSnapshotRow` extends it with `key: string | null`.
- [ ] Define `UsageSnapshotCap` with `spentUsd`, `capUsd`, optional `utilization`, `exceeded` and `blocked`. Define `UsageSnapshotBudget` with `"warn" | "enforce"` mode, optional total and provider caps containing `provider: string`.
- [ ] Define `UsageSnapshot` with `generatedAt`, `query`, `totals`, optional `byProvider`, `byModel`, `byScope`, `budget` and `truncated`. Use readonly arrays and fields.
- [ ] Implement the public client contract:

```ts
export interface UsageClient {
  get(
    query?: UsageSnapshotQuery,
    options?: { signal?: AbortSignal },
  ): Promise<UsageSnapshot>;
}

export interface UsageEndpoints {
  readonly usage: string;
}

export interface CreateUsageClientOptions {
  endpoint?: string;
  apiBase?: string;
  headers?: HeadersInit;
  credentials?: RequestCredentials;
  fetch?: typeof globalThis.fetch;
}
```

- [ ] Implement `usageEndpoints(apiBase = "/api"): UsageEndpoints`, matching existing endpoint normalization and returning `{ usage: "${normalizedBase}/ai/usage" }`. Keep `chatEndpoints()` unchanged.
- [ ] Implement `isUsageSnapshot(value: unknown): value is UsageSnapshot` with nested structural checks, valid modes and booleans, finite non-negative values and safe epoch timestamps. Validate query keys and bounds consistently with Task 4.
- [ ] Implement `createUsageClient(options?: CreateUsageClientOptions): UsageClient`. Resolve explicit endpoint before API base, encode only allowed defined query keys using `URLSearchParams`, forward the signal and options, request no-store, reject unsuccessful responses safely and validate decoded JSON.
- [ ] Add optional `cachedInputTokens`, `estimatedCostUsd` and `costIncomplete` to `ChatUsage`. Extend the native Chat Event validator. Add optional `usage` and `route` to `UiMessage` and `StoredChatMessage`, plus optional `usage` to `ChatSessionSummary`.
- [ ] Implement internal immutable helpers for summing `ChatUsage` and aggregating completed assistant messages. Sum only finite non-negative reported values, preserve zero, avoid double-counting cached input and carry partial pricing. Leave absent usage undefined.
- [ ] Add optional `sessionUsage?: ChatUsage` to `ChatState`. Store cloned `done.usage` and `done.route` on the active streaming assistant row. Derive session totals from completed assistant rows on initialization, completion, `load` and truncation. Preserve the existing last-turn `state.usage` and `state.route` behavior.
- [ ] Use the existing `load` action for hydration. Ensure duplicated terminal events cannot overwrite a completed row's accounting or increment totals. Clone nested metadata during state initialization and loading.
- [ ] In `storedToUiMessages`, preserve usage and route on the logical assistant message, including the display snapshot branch. Never copy accounting metadata from user or tool rows.
- [ ] Re-export the client protocol from `src/chat/index.ts`. Document the public snapshot fields, Fetch options, signal cancellation, reporting limitations and additive protocol-v1 behavior without importing AI or server types in Chat client code.
- [ ] Re-run the focused tests, then `npm run typecheck` and `npm run build`.

**Commit:** `feat(chat): add usage snapshots, fetch client and session accounting`

---

## Task 4 — Usage Service, HTTP handler and Chat Engine accounting

**Seat:** `implementer-deep`

**Glossary and seams:** Usage Service, Usage Snapshot, Usage Attribution, Chat Engine, Router Stream Adapter, Tool Loop, Chat Session Store, Agent Definition.

**Files**

- Create `src/chat/server/usage-service.ts`, `src/chat/server/usage-handler.ts`.
- Modify `src/chat/server/chat-engine.ts`, `src/chat/server/router-adapter.ts`, `src/chat/server/tool-loop.ts`, `src/chat/server/handler.ts`, `src/chat/server/stores/memory.ts`, `src/chat/server/index.ts`.
- Create `tests/chat/usage-service.test.ts`, `tests/chat/usage-handler.test.ts`, `tests/chat/engine-usage.test.ts`.

### Red

- [ ] Dispatch `tester` first. Pass invalid times, reversed/equal windows, blank strings, overlong fields, unknown keys, repeated scalar query parameters, floats, exponent notation, `NaN`, unsafe integers and negative timestamps. Expect sanitized `400 bad_request`.
- [ ] Record two tenants' data. Resolve authenticated tenant tags and session IDs server-side. Assert each result contains only that principal's totals and no private fields, including fields injected into nested custom ledger rows.
- [ ] Assert budget defaults to visible without `resolveQuery`, hidden with `resolveQuery`, and visible with explicit `includeBudget: true`. Verify the resolver may return a promise.
- [ ] Exercise `401 unauthorized`, `403 forbidden`, `400 unsupported_usage_query`, `503 usage_unavailable`, `500 internal`, unsupported methods and `Cache-Control: no-store`. Assert raw errors reach `onError` without appearing in response bodies, even when the callback throws.
- [ ] Run a scripted Chat Engine tool loop with two model calls. Assert scope/session tags on both Router requests, cached-input totals, summed costs, final route and one accounted assistant row. Repeat with custom display parts and with one unpriced step.
- [ ] Test explicit attribution, async attribution, agent attribution with a session ID and the default Chat attribution. Assert aborted and failed turns produce no completed usage. Verify `memorySessionStore.list()` and a reloaded transcript match the live aggregate.
- [ ] Run:

```bash
npx vitest run --project node tests/chat/usage-service.test.ts tests/chat/usage-handler.test.ts tests/chat/engine-usage.test.ts
```

### Green

- [ ] Define the transport-neutral service and options:

```ts
export interface UsageService<Ctx = unknown> {
  get(ctx: Ctx, query?: UsageSnapshotQuery): Promise<UsageSnapshot>;
}

export interface CreateUsageServiceOptions<Ctx = undefined> {
  router: Router;
  resolveQuery?: (
    ctx: Ctx,
    query: UsageSnapshotQuery,
  ) => UsageQuery | Promise<UsageQuery>;
  includeBudget?: boolean;
}
```

- [ ] Export `UsageServiceError` and a typed error code union covering `bad_request`, `unsupported_usage_query`, `unauthorized`, `forbidden`, `usage_unavailable` and `internal`. Use fixed client-safe messages. Preserve unexpected errors for server-side logging.
- [ ] Implement `createUsageService<Ctx = undefined>(options: CreateUsageServiceOptions<Ctx>): UsageService<Ctx>`. Validate own public query keys, safe non-negative integer milliseconds and `since < until`. Trim non-empty strings and cap scope at 64 characters and provider/model at 256 characters. Share these limits with native and RPC validation.
- [ ] Pass a fresh validated public query to `resolveQuery`. Use its returned effective query for accounting and keep the original allowed public query for the snapshot. Reject invalid server-owned filters instead of dropping a restrictive filter and broadening the result.
- [ ] Map missing Router reporting to `usage_unavailable` and `UnsupportedUsageQueryError` to `unsupported_usage_query`. Project every total, row and cap through explicit property selection. Return a fresh snapshot and reject malformed custom ledger reports as internal errors. Apply `includeBudget ?? (resolveQuery === undefined)`.
- [ ] Define `CreateUsageHandlerOptions<Ctx = undefined>` with `service`, optional `authorize(req: Request): Ctx | null | Promise<Ctx | null>` and optional `onError(err: unknown, ctx: Ctx | undefined): void`. Export `UsageHandler = (req: Request) => Promise<Response>`.
- [ ] Implement `createUsageHandler<Ctx = undefined>(options: CreateUsageHandlerOptions<Ctx>): UsageHandler`. Allow GET only, return 405 with `Allow: GET` on other methods, reject repeated or unknown query keys and accept only decimal integer timestamp syntax. Set no-store on every response.
- [ ] Return the standard `{ error: { code, message, retryable } }` envelope with the specified HTTP mappings. Treat authorization returning `null` as 401. Honor explicit forbidden errors. Isolate logging failures and never forward provider or ledger exception text.
- [ ] Add `usageAttribution?: UsageAttribution | ((ctx: Ctx, info: { sessionId: string }) => UsageAttribution | undefined | Promise<UsageAttribution | undefined>)` to `CreateChatEngineOptions<Ctx>`. Forward it through the Chat Handler's engine construction path.
- [ ] Resolve attribution once per logical turn after the session ID is available. Prefer explicit engine attribution, then agent attribution merged with the actual session ID, then `{ scope: "chat", sessionId }`. Preserve custom scopes and tags.
- [ ] Thread attribution through `RunToolLoopOptions`, `RouterStreamInput` and the default stream adapter's request. On `finish`, copy cached input tokens and estimate the serving model's cost through `router.usage?.estimate(event.route.model, event.usage)`.
- [ ] Extend `addUsage()` using the shared internal Chat aggregation helper. Sum every model step, preserve zeros and mark `costIncomplete` when reported tokens cannot be priced or partial estimates are combined. Do not present unknown cost as a known zero.
- [ ] Refactor `rowsForPersistence` so its existing `!sawCustom` fast path also attaches completed usage and route. Attach metadata to exactly the first assistant row and retain custom `displayParts` semantics. Keep abort persistence free of completed accounting.
- [ ] Clone usage and route in memory-store reads and writes. Derive list summaries from accounted assistant rows and recompute after truncation. Preserve sessions without usage.
- [ ] Export service, handler, options, errors and related types from `src/chat/server/index.ts`. Document principal scoping, budget disclosure defaults, query validation, HTTP status codes and a compiling `resolveQuery` example.
- [ ] Re-run the focused command, then `npx vitest run --project node tests/chat`, `npm run typecheck` and `npm run build`.

**Commit:** `feat(chat-server): report scoped usage and persist tool-loop costs`

---

## Task 5 — Eval target, judge, panel and copilot accounting

**Seat:** `implementer-deep`

**Glossary and seams:** Eval Target, Eval Scorer, Judge Panel, Eval Run, Eval Case, Eval Copilot, Usage Attribution, Usage Ledger.

**Files**

- Create `src/eval/server/usage.ts`.
- Modify `src/eval/types.ts`, `src/eval/stats.ts`, `src/eval/protocol.ts`, `src/eval/index.ts`, `src/eval/server/targets.ts`, `src/eval/server/run-executor.ts`, `src/eval/server/engine.ts`, `src/eval/server/validation.ts`, `src/eval/server/copilot.ts`, `src/eval/server/scorers/types.ts`, `src/eval/server/scorers/llm-judge.ts`.
- Create `tests/eval/usage-metrics.test.ts`, `tests/eval/usage-targets.test.ts`, `tests/eval/usage-judges.test.ts`, `tests/eval/usage-protocol.test.ts`.

### Red

- [ ] Dispatch `tester` first. Construct an Eval Case with target usage of 100 input, 20 output, 40 cached and `$0.10`, plus two scorer results totaling 50 input, 10 output and `$0.03`. Assert target metrics remain 120 tokens and `$0.10`, scorer usage remains separate, and combined usage is 180 tokens and approximately `$0.13`.
- [ ] Test empty runs, old artifacts, missing output, scorer-only usage, known zero cost, cached zero, mixed partial estimates, `NaN`, infinities, negative numbers and overflowing sums. Ensure invalid values cannot contaminate run totals.
- [ ] Exercise both Router prompt and structured targets. Verify actual route model pricing, explicit table precedence over Router pricing, Router precedence over built-in pricing, known zero rates and unknown models.
- [ ] Capture target, single judge and every panel member's attribution. Verify `runId`, `caseId`, `scorerId` and role tags. Include scorer preview without a run ID and a real engine execution that passes the run ID.
- [ ] Test a mixed-success panel, minimum-success failure and missing token reports. Successful completions contribute once even when the panel fails its threshold. Failed provider calls have no fabricated token usage.
- [ ] Assert `createEvalCopilotAgent()` carries Eval/copilot attribution. Verify Eval Event encoding and native validation preserve new fields and reject malformed metrics.
- [ ] Run:

```bash
npx vitest run --project node tests/eval/usage-metrics.test.ts tests/eval/usage-targets.test.ts tests/eval/usage-judges.test.ts tests/eval/usage-protocol.test.ts
```

### Green

- [ ] Add `EvalUsageMetrics` with optional `inputTokens`, `outputTokens`, `cachedInputTokens`, `costUsd` and `costIncomplete`. Add optional `cachedInputTokens` to `EvalTargetOutput`, `usage` to `EvalScorerResult`, and `scorerUsage` and `combinedUsage` to `EvalRunMetrics`.
- [ ] Implement and export pure helpers:

```ts
export function mergeEvalUsage(
  ...values: readonly (EvalUsageMetrics | undefined)[]
): EvalUsageMetrics | undefined;

export function computeCaseUsage(
  result: EvalCaseResult,
): {
  targetUsage?: EvalUsageMetrics;
  scorerUsage?: EvalUsageMetrics;
  combinedUsage?: EvalUsageMetrics;
};
```

- [ ] Filter every numeric input using `Number.isFinite(value) && value >= 0`. Preserve explicit zero, avoid inventing absent fields and guard computed sums against overflow. Carry `costIncomplete` when token-bearing usage lacks a usable price.
- [ ] In `computeRunMetrics`, aggregate target cost and token counts exclusively from target outputs. Aggregate scorer usage across scorer results and combined usage across both sources. Preserve previous metric fields and historical artifacts without new fields. Leave scoring, Wilson intervals and latency calculations unchanged.
- [ ] Extend native Eval protocol guards for target cached tokens, scorer usage and run metrics. Extend `validation.ts` and the target output allowlist/sanitizer in `targets.ts` to retain valid cached counts.
- [ ] Implement a server-only completion-to-usage helper using the serving route and normalized reported counts. Apply exact-model explicit `options.pricing` first, then `router.usage?.estimate`, then known `DEFAULT_MODEL_PRICING`. Use own-property lookup and nullish checks so zero-priced models remain zero.
- [ ] Widen prompt and structured target Router picks to include optional `usage`, preserving compatibility with `complete`-only and `completeObject`-only adapters. Add `{ scope: "eval", tags: { role: "target", runId: ctx.runId, caseId: ctx.caseId } }` to both requests.
- [ ] Add `runId?: string` to `EvalScorerContext` and include optional `usage` in `EvalJudgeRouter`'s Router pick. Pass `active.run.id` through `runScorerBatch()` and `executeScorerSafely()` in `run-executor.ts`. Preserve the engine's preview behavior without inventing a run ID.
- [ ] Add judge attribution at the structured request construction boundary using `ctx.evalCase.id`, `ctx.spec.id` and the optional run ID. Omit missing identifiers instead of serializing `undefined`.
- [ ] Extract `structured.completion` usage from single judges. Have panel promises return internal `{ vote, usage }` results, preserve the public vote shape and aggregate successful completion usage once into the scorer result on both success and insufficient-quorum paths.
- [ ] Set `usageAttribution: { scope: "eval", tags: { role: "copilot" } }` in the copilot agent definition.
- [ ] Export `EvalUsageMetrics`, `mergeEvalUsage` and `computeCaseUsage` from `src/eval/index.ts`. Document target-only legacy totals, optional combined metrics, partial pricing and exact-model pricing precedence. Include a compiling pure-helper example.
- [ ] Re-run the focused command, then `npx vitest run --project node tests/eval`, `npm run typecheck` and `npm run build`.

**Commit:** `feat(eval): account for target, judge and panel usage by run`

---

## Task 6 — Independent Pelen Server usage feature

**Seat:** `implementer-deep`

**Glossary and seams:** Pelen Server, Pelen Feature, Base Path, Origin Guard, Usage Service, Web-standard Core, Entry Point Manifest.

**Files**

- Create `src/server/features/usage.ts`.
- Modify `src/server/types.ts`, `src/server/create-pelen-server.ts`, `src/server/index.ts`.
- Create `tests/server/usage-feature.test.ts`.
- Verify `tests/boundaries.test.ts`, `tests/server/runtime-agnostic.test.ts`.

### Red

- [ ] Dispatch `tester` first. Compose a shared-router server, an explicitly overridden feature router and a service-only server. Assert correct service selection and failure at composition for missing reporting capability or mutually exclusive options.
- [ ] Assert the route manifest contains one GET usage route under `/api/ai/usage`, a custom base and a root base. Check health/version feature reporting, canonical ordering, route conflicts and omission when the slot is absent.
- [ ] Verify shared authorization executes exactly once and its context reaches `resolveQuery`. Test denied authorization, unknown parameters, unsupported legacy queries, sanitized ledger errors and `onError` reporting with `feature: "usage"`.
- [ ] Verify GET follows the composer's existing safe-method Origin Guard semantics, unsupported methods return 405 and unsafe existing routes retain their established guard behavior.
- [ ] Run:

```bash
npx vitest run --project node tests/server/usage-feature.test.ts
```

### Green

- [ ] Add `"usage"` to `PelenFeatureName` and `usage?: PelenFeature<"usage", Ctx>` to the existing `PelenServerBaseOptions<Ctx>` underlying `PelenServerOptions<Ctx>`. Update feature and health TSDoc.
- [ ] Add the slot to `SLOT_ORDER`, `ROUTE_SLOT_ORDER`, `CANONICAL` and the feature factory-name mapping in `create-pelen-server.ts`. Place usage after settings in report order and preserve settings-before-chat construction.
- [ ] Define `UsageFeatureOptions<Ctx = undefined>` as a discriminated union of `{ service: UsageService<Ctx>; router?: never; resolveQuery?: never; includeBudget?: never }` and `{ service?: never; router?: Router; resolveQuery?: CreateUsageServiceOptions<Ctx>["resolveQuery"]; includeBudget?: boolean }`.
- [ ] Implement `usageFeature<Ctx = undefined>(options?: UsageFeatureOptions<Ctx>): PelenFeature<"usage", Ctx>` using `MOUNT`, `InternalFeature` and `InternalRoute` from `../internal.js`. Import only Chat, Chat Server and AI leaf files.
- [ ] Resolve the explicit service or `options.router ?? env.router` at mount time. Throw a configuration `TypeError` when the selected Router has no reporting capability. Create the Usage Service once per mount.
- [ ] Derive the relative route from `usageEndpoints("").usage`, mount GET only, obtain authorization context through `env.ctxOf(req)` and route internal errors through `env.report`. Retain the shared composer's response and authorization pipeline.
- [ ] Export the factory and options from `src/server/index.ts`. Include a compiling shared-router example and document independent access control and deployment-wide budgets.
- [ ] Build and verify both source and built import boundaries:

```bash
npm run build
npx vitest run --project node tests/server/usage-feature.test.ts tests/boundaries.test.ts tests/server/runtime-agnostic.test.ts
npm run typecheck
```

- [ ] Keep the existing closure checks active over JavaScript and declarations. Do not weaken rules, add host exemptions or introduce area barrel imports.

**Commit:** `feat(server): mount read-only usage reporting as an independent feature`

---

## Task 7 — RPC Usage Snapshot schemas, router and client

**Seat:** `implementer-deep`

**Glossary and seams:** Usage Snapshot, Usage Service, RPC Router, RPC Fetch Handler, Chat Protocol, Eval Run, Optional Peers.

**Files**

- Create `src/rpc/usage-schemas.ts`, `src/rpc/server/routers/usage.ts`.
- Modify `src/rpc/schemas.ts`, `src/rpc/eval-schemas.ts`, `src/rpc/types.ts`, `src/rpc/client.ts`, `src/rpc/index.ts`, `src/rpc/server/router.ts`, `src/rpc/server/index.ts`.
- Create `tests/rpc/usage-schemas.test.ts`, `tests/rpc/usage-router.test.ts`, `tests/rpc/usage-client.test.ts`.

### Red

- [ ] Dispatch `tester` first. Run the same valid and malformed snapshot corpus through native and Zod validation. Check safe timestamp bounds, non-empty strings, forbidden session/tag filters, invalid ranges, nested costs, coverage counts, nullable scope and budget caps.
- [ ] Verify legacy and modern Chat `done`, UI message, stored message and session summary payloads retain optional usage and route. Verify Eval target, scorer, case, run and streamed event schemas retain all new metrics.
- [ ] Test `usage.get` with no input, a valid input, a tenant context, invalid query fields, unsupported filters, unavailable reporting and internal service errors. Reject invalid service output and ensure exception text is sanitized.
- [ ] Exercise root composition with usage alone and alongside Chat/Eval. Include compile-time inference checks for the context and `createPelenClient<typeof router>()`.
- [ ] Verify `trpcUsageClient` forwards supplied signals, rejects invalid returned data and handles optional breakdowns.
- [ ] Run:

```bash
npx vitest run --project node tests/rpc/usage-schemas.test.ts tests/rpc/usage-router.test.ts tests/rpc/usage-client.test.ts
```

### Green

- [ ] Export `UsageSnapshotQuerySchema`, `UsageSnapshotTotalsSchema`, `UsageSnapshotRowSchema`, `UsageSnapshotCapSchema`, `UsageSnapshotBudgetSchema` and `UsageSnapshotSchema` from `usage-schemas.ts` and the RPC client barrel.
- [ ] Use strict Zod v4 objects for public reporting queries and payloads, finite non-negative numbers, safe integer timestamps, the Task 4 field bounds and cross-field window validation. Ensure field optionality and enum values match the native protocol.
- [ ] Extend the existing private `ChatUsageSchema`, `ChatSessionSummarySchema`, `StoredChatMessageSchema` and Chat Event validation. Define `UiMessageSchema` using existing `UiMessagePartSchema`, attachment, route, lifecycle and error schemas. Preserve `usage` and `route` during Zod parsing. Export documented `ChatUsageSchema` and `UiMessageSchema`.
- [ ] Define a reusable Eval usage schema and extend `EvalTargetOutputSchema`, `EvalScorerResultSchema` and `EvalRunMetricsSchema` in `eval-schemas.ts`. Retain compatibility with old run payloads.
- [ ] Define and export `UsageTrpcClientLike` with `usage.get.query(input?: UsageSnapshotQuery, opts?: TrpcCallOptions): Promise<UsageSnapshot>`. Implement `trpcUsageClient(client: UsageTrpcClientLike): UsageClient` with signal forwarding and response validation.
- [ ] Define `CreateUsageTrpcRouterOptions<Ctx extends object | undefined = undefined>` with `service: UsageService<Ctx>` and optional `trpc: PelenTrpcInstance<PelenTrpcContext<Ctx>>`.
- [ ] Implement `createUsageTrpcRouter<Ctx extends object | undefined = undefined>(options: CreateUsageTrpcRouterOptions<Ctx>)` using `createPelenTrpc`, `resolveServiceContext`, optional validated input, validated output and a GET-style query procedure.
- [ ] Map `bad_request` and `unsupported_usage_query` to `BAD_REQUEST`, unavailable reporting to `SERVICE_UNAVAILABLE`, authorization failures to `UNAUTHORIZED` or `FORBIDDEN`, and unexpected errors to `INTERNAL_SERVER_ERROR`. Retain sanitized public messages.
- [ ] Add `usage?: AnyTRPCRouter | TRPCRouterRecord` to `PelenRouterSubRouters`, extend `InferPelenContext` with another `NarrowContext`, and conditionally populate `record.usage`.
- [ ] Export the adapter, schemas, client-like type, server factory, options and router type from their correct Entry Points. Document signal forwarding and provide a compiling service-to-client composition example.
- [ ] Re-run the focused command, then `npx vitest run --project node tests/rpc`, `npm run typecheck` and `npm run build`.

**Commit:** `feat(rpc): expose validated usage reporting and accounting metadata`

---

## Task 8 — Shared formatters, CostBadge, controller and UsageCostPanel

**Seat:** `implementer-deep`

**Glossary and seams:** Usage Cost Panel, Usage Snapshot, Usage Client, Budget Policy, API Base, Pelen API Context, UI primitives.

**Files**

- Create `src/ui/ai/format-usage.ts`, `src/ui/ai/cost-badge.tsx`, `src/ui/ai/create-usage-cost.ts`, `src/ui/ai/usage-cost-panel.tsx`.
- Modify `src/ui/api/pelen-api.tsx`, `src/ui/ai/provider-status-list.tsx`, `src/ui/index.ts`.
- Create `tests/ui/format-usage.test.tsx`, `tests/ui/cost-badge.test.tsx`, `tests/ui/create-usage-cost.test.tsx`, `tests/ui/usage-cost-panel.test.tsx`.

### Red

- [ ] Dispatch `tester` first. Test USD formatting at zero, negative zero, `0.00001`, `0.0001`, `0.0099`, `0.01`, `0.999`, `1`, negative signed deltas, undefined, `NaN` and infinities.
- [ ] Test compact token thresholds at 999, 1,000, 1,200, 2,400,000 and 1,100,000,000, plus exact full formatting, non-finite values and negatives.
- [ ] Render the badge with cost only, tokens only, both, valid zero, partial estimates and no usable values. Check readable accessible labels, exact token disclosure and absence of empty markup.
- [ ] Use a fake clock and deferred client promises for default range, all ranges, same-range refresh, initial error, refresh error, failed range switch, stale response, aborted request and owner disposal. Assert no preset sends `until`.
- [ ] Verify endpoint precedence across panel controller, explicit client, endpoint, API base, provider context and default. Assert `pelenEndpoints()` gains usage while `chatEndpoints()` stays unchanged.
- [ ] Render panel loading, empty, complete, legacy aggregate-only, unpriced, truncated and failed states. Test keyboard-accessible labels, range changes, refresh, tab selection, supported-only tabs, unscoped rows, descending costs and live status.
- [ ] Test warn, enforce, exceeded and blocked budgets, including zero cap and utilization above 100%. Assert the visual progress is clamped and numeric text retains the actual percentage.
- [ ] Run:

```bash
npm run build
npx vitest run --project ui tests/ui/format-usage.test.tsx tests/ui/cost-badge.test.tsx tests/ui/create-usage-cost.test.tsx tests/ui/usage-cost-panel.test.tsx
```

### Green

- [ ] Implement and export:

```ts
export function formatCostUsd(
  value: number | undefined,
  options?: { signed?: boolean },
): string;

export function formatTokenCount(
  value: number | undefined,
  options?: { compact?: boolean },
): string;
```

- [ ] Return `—` for invalid counts and unsigned negative costs. Render exact zero as `$0.00`, tiny costs as `<$0.0001`, four decimals below `$0.01`, three below `$1`, and two at or above `$1`. Apply `+` or `-` to nonzero signed amounts only.
- [ ] Format valid token counts compactly by default with `k`, `M` and `B`, omitting redundant `.0`. Use `toLocaleString("en-US")` for full counts. Replace duplicate private formatting in `ProviderStatusList`.
- [ ] Implement `CostBadgeProps` with optional `costUsd`, `tokens`, `costIncomplete` and `class`. Export `CostBadge(props: CostBadgeProps): JSX.Element`. Render a compact themed tabular-number badge, exact token title and accessible estimate explanation. Return no badge when both measurements are unusable.
- [ ] Extend `PelenEndpoints` with `UsageEndpoints` and merge `...usageEndpoints(apiBase)` in `pelenEndpoints`. Update provider TSDoc to include usage consumers.
- [ ] Define the controller contract:

```ts
export type UsageCostRange = "24h" | "7d" | "30d" | "all";

export interface CreateUsageCostOptions {
  client?: UsageClient;
  endpoint?: string;
  apiBase?: string;
  initialRange?: UsageCostRange;
}

export interface UsageCostController {
  snapshot: Accessor<UsageSnapshot | undefined>;
  range: Accessor<UsageCostRange>;
  loading: Accessor<boolean>;
  refreshing: Accessor<boolean>;
  error: Accessor<Error | undefined>;
  setRange(range: UsageCostRange): void;
  refresh(): Promise<void>;
}
```

- [ ] Implement `createUsageCost(options: CreateUsageCostOptions = {}): UsageCostController`. Resolve client before endpoint, explicit API base, `usePelenApi()?.apiBase` and defaults. Start with `"7d"`, compute `since` at each request for 24 hours, 7 days or 30 days, and send an empty query for all time.
- [ ] Use one `AbortController` per request and a monotonically increasing request identifier. Ignore stale success, error and cleanup callbacks. Preserve the previous same-range snapshot during refresh, clear it when switching ranges and abort on Solid owner disposal.
- [ ] Define `UsageCostPanelProps extends CreateUsageCostOptions` with optional `controller` and `class`. Reuse an explicit controller without creating a second client or initial request.
- [ ] Compose the panel with existing Card, MetricCard, Select, Button, ProgressBar, Tabs, Table, Badge, Skeleton, Alert and EmptyState primitives. Use existing theme tokens, responsive grids, tabular numerals, visible focus states and horizontally scrollable tables.
- [ ] Render a labeled range selector with “Last 24 hours”, “Last 7 days”, “Last 30 days” and “All time”, a Refresh action and an accessible status live region.
- [ ] Show estimated spend, requests, total tokens with input/output subtitle and cached input tokens. Distinguish unavailable data from zero.
- [ ] Render available budget caps with “Across retained usage”, `Warn only`, `Enforcing`, `Exceeded` and `Blocked` states. Clamp only visual progress. Handle zero caps without division by zero.
- [ ] Render available Providers, Models and Scopes tabs. Copy before sorting, support aggregate-only reports, label null scopes “Unscoped”, and disclose unavailable breakdowns.
- [ ] Show updated time, “Estimated using configured rates”, incomplete pricing, missing token reports and truncated retention. Present retryable errors without discarding valid same-range data.
- [ ] Export formatters, props, controller types, controller and components from `src/ui/index.ts`. Add compiling JSX examples for the standalone panel, explicit client and partial-cost badge.
- [ ] Re-run the focused tests, then `npm run typecheck`, `npm run lint` and `npm run build`.

**Commit:** `feat(ui): add usage cost panel, controller and shared cost formatting`

---

## Task 9 — Chat and Eval cost visibility, including issue #54

**Seat:** `implementer-deep`

**Glossary and seams:** Chat Session, Chat Message, Chat Renderer, Usage Cost Panel, Eval Case, Eval Run, Judge Panel, Eval Comparison.

**Files**

- Modify `src/ui/chat/create-pelen-chat.ts`, `src/ui/chat/chat-renderers.tsx`, `src/ui/chat/chat-sidebar.tsx`, `src/ui/chat/chat-panel.tsx`, `src/ui/chat/chat-thread.tsx`, `src/ui/chat/chat-message.tsx`.
- Modify `src/ui/eval/eval-case-inspector.tsx`, `src/ui/eval/eval-overview.tsx`, `src/ui/eval/eval-run-workspace.tsx`, `src/ui/eval/eval-compare-view.tsx`.
- Create `tests/ui/chat-usage.test.tsx`, `tests/ui/eval-case-usage.test.tsx`, `tests/ui/eval-run-usage.test.tsx`, `tests/ui/eval-compare-usage.test.tsx`.

### Red

- [ ] Dispatch `tester` first. Render a completed assistant with cost and tokens through each Chat surface. Assert default output remains unchanged, `showUsage` enables the badge and user, streaming, failed and aborted messages cannot display completed usage.
- [ ] Verify sidebar inheritance through its children, explicit child `false` overriding inherited `true`, direct panel/thread/message opt-in and one session summary per panel.
- [ ] Exercise live completion, hydrated sessions, regeneration, truncation and reset through `createPelenChat`. Assert the compact summary updates reactively and does not double-count tool steps.
- [ ] Reproduce `#54` using finite tokens with `costUsd: 0`. Expect `$0.00`. Test zero tokens, one missing count, negative numbers, `NaN`, infinities, an overflowing sum, missing cost and cost-only output.
- [ ] Render target-only historical Eval artifacts and modern scorer/combined usage. Verify target and judge breakdowns, partial estimates, workspace header totals and positive, negative, tiny and zero comparison deltas.
- [ ] Run:

```bash
npm run build
npx vitest run --project ui tests/ui/chat-usage.test.tsx tests/ui/eval-case-usage.test.tsx tests/ui/eval-run-usage.test.tsx tests/ui/eval-compare-usage.test.tsx
```

### Green

- [ ] Add an optional `sessionUsage?: Accessor<ChatUsage | undefined>` to `PelenChat` for compatibility with existing user-created controller objects. Expose `() => state.sessionUsage` from `createPelenChat`.
- [ ] Add documented `showUsage?: boolean` to the shared Chat renderer props and resolve it using the existing `ChatRendererScope` context. Preserve explicit `false` with nullish precedence. Ensure `ChatSidebar`, `ChatPanel`, `ChatThread` and `ChatMessage` each support direct opt-in.
- [ ] In `ChatMessage`, render `CostBadge` only for completed assistant messages with usable accounting. Prefer reported total tokens, otherwise sum guarded input and output values. Pass estimated cost and incomplete coverage through unchanged. Show a route model hint only when available.
- [ ] In `ChatPanel`, render one compact session summary from `chat.sessionUsage?.()` when enabled. Let a sidebar hosting a panel inherit the setting without producing duplicate summaries. Preserve existing layout with usage disabled.
- [ ] In `EvalCaseInspector`, replace private token/cost display logic with guarded metrics from `computeCaseUsage` and shared formatters. Validate each input, output, computed sum and cost independently. Render finite zero costs explicitly. Retain the target, judge and combined distinction where scorer usage exists.
- [ ] In `EvalOverview`, select combined metrics when scorer usage is available. Show target and judge spend in the subtitle and retain the historical target-only fallback.
- [ ] In `EvalRunWorkspace`, add an accessible compact run cost/token summary beside pass rate and latency. Handle a run without metrics and reactive updates without displaying fabricated zeros.
- [ ] In `EvalCompareView`, use `formatCostUsd(delta, { signed: true })`. Retain the existing comparison metric semantics and avoid changing historical target-cost delta computation.
- [ ] Update TSDoc for each changed Chat option, reactive accessor and Eval display contract. Include a compiling `<ChatPanel chat={chat} showUsage />` example and document the default.
- [ ] Re-run focused tests, then `npx vitest run --project ui`, `npm run typecheck` and `npm run build`.

**Commit:** `feat(ui): surface chat and eval costs and preserve valid zero spend (#54)`

---

## Task 10 — Demo integration, documentation, skills and stable public API

**Seat:** `implementer-deep`

**Glossary and seams:** Usage Attribution, Usage Scope, Usage Ledger, Usage Snapshot, Usage Service, Usage Cost Panel, Budget Policy, Entry Point Manifest, Testing Kit.

**Files**

- Create `demo/client/pages/usage.tsx`, `demo/server/usage.test.ts`, `tests/docs/usage-tracking.test.ts`.
- Modify `demo/server/app.ts`, `demo/server/eval/setup.ts`, `demo/client/trpc.ts`, `demo/client/app.tsx`, `demo/client/pages/assistant.tsx`.
- Modify `site/content/agents.md`, `site/content/ai.md`, `site/content/chat.md`, `site/content/eval.md`, `site/content/server.md`, `site/content/rpc.md`, `site/content/testing.md`, `site/content/components.json`.
- Modify `skills/pelen-ai/SKILL.md`, `skills/pelen-chat/SKILL.md`, `skills/pelen-eval/SKILL.md`, `skills/pelen-testing/SKILL.md`, `skills/pelen-ui/SKILL.md`, `skills/pelen/SKILL.md`.
- Regenerate `src/skills/data.ts`.
- Synchronize `GLOSSARY.md`, `docs/adr/0021-scoped-usage-accounting-and-reporting.md`.
- Modify `tests/public-api.test.ts`, `tests/__snapshots__/public-api.test.ts.snap`.
- Verify `tests/boundaries.test.ts`, `tests/server/runtime-agnostic.test.ts`.

### Red

- [ ] Dispatch `tester` first. Add demo integration tests against `createApp({})` using mock providers, without credentials or network provider calls. Verify the usage route, a completed Chat request, the resulting global and Chat-scoped report, and agreement between HTTP and tRPC totals.
- [ ] Assert a scoped request cannot retrieve private tags or session identifiers, empty reporting is usable before the first request and changing report ranges does not reset accumulated usage.
- [ ] Add documentation regression assertions for `#104` that target the existing `.pricing()` examples in the agents page and AI skill. Require typed `ModelPricing` references for the documented current models and reject embedded illustrative numeric rate objects in those examples.
- [ ] Assert the Testing Kit docs explain the empty default provider usage block and queryable recording ledger. Assert the component catalog and UI skill contain `UsageCostPanel` and `CostBadge`.
- [ ] Extend the explicit assertions in `tests/public-api.test.ts` for AI query helpers, Chat reporting, Chat Server service/handler, Eval usage helpers, RPC schemas and adapter, RPC server factory and `usageFeature`. Include the exact sorted server export list and preserve private helper exclusions.
- [ ] Run the following without updating snapshots and confirm the expected failures:

```bash
npm run build
npx vitest run --project node tests/public-api.test.ts tests/docs/usage-tracking.test.ts
npm --prefix demo run test -- server/usage.test.ts
```

### Green — Demo

- [ ] Reuse the `detected.router` and `memoryUsageLedger()` already created by `detectProviders` in `demo/server/providers.ts`. Do not instantiate a second accounting ledger or Router for reporting.
- [ ] In `demo/server/app.ts`, create one `createUsageService({ router: detected.router })`. Pass it to `usageFeature({ service })` and extend `createDemoPelenRouter` with `usage: createUsageTrpcRouter({ service })`.
- [ ] In `demo/server/eval/setup.ts`, preserve deterministic offline seeding and the existing live target/router selection. Forward the live Router's optional usage estimator through the judge adapter so configured rates survive the wrapper. Keep offline synthetic calls from creating artificial vendor spend.
- [ ] In `demo/client/trpc.ts`, export `usageClient = trpcUsageClient(pelenClient)`.
- [ ] Create `demo/client/pages/usage.tsx` with the existing page-header pattern and `<UsageCostPanel client={usageClient} />`. Add the `/usage` route and navigation entry in `demo/client/app.tsx`.
- [ ] Enable `showUsage` on the global Chat drawer and dedicated assistant panel. Keep demo imports restricted to public `@pelen/kit/*` specifiers and existing local demo modules.
- [ ] Verify the demo integration tests and compile its separate package:

```bash
npm --prefix demo run test
npm --prefix demo run typecheck
npm --prefix demo run build
```

### Green — Documentation and issue resolutions

- [ ] Fix `#104` in `site/content/agents.md` and `skills/pelen-ai/SKILL.md`. Add a type-only public import of `ModelPricing` and typed declarations for contracted rates:

```ts
import type { ModelPricing } from "@pelen/kit/ai";

declare const sonnetPricing: ModelPricing;
declare const lunaPricing: ModelPricing;
declare const glmPricing: ModelPricing;
```

- [ ] Reference `sonnetPricing` for `"claude-sonnet-5-5"`, `lunaPricing` for `"gpt-6-luna"` and `glmPricing` for `"glm-5.4"` where the existing example uses OpenCode Go. Include only declarations used by each snippet. Explain that applications supply their contracted USD-per-million rates. Preserve illustrative budget caps.
- [ ] Update `site/content/ai.md` and the AI skill with attribution normalization, security guidance, query filters, half-open windows, coverage flags, retention, pricing precedence, legacy ledger behavior and `Router.usage`.
- [ ] Update `site/content/chat.md` and the Chat skill with `UsageSnapshot`, `createUsageClient`, `createUsageService`, `createUsageHandler`, server-owned tenant filters, session totals, tool-loop attribution and `showUsage`.
- [ ] Update `site/content/eval.md` and the Eval skill with target, judge, panel and copilot attribution, cached input, target-only historical metrics, combined usage and incomplete pricing.
- [ ] Update `site/content/server.md` with `usageFeature`, shared Router and explicit-service examples, independent authorization, query validation, status mappings and the scoped-budget visibility default.
- [ ] Update `site/content/rpc.md` with `createUsageTrpcRouter`, `createPelenRouter({ usage })`, `trpcUsageClient`, typed context and signal forwarding.
- [ ] Resolve `#95` documentation in `site/content/testing.md` and `skills/pelen-testing/SKILL.md`. Explain `rig.router.status()` versus `rig.usage`, the default recording ledger, empty usage, filtering, `clear()` and `rig.verify()`.
- [ ] Add `CostBadge` and `UsageCostPanel` to `site/content/components.json` following the existing catalog schema. Include public imports, descriptions, documented props, usage examples and supported states. Update `skills/pelen-ui/SKILL.md` with both components, controller precedence, formatting thresholds, session opt-in and Eval behavior.
- [ ] Update `skills/pelen/SKILL.md` with a cross-entry-point setup using one Router and Usage Service. Keep the listed Entry Point count at 18.
- [ ] Reconcile the existing Usage Attribution, Usage Scope, Usage Snapshot, Usage Service and Usage Cost Panel glossary entries with implemented names. Document Cost Badge and coverage semantics where needed. Keep ADR-0021 accepted and synchronized with the final public contract.
- [ ] Regenerate embedded skills exclusively through `npm run skills:write`. Do not hand-edit generated documentation, declarations or API Reference pages.

### Green — Public API and verification

- [ ] Build before updating the runtime export snapshots:

```bash
npm run skills:write
npm run build
npx vitest run --project node tests/public-api.test.ts --update
```

- [ ] Inspect each changed snapshot against the intentionally exported runtime keys. Type-only interfaces must not appear as runtime exports. Verify that `src/index.ts` still re-exports only AI and internal aggregation helpers remain private.
- [ ] Check the source boundary and built declaration/runtime closure tests without relaxing their restrictions:

```bash
npx vitest run --project node tests/public-api.test.ts tests/docs/usage-tracking.test.ts tests/boundaries.test.ts tests/server/runtime-agnostic.test.ts
```

- [ ] Run the complete verification matrix in order:

```bash
npm run typecheck
npm run lint
npm run build
npm run test
npm run docs:coverage
npm run docs:check
npm run site:build
npm run verify:package
npm --prefix demo run typecheck
npm --prefix demo run test
npm --prefix demo run build
git diff --check
```

- [ ] Confirm all 18 existing Entry Points remain in the Entry Point Manifest. Confirm server-only consumers do not pull Solid/Kobalte, non-RPC consumers do not pull Zod/tRPC and Web-standard Core closures contain no Host Entry Point or Node built-ins.
- [ ] Record the actual package consumer/runtime results, including any explicitly skipped unavailable runtimes. Distinguish missing runtime coverage from passed checks.
- [ ] Inspect generated skill and documentation diffs for unintended changes, credentials, raw provider errors and unsupported model IDs. Confirm no release version, package dependency or deployment changes.
- [ ] Commit the integration, documentation, generated skills and reviewed public snapshots together.

**Commit:** `feat(demo): integrate usage reporting and document accounting contracts (#95, #104)`

---

## Final acceptance checklist

- [ ] Global, provider, model, scope, session and tag queries return correctly filtered totals without exposing server-owned attribution.
- [ ] Queryable and legacy two-method ledgers retain compatible behavior. Unsupported scoped legacy queries fail explicitly.
- [ ] Budget enforcement remains independent of reporting windows and scoped callers receive deployment budgets only when enabled.
- [ ] Reported zero cost, unknown pricing, missing tokens and retained-history truncation remain distinguishable.
- [ ] Provider Transport requests never contain accounting attribution.
- [ ] Chat protocol v1 remains additive. Live, persisted, hydrated and listed session totals agree, including multi-step tool turns.
- [ ] Eval target-only historical metrics retain their meaning. Judge and panel usage contributes exactly once to combined metrics.
- [ ] Issue `#54` renders finite `$0.00` and excludes invalid display values.
- [ ] Issue `#95` preserves the default Recording Usage Ledger and explains empty provider usage.
- [ ] Issue `#104` uses externally supplied typed pricing in both affected examples.
- [ ] HTTP and tRPC reporting share validation, authorization context and sanitized error behavior.
- [ ] The responsive Usage Cost Panel supports all four ranges, independent refresh, cancellation, accessible state changes, partial estimates and legacy reports.
- [ ] Demo Chat, live Eval and reporting share the configured Router and Usage Ledger.
- [ ] Public API snapshots, docs, skills, glossary and ADR match the implementation.
- [ ] The full verification matrix is green, with runtime skips explicitly reported.
- [ ] The active harness's review and verification evidence refers to the final committed HEAD. Release only run-owned resources and leave unrelated services untouched.
