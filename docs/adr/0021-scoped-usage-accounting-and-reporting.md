# ADR-0021: Scoped Usage Accounting and Independent Usage Reporting

`@pelen/kit` extends `UsageRecord` with optional `UsageAttribution` and pricing coverage metadata, adds an optional `query()` method to `UsageLedger` (exposed via `Router.usage`), defines client-safe `UsageSnapshot` types and `usageEndpoints()` in `@pelen/kit/chat`, and serves read-only usage reports through a dedicated `UsageService` (`@pelen/kit/chat/server`), `usageFeature()` (`@pelen/kit/server` at `GET {basePath}/ai/usage`), and `createUsageTrpcRouter()` (`@pelen/kit/rpc/server`).

**Status:** accepted

**Considered Options:**
- **Extend `aiSettingsFeature()` and `AiSettingsSnapshot` with global/scoped usage breakdowns:** Reuses the existing settings route and client, but couples read-only spend visibility to AI settings configuration permissions and couples time-windowed breakdown queries to provider cooldown/status assembly.
- **Introduce a separate analytics observer outside `UsageLedger`:** Keeps `UsageLedger` untouched, but creates a second accounting store that can diverge from `BudgetPolicy` evaluation and duplicates token/cost normalization.
- **Add a 19th `@pelen/kit/usage` Entry Point:** Separates usage types into a new subpath, but expands the Entry Point Manifest, package exports, docs gates, and bundle matrix for a small client protocol that already fits cleanly beside AI settings in `@pelen/kit/chat`.
- **Optional `UsageLedger.query()` + `Router.usage` + client protocol in `@pelen/kit/chat` + independent `usageFeature()` (chosen):** Keeps all 18 Entry Points and import-direction invariants unchanged, preserves full compatibility with existing two-method custom `UsageLedger` implementations, enables database-side aggregation for SQL/NoSQL adapters, and lets hosts authorize usage reporting independently of AI settings.

**Consequences:**
- Custom `UsageLedger` adapters implementing only `record()` and `summary()` continue to serve global, `provider`, and `since` totals while failing explicitly with `unsupported_usage_query` on unsupported breakdown/scoped filters rather than silently returning unfiltered totals.
- `Router` captures and freezes `RequestOptions.attribution` for accounting and strips it before calling any provider `Transport`, keeping attribution strictly out of upstream provider payloads and separate from OpenCode Go `RequestOptions.session`.
- `UsageService` explicitly projects AI domain reports into client-safe `UsageSnapshot` payloads and supports server-owned `resolveQuery(ctx, query)` for tenant/principal scoping (defaulting `includeBudget` to `false` when `resolveQuery` is set so shared deployment budgets are not leaked across principals).
- Chat protocol v1 stays backward-compatible via additive optional fields (`cachedInputTokens`, `estimatedCostUsd`, `costIncomplete` on `ChatUsage`; `usage` and `route` on `UiMessage` and `StoredChatMessage`; `usage` on `ChatSessionSummary`), and Eval preserves `EvalRunMetrics.costUsd` / `tokens` as target totals while adding `scorerUsage` and `combinedUsage`.
- `BudgetPolicy` evaluation continues to read unfiltered ledger summaries, keeping enforcement semantics independent of reporting time windows.
