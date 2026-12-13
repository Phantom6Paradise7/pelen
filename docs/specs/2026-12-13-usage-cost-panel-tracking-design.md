# Usage & Cost Panel UI and Global & Scoped AI Cost Tracking

- **Status:** Auto-approved (`auto-approve: true` — trigger: `"Use the oneshot skill end-to-end in full auto / full approval mode (auto-approve: true)"`)
- **Date:** 2026-12-13
- **Branch:** `feat/usage-cost-panel-tracking`
- **Risk Tier:** `T2` (standard; delegated design and plan drafts)
- **Related Issues:** Fixes `#54`, `#104`; documents `#95`
- **Related ADRs:** ADR-0016, ADR-0017, ADR-0020, ADR-0021

---

## 1. Purpose & Success Criteria

Applications built on `@pelen/kit` already record per-provider token counts and estimated USD spend in a database-agnostic `UsageLedger` and evaluate `BudgetPolicy` caps during routing. However:

1. Usage cannot be attributed to a feature/scope (`chat`, `eval`, or custom application scopes), session ID, or structured tags.
2. `UsageLedger` only supports `summary({ provider, since })` — there is no aggregate query or breakdown by provider, model, or scope.
3. Chat turns (`ChatUsage`, `UiMessage`, `StoredChatMessage`, `ChatSessionSummary`, `ChatState`) drop estimated USD cost and cached input tokens, and `@pelen/kit/ui` chat components render no usage or cost visibility.
4. Eval runs only capture target output cost (omitting LLM/VLM judge & panel scorer costs), `EvalRunWorkspace` omits cost display, and `EvalCaseInspector` lacks `Number.isFinite` guards and suppresses valid `$0` costs (`#54`).
5. There is no dedicated read-only usage reporting feature in `@pelen/kit/server` or `@pelen/kit/rpc`, and no `<UsageCostPanel>` UI component.
6. Docs examples in `site/content/agents.md` and `skills/pelen-ai/SKILL.md` hard-code illustrative `.pricing()` rates (`#104`), and `createTestRouter`'s default usage ledger behavior is under-documented (`#95`).

**Success Criteria:**
- Global and scoped AI usage and cost tracking works end-to-end across `@pelen/kit/ai`, `@pelen/kit/chat`, `@pelen/kit/chat/server`, `@pelen/kit/eval`, `@pelen/kit/eval/server`, `@pelen/kit/server`, `@pelen/kit/rpc`, `@pelen/kit/rpc/server`, and `@pelen/kit/ui`.
- All 18 existing Entry Points and their strict import-direction invariants (`tests/boundaries.test.ts`), Web-standard Core (zero `node:*` imports in web entry points), and database-agnostic seams remain intact.
- Existing custom `UsageLedger` implementations (`record` + `summary` only), Chat protocol v1 consumers, Eval artifacts, and `createTestRouter` tests remain fully backward-compatible.
- `<UsageCostPanel>`, `<CostBadge>`, shared cost/token formatters, opt-in Chat cost badges/session totals, and Eval cost displays (including `#54`) are polished, accessible, responsive, and wired live into `demo/`.
- Full verification passes: `typecheck`, `lint`, `build`, `test`, `docs:coverage`, `docs:check`, `site:build`, `verify:package`.

---

## 2. Approaches Considered

*Section status: auto-approved.*

### Approach A (Chosen): Optional `UsageLedger.query()`, `Router.usage`, dedicated `UsageService` + `usageFeature()`

- Extend `UsageRecord` with optional `attribution`, `pricingKnown`, and `tokensReported`, and add an optional `query?(filter?: UsageQuery): Promise<UsageReport>` method to `UsageLedger` (implemented by `memoryUsageLedger` in Web-standard Core).
- Expose read-only `router.usage` (`query()` + `estimate()`) on `Router` using the router's existing merged pricing table.
- Define client-safe isomorphic `UsageSnapshot` types, `usageEndpoints()`, `isUsageSnapshot()`, and `createUsageClient()` in `@pelen/kit/chat` (`src/chat/usage.ts`), preserving the strict boundary that `@pelen/kit/ui` and `@pelen/kit/rpc` never import `@pelen/kit/ai`.
- Build a transport-agnostic `UsageService` and Fetch handler `createUsageHandler` in `@pelen/kit/chat/server`, mount it via a dedicated `usageFeature()` in `@pelen/kit/server` at `GET {basePath}/ai/usage` (aligned with ADR-0017), and expose `createUsageTrpcRouter` + `trpcUsageClient` in `@pelen/kit/rpc*`.

**Trade-offs:** Adds a small domain-to-protocol projection layer in `UsageService`, in exchange for full backward compatibility with custom ledgers, efficient database-side aggregation for SQL/NoSQL adapters, independent authorization from AI settings, HTTP/tRPC parity, and zero changes to the 18 Entry Points.

### Approach B (Rejected): Extend `aiSettingsFeature()` and `AiSettingsSnapshot`

- Embed global/scoped usage reports inside `GET /api/ai/settings`.

**Why rejected:** Couples read-only cost reporting permissions to AI settings configuration, triggers provider status / cooldown / rate-limit assembly on every time-range switch, and bloats settings snapshots with time-windowed breakdown queries.

### Approach C (Rejected): Separate analytics observer outside `UsageLedger`

- Introduce a parallel event-driven cost collector alongside `UsageLedger`.

**Why rejected:** Creates a second accounting source that can drift from `BudgetPolicy` enforcement, duplicates pricing/token normalization, and forces consumers to wire two persistence seams.

---

## 3. Architecture & Module Interfaces

*Section status: auto-approved.*

### 3.1 `@pelen/kit/ai` — Attribution, Ledger Queries, Pricing & `Router.usage`

#### Attribution & Records (`src/ai/usage/types.ts`)
```ts
export type UsageScope = "chat" | "eval" | (string & {});

export interface UsageAttribution {
  readonly scope?: UsageScope;
  readonly sessionId?: string;
  readonly tags?: Readonly<Record<string, string>>;
}
```
- Add optional `attribution?: UsageAttribution` to `RequestOptions` (independent of OpenCode Go's `RequestOptions.session`).
- Add optional `attribution?: UsageAttribution`, `pricingKnown?: boolean`, and `tokensReported?: boolean` to `UsageRecord`.
- Normalization invariants (applied when capturing attribution at request start and inside `memoryUsageLedger.record`):
  - Own-property iteration only (`Object.keys`); strip prototype keys (`__proto__`, `constructor`, `prototype`).
  - Trim strings; drop empty strings.
  - Bound lengths: `scope` and tag keys <= 64 chars, `sessionId` and tag values <= 256 chars, max 16 tags per record.
  - Freeze/clone attribution so caller mutation after request start cannot mutate recorded entries.
  - Strip `attribution` in `RequestRun` before passing request options to any provider `Transport`. Preserve it across retries, fallback routes, structured-output retries, and streaming.
  - TSDoc warns callers never to place secrets, credentials, or raw prompt text in attribution values.

#### Queryable Usage Ledger (`src/ai/usage/types.ts`, `src/ai/usage/memory-ledger.ts`)
```ts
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

export interface UsageLedger {
  record(entry: UsageRecord): Promise<void>;
  summary(filter?: UsageSummaryFilter): Promise<UsageSummary>;
  query?(filter?: UsageQuery): Promise<UsageReport>;
}

export interface QueryableUsageLedger extends UsageLedger {
  query(filter?: UsageQuery): Promise<UsageReport>;
}
```
- `memoryUsageLedger(options?: MemoryUsageLedgerOptions): QueryableUsageLedger` implements `query()` in a single pass with `Map` aggregation:
  - Filters combine with logical AND; `tags` require exact match for every requested key/value.
  - Time window is half-open `[since, until)` in epoch ms (`since <= timestamp` and `timestamp < until`).
  - `inputTokens` includes cached input tokens (matching existing Router conventions); `totalTokens = inputTokens + outputTokens`.
  - `cachedInputTokens` is summed when present (`> 0` or reported).
  - `unpricedRequests` counts entries with `pricingKnown === false`; `unreportedRequests` counts entries with `tokensReported === false`.
  - `byProvider`, `byModel` (grouped by exact `model` ID), and `byScope` (`key: entry.attribution?.scope ?? null`) are sorted descending by `estimatedCostUsd`, then descending `requests`, then lexicographically by `key` (with `null` last).
  - Track whether eviction ever occurred (`evicted: boolean`); set `truncated: true` on reports when eviction has occurred (retained cap remains default `10_000`).

#### Pricing & `Router.usage` (`src/ai/usage/pricing.ts`, `src/ai/router/router.ts`, `src/ai/types.ts`)
- Keep `estimateUsageCostUsd()` numeric return contract unchanged (returns `0` for unknown models).
- Add `resolveUsageCostUsd(model, inputTokens, outputTokens, pricing, cachedInputTokens)` (internal or exported helper) returning `{ costUsd: number; pricingKnown: boolean }` — distinguishing a known `$0` rate (`pricingKnown: true, costUsd: 0`) from an unknown model (`pricingKnown: false, costUsd: 0`).
- Expose optional `readonly usage?: RouterUsage` on `Router` (always populated by `createRouter()`):
```ts
export interface UsageBudgetStatus extends BudgetEvaluation {
  readonly spentUsd: number;
  readonly capUsd: number;
}

export interface UsageBudgetSnapshot {
  readonly mode: BudgetMode;
  readonly total?: UsageBudgetStatus;
  readonly providers: readonly (UsageBudgetStatus & { readonly provider: ProviderId })[];
}

export interface RouterUsageReport extends UsageReport {
  readonly generatedAt: number;
  readonly budget?: UsageBudgetSnapshot;
}

export interface RouterUsage {
  query(filter?: UsageQuery): Promise<RouterUsageReport>;
  estimate(
    model: string,
    usage: Pick<Usage, "inputTokens" | "outputTokens" | "cachedInputTokens">,
  ): number | undefined;
}
```
- `router.usage.estimate(model, usage)` uses the router's merged pricing table (`DEFAULT_MODEL_PRICING` + `config.pricing`); returns `undefined` if pricing is unknown or token inputs are non-finite/absent, and returns `0` (not `undefined`) for a known free/zero-rate model or zero tokens with known pricing.
- `router.usage.query(filter)`:
  - When `ledger.query` is present, delegates to `ledger.query(filter)`.
  - When `ledger.query` is absent (legacy custom `UsageLedger`):
    - If `filter` uses any unsupported field (`until`, `model`, `scope`, `sessionId`, or non-empty `tags`), throws an `UnsupportedUsageQueryError` (with `code = "unsupported_usage_query"`). Never silently returns global totals for unsupported scoped filters.
    - Otherwise calls `ledger.summary({ provider, since })` and builds `totals` (`totalTokens = inputTokens + outputTokens`), omitting `byProvider`, `byModel`, `byScope`.
  - When `config.budget` is configured, builds `budget: UsageBudgetSnapshot` from unfiltered ledger summaries (matching Router enforcement semantics, independent of reporting window `since`/`until`), reporting `total` (when `totalCapUsd !== undefined`) and each configured `providerCapsUsd` entry using `evaluateProviderBudget()`.

### 3.2 `@pelen/kit/chat` & `@pelen/kit/chat/server` — Client Protocol, Usage Service, Chat Turn/Session Cost

#### Client Usage Protocol (`src/chat/usage.ts`, re-exported from `src/chat/index.ts`)
- Zero `ai` or `node:*` imports. Defines JSON-safe types:
  - `UsageSnapshotQuery` (`since?`, `until?`, `provider?`, `model?`, `scope?`)
  - `UsageSnapshotTotals`, `UsageSnapshotRow`, `UsageSnapshotCap`, `UsageSnapshotBudget`, `UsageSnapshot`
  - `UsageClient` (`get(query?, options?: { signal?: AbortSignal }): Promise<UsageSnapshot>`)
  - `UsageEndpoints` (`{ usage: string }`), `usageEndpoints(apiBase = "/api"): UsageEndpoints` -> `{ usage: "${base}/ai/usage" }`
  - `isUsageSnapshot(value: unknown): value is UsageSnapshot` (strict runtime guard checking finite non-negative numbers, valid enums, array element shapes)
  - `createUsageClient(options?: CreateUsageClientOptions): UsageClient` (Fetch client with `signal`, custom `headers`/`credentials`/`fetch`, `Cache-Control`-safe GET with query string encoding, and `isUsageSnapshot` validation)
- `PelenEndpoints` in `src/ui/api/pelen-api.tsx` extends `UsageEndpoints` as well, and `pelenEndpoints(apiBase)` merges `usageEndpoints(apiBase)`. `chatEndpoints()` remains unchanged for backward compatibility.

#### Usage Service & HTTP Handler (`src/chat/server/usage-service.ts`, `src/chat/server/usage-handler.ts`)
- `UsageService<Ctx = unknown>`: `{ get(ctx: Ctx, query?: UsageSnapshotQuery): Promise<UsageSnapshot> }`.
- `createUsageService<Ctx = undefined>({ router, resolveQuery?, includeBudget? })`:
  - Validates query parameters (finite non-negative safe integers for `since`/`until`, `since < until` when both present, bounded non-empty strings for `provider`/`model`/`scope`), throwing `UsageServiceError` with code `"bad_request"` on invalid inputs.
  - Invokes optional `resolveQuery(ctx, validatedQuery)` so hosts can enforce principal/tenant scoping (`scope`, `sessionId`, `tags`) without exposing arbitrary `sessionId`/`tags` in the public client query.
  - Defaults `includeBudget` to `true` when `resolveQuery` is omitted, and `false` when `resolveQuery` is provided (so tenant-scoped callers do not accidentally see shared deployment budgets unless `includeBudget: true` is opted in).
  - Calls `router.usage.query(effectiveQuery)` (throwing `UsageServiceError("usage_unavailable")` if `router.usage` is missing, mapping `UnsupportedUsageQueryError` to `UsageServiceError("unsupported_usage_query")`), and projects a fresh allowlisted `UsageSnapshot` (never echoing internal tags/sessionId back in `snapshot.query`).
- `createUsageHandler<Ctx = undefined>({ service, authorize?, onError? })`:
  - Serves `GET` requests, rejects repeated scalar query params, unknown query keys, or non-integer timestamps with `400 { error: { code: "bad_request", ... } }`.
  - Sets `Cache-Control: no-store`.
  - Maps errors cleanly: `400 bad_request`, `400 unsupported_usage_query`, `401 unauthorized`, `403 forbidden`, `503 usage_unavailable`, `500 internal`. Never leaks raw exceptions.

#### Chat Turn & Session Usage (`src/chat/protocol.ts`, `src/chat/stored-types.ts`, `src/chat/reducer.ts`, `src/chat/server/*`)
- Additive fields on `ChatUsage`:
  - `cachedInputTokens?: number`
  - `estimatedCostUsd?: number`
  - `costIncomplete?: boolean`
- Additive optional fields on `UiMessage` and `StoredChatMessage`: `usage?: ChatUsage`, `route?: ChatRouteInfo`.
- Additive optional field on `ChatSessionSummary`: `usage?: ChatUsage`.
- Additive field on `ChatState`: `sessionUsage?: ChatUsage` (computed across completed assistant messages in `reduceChat` on `done` and `hydrate`; idempotent on repeated terminal events; never fabricated for aborted/failed turns).
- `CreateChatEngineOptions<Ctx>` gains optional `usageAttribution?: UsageAttribution | ((ctx: Ctx, info: { sessionId: string }) => MaybePromise<UsageAttribution | undefined>)` (defaulting to `{ scope: "chat", sessionId }`; if `opts.agent?.usageAttribution` is set and `opts.usageAttribution` is omitted, uses the agent's attribution merged with `sessionId`).
- `RouterStreamInput` passes `attribution` to `router.stream()`.
- `defaultRouterStreamAdapter` extracts `cachedInputTokens` from `finish` usage and estimates per-call USD cost via `router.usage?.estimate(route.model, usage)`.
- `addUsage` in `src/chat/server/tool-loop.ts` sums per-turn `inputTokens`, `outputTokens`, `totalTokens`, `cachedInputTokens`, and `estimatedCostUsd` across multi-step tool calls (marking `costIncomplete: true` if any step had unpriced usage while other steps were priced or had tokens).
- `rowsForPersistence` attaches `usage` and `route` to exactly one persisted assistant row per logical turn (the first assistant row in the turn, matching display snapshot conventions).
- `storedToUiMessages` preserves `usage` and `route` on hydrated `UiMessage`s; `memorySessionStore.list()` aggregates `usage` across stored assistant messages into `ChatSessionSummary.usage` when present.

### 3.3 `@pelen/kit/eval` & `@pelen/kit/eval/server` — Scoped Attribution, Judge Costs & `#54`

- Add `EvalUsageMetrics` (`inputTokens?`, `outputTokens?`, `cachedInputTokens?`, `costUsd?`, `costIncomplete?`) in `src/eval/types.ts`.
- Add optional `cachedInputTokens?: number` to `EvalTargetOutput`, optional `usage?: EvalUsageMetrics` to `EvalScorerResult`, and optional `scorerUsage?: EvalUsageMetrics` + `combinedUsage?: EvalUsageMetrics` to `EvalRunMetrics` (preserving existing `EvalRunMetrics.costUsd` and `tokens` as target output totals for full historical compatibility).
- Add pure helper `computeCaseUsage(caseResult)` / `mergeEvalUsage(...)` in `src/eval/stats.ts` and update `computeRunMetrics()` with strict `Number.isFinite` & non-negative guards for target, scorer, and combined usage.
- Add optional `runId?: string` to `EvalScorerContext` (`src/eval/server/scorers/types.ts`) and populate it in `src/eval/server/engine.ts`.
- Tag router calls with `UsageAttribution`:
  - `createRouterPromptTarget` & `createStructuredTarget`: `{ scope: "eval", tags: { role: "target", runId: ctx.runId, caseId: ctx.caseId } }`. Pricing precedence: explicit `options.pricing` > `router.usage?.estimate()` > `DEFAULT_MODEL_PRICING` fallback.
  - `llm-judge.ts` (single judge & judge panel): `{ scope: "eval", tags: { role: "judge", runId, caseId, scorerId } }`; capture completion `usage` + estimated cost onto `EvalScorerResult.usage` (aggregating panel member completions into one scorer usage object).
  - `createEvalCopilotAgent` (`src/eval/server/copilot.ts`): attaches `usageAttribution: { scope: "eval", tags: { role: "copilot" } }` on its `AgentDefinition`.

### 3.4 `@pelen/kit/server` — `usageFeature()` (ADR-0017 Compliant)

- Add `"usage"` to `PelenFeatureName` and optional `usage?: PelenFeature<"usage", Ctx>` slot on `CreatePelenServerOptions<Ctx>`.
- Export `usageFeature<Ctx = undefined>(options?: UsageFeatureOptions<Ctx>): PelenFeature<"usage", Ctx>` from `src/server/features/usage.ts` (leaf imports only: `../../chat/endpoints.js` or `../../chat/usage.js`, `../../chat/server/usage-service.js`, `../../chat/server/usage-handler.js`, `../../ai/types.js` — zero area barrels, zero `node:*`).
- Registers `GET {basePath}/ai/usage` behind `createPelenServer`'s shared `authorize`, `onError`, Origin Guard, and uniform error envelope.
- Discriminated options union: either `{ service: UsageService<Ctx> }` OR `{ router?: Router; resolveQuery?; includeBudget? }` (falling back to `createPelenServer`'s shared `router`, failing fast at composition time if neither `service` nor a `router` with `usage` is provided).

### 3.5 `@pelen/kit/rpc` & `@pelen/kit/rpc/server` — Schemas, Router & Client Adapter

- `@pelen/kit/rpc`:
  - Update `ChatUsageSchema`, `UiMessageSchema`, `StoredChatMessageSchema`, `ChatSessionSummarySchema`, `EvalTargetOutputSchema`, `EvalScorerResultSchema`, `EvalRunMetricsSchema` with the new optional fields.
  - Export `UsageSnapshotQuerySchema`, `UsageSnapshotTotalsSchema`, `UsageSnapshotRowSchema`, `UsageSnapshotCapSchema`, `UsageSnapshotBudgetSchema`, `UsageSnapshotSchema`.
  - Export `trpcUsageClient(client): UsageClient` adapter with `AbortSignal` pass-through and `isUsageSnapshot` / schema validation.
- `@pelen/kit/rpc/server`:
  - Export `createUsageTrpcRouter<Ctx>({ service, trpc? })` exposing `get` query (strict input/output validation, mapping `UsageServiceError` to `BAD_REQUEST` / `SERVICE_UNAVAILABLE` / `INTERNAL_SERVER_ERROR`).
  - Add optional `usage?: AnyTRPCRouter | TRPCRouterRecord` to `PelenRouterSubRouters` and `createPelenRouter()`.

### 3.6 `@pelen/kit/ui` — Shared Formatters, `<CostBadge>`, `createUsageCost`, `<UsageCostPanel>`, Chat & Eval Integrations

- **Shared Formatting (`src/ui/ai/format-usage.ts`, re-exported from `src/ui/index.ts`)**:
  - `formatCostUsd(value: number | undefined, options?: { signed?: boolean }): string`:
    - Returns `"—"` when `value` is `undefined`, non-finite, or negative (unless `signed: true`).
    - `$0.00` for zero (`+$0.00` / `$0.00` when signed? `signed: true` -> `$0.00` for exact zero, `+$X` / `-$X` for non-zero).
    - `<$0.0001` for `0 < abs < 0.0001` (with sign when `signed: true`).
    - 4 decimals for `< 0.01`, 3 decimals for `< 1`, 2 decimals for `>= 1`.
  - `formatTokenCount(value: number | undefined, options?: { compact?: boolean }): string`:
    - Returns `"—"` for non-finite / negative / undefined.
    - Compact mode (`default: true`): `0`–`999` integer, `1.2k`, `2.4M`, `1.1B`; full mode uses `toLocaleString("en-US")`.
  - Consolidate private formatters in `ProviderStatusList`, `EvalOverview`, `EvalCaseInspector`, and `EvalCompareView` onto these shared helpers.
- **`<CostBadge>` (`src/ui/ai/cost-badge.tsx`)**:
  - Compact, accessible tabular-nums badge/pill showing estimated USD cost and/or token count (with optional `~` / incomplete indicator + tooltip/title explaining partial pricing coverage or full exact token count). Renders nothing when neither finite cost nor finite token count is supplied.
- **`createUsageCost` (`src/ui/ai/create-usage-cost.ts`)**:
  - Reactive SolidJS controller managing `snapshot`, `range` (`"24h" | "7d" | "30d" | "all"`, default `"7d"`), `loading`, `refreshing`, `error`, `setRange`, `refresh`.
  - Resolves `client` precedence: explicit `controller` (on panel) > explicit `client` > explicit `endpoint` > explicit `apiBase` > `usePelenApi()` > default `usageEndpoints()`.
  - Sends only `since` for preset windows (so legacy custom ledgers without `until` work smoothly).
  - Cancels superseded in-flight requests via `AbortController`, ignores stale/out-of-order responses, preserves prior snapshot on same-range refresh error while clearing stale range data on range-switch error, cleans up on `onCleanup`.
- **`<UsageCostPanel>` (`src/ui/ai/usage-cost-panel.tsx`)**:
  - Built with existing `@pelen/kit/ui` primitives (`Card`, `MetricCard`, `ProgressBar`, `Tabs`, `Select`, `Table`, `Badge`, `Skeleton`, `Alert`, `EmptyState`, `Button`).
  - Header: title, time-range `<Select>` (`Last 24 hours`, `Last 7 days`, `Last 30 days`, `All time`), Refresh `<Button>`, accessible live-region status message.
  - KPI strip: Estimated spend, Requests, Total tokens (with `in · out` subtitle), Cached input tokens.
  - Budget utilization section (rendered when `snapshot.budget` exists): global cap progress bar + per-provider cap rows, showing `Warn only` / `Enforcing` / `Exceeded` / `Blocked` badges, clamped bar at 100% with exact numerical percentage, and explicit `"Across retained usage"` note.
  - Breakdown `<Tabs>`: `Providers`, `Models`, `Scopes` — showing only supported breakdown arrays (and an explicit note when the backend ledger omits breakdowns), tabular numerals, sorted by descending cost, `"Unscoped"` label for `key: null`.
  - Footer metadata: updated timestamp, `"Estimated using configured rates"` disclosure, partial-pricing / retention-truncated notices when `unpricedRequests > 0`, `unreportedRequests > 0`, or `truncated === true`.
- **Chat Cost Visibility (`src/ui/chat/*`)**:
  - Opt-in `showUsage?: boolean` (default `false`, preserving existing default UI) threaded through `ChatSidebar`, `ChatPanel`, `ChatThread`, and `ChatMessage`.
  - `ChatMessage` renders a subtle `<CostBadge>` (plus optional route model hint) in assistant message metadata when `showUsage` is true and `message.usage` has finite data.
  - `ChatPanel` / `ChatSidebar` renders a compact session usage summary (`sessionUsage`) in the header/footer bar when `showUsage` is true and `sessionUsage` has finite data.
- **Eval Cost Visibility (`src/ui/eval/*`) & Issue `#54`**:
  - `EvalCaseInspector`: fix `#54` — guard `inputTokens`, `outputTokens`, sum, and `costUsd` with `Number.isFinite` and `>= 0`; render valid `$0.00` explicitly without suppressing it when tokens are present; display combined/judge cost cleanly when `scorerResults` carry usage.
  - `EvalOverview`: use shared `formatCostUsd` / `formatTokenCount`, show combined cost when scorer usage exists with target + judge breakdown in subtitle.
  - `EvalRunWorkspace`: surface a compact run cost & token summary (`<CostBadge>` / KPI pill) in the run header alongside pass rate and latency.
  - `EvalCompareView`: use shared `formatCostUsd(delta, { signed: true })`.

### 3.7 Demo, Docs, Issues `#104` & `#95`

- **`demo/`**:
  - Share one `Router` + `memoryUsageLedger()` across Chat, Eval targets/judges, AI Settings, and `usageFeature()`.
  - Mount `usageFeature()` in `createPelenServer` and `usage: createUsageTrpcRouter({ service })` in `createDemoPelenRouter`.
  - Add a `/usage` navigation destination rendering `<UsageCostPanel>` (wired to the demo's transport/client), enable `showUsage` on demo Chat, and display Eval target + judge costs in Evals.
- **Issue `#104`**:
  - Replace hard-coded illustrative `.pricing()` numeric rates in `site/content/agents.md` and `skills/pelen-ai/SKILL.md` with typed `declare const` `ModelPricing` placeholder constants (using current `KNOWN_MODELS` IDs such as `claude-sonnet-5-5`, `gpt-6-luna`, and an OpenCode Go model ID), and regenerate `src/skills/data.ts` via `npm run skills:write`.
- **Issue `#95`**:
  - Keep `createTestRouter()`'s default `recordingUsageLedger()` attachment (avoiding breaking changes to test inspectability), extend `recordingUsageLedger()` to delegate `query()` to its inner `memoryUsageLedger()` (including clean reset on `clear()`), ensure `instrumentRouter` forwards `router.usage`, add regression test coverage, and document why `createTestRouter().status()` exposes an empty `usage` block in `src/testing/rig.ts` TSDoc, `site/content/testing.md`, and `skills/pelen-testing/SKILL.md`.
- **Docs, Skills, Components Catalog & ADR**:
  - Update `site/content/components.json` (`UsageCostPanel`, `CostBadge`), `site/content/{ai,agents,chat,eval,server,rpc,testing}.md`, `skills/pelen-{ai,chat,eval,testing,ui}/SKILL.md`, `skills/pelen/SKILL.md`, `src/skills/data.ts`, `GLOSSARY.md`, and `docs/adr/0021-scoped-usage-accounting-and-reporting.md`.

---

## 4. Data Flow & Error Handling

*Section status: auto-approved.*

```text
Chat / Eval / App call (RequestOptions.attribution)
  -> Router captures frozen normalized attribution, strips before Transport
  -> Successful complete / stream finish / completeObject
  -> resolveUsageCostUsd(model, usage, mergedPricing)
  -> UsageLedger.record({ ...usage, estimatedCostUsd, attribution, pricingKnown, tokensReported })
  -> Router.usage.query(filter) -> UsageLedger.query(filter) [or legacy summary() fallback] + BudgetPolicy snapshot
  -> UsageService.get(ctx, query) -> validates, runs resolveQuery, projects allowlisted UsageSnapshot
  -> GET /api/ai/usage (usageFeature) OR tRPC usage.get
  -> createUsageClient / trpcUsageClient (isUsageSnapshot guard)
  -> createUsageCost -> <UsageCostPanel>
```

Error handling matrix:
- `UsageLedger.record()` throws: swallowed by Router (existing non-blocking behavior; never fails model response).
- `UsageLedger.query()` throws: surfaced by `UsageService` as `500 internal` (sanitized; `onError` notified). Never returns fabricated zeros.
- Legacy custom `UsageLedger` (no `query()`) receives scoped/model/`until` query: throws `UnsupportedUsageQueryError` -> `400 unsupported_usage_query` / tRPC `BAD_REQUEST`.
- Invalid query params (`since >= until`, negative/NaN timestamp, repeated params, unknown keys): `400 bad_request` / tRPC `BAD_REQUEST`.
- Missing `router.usage`: `503 usage_unavailable` / tRPC `SERVICE_UNAVAILABLE`.
- Non-finite / negative token or cost values in UI: rendered as `"—"` in cards/tables or omitted in `<CostBadge>`.

---

## 5. Testing Strategy

*Section status: auto-approved.*

Strict TDD (failing `tester` tests before `implementer` code) across every layer:
1. `@pelen/kit/ai`: attribution normalization & stripping before transport, `memoryUsageLedger.query()` filtering/grouping/eviction/truncation, `resolveUsageCostUsd` & `router.usage.estimate()`, legacy ledger fallback & `UnsupportedUsageQueryError`, budget snapshot independence from time window.
2. `@pelen/kit/chat` & `@pelen/kit/chat/server`: `isUsageSnapshot`, `usageEndpoints`, `createUsageClient`, `createUsageService` (`resolveQuery`, `includeBudget`, sanitization), `createUsageHandler`, multi-step tool-loop cost summing, `ChatUsage`/`UiMessage`/`StoredChatMessage`/`ChatSessionSummary`/`ChatState.sessionUsage` hydration and idempotency.
3. `@pelen/kit/eval` & `@pelen/kit/eval/server`: target/judge/panel/copilot attribution tags, judge & panel usage capture, `computeRunMetrics()` target/scorer/combined totals with non-finite guards, explicit target pricing precedence.
4. `@pelen/kit/server`: `usageFeature()` mounting, route manifest, `authorize`, Origin Guard, error envelope, leaf-import & runtime-agnostic `dist/server` closure tests.
5. `@pelen/kit/rpc` & `@pelen/kit/rpc/server`: Zod schema parity with native validators, `createUsageTrpcRouter`, `createPelenRouter({ usage })`, `trpcUsageClient` abort & validation.
6. `@pelen/kit/testing`: `recordingUsageLedger.query()` & `clear()`, `createTestRouter().usage` forwarding & `#95` regression test.
7. `@pelen/kit/ui` (jsdom/Solid): `formatCostUsd`/`formatTokenCount`, `<CostBadge>`, `createUsageCost` race/cancellation/error/range-switch, `<UsageCostPanel>` states & accessibility, opt-in Chat usage badges & session summary, `EvalCaseInspector` `#54` finite/zero-cost rendering, `EvalOverview`/`EvalRunWorkspace`/`EvalCompareView`.
8. Package & Docs gates: `tests/boundaries.test.ts`, `tests/public-api.test.ts`, `npm run typecheck`, `npm run lint`, `npm run build`, `npm run test`, `npm run docs:coverage`, `npm run docs:check`, `npm run site:build`, `npm run verify:package`.

---

## 6. Assumptions

Derived under `auto-approve: true`:
1. Usage reporting is read-only and mounted independently via `usageFeature()` at `GET {basePath}/ai/usage` rather than folded into `aiSettingsFeature()`.
2. No new npm Entry Point is added; the 18 Entry Points and all `tests/boundaries.test.ts` import-direction rules remain unchanged.
3. Public client queries filter by `since`, `until`, `provider`, `model`, and `scope`; principal-bound `sessionId` and `tags` filtering is applied server-side via `UsageService`'s `resolveQuery`.
4. Chat cost visibility (`showUsage`) is opt-in (default `false`) to avoid changing existing consumer layouts; Eval cost displays improve by default (including fixing `#54`).
5. USD amounts are explicitly labeled as estimates based on configured rates, not authoritative vendor invoices.
6. Existing `BudgetPolicy` enforcement semantics and `memoryUsageLedger` 10,000-entry default retention remain unchanged.
7. Issue `#95` is resolved by preserving `createTestRouter`'s default inspectable ledger behavior, wiring `query()` support, adding a regression test, and documenting the behavior clearly.
8. No `package.json` version bump or release is performed on this branch.
