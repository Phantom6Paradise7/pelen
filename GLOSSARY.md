# Glossary

### Router

Selects a provider and model for a generation request according to configured preferences, allowlists, and cooldown eligibility.

_Considered_: Gateway, dispatcher, orchestrator.

### Provider

A named source of access to language models.

_Considered_: Vendor, backend, endpoint.

### Model

A provider-addressable language model identified by its model ID. See Known Model for the static lifecycle table pelen ships for documented model IDs.

_Considered_: Engine, deployment.

### Route

A specific combination of provider and model selected to satisfy a generation request.

_Considered_: Target, candidate.

### Pinned Route

A route explicitly fixed for a request so automatic fallback to other providers on the ladder is suppressed unless opted back in.

_Considered_: Locked target, sticky route, fixed provider.

### Allowlist

A per-provider set of rules restricting which models a router may select or invoke.

_Considered_: Whitelist, model filter, permitted list.

### Ladder

An ordered sequence of provider IDs defining fallback priority when selecting a route.

_Considered_: Chain, priority list, cascade.

### Route Ladder

An ordered sequence of provider and model Routes (`RouteLadder`) used for automatic routing, with at most one Route per configured provider and the first Route acting as the configured default.

_Considered_: Cascade, model chain, fallback list.

### Ladder Override

A persisted, principal-scoped Route Ladder stored via `AiLadderStore` that supersedes the deployment Ladder for automatic chat routing until reset.

_Considered_: Cascade override, default-model override.

### Eligible Model

A model for a configured provider that passes its deployment Allowlist and protocol rules and is backed by live provider discovery, the deployment Catalog, or the principal's saved Route Ladder.

_Considered_: Available model, supported model.

### Attempt

One execution of a generation request against a selected route.

_Considered_: Invocation, try.

### Retry

A repeated attempt against the same route after a retry-eligible failure, as distinct from a fallback to a subsequent route on the ladder.

_Considered_: Redrive, replay, re-execution.

### Fallback

Selection of a subsequent route on the ladder after an earlier route is ineligible or an attempt fails with a fallback-eligible error.

_Considered_: Failover, handoff, demotion.

### Deadline

The bounded time budget governing the full lifetime of a generation request or attempt, including streaming through completion.

_Considered_: Timeout window, time limit, TTL.

### Clock

The Router's injectable time source (`RouterConfig.clock`: `now()` plus an optional `sleep()` for retry backoff). It drives cooldown expiry, status cooldown filtering, usage timestamps and retry backoff; Deadlines stay on real monotonic time.

_Considered_: Time provider, scheduler, timer.

### Cooldown

A bounded time interval during which a provider or quota scope is temporarily skipped for automatic selection.

_Considered_: Quarantine, circuit breaker, backoff.

### Quota Scope

The key under which cooldown state is grouped and enforced, such as a provider, model, or shared credential.

_Considered_: Rate-limit bucket, cooldown key, quota partition.

### Session

The stable OpenCode Go client identifier. An explicit request Session overrides the Provider's configured Session, which overrides the opaque default shared by Go Providers for the lifetime of a Router. A Session is distinct from a Quota Scope and is not a mechanism for resetting quota.

### CooldownStore

A persistence boundary for reading, recording, and listing active cooldowns across requests or processes. `memoryCooldownStore` ships in the Web-standard Core; the file-backed `fileCooldownStore` ships in the `@pelen/kit/ai/fs` Host Entry Point.

_Considered_: Cooldown cache, state backend, cooldown repository.

### Transport

The module boundary through which a single-route generation request is executed and normalized results or stream events are returned.

_Considered_: Driver, connector, executor.

### Protocol

The wire communication contract used to express generation requests and responses (`openai-chat` or `anthropic-messages`).

_Considered_: Adapter, dialect.

### Capability

A feature supported by a route, such as native JSON schema enforcement, tool calling, image input, or temperature control.

_Considered_: Feature flag, model trait.

### Catalog

A collection of known models with their provider identity, allowlist eligibility, and optional capabilities. Distinct from Known Models, the static lifecycle table shipped in `KNOWN_MODELS`.

_Considered_: Registry, inventory.

### Known Model

A provider model ID that pelen ships static lifecycle metadata for in `KNOWN_MODELS` (`@pelen/kit/ai`).

_Considered_: Model Registry, model list.

### Model Lifecycle

A Known Model's status: `current`, `deprecated` (still served, with a replacement and possibly `retiresOn`), or `retired`.

_Considered_: Model status.

### Current Model ID

A Known Model ID whose Model Lifecycle is `current`; the only IDs editors suggest through `ModelId<P>`.

_Considered_: Recommended model, latest model.

### Structured Output

A generated value constrained and validated against a caller-defined schema.

_Considered_: Object generation, typed completion.

### Structured Mode

One of the strategies used to elicit schema-conforming structured output from a route, ordered from strictest native enforcement to prompt-guided extraction.

_Considered_: Output strategy, schema mode, capability ladder.

### Entry Point

A public subpath export of the `@pelen/kit` package (`@pelen/kit`, `@pelen/kit/ai`, `@pelen/kit/ai/fs`, `@pelen/kit/themes`, `@pelen/kit/chat`, `@pelen/kit/chat/server`, `@pelen/kit/system`, `@pelen/kit/system/server`, `@pelen/kit/system/native`, `@pelen/kit/eval`, `@pelen/kit/eval/server`, `@pelen/kit/eval/fs`, `@pelen/kit/server`, `@pelen/kit/rpc`, `@pelen/kit/rpc/server`, `@pelen/kit/ui`, `@pelen/kit/skills`, `@pelen/kit/testing`), classified as `web` or `host` by the Entry Point Manifest.

_Considered_: Module, subpackage.

### Optional Peer

A peer dependency marked optional in `peerDependenciesMeta` so consumers only install it when importing the Entry Points that require it.

_Considered_: Extra, optional dependency.

### Runtime

A JavaScript host. `@pelen/kit` supports Node, Bun and Deno. See the [Runtime guide](https://pelen.dev/runtimes) for edge bundle and local smoke test coverage.

_Considered_: Platform, environment, engine.

### Web-standard Core

The `web` Entry Points, which use only Web-standard APIs (`fetch`, Web Streams, `crypto.randomUUID`, `AbortSignal`, `TextEncoder`, `URL`) with no dependency on host built-ins. An edge bundle check verifies module resolution and a Web-globals-only simulation exercises selected runtime paths.

_Considered_: Isomorphic core, universal core, edge-safe core.

### Edge bundle

A bundle of Web Entry Points built without host built-ins under the `workerd` or `edge-light` resolution conditions. CI exercises it in a Web API simulation and checks the browser UI separately in a SolidJS app.

### Host Entry Point

A capability-named `host` Entry Point (`@pelen/kit/ai/fs`, `@pelen/kit/eval/fs`, `@pelen/kit/system/native`) that needs host built-ins and runs on Node, Bun and Deno, never on edge Runtimes.

_Considered_: Node entry point, platform adapter, native subpath.

### Host Capability

The host built-in a Host Entry Point requires (`fs`, `os`, `child_process`), recorded in the Entry Point Manifest and shown in the Runtimes docs.

_Considered_: Host feature, runtime permission.

### Entry Point Manifest

`scripts/lib/entry-points.mjs`, the single source of truth that classifies every Entry Point as `web` or `host` and drives the boundary test, package verification and the Runtimes matrix.

_Considered_: Entry registry, export map metadata.

### Env Source

A record, an object with a `.get(name)` method, or a lookup function the Router and providers read environment variables from (`process.env`, `Bun.env`, Cloudflare Workers `env` bindings, `Deno.env`, a `Map`, or `(name) => Deno.env.get(name)`); when omitted, the runtime's environment is detected (`Deno.env`, then `process.env`, then `Bun.env`).

_Considered_: Env provider, config source, secrets map.

### Credential Source

A lazy resolver consulted for a provider key after the explicit `apiKey` and the Env Source, such as `openCodeAuthFile()` from `@pelen/kit/ai/fs`.

_Considered_: Key resolver, secret provider, auth source.

### Theme

One of Pelen's 18 built-in palettes across 3 core themes (`tokyo-night`, `rose-pine`, `light`), 10 Omarchy themes (`catppuccin`, `gruvbox`, `kanagawa`, `everforest`, `nord`, `osaka-jade`, `matte-black`, `ristretto`, `catppuccin-latte`, `flexoki-light`), and 5 editorial themes (`gallery`, `white-cube`, `atelier`, `parchment`, `obsidian`): a complete assignment of color and styling values to every Semantic Token, Chart Token, Syntax Token, and elevation/motion token.

_Considered_: Skin, palette.

### Theme Group

The curated category (`ThemeGroup`: `"core"`, `"omarchy"`, or `"editorial"`) assigned to each built-in Theme palette and exposed on `THEMES` / `PALETTES` for grouped presentation in `<ThemeSwitcher>`.

_Considered_: Palette family, theme collection, theme tier.

### Theme Preference

A user's persisted theme selection: either a specific Theme or `system`.

_Considered_: Theme mode.

### Resolved Theme

The concrete Theme applied to the document after evaluating `system` against media preferences (`tokyo-night` for dark, `light` for light) or applying the user's explicit Theme selection.

_Considered_: Active theme.

### Semantic Token

A CSS custom property named by UI role (`--background`, `--foreground`, `--card`, `--primary`, `--border`, etc.) rather than by raw color hue.

_Considered_: Design variable, theme variable.

### Chart Token

One of the ordered categorical data-visualization CSS custom properties (`--chart-0` through `--chart-7`).

_Considered_: Series color.

### Pre-paint Script

The synchronous inline `<head>` script that resolves and applies the Resolved Theme before first paint to prevent a flash of unstyled or wrong-themed content.

_Considered_: FOUC script, theme bootstrap.

### Chat Protocol

The versioned SSE framing (`x-pelen-chat: 1`) and typed Chat Event contract shared between `@pelen/kit/chat` clients and `@pelen/kit/chat/server`.

_Considered_: Wire format, stream schema.

### Chat Event

One typed JSON payload transmitted over a Chat Protocol SSE stream (`session`, `status`, `delta`, `reasoning`, `tool_call`, `tool_result`, `media`, `custom`, `done`, `aborted`, `error`).

_Considered_: Frame, chunk.

### Chat Session

A persisted, principal-scoped sequence of chat messages identified by a unique session ID. Distinct from an OpenCode Go `Session`.

_Considered_: Conversation, thread.

### Chat Session Store

The database-agnostic persistence seam (`ChatSessionStore`) for creating, loading, appending, truncating, listing, and deleting Chat Sessions.

_Considered_: Chat repository, history store.

### Router Stream Adapter

The server-side seam (`RouterStreamAdapter`) through which the Tool Loop streams one model turn from a `@pelen/kit/ai` Router and receives the assembled text, reasoning, and tool calls.

_Considered_: Model driver, stream bridge.

### Chat Engine

The transport-neutral server runtime (`ChatEngine`, created by `createChatEngine`) that manages principal-scoped Chat Sessions, per-session concurrency locks, persistence, and bounded Tool Loop streaming over a `@pelen/kit/ai` Router.

_Considered_: Chat runtime, turn runner, chat service.

### Chat Handler

A Fetch-standard `(req: Request) => Promise<Response>` server function that streams Chat Events from a `@pelen/kit/ai` Router with a bounded Tool Loop.

_Considered_: Chat endpoint, chat controller.

### Chat Sessions Handler

A Fetch-standard `(req: Request) => Promise<Response>` server function (`createChatSessionsHandler`) exposing principal-scoped session listing, loading, and deletion over either a Chat Session Store (`{ store }`) or a Chat Engine (`{ engine }`), whose deletes abort an active turn.

_Considered_: Sessions endpoint, history handler, session REST controller.

### Chat Transport

A client-side function `(req, signal) => AsyncIterable<ChatEvent>` supplying Chat Events to `createPelenChat` or `streamChat`.

_Considered_: Stream adapter, chat client.

### Scripted Transport

A deterministic, server-free Chat Transport that replays timed Chat Events for testing and interactive docs previews. For Router-level tests use a Scripted Provider from the Testing Kit instead.

_Considered_: Mock transport, fake stream.

### Testing Kit

The `@pelen/kit/testing` Entry Point provides framework-free fakes and assertions for exercising the real Router deterministically on Node, Bun and Deno.

_Considered_: Test utils, mocks package, test harness.

### Test Clock

A forward-only Clock (`testClock()`, starting at `TEST_EPOCH_MS`) that moves on `advance()`/`set()` and, by default, auto-advances on each `sleep(ms)` (retry backoff included); `autoAdvance: false` keeps sleeps pending until time is advanced. It records every sleep delay.

_Considered_: Fake timers, mock clock.

### Script Outcome

A frozen, branded description of how one scripted attempt resolves, built with `reply.*` (successes) or `fail.*` (failures that throw real `PelenError`s).

_Considered_: Fixture response, canned reply.

### Stream Cut

A stream that fails after emitting output. Any emitted event commits the stream, so the Router records the failure and rethrows instead of falling back.

_Considered_: Mid-stream failure, partial stream.

### Scripted Provider

A real `custom()` provider config whose Transport replays Script Outcomes in order and records every call. A Script violation is misuse of its script (a queue that ran dry under `whenExhausted: "throw"`, or a script function that threw): the provider records it as a `PelenScriptError` in `violations`, the Test Router resurfaces it when the Router masked the resulting failure as `internal`, and `verify()` reports it otherwise.

_Considered_: Mock provider, fake transport.

### Scripted Model

A per-model Script Outcome queue on a Scripted Provider that also feeds the provider's `models` catalog. Model ids are unique per provider.

_Considered_: Model fixture.

### Attempt Trace

The per-call record of attempts, skips, cooldowns and fallbacks, reconstructed from Router events and registered against the call's results for `expectRoutes`. One trace is a Call Trace (`CallTrace`): `pending` until the call settles, and flagged `concurrent` when it overlapped another call.

_Considered_: Call log, route history.

### Attempt Recorder

The `RouterHooks` consumer (`attemptRecorder()`) that builds Attempt Traces and flags calls that overlap.

_Considered_: Event recorder, spy hooks.

### Route Matcher

How a route assertion names a route: `"provider"` (any model), `"provider/model"` (split at the first `/`) or a `Route` object.

_Considered_: Route pattern, route selector.

### Test Router

`createTestRouter()`: the real Router wired to a Test Clock, an inspectable cooldown store, a recording usage ledger and an Attempt Recorder, with strict Script violation surfacing and `verify()`.

_Considered_: Router mock, test harness.

### Tool Loop

The bounded server cycle inside a Chat Handler that streams model output, executes requested tools, appends tool results, and re-invokes the Router until completion or `maxToolSteps`.

_Considered_: Agent loop.

### AI Settings Snapshot

A serializable server-to-client snapshot (`AiSettingsSnapshot`) describing the effective provider/model route, active Model Override, fallback Ladder, optional editable Route Ladder state (`ladderSettings`), provider availability/cooldown states, available model catalog, and Quick Picks. Optional `effectiveStatus` describes the effective route’s own quota scope (or the pinned route when it is unavailable and `effective` is null), rather than the provider’s default model.

_Considered_: AI config payload, router status snapshot.

### AI Settings Service

The transport-neutral server interface (`AiSettingsService`, created by `createAiSettingsService`) for reading sanitized AI Settings Snapshots, validating and persisting or resetting Model Overrides, and optionally managing Ladder Overrides and provider Eligible Model discovery (`ladder`).

_Considered_: AI config service, override manager.

### AI Settings Client

The client-side interface (`AiSettingsClient`) for reading, saving, and resetting AI settings via `AiSettingsSnapshot` (`get`, `save`, `reset`), with optional Route Ladder and Eligible Model discovery methods (`ladder`).

_Considered_: AI config client, settings adapter.

### Fallback Ladder Editor

A SolidJS settings component (`<FallbackLadderEditor>`) in `@pelen/kit/ui` for reordering providers on a Route Ladder, selecting an Eligible Model per provider from live or catalog discovery, and saving or resetting a Ladder Override.

_Considered_: Cascade editor, fallback settings.

### Model Override

An explicit provider and model pair (`AiModelOverride`) persisted outside the default Ladder to pin chat routing until cleared back to defaults.

_Considered_: Active model pin, custom model selection.

### Quick Pick

A curated one-click preset (`AiQuickPick`) pairing a human-readable label and optional capability tags with a concrete provider and model pair in AI settings UIs.

_Considered_: Model preset, favorite route.

### Theme Controller

A SolidJS reactive handle (`ThemeController`, created by `createTheme`) exposing Theme Preference and Resolved Theme signals, a setter, and a `dispose` method backed by the `@pelen/kit/themes` runtime.

_Considered_: Theme hook, theme store.

### Theme Switcher

A responsive UI component (`<ThemeSwitcher>`) backed by a Theme Controller that lets users inspect and change their Theme Preference across available Themes and `system`.

_Considered_: Theme picker, theme menu, appearance switcher.

### UI Primitive

A low-level, accessible SolidJS building block exported from `@pelen/kit/ui` (such as `<Button>`, `<Input>`, `<Card>`, or `<Field>`) styled exclusively with Semantic Tokens.

_Considered_: Base component, atom.

### App Shell

The responsive application layout primitive (`<AppShell>`) providing a sticky desktop sidebar, mobile topbar and drawer, and theme switcher slot.

_Considered_: Page frame, layout shell.

### Shell Link

The router-agnostic link component seam (`ShellLink`, receiving `ShellLinkProps`) that App Shell and `<SidebarNav>` use to render navigation links, defaulting to a native `<a>` element.

_Considered_: Router adapter, link renderer, nav link component.

### Chat Sidebar

A non-modal, horizontally resizable right-hand chat drawer (`<ChatSidebar>`) paired with a floating `<ChatLauncher>` trigger button.

_Considered_: Chat drawer, assistant pane.

### Chat Composer

The single-row message input (`<ChatComposer>`) combining attachment upload, auto-growing text, microphone input and send/stop controls.

_Considered_: Input bar, prompt box.

### Voice Recorder

The reactive browser microphone controller (`VoiceRecorder`, created by `createVoiceRecorder`) capturing audio via `MediaRecorder` and live waveform levels via `AnalyserNode` (with a simulated-waveform fallback) for `<ChatComposer>`.

_Considered_: Audio recorder, mic controller, dictation hook.

### Agent Skill

A structured Markdown skill document shipped under `skills/` and exported via `@pelen/kit/skills` that teaches AI coding agents how to install and compose `@pelen/kit`.

_Considered_: Prompt pack, agent guide.

### Syntax Token

One of the semantic code-highlighting CSS custom properties (`--syn-keyword`, `--syn-string`, and peers) derived for every Theme so fenced code blocks adapt automatically across light and dark palettes.

_Considered_: Highlight token, code color token.

### Media Part

A structured `UiMessagePart` (`type: "media"`) and matching `ChatEvent` representing a validated `image`, `video`, or `audio` item rendered inline in chat or inside `<ImageViewer>`.

_Considered_: Asset part, attachment block, rich media chunk.

### Custom Part

A structured `UiMessagePart` (`type: "custom"`) and matching `ChatEvent` carrying bounded, prototype-safe JSON data under a namespaced application-defined kind. Within an assistant message, a later event with the same ID and kind replaces the data in its original position.

_Considered_: Custom block, widget payload, card event.

### Chat Renderer Registry

An application-supplied map from Custom Part kinds or tool names to SolidJS renderers (`renderers`, `toolRenderers`, `renderMedia`) passed to chat UI surfaces, giving each renderer reactive part data and a context for sending chat messages or dispatching application actions.

_Considered_: Component registry, renderer map, widget registry.

### Activity Indicator

The calm live status surface (`<ChatActivityIndicator>`) showing the assistant's current human-readable step during a turn while keeping detailed tool records behind an optional disclosure.

_Considered_: Tool status bar, thinking banner, live step pill.

### System Snapshot

A point-in-time `SystemSnapshot` payload describing host CPU, GPU, memory, and disk capacity and I/O telemetry collected through a System Probe.

_Considered_: Hardware stats, host metrics, telemetry frame.

### System Probe

The server-side interface (`SystemProbe`) responsible for sampling host hardware metrics behind a replaceable seam.

_Considered_: Hardware collector, OS sampler, metrics provider.

### System Sampler

The server-side coordinator (`SystemSampler`, created by `createSystemSampler`) that coalesces concurrent callers onto a single in-flight System Probe execution and caches snapshots within `minIntervalMs`.

_Considered_: Metrics cache, probe coalescer, telemetry scheduler.

### System Telemetry Client

The isomorphic client interface (`SystemTelemetryClient`, e.g., `sseSystemTelemetryClient`) for fetching single System Snapshots and consuming live SSE telemetry streams.

_Considered_: Telemetry adapter, metrics client, system stream client.

### Usage Ledger

The database-agnostic interface (`UsageLedger`, with in-memory default `memoryUsageLedger`) recording successful `Router` completions (`UsageRecord`) and summarizing their token counts and estimated USD spend. A ledger may additionally implement optional `query()` for filtered totals and breakdowns (`QueryableUsageLedger`). Provider Rate Limits are tracked separately by the `Router`.

_Avoid_: Billing database, invoice store.
_Considered_: Cost tracker, spend store, billing ledger.

### Usage Attribution

Application-supplied metadata (`UsageAttribution`) associating a `Router` request with a Usage Scope, optional session identifier, and bounded string tags. The `Router` retains it for Usage Ledger accounting and strips it before calling any provider Transport.

_Avoid_: Provider session, request payload.
_Considered_: Usage context, accounting metadata.

### Usage Scope

The primary feature label (`UsageScope`) attached to a Usage Record, such as `"chat"`, `"eval"`, or an application-defined label.

_Avoid_: Tenant, authorization scope.
_Considered_: Feature key, workload.

### Usage Snapshot

A client-safe aggregate (`UsageSnapshot`) containing token counts, request counts, estimated USD spend, supported provider/model/scope breakdowns, and optional Budget Policy status for an authorized reporting query.

_Avoid_: Invoice, billing statement.
_Considered_: Usage report, spend snapshot.

### Usage Service

The transport-independent server interface (`UsageService`, created via `createUsageService` in `@pelen/kit/chat/server`) that validates and authorizes usage queries and projects `Router` usage reports into Usage Snapshots for HTTP and RPC clients.

_Avoid_: Ledger endpoint, settings service.
_Considered_: Reporting service, usage reader.

### Usage Cost Panel

The SolidJS component (`<UsageCostPanel>`, backed by `createUsageCost` in `@pelen/kit/ui`) displaying a Usage Snapshot with time-range filtering, spend and token KPIs, Budget Policy utilization, and provider, model, and scope breakdowns.

_Avoid_: Billing dashboard, invoice panel.
_Considered_: Usage dashboard, spend panel.

### Cost Badge

The compact inline SolidJS pill (`<CostBadge>` in `@pelen/kit/ui`) displaying estimated USD spend and/or compact token counts with tabular numerals, preserving valid zero values and marking incomplete pricing estimates (`costIncomplete`).

_Considered_: Price tag, spend pill, token badge.

### Budget Policy

A spend-cap configuration (`BudgetPolicy`: `providerCapsUsd`, `totalCapUsd`, and `mode` of `"warn"` or `"enforce"`) evaluated against a Usage Ledger via `evaluateProviderBudget` before routing requests.

_Considered_: Spend cap, quota budget, cost guard.

### Provider Rate Limits

Normalized rate-limit and remaining-capacity metadata (`ProviderRateLimits`, parsed from HTTP response headers via `parseRateLimitHeaders`) capturing request/token limits, remaining allowances, and reset timestamps per provider.

_Considered_: Quota headers, rate-limit telemetry, upstream limits.

### Defined Tool

A schema-validated, typed server tool (`DefinedTool`, created via `defineTool` in `@pelen/kit/ai` or `zodChatTool` in `@pelen/kit/rpc/server`) pairing a JSON Schema, runtime input validator, optional `activityLabel`, and `execute` handler that may return plain data or `toolMediaResult` Media Parts.

_Considered_: Typed tool, schema tool, agent tool.

### Prompt Template

A Markdown document with YAML frontmatter parsed and rendered safely without dynamic code evaluation to produce structured system prompts.

_Considered_: System playbook, prompt file, instruction template.

### Guardrail

A composable `input`, `output`, or `tool` policy check returning `allow`, `transform`, or `block` around model turns.

_Considered_: Safety filter, content middleware, policy hook.

### Agent Definition

A declarative server-side bundle (`AgentDefinition`, created via `defineAgent`) combining a Prompt Template, typed tools (`defineTool`), Guardrails, and routing preferences.

_Considered_: Assistant config, agent blueprint, workflow spec.

### Sequence Card

An event-driven vertical or horizontal step-progress component (`<SequenceCard>`) displaying status tones, connectors, metric chips, and tabular elapsed clocks from a `SequenceSnapshot`.

_Considered_: Timeline card, pipeline stepper, progress card.

### Icon Catalog

The curated registry (`ICON_CATALOG`) of built-in geometric SolidJS icons exported from `@pelen/kit/ui`, pairing each icon component with its name, category, and search tags. Distinct from the AI model `Catalog`.

_Considered_: Icon registry, icon manifest, glyph list.

### RPC Router

A typed tRPC v11 procedure router (`PelenRouter`, composed via `createPelenRouter`, `createChatTrpcRouter`, `createAiSettingsTrpcRouter`, `createUsageTrpcRouter`, `createSystemTrpcRouter`, and `createEvalTrpcRouter` in `@pelen/kit/rpc/server`) that dispatches typed client calls to Pelen services. Distinct from `@pelen/kit/ai`'s LLM `Router`.

_Considered_: tRPC router, API router, procedure tree.

### RPC Fetch Handler

A Fetch-standard `(req: Request) => Promise<Response>` server adapter (`createPelenFetchHandler`, and its Hono wrapper `createHonoTrpcRoute`) that serves an RPC Router with pre-parse `maxBodyBytes` enforcement, sanitized errors, and `cache-control: no-store`.

_Considered_: tRPC handler, RPC adapter, Fetch endpoint.

### Eval Dataset

A named, versioned collection (`EvalDataset`) of Eval Cases whose monotonic `revision` increments on every case mutation so Eval Runs can pin an exact snapshot.

_Considered_: Benchmark, suite, test set.

### Eval Case

A single evaluation item (`EvalCase`) pairing structured or multimodal input (`EvalCaseInput`) with optional expected ground truth (`EvalCaseExpected`), tags, metadata, and an optional idempotent `externalId`.

_Considered_: Sample, example, test case, row.

### Eval Artifact

A typed multimodal payload (`EvalArtifact`: `text`, `image`, `audio`, `video`, `transition`, `json`, or `trace`) carried as case input, expected reference, or target output, including optional technical metadata and validated via `safeArtifactUrl`.

_Considered_: Attachment, asset, media item.

### Eval Target

The execution boundary (`EvalTarget`, described by `EvalTargetDescriptor`) invoked once per Eval Case during an Eval Run to produce an `EvalTargetOutput`, decoupling evaluation from specific prompts, routers, HTTP services, or offline fixtures.

_Considered_: Subject, system under test, candidate.
_Avoid_: Route (reserved for `@pelen/kit/ai` provider/model pairs).

### Eval Ingestion Adapter

A host-supplied mapping boundary (`EvalIngestionAdapter`) that converts external application records into canonical `EvalIngestionItem` Eval Cases with stable `externalId` keys for repeatable synchronization.

_Considered_: Importer, connector, loader.

### Eval Scorer

A declarative specification (`EvalScorerSpec`) and server scorer function (`EvalScorerFn`) — deterministic check, technical media validator, LLM/VLM judge, or Judge Panel — that grades one Eval Case output on a normalized `0..1` scale (`EvalScorerResult`) with a pass boolean, rationale, and optional `hardFail` flag.

_Considered_: Grader, evaluator, metric, assertion.

### Hard Fail

A blocking failure (`hardFail: true` on `EvalScorerSpec` / `EvalScorerResult`, setting `hardFailed: true` on `EvalCaseResult`) emitted by a deterministic or technical Eval Scorer that forces the Eval Case outcome to fail regardless of any LLM/VLM judge score or weighted average.

_Considered_: Blocking failure, fatal assertion, gate failure.

### Judge Panel

An Eval Scorer (`kind: "judge_panel"`, created by `createJudgePanelScorer`) that aggregates structured `JudgeVerdict` votes (`EvalScorerPanelVote`) from multiple pinned LLM/VLM judge routes using mean or median scoring while reporting inter-judge spread and agreement.

_Considered_: Jury, ensemble judge, council scorer.

### Eval Run

An immutable execution record (`EvalRun`, paired with `EvalRunMetrics` and per-case `EvalCaseResult` entries in `EvalRunDetail`) pinning an Eval Dataset revision, Eval Target configuration, scorer specs, and pass threshold, along with per-case results and aggregate telemetry.

_Considered_: Experiment, job, evaluation session.

### Eval Baseline

An Eval Run pinned on an `EvalDataset` (`baselineRunId`) as the reference point for side-by-side regression comparison (`EvalBaselineComparison`, computed via `compareRuns`) against candidate runs.

_Considered_: Reference run, control, gold run.

### Human Review

A human-authored annotation (`EvalHumanReview`, submitted via `EvalHumanReviewInput`) on an Eval Case result recording a pass/fail/skip verdict (`EvalHumanVerdict`), optional `0..1` score, defect tags, and notes used to audit outcomes and compute Judge-Human Concordance.

_Considered_: Label, feedback, manual grade.

### Judge-Human Concordance

Agreement statistics (`EvalConcordanceMetrics`, computed via `computeConcordance`: raw agreement rate, Cohen's kappa, precision, and recall) comparing automated scorer pass/fail verdicts against Human Review verdicts across an Eval Run.

_Considered_: Alignment, calibration, inter-rater reliability.

### Eval Store

A database-agnostic persistence boundary (`EvalStore`, with `memoryEvalStore` and `fileEvalStore` defaults) for reading and writing Eval Datasets, Eval Scorers, Eval Runs, Eval Baselines, and Human Reviews.

_Considered_: Eval repository, eval database, storage backend.

### Eval Copilot

A reusable `@pelen/kit/ai` `AgentDefinition` (`createEvalCopilotAgent`) and `DefinedTool` set (`createEvalCopilotTools`) enabling an embedded chat assistant to draft or persist Eval Cases, author declarative scorers, and diagnose failing Eval Runs.

_Considered_: Curation assistant, eval agent.

### Eval Protocol

The versioned SSE framing (`x-pelen-eval: 1`, `EVAL_PROTOCOL_HEADER` / `EVAL_PROTOCOL_VERSION`) and typed Eval Event contract shared between `@pelen/kit/eval` clients and `@pelen/kit/eval/server`.

_Considered_: Eval wire format, run stream schema.

### Eval Event

One typed JSON payload (`EvalEvent`) transmitted over an Eval Protocol SSE stream (`eval_run_start`, `case_start`, `scorer_result`, `case_result`, `run_summary`, `run_done`, `run_aborted`, `run_error`) and folded into reactive UI state by `reduceEvalRun`.

_Considered_: Run frame, eval stream chunk.

### Eval Client

The isomorphic Fetch/SSE client interface (`EvalClient`, created by `createEvalClient`) for managing Eval Datasets, Eval Cases, Eval Scorers, Eval Runs, Eval Baselines, Human Reviews, and live Eval Protocol streams.

_Considered_: Eval HTTP client, eval API adapter.

### Eval Engine

The transport-neutral server runtime (`EvalEngine`, created by `createEvalEngine`) that coordinates Eval Dataset versioning, bounded concurrent Eval Target execution, deterministic-first Eval Scorer evaluation with the Hard Fail invariant, live Eval Event streaming, baseline comparison, and Human Review concordance.

_Considered_: Eval runtime, evaluation runner, eval service.

### Eval Handler

A Fetch-standard `(req: Request) => Promise<Response>` server function (`createEvalHandler` for full REST/SSE endpoints or `createEvalSSEHandler` for standalone run streams) exposing an Eval Engine with authorization, bounded request parsing, and Eval Protocol SSE streaming.

_Considered_: Eval endpoint, eval HTTP controller, eval API handler.

### Eval Lab

The reactive SolidJS evaluation workspace (`<EvalLab>` and its `createEvalLab` state controller in `@pelen/kit/ui`) connecting to an Eval Client across Overview, Datasets, Scorers, Runs, and Compare tabs. It coordinates dataset and scorer curation, live Eval Run streaming, multimodal Eval Artifact inspection, Human Review annotation, and Eval Baseline comparison.

_Considered_: Evaluation workbench, eval studio, eval console.

### Docs Corpus

Every document `npm run docs:check` reads, loaded by pluggable corpus providers (site pages, `components.json`, skills, README, GLOSSARY, AGENTS, code strings, generated references).

_Considered_: Docs set.

### Docs Drift Gate

One pure check in `npm run docs:check` (snippets, model-ids, entry-points, claims, exports-documented, coverage, generated, site-live) that returns Docs Findings.

_Considered_: Docs check, lint rule.

### Docs Finding

A Docs Drift Gate result with severity, code, `file:line`, message, and a concrete fix.

_Considered_: Violation, error.

### Snippet Check

Type-checking every ts/tsx/js/jsx fence and `components.json` usage against the built public types.

_Considered_: Doctest, twoslash.

### Snippet Chain

A fence plus the `continue` fences that follow it, compiled as one module.

_Considered_: Page module, merged snippets.

### Fence Directive

An info-string attribute after the fence language (`continue`, `no-check: <reason>`) that controls Snippet Check.

_Considered_: Fence attribute, meta string.

### Docs Claim

A numeric statement in prose (such as a count of Entry Points) that is checked against a value derived from code.

_Considered_: Doc assertion.

### Docs Baseline

The list of known documentation debt (undocumented exports, unlisted UI components) in `scripts/lib/docs-sync/baseline.json`. The tool only prunes it (`--prune-baseline`); additions are deliberate hand edits justified in the PR.

_Considered_: Allowlist, ignore list.

### Docs Drift Report

The weekly drift workflow's deduplicated `docs-drift` issue for drift found on `main` or on the live pelen.dev.

_Considered_: Drift ticket.

### Pelen Server

The Fetch-standard handler returned by `createPelenServer` (`@pelen/kit/server`) that mounts every enabled Pelen Feature and Custom Route under one Base Path behind one `authorize`, one `onError`, the Origin Guard and a uniform `{ error: { code, message, retryable } }` body. It is callable as `(req: Request) => Promise<Response>` and also exposes `.fetch`, `.basePath` and a `.routes` manifest.

_Considered_: Server composer, app server, pelen app, API gateway.

### Pelen Feature

An opaque mountable unit created by a feature factory (`chatFeature`, `aiSettingsFeature`, `usageFeature`, `systemFeature`, `evalFeature`) that fills one keyed slot of a Pelen Server. Omitting the slot leaves its routes unmounted.

_Considered_: Plugin, module, server feature flag.

### Base Path

The server-side mount prefix of a Pelen Server (default `/api`). Every feature route, health endpoint and Custom Route lives under it.

_Considered_: Prefix, mount point, route root.

### API Base

The client-side path or absolute URL where a Pelen Server is mounted (default `/api`). Clients derive their endpoints from it through the Endpoint Helpers.

_Considered_: Base URL, API root, endpoint prefix.

### Endpoint Helpers

The `chatEndpoints`, `usageEndpoints`, `systemEndpoints` and `evalEndpoints` functions in the chat, system and eval client Entry Points map an API Base to Pelen Server routes. `pelenEndpoints` in `@pelen/kit/ui` combines them.

_Considered_: Route constants, URL builders, client routes.

### Pelen API Context

The SolidJS context supplied by `<PelenApiProvider apiBase>` (read with `usePelenApi`) that gives pelen UI controllers below it a default API Base.

_Considered_: API provider, client context, endpoint context.

### Origin Guard

The built-in CSRF protection of a Pelen Server. For unsafe methods it first allows exact `csrf.allowedOrigins` matches, then decides by `Sec-Fetch-Site` when present. Otherwise it allows requests without `Origin` and checks any supplied `Origin` against the request URL host and the `Host` header when present. Rejections return 403.

_Considered_: CSRF middleware, same-origin check, CORS (CORS is a different, host-owned concern).

### Custom Route

An extra Fetch handler mounted under a Pelen Server's Base Path (through `routes` or the `chatRoute` helper) behind the same Origin Guard, gates, `authorize` and error handling. Used for tRPC, extra chat engines and app-specific endpoints.

_Considered_: Extra route, escape hatch, middleware.

### Health Endpoint

The public `GET {basePath}/health` route of a Pelen Server (with `GET {basePath}/version`), returning `status`, the `@pelen/kit` version, the mounted Pelen Features and optional app-supplied public details.

_Considered_: Status endpoint, liveness probe, ping.

### Scaffold CLI

The `pelen` binary shipped in `@pelen/kit` whose `create` command generates a Starter App (`npx @pelen/kit create my-app`, `bunx --bun @pelen/kit create my-app`, `deno run -A npm:@pelen/kit create my-app`).

_Considered_: Generator, create-app, project template tool.

### Starter App

The Vite + SolidJS + Tailwind v4 + Hono application generated by the Scaffold CLI, wired with a Pelen Server, `AppShell`, the chat launcher and sidebar, a theme picker, `.env.example` and a smoke test.

_Considered_: Template app, boilerplate, example app.

### Offline Mode

The Starter App behaviour when no provider API key is configured: a `custom()` provider streams a canned reply so the app builds, starts and passes its smoke test with zero secrets.

_Considered_: Mock mode, demo mode, keyless mode.

### API Model

The JSON-serializable description of every public export of every Entry Point (`ApiModel`, built by `loadApiModel` in `scripts/lib/api-model.mjs`), read from the built `.d.ts` files with the repository's own TypeScript compiler. It feeds the Doc Coverage Gate, Doc Example compilation, and the API Reference.

_Considered_: API extract, doc model, declaration index.

### Canonical Home

The single Entry Point that owns an exported symbol in the API Model: the exporting Entry Point whose `dist` directory is the longest prefix of the symbol's declaration file, falling back to the first exporting Entry Point in `package.json#exports` order. Other Entry Points list the symbol as a re-export that links to its Canonical Home.

_Considered_: Primary entry, owner module, source entry.

### Doc Coverage Gate

The CI-enforced rule set (`checkDocCoverage` plus Doc Example compilation, run by `npm run docs:coverage` and `tests/docs/*.test.ts`) requiring every public export, member, parameter, and Entry Point to carry TSDoc that meets `docs/tsdoc-style.md`.

_Considered_: Doc lint, documentation check, coverage threshold.

### Doc Example

A fenced `ts` or `tsx` block inside an `@example` TSDoc tag, compiled (never executed) against the published `@pelen/kit` types as its own virtual module.

_Considered_: Snippet, code sample, doctest.

### API Reference

The per-Entry-Point Markdown reference (`/api/<slug>` on pelen.dev, `/docs/api/<slug>.md`, and the API section of `llms-full.txt`) generated at `site:build` from the API Model, so it cannot drift from the published declarations.

_Considered_: API docs, TypeDoc output, reference manual.
