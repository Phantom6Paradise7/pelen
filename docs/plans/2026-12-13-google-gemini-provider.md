# Native Google Gemini Provider Implementation Plan

> **For agentic workers:** REQUIRED SKILL: invoke the dispatch skill via the skill tool to implement this plan task-by-task. Execution is subagent-driven only: never execute inline. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a first-class `gemini()` Provider using the native Gemini Developer API, with streaming, multimodal input, tool calling, Structured Output, discovery, usage accounting, and credential isolation across every supported Runtime.

**Auto-approved:** auto-approve: true

**Architecture:** Implement `GoogleGeminiTransport` behind the existing `Transport` interface. Separate request translation, response normalization, and Google RPC error classification into internal modules. Preserve Router ownership of Routes, Attempts, Fallback, Cooldowns, Structured Output, discovery caching, and usage accounting. Keep opaque tool-call replay metadata within the AI and in-turn chat server boundaries.

**Tech Stack:** TypeScript, Web-standard `fetch`, `Headers`, `URL`, `ReadableStream`, `AbortSignal`, existing SSE parser and reasoning filters, Vitest, TypeScript LanguageService, npm.

**Risk tier:** T3. Credential resolution, header isolation, public Protocol expansion, and server-side replay metadata require full verification.

**Design references:** [Google Gemini Provider spec](../specs/2026-12-13-google-gemini-provider-design.md) and [ADR-0021](../adr/0021-google-gemini-native-transport.md).

## File Structure

All paths are relative to the repository root.

### Production code

| File | Change | Responsibility |
|---|---|---|
| `src/ai/types.ts` | Modify | Public Protocol, Provider configuration, and immutable ToolCall replay metadata |
| `src/ai/models.ts` | Modify | Gemini Known Model IDs, lifecycle metadata, editor completions, and recognition patterns |
| `src/ai/usage/pricing.ts` | Modify | Standard paid-tier pricing entries |
| `src/ai/providers/gemini.ts` | Create | `gemini()` factory and default Developer API base URL |
| `src/ai/providers/index.ts` | Modify | Factory exports, Runtime Provider initialization, generation and discovery adapter selection |
| `src/ai/index.ts` | Modify | Public AI Entry Point exports |
| `src/ai/providers/credentials.ts` | Modify | Gemini Credential Source precedence and static missing-key diagnostics |
| `src/ai/config.ts` | Modify | Provider validation and reserved-header sanitization |
| `src/ai/providers/opencode-go.ts` | Modify | Restrict OpenCode Go Protocol resolution to its two supported wire protocols |
| `src/ai/transports/openai-chat.ts` | Modify | Block Google authentication headers on OpenAI requests |
| `src/ai/transports/anthropic-messages.ts` | Modify | Block Google authentication headers on Anthropic requests |
| `src/ai/transports/google-gemini-errors.ts` | Create | Sanitized Google RPC, HTTP, network, abort, and retry-delay classification |
| `src/ai/transports/google-gemini-content.ts` | Create | Gemini request body, model path, multimodal parts, tools, replay, and generation configuration |
| `src/ai/transports/google-gemini-response.ts` | Create | Candidate, reasoning, tool-call, usage, and finish-reason normalization |
| `src/ai/transports/google-gemini.ts` | Create | Native HTTP and SSE Transport operations |
| `src/ai/streams/assemble-tools.ts` | Modify | Preserve optional server-side metadata while assembling complete ToolCalls |
| `src/ai/discovery.ts` | Modify | Gemini Known Model fallback and eligible discovery Protocol |
| `src/ai/catalog.ts` | Modify | Assign Gemini Protocol to configured, default, and discovered Catalog models |
| `src/chat/server/tool-loop.ts` | Modify | Preserve opaque metadata across tool rounds while keeping persisted and emitted data clean |

### Tests

| File | Change | Responsibility |
|---|---|---|
| `tests/ai/types.test.ts` | Modify | Provider and Protocol type assertions |
| `tests/ai/known-models.test.ts` | Modify | Gemini lifecycle, patterns, immutability, and pricing coverage |
| `tests/ai/public-api.test.ts` | Modify | AI and root public exports |
| `tests/ai/providers/factories.test.ts` | Modify | Factory input preservation and discriminant |
| `tests/ai/providers/credentials.test.ts` | Modify | Env Source and Credential Source precedence |
| `tests/ai/config.test.ts` | Modify | Invalid configuration and reserved-header rejection |
| `tests/ai/providers/opencode-go.test.ts` | Modify | Unsupported Protocol rejection |
| `tests/ai/transports/google-gemini-helpers.test.ts` | Create | Pure wire translation, error classification, response normalization, and assembly |
| `tests/ai/transports/google-gemini.test.ts` | Create | Recording-fetch Transport contract and HTTP/SSE behavior |
| `tests/ai/providers/contracts.test.ts` | Modify | Runtime Provider selection and missing-credential behavior |
| `tests/ai/discovery.test.ts` | Modify | Live discovery, Known Model fallback, Allowlist, and proxy isolation |
| `tests/ai/catalog.test.ts` | Modify | Catalog Protocol and configured metadata precedence |
| `tests/chat/server/tool-loop.test.ts` | Modify | In-turn signature replay and persistence isolation |
| `tests/ai/transports/google-gemini-integration.test.ts` | Create | Router, Structured Output, AI Settings, and Testing Kit integration |
| `tests/ai/security.test.ts` | Modify | Cross-provider credential canaries and sanitized failures |
| `tests/ai/model-ids.test.ts` | Modify | Built declaration completions and deprecated-model compatibility |
| `tests/site/ai-doc.test.ts` | Modify | Provider documentation and credential guidance |
| `tests/docs-sync/model-ids.test.ts` | Modify | Gemini model recognition and current-ID enforcement |

### Documentation and generated content

| File | Change | Responsibility |
|---|---|---|
| `AGENTS.md` | Modify | Server-side Google API key handling in Rule 4 |
| `README.md` | Modify | Provider availability and introductory Gemini example |
| `site/content/ai.md` | Modify | Consumer-facing Gemini configuration and behavior |
| `skills/pelen-ai/SKILL.md` | Modify | Agent guidance for configuring and using Gemini |
| `src/skills/data.ts` | Regenerate | Embedded public skill content |

The committed ADR and spec are authoritative. Retain the committed `GLOSSARY.md` Protocol definition and verify that it includes `"google-gemini"`. The existing root wildcard export in `src/index.ts` exposes the AI additions automatically. Preserve the existing Entry Point Manifest, runtime dependencies, `StoredToolCall`, client Chat Events, RPC schemas, and UI interfaces.

## Execution contract

- Execute Tasks 1–7 strictly in order. Dispatch a fresh `tester` for each changed test scope before dispatching production implementation.
- Capture the failing assertion or missing module for each new behavior. Keep the red tests uncommitted until the corresponding implementation is green.
- Use `implementer-deep` for transport translation, streaming, credential handling, and replay continuity. Use `implementer` for the remaining implementation work.
- Use recording fetch implementations and synthetic credentials throughout. No live Google requests or runtime secrets are required.
- Run the exact focused commands listed below from the repository root. Rebuild before tests that inspect `dist/`.
- Treat the existing public TypeScript declarations as the executable contract. `ContentPart.mediaType` belongs on the part, `ToolDefinition.inputSchema` supplies the JSON Schema, and `Transport.listModels` and `Transport.probe` accept `{ signal }`.
- Keep new public TSDoc complete as each export is introduced. Preserve `openai` as the sole hard runtime dependency.
- Commit only the files belonging to the current task. Preserve unrelated worktree changes. Record the actual test evidence and commit SHA for each task.
- Where widening the public Provider union exposes exhaustive runtime branches before Task 5, use explicit fail-closed Gemini branches until the native adapter is available. Gemini credentials must never reach an existing transport.

## Task 1 — Core types, Known Models, pricing, and `gemini()` factory

**Files**

- Modify `src/ai/types.ts:19-22,518-714,1024-1034`
- Modify `src/ai/models.ts:42-50,241-273,372-397`
- Modify `src/ai/usage/pricing.ts`
- Create `src/ai/providers/gemini.ts`
- Modify `src/ai/providers/index.ts:1-35`
- Modify `src/ai/index.ts:79-81,164-185`
- Modify `tests/ai/types.test.ts:38-66`
- Modify `tests/ai/known-models.test.ts:20-162`
- Modify `tests/ai/public-api.test.ts:3-18,83-100`
- Modify `tests/ai/providers/factories.test.ts`

- [ ] **Step 1. Write the public type and factory tests.**

Extend `tests/ai/types.test.ts` with the following assertions, importing the additional types from `src/ai/types.ts`.

```ts
expectTypeOf<Protocol>().toEqualTypeOf<
  "openai-chat" | "anthropic-messages" | "google-gemini"
>();

expectTypeOf<OpenCodeGoProtocol>().toEqualTypeOf<
  "openai-chat" | "anthropic-messages"
>();

expectTypeOf<OpenCodeGoConfig["protocols"]>().toEqualTypeOf<
  Readonly<Record<string, OpenCodeGoProtocol>> | undefined
>();

expectTypeOf<Extract<ProviderConfig, { kind: "gemini" }>>()
  .toEqualTypeOf<GeminiConfig>();

expectTypeOf<ToolCall["providerMetadata"]>()
  .toEqualTypeOf<ToolCallProviderMetadata | undefined>();

expectTypeOf<"google-gemini">()
  .not.toMatchTypeOf<OpenCodeGoProtocol>();
```

Add `"gemini"` to the existing `ProviderConfig["kind"]` assertion.

Add factory tests that compare the returned value against the full input, check that the original input remains unchanged, and verify that `kind` cannot be overwritten by an untyped input.

```ts
it("creates a Gemini provider without resolving credentials", () => {
  const credentialSource = vi.fn(async () => "fake-google-key");
  const config = {
    id: "research",
    defaultModel: "gemini-4-hydrogen",
    allow: ["gemini-*"],
    baseURL: "https://proxy.example/v1beta",
    credentialSource,
  };

  expect(gemini(config)).toEqual({ ...config, kind: "gemini" });
  expect(config).not.toHaveProperty("kind");
  expect(credentialSource).not.toHaveBeenCalled();
});
```

In `public-api.test.ts`, cover `gemini` in the function export table, assert the default URL independently, and compare the AI and root exports.

```ts
expect(ai.DEFAULT_GEMINI_BASE_URL)
  .toBe("https://generativelanguage.googleapis.com/v1beta");
expect(root.gemini).toBe(ai.gemini);
expect(root.DEFAULT_GEMINI_BASE_URL).toBe(ai.DEFAULT_GEMINI_BASE_URL);
expect(ai).not.toHaveProperty("GoogleGeminiTransport");
```

- [ ] **Step 2. Write Known Model and pricing tests.**

Extend the `ids()` helper's provider type with `"gemini"`.

```ts
expect(ids("gemini", "current")).toEqual([
  "gemini-4-carbon",
  "gemini-4-hydrogen",
  "gemini-3.8-flash",
  "gemini-3.5-flash",
]);

expect(ids("gemini", "deprecated")).toEqual([
  "gemini-4-argon",
  "gemini-2.5-pro",
  "gemini-2.5-flash",
  "gemini-2.5-flash-lite",
  "gemini-2.0-flash",
]);

expect(getKnownModel("gemini", "gemini/gemini-4-argon"))
  .toMatchObject({
    lifecycle: "deprecated",
    replacement: "gemini-4-carbon",
    retiresOn: "2026-12-15",
  });

expect(Object.isFrozen(KNOWN_MODELS.gemini)).toBe(true);
expect(Object.isFrozen(KNOWN_MODEL_PATTERNS.gemini)).toBe(true);
```

Update the existing combined deprecated/retired count at `tests/ai/known-models.test.ts:86` from `23` to `28`. Assert exactly nine Gemini entries, current-only `CurrentModelId<"gemini">`, unrestricted `ModelId<"gemini">`, matching sentence punctuation behavior, and exclusion of `"google-gemini"` and `"gemini-*"` from recognition.

Add an `it.each` pricing table to `tests/ai/known-models.test.ts`, which already imports `DEFAULT_MODEL_PRICING`.

| Model ID | Input USD/M | Output USD/M | Cached input USD/M |
|---|---:|---:|---:|
| `gemini-4-hydrogen` | 1.5 | 7.5 | 0.075 |
| `gemini-3.8-flash` | 1.5 | 7.5 | 0.15 |
| `gemini-3.5-flash` | 1.5 | 9 | 0.15 |
| `gemini-4-argon` | 4 | 20 | 0.2 |
| `gemini-2.5-pro` | 1.25 | 10 | omitted |
| `gemini-2.5-flash` | 0.3 | 2.5 | omitted |
| `gemini-2.5-flash-lite` | 0.1 | 0.4 | 0.01 |

Assert exact pricing object equality, including omission of unspecified cached rates. Assert that `gemini-4-carbon` and `gemini-2.0-flash` have no invented default price.

- [ ] **Step 3. Run the focused red suite.**

```bash
npx vitest run tests/ai/types.test.ts tests/ai/known-models.test.ts tests/ai/public-api.test.ts tests/ai/providers/factories.test.ts
```

Expected red evidence includes the missing `gemini` factory, absent `KNOWN_MODELS.gemini`, or absent Gemini pricing entries. Vitest runtime execution alone does not establish type-level correctness.

- [ ] **Step 4. Implement the public type surface.**

Use these declarations in `src/ai/types.ts`, with TSDoc on every new export and member.

```ts
export type OpenCodeGoProtocol = "openai-chat" | "anthropic-messages";
export type Protocol = OpenCodeGoProtocol | "google-gemini";

export interface GeminiConfig extends SharedProviderConfig {
  readonly kind: "gemini";
  readonly defaultModel: ModelId<"gemini">;
  readonly apiKey?: string;
  readonly baseURL?: string;
}

export interface GeminiToolCallMetadata {
  readonly thoughtSignature?: string;
  readonly wireId?: string;
}

export interface ToolCallProviderMetadata {
  readonly gemini?: GeminiToolCallMetadata;
}
```

Add `GeminiConfig` to `ProviderConfig`, narrow `OpenCodeGoConfig.protocols` to `Readonly<Record<string, OpenCodeGoProtocol>>`, and add `readonly providerMetadata?: ToolCallProviderMetadata` to `ToolCall`.

Retain existing `ErrorCode`, `FinishReason`, `StructuredMode`, `ContentPart`, and `Transport` signatures. Document the server-side replay purpose of metadata.

- [ ] **Step 5. Implement Known Model lifecycle metadata and pricing.**

Create `GeminiKnownModels` using readonly literal keys and `KnownModelEntry<"current">` or `KnownModelEntry<"deprecated">`. Add it to `KnownModelsTable` and the deep-frozen `KNOWN_MODELS` object.

| ID | Label | Family | Lifecycle detail |
|---|---|---|---|
| `gemini-4-carbon` | Gemini 4 Carbon | `gemini-4` | Current, `Flagship reasoning.` |
| `gemini-4-hydrogen` | Gemini 4 Hydrogen | `gemini-4` | Current, `Fast general-purpose and coding.` |
| `gemini-3.8-flash` | Gemini 3.8 Flash | `gemini-3` | Current, `1M-context workhorse.` |
| `gemini-3.5-flash` | Gemini 3.5 Flash | `gemini-3` | Current |
| `gemini-4-argon` | Gemini 4 Argon | `gemini-4` | Deprecated, replace with `gemini-4-carbon`, retires `2026-12-15` |
| `gemini-2.5-pro` | Gemini 2.5 Pro | `gemini-2.5` | Deprecated, replace with `gemini-4-carbon` |
| `gemini-2.5-flash` | Gemini 2.5 Flash | `gemini-2.5` | Deprecated, replace with `gemini-4-hydrogen` |
| `gemini-2.5-flash-lite` | Gemini 2.5 Flash Lite | `gemini-2.5` | Deprecated, replace with `gemini-3.8-flash` |
| `gemini-2.0-flash` | Gemini 2.0 Flash | `gemini-2.0` | Deprecated, replace with `gemini-3.8-flash` |

Add `@deprecated` replacement guidance to the five deprecated interface members. Preserve the import-free `models.ts` invariant.

Use the existing frozen array shape for the pattern.

```ts
gemini: Object.freeze([/\bgemini-\d(?:[\w.-]*\w)?/]),
```

Add exactly the seven pricing entries from Step 2 to `DEFAULT_MODEL_PRICING`.

- [ ] **Step 6. Implement and export the factory.**

Follow `src/ai/providers/anthropic.ts:1-26`.

```ts
import type { GeminiConfig } from "../types.js";

export const DEFAULT_GEMINI_BASE_URL =
  "https://generativelanguage.googleapis.com/v1beta";

export function gemini(config: Omit<GeminiConfig, "kind">): GeminiConfig {
  return { ...config, kind: "gemini" };
}
```

Document the constant and factory. Include `@param config`, `@returns`, credential precedence in `@remarks`, and a compiling `@example` using `gemini-4-hydrogen`.

Export the factory and constant through `src/ai/providers/index.ts` and `src/ai/index.ts`. Export `GeminiKnownModels` alongside the existing Known Model types. The existing `export type * from "./types.js"` carries the other new public types.

- [ ] **Step 7. Verify and commit.**

```bash
npx vitest run tests/ai/types.test.ts tests/ai/known-models.test.ts tests/ai/public-api.test.ts tests/ai/providers/factories.test.ts
npm run typecheck
```

Expected green evidence is all focused tests passing, correct type assertions, and no new TypeScript diagnostics. Resolve newly exposed exhaustive branches safely without routing Gemini through another Provider.

```bash
git commit -m "feat(ai): add Gemini provider types, factory, known models and pricing"
```

## Task 2 — Credentials, configuration validation, and header isolation

**Depends on:** Task 1.

**Files**

- Modify `src/ai/providers/credentials.ts:15-20,59-113`
- Modify `src/ai/config.ts:23,115-157,379-415`
- Modify `src/ai/providers/opencode-go.ts:96-119`
- Modify `src/ai/transports/openai-chat.ts`
- Modify `src/ai/transports/anthropic-messages.ts:45-60`
- Modify `tests/ai/providers/credentials.test.ts`
- Modify `tests/ai/config.test.ts`
- Modify `tests/ai/providers/opencode-go.test.ts`

- [ ] **Step 1. Add credential precedence and missing-key tests.**

Use synthetic values and explicit Env Sources.

```ts
it("resolves Gemini credentials in precedence order", async () => {
  const credentialSource = vi.fn(async () => " source ");
  const config = gemini({
    defaultModel: "gemini-4-hydrogen",
    credentialSource,
  });

  const env = {
    GEMINI_API_KEY: " preferred ",
    GOOGLE_API_KEY: " alternate ",
  };

  expect(await resolveCredential({ ...config, apiKey: " explicit " }, { env }))
    .toBe("explicit");
  expect(await resolveCredential(config, { env })).toBe("preferred");
  expect(await resolveCredential(config, {
    env: { ...env, GEMINI_API_KEY: " " },
  })).toBe("alternate");
  expect(credentialSource).not.toHaveBeenCalled();
  expect(await resolveCredential(config, { env: {} })).toBe("source");
  expect(credentialSource).toHaveBeenCalledTimes(1);
});
```

Cover these additional cases individually.

| Inputs | Expected result |
|---|---|
| Provider `env: {}` and Router `env` containing both keys | Use Credential Source or return `undefined` |
| Provider `env` containing only `GOOGLE_API_KEY` and Router `env` containing `GEMINI_API_KEY` | Provider's Google key |
| Blank explicit key and blank preferred environment value | Alternate key |
| Explicit empty Env Source with ambient key stubbed | No ambient key access |
| Throwing, rejecting, or blank Credential Source | `undefined`, no source error text |
| Missing key with explicit Env Source | Hint names `apiKey`, both variable names, and `credentialSource` |
| Detected Deno environment denies access | Static `--allow-env` guidance covering the denied Gemini variables |

Restore environment and runtime stubs after each test.

- [ ] **Step 2. Add configuration and header tests.**

Use `normalizeConfig` and assert `PelenError.code === "configuration"`.

```ts
it.each([
  "",
  "  ",
  "relative/path",
  "ftp://example.test/v1beta",
  "https://user:pass@example.test/v1beta",
  "https://example.test/v1beta?key=canary",
  "https://example.test/v1beta#part",
])("rejects invalid Gemini base URL %s", (baseURL) => {
  expect(() => normalizeConfig({
    providers: [gemini({ defaultModel: "gemini-4-hydrogen", baseURL })],
  })).toThrow(expect.objectContaining({ code: "configuration" }));
});
```

Accept the default endpoint, a trailing slash, an HTTPS proxy with a path prefix, and `http://localhost:8080/v1beta`.

Reject Gemini models declared with `"openai-chat"` or `"anthropic-messages"`. Reject OpenCode Go `"google-gemini"` declarations through both `protocols` and `models[].protocol`, including untyped inputs. Test the direct `resolveOpenCodeProtocol` boundary independently of Router construction.

```ts
expect(mergeHeaders(
  { "X-Goog-Api-Key": "router-canary", "X-Trace": "first" },
  [["x-GOOG-api-key", "request-canary"]],
  new Headers({ "x-goog-api-key": "provider-canary", "x-trace": "last" }),
)).toEqual({ "x-trace": "last" });
```

Exercise the direct OpenAI and Anthropic transport header builders through recording fetch requests to ensure both constructor headers and `TransportRequest.headers` lose `x-goog-api-key`.

- [ ] **Step 3. Run the red suite.**

```bash
npx vitest run tests/ai/providers/credentials.test.ts tests/ai/config.test.ts tests/ai/providers/opencode-go.test.ts
```

Expected failures include incorrect Gemini credential resolution, retained Google authentication headers, accepted invalid URLs, or an unsupported OpenCode Go mapping being returned.

- [ ] **Step 4. Implement credential resolution.**

Preserve the existing effective environment selection.

```ts
const env = config.env ?? options?.env;
```

Add a Gemini branch that evaluates sources lazily.

```ts
case "gemini":
  return (
    nonEmpty(config.apiKey) ??
    nonEmpty(readEnv("GEMINI_API_KEY", env)) ??
    nonEmpty(readEnv("GOOGLE_API_KEY", env)) ??
    (await fromCredentialSource(config, env))
  );
```

Extend the keyed-provider diagnostic handling to include both variables. Use `envAccessDenied` only for detected runtime environments. Keep diagnostics static and value-free. Verify that the Credential Source receives the configured Provider ID, `"gemini"` kind, and effective Env Source.

- [ ] **Step 5. Implement configuration and header hardening.**

Add `"x-goog-api-key"` to `RESERVED_HEADERS` and the transport-level and request-level blocked sets in both existing transports.

Parse provided Gemini base URLs with `new URL`. Reject malformed values, non-HTTP(S) protocols, embedded credentials, query strings, and fragments. Convert URL parsing exceptions to sanitized `PelenError("configuration")`.

Validate explicit Gemini model Protocol values. For OpenCode Go, validate every mapping and declared Protocol against the existing two supported literals, then narrow the return type of `resolveOpenCodeProtocol` to `OpenCodeGoProtocol`. Check both the explicit lookup and catalog lookup before returning.

Retain OpenCode Go strict-mode behavior, model prefix stripping, and the existing Claude inference rule.

- [ ] **Step 6. Verify and commit.**

```bash
npx vitest run tests/ai/providers/credentials.test.ts tests/ai/config.test.ts tests/ai/providers/opencode-go.test.ts
npm run typecheck
```

Expected green evidence is passing precedence, Deno, invalid-configuration, and header-isolation cases without regressions in existing Provider behavior.

```bash
git commit -m "feat(ai): resolve Gemini credentials and isolate provider authentication headers"
```

## Task 3 — Gemini wire translation, error classification, and response normalization

**Depends on:** Task 2.

**Files**

- Create `src/ai/transports/google-gemini-errors.ts`
- Create `src/ai/transports/google-gemini-content.ts`
- Create `src/ai/transports/google-gemini-response.ts`
- Modify `src/ai/streams/assemble-tools.ts:4-15,22-75`
- Create `tests/ai/transports/google-gemini-helpers.test.ts`

**Existing seams:** `src/ai/types.ts:987-1211,1353-1395`, `src/ai/transports/http-errors.ts:42-56,98-130`, `src/ai/transports/anthropic-messages.ts:388-452,655-730`.

- [ ] **Step 1. Define focused internal helper contracts and failing fixtures.**

Use internal named exports for independent testing. Keep them out of the public barrels.

```ts
normalizeGeminiModelId(model: string): string
buildGeminiRequest(input: TransportRequest, capabilities?: ModelCapabilities): Record<string, unknown>
normalizeGeminiUsage(value: unknown): Usage | undefined
normalizeGeminiFinishReason(value: unknown, hasCalls: boolean): FinishReason
normalizeGeminiCompletion(value: unknown, input: TransportRequest): Completion
```

Provide a shared per-response parts normalizer for complete and streaming operations that retains call indexing and reasoning-filter state across frames.

Use this request fixture.

```ts
const input: TransportRequest = {
  route: { provider: "gemini", model: "gemini-4-hydrogen" },
  signal: new AbortController().signal,
  headers: {},
  request: {
    messages: [
      { role: "system", content: "Be brief." },
      { role: "user", content: "Look up Paris." },
    ],
  },
};
```

- [ ] **Step 2. Specify error classification and retry-delay tests.**

Use an internal `classifyGeminiFailure` helper accepting structured HTTP status, parsed payload, retry header, optional Route, and signal. Test the following precedence with `it.each`.

| HTTP status or condition | Structured Google field | Expected code |
|---|---|---|
| Aborted signal | `RESOURCE_EXHAUSTED` | `aborted` |
| 400 | `ErrorInfo.reason = API_KEY_INVALID` | `auth` |
| 400 | `API_KEY_SERVICE_BLOCKED` | `auth` |
| 400 | `API_KEY_EXPIRED` | `auth` |
| 429 | absent | `rate_limited` |
| 400 | `RESOURCE_EXHAUSTED` | `rate_limited` |
| 401, 403 | absent | `auth` |
| 400 | `UNAUTHENTICATED`, `PERMISSION_DENIED` | `auth` |
| 408, 504 | absent | `timeout` |
| 400 | `DEADLINE_EXCEEDED` | `timeout` |
| 500, 502, 503 | absent | `provider_unavailable` |
| 400 | `INTERNAL`, `UNAVAILABLE` | `provider_unavailable` |
| 400, 404, 413, 422 | absent | `invalid_request` |
| 400 | `INVALID_ARGUMENT`, `NOT_FOUND`, `FAILED_PRECONDITION`, `OUT_OF_RANGE` | `invalid_request` |

The `ErrorInfo` fixture must use the exact discriminant.

```ts
const details = [
  {
    "@type": "type.googleapis.com/google.rpc.ErrorInfo",
    reason: "API_KEY_INVALID",
  },
];
```

Assert that an unrelated detail type or a message containing the text `API_KEY_INVALID` does not upgrade a generic HTTP 400 to `auth`.

Test `RetryInfo` using the exact `type.googleapis.com/google.rpc.RetryInfo` identifier.

| `Retry-After` | `retryDelay` | Expected `retryAfterMs` |
|---|---|---:|
| `"3"` | `"12.5s"` | 12500 |
| `"20"` | `"12.5s"` | 20000 |
| absent | `"0.0001s"` | 1 |
| absent | `"999999s"` | 86400000 |
| `"7"` | `"invalid"` | 7000 |
| absent | `"-4s"` | omitted |

Cover malformed envelope objects, non-array `details`, non-JSON error bodies, oversized bodies, and network exceptions. Place `UPSTREAM_CANARY`, a fake API key, and a request URL in upstream messages. Assert absence from the public error message, hint, serialized fields, and exposed cause.

- [ ] **Step 3. Specify content, tool, and Structured Output tests.**

Assert single-prefix removal and safe model encoding. Reject `""`, `" "`, `"models/"`, `"models/models/x"`, `"../x"`, `"a/b"`, `"a\\b"`, `"a?b"`, and `"a#b"` with `invalid_request`.

Use actual `ContentPart` shapes.

```ts
const parts: ContentPart[] = [
  { type: "text", text: "Describe this." },
  { type: "image", source: { type: "base64", data: "YWJj" } },
  {
    type: "image",
    mediaType: "image/png",
    source: { type: "url", url: "https://example.test/image.png" },
  },
  {
    type: "file",
    mediaType: "application/pdf",
    source: { type: "base64", data: "cGRm" },
  },
  {
    type: "file",
    mediaType: "audio/mpeg",
    source: { type: "url", url: "https://example.test/file.mp3" },
  },
];
```

Assert ordered `systemInstruction.parts`, user/model roles, default JPEG `inlineData`, preserved MIME types, and `fileData.fileUri`. Include a video file, a URL image without an explicit MIME type, and multiple system messages. Reject blank data, blank URLs, and blank file MIME types.

For tool declarations, use this input.

```ts
const tool = {
  name: "weather",
  description: "Get the temperature.",
  inputSchema: {
    type: "object",
    properties: { city: { type: "string" } },
    required: ["city"],
  },
};
```

Assert the output contains `parametersJsonSchema: tool.inputSchema`. Check tool choices `auto → AUTO`, `none → NONE`, `required → ANY`, and `{ name: "weather" } → ANY` with `allowedFunctionNames: ["weather"]`. Reject missing required tools and undeclared named choices.

For replay, construct an assistant with two ToolCalls, then deliver results in reverse order.

```ts
const calls: ToolCall[] = [
  {
    id: "wire-1",
    name: "weather",
    arguments: '{"city":"Paris"}',
    providerMetadata: {
      gemini: { wireId: "wire-1", thoughtSignature: "opaque-signature" },
    },
  },
  {
    id: "gemini-call-1",
    name: "weather",
    arguments: '{"city":"Rome"}',
  },
];
```

Assert one model turn containing two `functionCall` parts and one user turn containing two `functionResponse` parts in original call order. Echo the first signature and wire ID verbatim. Omit the synthetic ID from the second wire call and response.

Cover parsed object results, plain text, JSON arrays, null, and failed tools. Object results pass through, other successful values become `{ result: content }`, and failed results become `{ error: textOrObject }`. Reject unknown or duplicate result IDs, malformed arguments, arrays or null as function arguments, and non-text tool results.

Assert the following generation configurations.

```ts
expect(body.generationConfig).toEqual({
  maxOutputTokens: 512,
  temperature: 0.2,
  responseMimeType: "application/json",
  responseJsonSchema: { type: "object" },
});
```

For `json_object`, omit `responseJsonSchema`. For text, omit both JSON fields. Preserve temperature zero, omit disabled temperature, and distinguish unsupported JSON capabilities from unsupported images, tools, and non-text system or tool messages using the existing non-response-format capability marker.

- [ ] **Step 4. Specify response and assembly tests.**

Use a mixed candidate fixture with dedicated reasoning, text, and a signed function call.

```ts
const payload = {
  candidates: [{
    content: {
      parts: [
        { text: "private reasoning", thought: true },
        { text: "Paris" },
        {
          functionCall: {
            id: "wire-1",
            name: "weather",
            args: { city: "Paris" },
          },
          thoughtSignature: "opaque-signature",
        },
      ],
    },
    finishReason: "STOP",
  }],
  usageMetadata: {
    promptTokenCount: 100,
    candidatesTokenCount: 20,
    thoughtsTokenCount: 5,
    cachedContentTokenCount: 30,
    totalTokenCount: 125,
  },
};

expect(normalizeGeminiCompletion(payload, input)).toMatchObject({
  route: input.route,
  text: "Paris",
  reasoning: "private reasoning",
  finishReason: "tool_calls",
  usage: {
    inputTokens: 100,
    outputTokens: 25,
    reasoningTokens: 5,
    cachedInputTokens: 30,
    totalTokens: 125,
  },
});
```

Assert the normalized ToolCall includes `arguments: '{"city":"Paris"}'`, `wireId`, and `thoughtSignature`.

Add cases for:

- Candidate zero selected while other candidates contain distinguishable text.
- Omitted `args` becoming `"{}"` and omitted IDs becoming `gemini-call-0`, `gemini-call-1`.
- Non-object arguments, blank names, and duplicate wire IDs yielding `invalid_output`.
- `reasoning: "strip"` suppressing dedicated reasoning and removing inline `<think>` spans, including split tags.
- Missing `totalTokenCount` deriving the total from normalized input and output.
- Negative, fractional, and non-finite token counts being ignored.
- `STOP`, `MAX_TOKENS`, all eight safety reasons from the spec, `MALFORMED_FUNCTION_CALL`, `UNEXPECTED_TOOL_CALL`, and an unknown finish string.
- A blocked prompt with no candidates producing empty text and `content_filter`.
- Safety finish taking precedence over partial function calls.
- A malformed function call with no usable output yielding `invalid_output`.

Exercise `createToolCallAssembler()` with a signed call and an unsigned call. Assert sorted output, metadata persistence, unchanged unsigned call shape, and existing duplicate-ID rejection.

- [ ] **Step 5. Run the red suite.**

```bash
npx vitest run tests/ai/transports/google-gemini-helpers.test.ts
```

Expected initial failure is unresolved Gemini helper modules. After creating the internal module exports, confirm the new behavioral assertions fail before implementing their bodies.

- [ ] **Step 6. Implement the error module.**

Implement bounded error-body reading with a Web `ReadableStream` reader, a 64 KiB maximum, and cancellation when the limit is reached. Treat unparseable or truncated content as status-only evidence.

Parse structured Google fields defensively. Match exact RPC detail types and reason values. Use `parseRetryAfter` for the HTTP header, validate nonnegative protobuf seconds, round fractional milliseconds upward, and cap the maximum valid delay at `86_400_000`.

Use `classifyHttpFailure` for remaining HTTP statuses. Keep errors restricted to safe `PelenError` fields such as code, Route, status, and retry delay. Treat local aborts before network classification.

- [ ] **Step 7. Implement request translation.**

Build the wire payload from `TransportRequest.request` without mutating caller data. Validate the model before URL construction. Collect system text, translate multimodal parts, and retain ordered tool-result groups using pending calls from the preceding assistant turn.

Use `ToolDefinition.inputSchema` for `parametersJsonSchema`. Preserve signatures only from `providerMetadata.gemini`. Include a wire ID only when that metadata supplies one.

Use `markNonResponseFormatCapabilityError` for unsupported non-format capabilities. Keep JSON capability errors eligible for the existing Structured Output fallback mechanism.

- [ ] **Step 8. Implement response normalization and assembly.**

Share candidate traversal, inline reasoning filtering, tool validation, and finish-reason mapping across complete and stream paths. Keep call indices local to each response.

Normalize usage with the following calculation.

```ts
const outputTokens = candidatesTokenCount + (thoughtsTokenCount ?? 0);
const totalTokens = totalTokenCount ?? (inputTokens + outputTokens);
```

Only compute derived values from valid available counts. Preserve optional usage fields and avoid counting cached prompt tokens twice.

Extend the internal assembler input and pending entry with optional `ToolCallProviderMetadata`. Retain metadata when later deltas do not provide it and copy it conditionally into the completed `ToolCall`. Keep the public `tool-call-delta` event shape unchanged.

- [ ] **Step 9. Verify and commit.**

```bash
npx vitest run tests/ai/transports/google-gemini-helpers.test.ts tests/ai/streams
npm run typecheck
```

Expected green evidence is passing translation, sanitized failure, usage, reasoning, finish-reason, and assembly cases with no regressions in existing stream helpers.

```bash
git commit -m "feat(ai): translate Gemini requests and normalize responses and RPC failures"
```

## Task 4 — Native `GoogleGeminiTransport`

**Depends on:** Task 3.

**Files**

- Create `src/ai/transports/google-gemini.ts`
- Create `tests/ai/transports/google-gemini.test.ts`

**Existing seams:** `src/ai/types.ts:1353-1395`, `src/ai/transports/sse.ts:1-60`, `src/ai/transports/anthropic-messages.ts:365-413,733-735,1222-1309`.

- [ ] **Step 1. Add recording-fetch and SSE test fixtures.**

```ts
function recordingFetch(responses: Response[]) {
  const requests: Request[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    requests.push(new Request(input, init));
    const response = responses.shift();
    if (!response) throw new Error("Unexpected fetch");
    return response;
  };
  return { fetchImpl, requests };
}

function sse(frames: readonly unknown[]): Response {
  return new Response(
    frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

async function collect<T>(stream: AsyncIterable<T>): Promise<T[]> {
  const events: T[] = [];
  for await (const event of stream) events.push(event);
  return events;
}
```

Construct `GoogleGeminiTransport` with a synthetic API key, default or proxy URL, injected `fetch`, custom headers, and configured model metadata.

- [ ] **Step 2. Specify complete, header, and redirect behavior.**

Assert these exact HTTP operations.

| Operation | Method | Path and query |
|---|---|---|
| `complete` | POST | `/v1beta/models/gemini-4-hydrogen:generateContent` |
| `stream` | POST | `/v1beta/models/gemini-4-hydrogen:streamGenerateContent?alt=sse` |
| `listModels` | GET | `/v1beta/models` |
| `probe` | GET | `/v1beta/models?pageSize=1` |

Check `redirect === "manual"` on every recorded request. Assert the real synthetic key appears exactly once in `x-goog-api-key`, and is absent from URLs, bodies, other auth headers, and serialized errors. Verify custom benign headers survive and request values take precedence.

Test a proxy base URL ending in multiple slashes and a Route model prefixed with `models/`. The endpoint must have one model prefix and the returned Route must preserve the caller's original model.

Check malformed model IDs fail before fetch. Exercise the multimodal and tool payloads from Task 3 through recorded JSON bodies, including a complete round trip from returned signed call to replayed result. Verify that remote media URLs cause no additional fetch.

Use `301`, `302`, `307`, `308`, and a response double with `type: "opaqueredirect"`. Assert one fetch, body cancellation, and `invalid_request` for generation and listing. Probe must return `"unreachable"`.

- [ ] **Step 3. Specify streaming behavior.**

Use frames containing dedicated reasoning, text, signed calls, terminal reason, and late usage.

```ts
const response = sse([
  { candidates: [{ content: { parts: [{ thought: true, text: "plan" }] } }] },
  { candidates: [{ content: { parts: [{ text: "Paris" }] } }] },
  {
    candidates: [{
      content: {
        parts: [{
          functionCall: { name: "weather", args: { city: "Paris" } },
          thoughtSignature: "opaque-signature",
        }],
      },
      finishReason: "STOP",
    }],
  },
  {
    usageMetadata: {
      promptTokenCount: 10,
      candidatesTokenCount: 4,
      thoughtsTokenCount: 2,
    },
  },
]);
```

Assert exactly one `start`, a reasoning delta, a text delta, a tool delta with index zero, one complete ToolCall with `gemini-call-0` and the signature, and exactly one final `finish` with `reason: "tool_calls"` and usage `{ inputTokens: 10, outputTokens: 6, reasoningTokens: 2, totalTokens: 16 }`.

Add independent cases for:

- SSE frames split across UTF-8 bytes, CRLF boundaries, and inline reasoning tags.
- Multiple calls across frames with deterministic indices.
- Usage-only frames updating the final counts without accumulating repeated totals.
- Prompt blocking with no candidate.
- Malformed JSON producing `invalid_output`.
- An HTTP 429 or first-frame Google RPC error producing no `start`.
- Empty or truncated stream without a terminal reason producing `provider_unavailable`.
- An error after a text delta propagating without a successful `finish`.
- An already-aborted signal, an abort during a pending read, and early iterator return cancelling unread data.
- Invalid complete-response JSON and missing stream bodies producing sanitized errors.

- [ ] **Step 4. Specify model listing and probe behavior.**

Use a first page containing duplicate chat models, an embedding-only model, unsupported records, and `nextPageToken: "a+b/?="`. Assert the second request decodes to that exact token via `URL.searchParams.get("pageToken")`.

Include a configured model with a custom name and `capabilities: { tools: false }`. Assert configured fields override wire defaults and the explicit `false` survives.

Assert that only models with `supportedGenerationMethods` containing `"generateContent"` are returned. Strip one `models/` prefix, deduplicate normalized IDs, and attach `"google-gemini"`.

Verify a repeated page token throws `invalid_output`, an eleven-page fixture performs at most ten requests, and 1,000 scanned items exhaust the item budget even when most entries are filtered out.

For `probe({ signal })`, cover 2xx, non-2xx, redirects, network rejection, and already-aborted signals. Verify cancellation of every available response body.

- [ ] **Step 5. Run the red suite.**

```bash
npx vitest run tests/ai/transports/google-gemini.test.ts
```

Expected initial failure is the missing `google-gemini.js` module. Record behavioral failures for the HTTP, SSE, and discovery operations as the implementation is introduced.

- [ ] **Step 6. Implement HTTP execution and `complete()`.**

Create an internal class implementing `Transport`. Accept `apiKey`, `baseURL`, optional `fetch`, headers, and model definitions. Snapshot configured model metadata by ID.

Centralize HTTP header construction. Block `authorization`, `x-api-key`, `api-key`, `x-goog-api-key`, `x-opencode-session`, `anthropic-version`, and `__proto__` from caller-supplied headers. Set operation-specific `accept` and `content-type`, then set the Google key last.

Use `redirect: "manual"` and the Attempt signal on every request. Cancel redirect bodies before throwing. Classify non-success responses through Task 3's error helper. Map consumed JSON and network failures without retaining upstream text.

Delegate body construction and successful completion normalization to the Task 3 helpers. Resolve model capabilities from configured metadata without overwriting explicit `false` values.

- [ ] **Step 7. Implement `stream()`.**

Use `parseSse(response.body, input.signal)`. Validate HTTP response status and redirects before yielding an event. Parse each frame, classify top-level `error` envelopes before `start`, and yield `start` only after a valid frame.

Retain response-local reasoning-filter state, call indices, latest usage, and terminal reason. Emit tool deltas and complete calls with preserved metadata. Flush the reasoning filter before finalization. Emit one `finish` after the stream ends successfully.

Treat unexpected EOF as an unsuccessful stream. Preserve the Router's existing pre-output and post-output Fallback boundary. Ensure iterator cleanup releases the reader on return, abort, or parse failure.

- [ ] **Step 8. Implement `listModels()` and `probe()`.**

Use `listModels({ signal })` with a ten-page and 1,000-scanned-item limit, a `Set` of page tokens, and a `Map` of model IDs. Encode each token safely. Reject malformed page shapes or repeated continuation tokens with `invalid_output`.

Implement `probe({ signal })` using `GET /models?pageSize=1`. Cancel the response body and return `"ready"` only for successful non-redirect responses. Return `"unreachable"` for abort, rejection, redirect, and non-success status.

- [ ] **Step 9. Verify and commit.**

```bash
npx vitest run tests/ai/transports/google-gemini.test.ts tests/ai/transports/google-gemini-helpers.test.ts tests/ai/transports/anthropic-messages.test.ts
npm run typecheck
```

Expected green evidence includes correct wire requests, exact authentication isolation, deterministic stream events, cancellation, bounded pagination, and sanitized failures.

```bash
git commit -m "feat(ai): implement native Gemini HTTP, SSE, discovery and health transport"
```

## Task 5 — Runtime wiring, discovery, Catalog, and chat replay continuity

**Depends on:** Task 4.

**Files**

- Modify `src/ai/providers/index.ts:65-179`
- Modify `src/ai/discovery.ts:101-158`
- Modify `src/ai/catalog.ts:7-59`
- Modify `src/chat/server/tool-loop.ts:248-259,312-325,353-378,423-450` and its assistant replay construction
- Modify `tests/ai/providers/contracts.test.ts`
- Modify `tests/ai/discovery.test.ts`
- Modify `tests/ai/catalog.test.ts`
- Modify `tests/chat/server/tool-loop.test.ts`

- [ ] **Step 1. Write Runtime Provider and Catalog tests.**

Construct a Runtime Provider with an explicit key, recording fetch, and custom ID.

```ts
const config = gemini({
  id: "research",
  defaultModel: "gemini-4-hydrogen",
  apiKey: "fake-google-key",
  fetch: fetchImpl,
});

const provider = createRuntimeProvider(config);

expect(provider.id).toBe("research");
expect(await provider.isConfigured()).toBe(true);
expect(provider.discoveryAdapters("fake-google-key")).toHaveLength(1);
expect(provider.discoveryAdapters(undefined)).toEqual([]);

const transport = await provider.transportFor({
  provider: "research",
  model: "gemini-4-hydrogen",
});

expect(transport).toBeInstanceOf(GoogleGeminiTransport);
```

Verify both generation and discovery select the Gemini adapter. Check a provider with `env: {}` and no key reports unconfigured and rejects `transportFor` with `auth` and the static hint. Assert OpenCode Go still produces exactly two discovery adapters.

For `buildCatalog`, check the default model, a declared model with no explicit Protocol, a disabled model, and a live model after refresh. Each Gemini model must carry `"google-gemini"`. Configured names and capabilities win over discovery results. Retain the Allowlist-derived `allowed` flag.

- [ ] **Step 2. Write discovery fallback tests.**

Use failing discovery fetches with these configurations.

| Configuration | Expected discovery result |
|---|---|
| Default endpoint | Current Gemini Known Models are eligible fallback entries |
| Explicit default endpoint with trailing slash | Same static fallback |
| `https://proxy.example/v1beta` | No Google Known Model injection |
| Default endpoint with restrictive `allow` | Only matching Known Models |
| Custom Provider ID with Gemini kind | Entries use that Provider ID |
| Live response with `google-gemini` Protocol | Protocol retained |
| Configured `tools: false` and discovered `tools: true` | Configured `false` retained |

Assert deprecated Gemini entries are excluded from the static fallback. Verify cached discovery and explicit refresh retain existing behavior.

- [ ] **Step 3. Write an in-turn replay regression test.**

Use the existing tool-loop harness with a real Router and recording Gemini fetch. The first generation response contains two tool calls, one signed with a wire ID and one carrying only a signature. Execute tools returning deterministic results, then return a final text response from the second generation.

Inspect the second recorded request body.

```ts
expect(modelParts).toContainEqual({
  functionCall: { id: "wire-1", name: "weather", args: { city: "Paris" } },
  thoughtSignature: "opaque-signature",
});

expect(resultParts).toContainEqual({
  functionResponse: {
    id: "wire-1",
    name: "weather",
    response: { temperature: 18 },
  },
});
```

Assert the synthetic call ID is usable for matching server-side results and absent from its Gemini wire `functionCall.id` and `functionResponse.id`.

Check the resulting stored messages and emitted Chat Events.

```ts
for (const value of [produced, events]) {
  const serialized = JSON.stringify(value);
  expect(serialized).not.toContain("providerMetadata");
  expect(serialized).not.toContain("thoughtSignature");
  expect(serialized).not.toContain("opaque-signature");
}
```

Add a third tool round to verify that two prior signed calls retain their own metadata. Start another independent turn using only stored history and verify no previous opaque signature is available for replay. Preserve existing tool-limit and abort behavior.

- [ ] **Step 4. Run the red suite.**

```bash
npx vitest run tests/ai/providers/contracts.test.ts tests/ai/discovery.test.ts tests/ai/catalog.test.ts tests/chat/server/tool-loop.test.ts
```

Expected failures include missing native adapter selection, omitted Catalog Protocol, absent static fallback, or missing signature on the second wire request.

- [ ] **Step 5. Wire the Runtime Provider.**

Import `GoogleGeminiTransport` in `src/ai/providers/index.ts`. Replace the existing Anthropic-or-OpenAI adapter fallback with an exhaustive Protocol switch.

```ts
switch (protocol) {
  case "google-gemini":
    return new GoogleGeminiTransport(init);
  case "anthropic-messages":
    return new AnthropicMessagesTransport({
      ...init,
      ...(config.kind === "anthropic" && config.anthropicVersion !== undefined
        ? { anthropicVersion: config.anthropicVersion }
        : {}),
    });
  case "openai-chat":
    return new OpenAIChatTransport(init);
}
```

Resolve `"gemini"` to its own default or configured base URL. Select `"google-gemini"` explicitly in both `transportFor` and `discoveryAdapters`. Remove any temporary fail-closed branch introduced in Task 1.

Keep the OpenCode Go session and user-agent logic scoped to OpenCode Go. Preserve lazy credential resolution, injected fetch, model definitions, and the existing missing-key hint.

- [ ] **Step 6. Integrate discovery and Catalog.**

Extend `knownCatalog()` with the same `usesDefaultEndpoint` predicate used by the existing keyed Providers.

```ts
config.kind === "gemini"
  ? usesDefaultEndpoint(config.baseURL, DEFAULT_GEMINI_BASE_URL)
  : false
```

Integrate this condition into the existing provider selection while preserving OpenCode Go's two-endpoint check.

In `eligibleModels()`, assign the Gemini Protocol for Gemini models and allow `"google-gemini"` through the final Protocol check. Preserve configured names, capability precedence, Allowlist filtering, and discovery source.

In `buildCatalog()`, assign `"google-gemini"` when `provider.config.kind === "gemini"` before returning each Catalog entry.

- [ ] **Step 7. Preserve metadata through in-turn tool execution.**

Follow the existing `defaultRouterStreamAdapter` conversion from AI `ToolCall` to `ChatModelTurn` and the subsequent conversion back to AI `Message`.

Keep replay information in a turn-local server-side structure associated with each assistant turn and call. Preserve it when collecting complete ToolCalls and reattach it when constructing the next AI assistant message.

Use an explicit projection of safe stored-call fields when constructing `StoredChatMessage`. Keep the adapter's in-turn replay data separate from `produced`, emitted events, tool arguments, guardrail payloads, and session persistence. Scope the data to one tool-loop invocation and distinguish repeated IDs across different assistant turns.

Do not modify `StoredToolCall`, Chat Event schemas, RPC schemas, or add a module-global replay cache.

- [ ] **Step 8. Verify and commit.**

```bash
npx vitest run tests/ai/providers/contracts.test.ts tests/ai/discovery.test.ts tests/ai/catalog.test.ts tests/chat/server/tool-loop.test.ts tests/ai/transports/google-gemini.test.ts
npm run typecheck
```

Expected green evidence is native Runtime Provider selection, correct discovery and Catalog metadata, successful signed multi-round tool replay, and clean stored and emitted data.

```bash
git commit -m "feat(ai): wire Gemini routing and discovery with server-side tool replay"
```

## Task 6 — Router, Structured Output, AI Settings, security, and Testing Kit integration

**Depends on:** Task 5.

**Files**

- Create `tests/ai/transports/google-gemini-integration.test.ts`
- Modify `tests/ai/security.test.ts`
- Modify `tests/ai/model-ids.test.ts:10,62-85,101-120`

**Existing seams:** `src/ai/types.ts:1217-1265`, `src/ai/providers/index.ts:140-179`, `src/ai/config.ts:25-30`.

- [ ] **Step 1. Add an end-to-end Router fixture.**

Construct a real Router with a native Gemini registration, an explicit empty Env Source, deterministic recording fetch, and a secondary Provider whose requests can be counted.

```ts
const router = pelen({
  env: {},
  providers: [
    gemini({
      defaultModel: "gemini-4-hydrogen",
      apiKey: "gemini-key-canary",
      fetch: fetchImpl,
    }),
  ],
});

const request = {
  messages: [{ role: "user" as const, content: "Say hello." }],
};

expect(await router.complete(request)).toMatchObject({
  route: { provider: "gemini", model: "gemini-4-hydrogen" },
  text: "hello",
  finishReason: "stop",
});
```

Assert complete and stream responses preserve custom Provider IDs, original model names, finish reasons, signed calls, and normalized usage.

For a response with 100 input tokens, 30 cached input tokens, 20 candidate tokens, and 5 thought tokens, assert 25 billable output tokens and 5 reasoning tokens. Verify the default price calculation against `(70 * 1.5 + 30 * 0.075 + 25 * 7.5) / 1_000_000` using the existing usage accounting seam.

- [ ] **Step 2. Add Structured Output and memoization tests.**

Use an actual `StructuredSchema` and deterministic validation.

```ts
const schema = {
  name: "answer",
  jsonSchema: {
    type: "object",
    properties: { answer: { type: "string" } },
    required: ["answer"],
  },
  validate(value: unknown) {
    if (
      typeof value !== "object" ||
      value === null ||
      !("answer" in value) ||
      typeof value.answer !== "string"
    ) {
      throw new Error("Expected an answer");
    }
    return { answer: value.answer };
  },
};

const answer = await router.completeObject({ ...request, schema });

expect(answer.value).toEqual({ answer: "Paris" });
expect(answer.mode).toBe("json_schema");
```

Record bodies and cover these cases.

| Model capabilities | Expected selected mode | Expected body |
|---|---|---|
| Both JSON capabilities enabled | `json_schema` | JSON MIME type and exact `responseJsonSchema` |
| `jsonSchema: false` | `json_object` | JSON MIME type without schema |
| `jsonSchema: false, jsonObject: false` | `prompt` | Prompt-guided schema instruction and no JSON configuration |

Observe the existing Structured Output capability memoization seam on repeated requests. A rejected mode must be skipped on the next request for the same Route and remain available on a different Route. Confirm unsupported images or tools do not poison JSON capability state.

Test invalid JSON and validator rejection. Generic Google `INVALID_ARGUMENT` must remain `invalid_request` unless the existing Structured Output contract has specific evidence of an unsupported format. Never infer unsupported features from upstream prose.

- [ ] **Step 3. Add ADR-0002 Fallback, Cooldown, and stream cutoff scenarios.**

Use deterministic time, a recording secondary Provider, and a bounded policy.

| First Gemini Attempt | Required observation |
|---|---|
| HTTP 429 with `RetryInfo.retryDelay: "12.5s"` | Eligible fallback and Cooldown reflecting the parsed delay |
| HTTP 503 | Secondary Provider serves the request |
| HTTP 504 | Timeout follows configured fallback policy |
| HTTP 400 with `API_KEY_INVALID` | `auth`, no default fallback |
| HTTP 400 `INVALID_ARGUMENT` | `invalid_request`, no default fallback |
| Missing key on a pinned Gemini request | `auth` with all credential sources named |
| Missing key on an unpinned request | Unconfigured Gemini Provider skipped |
| First SSE error before output | Eligible fallback without Gemini output |
| Text delta followed by 503-style RPC error | No secondary Provider request and no successful Gemini finish |
| Caller cancellation | `aborted`, no secondary Provider request |

Verify a subsequent request skips a cooling Gemini Route, then resumes eligibility after the Test Clock passes the cooldown. Assert the retry delay remains capped at 24 hours.

- [ ] **Step 4. Add AI Settings, discovery, and Testing Kit integration cases.**

Through the actual public interfaces:

1. Call `router.status({ probe: true })` with a recording `GET /models?pageSize=1` response. Assert the Gemini Provider appears configured and ready.
2. Call `router.ladderSettings.listProviderModels` for the Gemini Provider. Assert only eligible models appear, with `"google-gemini"` Protocol, configured display names, explicit capabilities, and the expected discovery source.
3. Construct `createAiSettingsService` using this Router. Read its snapshot and exercise the ladder override path with the Gemini Provider and a discovered Gemini Model. Assert the updated selection is reflected in the snapshot and reaches the next completion.
4. Use `createTestRouter` with the Testing Kit's Scripted Provider registration for ID `"gemini"` and Model `"gemini-4-hydrogen"`. Exercise `runChatTurn` and assert the emitted text, final Route, and Attempt Trace.
5. Drive the real native Gemini Router through the chat-turn harness using recording fetch. Verify the signed tool-round path and ordinary text completion both work without a network request.

Use the established public Testing Kit and AI Settings signatures. Keep production changes out of the provider-generic UI, RPC, and Testing Kit modules.

- [ ] **Step 5. Add credential canaries and editor completion regressions.**

In `tests/ai/security.test.ts`, construct Router, Provider, and request headers containing distinct mixed-case Google authentication canaries. Force Fallback between Gemini and OpenAI, Gemini and Anthropic, and Gemini and a custom Transport.

Verify each captured request contains only its own resolved authentication. Assert no Google key reaches another Provider through merged headers, URL parameters, OpenCode Go session data, hooks, status snapshots, or surfaced error messages.

For `tests/ai/model-ids.test.ts`, add `"gemini"` to the `Provider` type and include these LanguageService fixtures.

```ts
[
  "gemini",
  'import { gemini } from "@pelen/kit/ai";\ngemini({ defaultModel: "|" });\n',
],
[
  "gemini",
  'import { createRouter } from "@pelen/kit";\ncreateRouter({ providers: [{ kind: "gemini", defaultModel: "|" }] });\n',
],
```

Check all four current Gemini IDs are suggested. Verify deprecated entries are absent from suggestions, accepted as strings, and marked deprecated in built declarations.

```ts
expect(dts).toContain(
  "@deprecated Use `gemini-4-carbon`. Retires 2026-12-15.",
);
```

Include an arbitrary private deployment model in the compile-success fixture.

- [ ] **Step 6. Run the integration tests and record regression evidence.**

```bash
npm run build
npx vitest run tests/ai/transports/google-gemini-integration.test.ts tests/ai/security.test.ts tests/ai/model-ids.test.ts
```

Expected red evidence for an outstanding integration defect is an incorrect selected mode, leaked canary, missing Gemini Route, incorrect Cooldown, unwanted Fallback after output, or incomplete editor suggestions.

These tests exercise production behavior introduced in Tasks 1–5. Where a new integration case already passes, confirm its sensitivity against an isolated failing fixture, such as a response missing its terminal reason, a disabled JSON capability, or an invalid-key envelope. Retain the corresponding positive and negative assertions. Do not introduce regressions solely to manufacture a failing test.

- [ ] **Step 7. Resolve confirmed integration defects at their owning seams.**

Dispatch the failing test evidence to `implementer-deep`. Restrict fixes to the production files mapped in Tasks 1–5. Preserve the existing Router policy, Structured Output mode ladder, public Testing Kit contracts, and server-only chat metadata boundary.

Rebuild before verifying declaration-sensitive tests.

```bash
npm run build
npx vitest run tests/ai/transports/google-gemini-integration.test.ts tests/ai/security.test.ts tests/ai/model-ids.test.ts tests/ai/transports/google-gemini.test.ts tests/chat/server/tool-loop.test.ts
npm run typecheck
npm run lint
```

Expected green evidence is successful native routing, mode selection, usage accounting, credential isolation, AI Settings, Testing Kit, and editor completions with no type or lint errors.

- [ ] **Step 8. Commit the integration coverage.**

```bash
git commit -m "test(ai): cover Gemini routing, structured output, security and chat integration"
```

## Task 7 — Documentation, packaged skills, and complete verification

**Depends on:** Task 6.

**Files**

- Modify `AGENTS.md` Rule 4
- Modify `README.md`
- Modify `site/content/ai.md`
- Modify `skills/pelen-ai/SKILL.md`
- Regenerate `src/skills/data.ts`
- Modify `tests/site/ai-doc.test.ts`
- Modify `tests/docs-sync/model-ids.test.ts`
- Verify public TSDoc in `src/ai/types.ts`, `src/ai/models.ts`, and `src/ai/providers/gemini.ts`

**Existing references:** `docs/tsdoc-style.md:1-100`, `GLOSSARY.md`, `docs/adr/0021-google-gemini-native-transport.md`.

- [ ] **Step 1. Add documentation contract tests.**

Extend `tests/site/ai-doc.test.ts` using its existing AI documentation fixture.

```ts
expect(content).toContain("gemini(");
expect(content).toContain("google-gemini");
expect(content).toContain("GEMINI_API_KEY");
expect(content).toContain("GOOGLE_API_KEY");
expect(content).toContain("gemini-4-hydrogen");
expect(content).toContain("credentialSource");
expect(content).toContain("responseJsonSchema");
expect(content).toContain("RouterConfig.pricing");
```

Check that the credential guidance places `GEMINI_API_KEY` ahead of `GOOGLE_API_KEY`. Assert examples contain no real key values and no `?key=` authentication guidance.

In `tests/docs-sync/model-ids.test.ts`, use the existing scanner fixture to assert:

- `gemini-4-hydrogen` and `gemini-3.8-flash` pass.
- `gemini-4-argon` is flagged with its current replacement.
- `gemini-99-unknown` is flagged as unknown.
- `google-gemini` and `gemini-*` are ignored.
- Punctuation following `gemini-3.5-flash.` is excluded from the detected model ID.

- [ ] **Step 2. Run the documentation red suite.**

```bash
npm run build
npx vitest run tests/site/ai-doc.test.ts tests/docs-sync/model-ids.test.ts
```

Expected red evidence is missing Gemini Provider documentation, credential precedence, or discovery and pricing guidance. Model recognition cases should validate the pattern introduced in Task 1.

- [ ] **Step 3. Update repository and consumer documentation.**

Add `GEMINI_API_KEY` and `GOOGLE_API_KEY` to `AGENTS.md` Rule 4. Preserve server-side secret resolution and the prohibition on client-bundled credentials.

Add Gemini to the README Provider list and include a compiling example.

```ts
import { gemini, pelen } from "@pelen/kit/ai";

const router = pelen({
  providers: [
    gemini({
      defaultModel: "gemini-4-hydrogen",
      allow: ["gemini-*"],
    }),
  ],
});

const completion = await router.complete({
  messages: [{ role: "user", content: "Explain a solar eclipse." }],
});

console.log(completion.text);
```

Update `site/content/ai.md` and `skills/pelen-ai/SKILL.md` to document:

- The `gemini()` factory, default Provider ID, custom `id`, and `"google-gemini"` Protocol.
- The Gemini Developer API `v1beta` endpoint and header-only authentication.
- Credential precedence `apiKey → GEMINI_API_KEY → GOOGLE_API_KEY → credentialSource`.
- Provider Env Source precedence over Router Env Source, including explicitly empty environments.
- Pinned missing-key errors and unconfigured-provider skipping.
- Multimodal `inlineData` and `fileData`, file MIME types, and remote URL forwarding.
- Native function declarations, tool choice, and server-side in-turn signature replay.
- Native `responseJsonSchema`, JSON object mode, and prompt-guided Structured Output fallback.
- Reasoning preservation and stripping, with thought tokens counted in billable output.
- Live `generateContent` model discovery, default-endpoint Known Model fallback, and proxy behavior.
- Standard paid-tier pricing limitations and `RouterConfig.pricing` overrides for long-context, batch, or negotiated rates.
- The Developer API scope and the exclusion of Vertex AI credentials and Files API upload management.

Use only current Gemini Known Model IDs in consumer-facing examples. Keep synthetic deprecated and unknown IDs confined to test fixtures and lifecycle metadata.

- [ ] **Step 4. Audit public TSDoc and glossary consistency.**

Check every newly exported type, constant, factory, and interface member against `docs/tsdoc-style.md`.

| Public symbol | Required documentation |
|---|---|
| `Protocol` | Three supported wire Protocols |
| `OpenCodeGoProtocol` | Restricted OpenCode Go Protocol set |
| `GeminiConfig` | Model ID, API key precedence, and default base URL |
| `GeminiKnownModels` | Current and deprecated lifecycle entries with replacement guidance |
| `GeminiToolCallMetadata` | Opaque signature and original wire ID |
| `ToolCallProviderMetadata` | Provider-owned replay metadata |
| `ToolCall.providerMetadata` | Optional server-side replay behavior |
| `DEFAULT_GEMINI_BASE_URL` | Developer API endpoint |
| `gemini()` | Verb-led summary, `@param`, `@returns`, credential remarks, compiling example |

Update existing public comments describing reserved headers and temperature handling to include Gemini.

Confirm `GLOSSARY.md` defines the new Protocol literal and retains the established meanings of Provider, Transport, Route, Attempt, Env Source, Credential Source, Known Model, Catalog, Allowlist, Cooldown, and Structured Output. Keep ADR-0021 aligned with the implementation.

- [ ] **Step 5. Regenerate embedded skills and verify focused documentation.**

```bash
npm run skills:write
npm run build
npx vitest run tests/site/ai-doc.test.ts tests/docs-sync/model-ids.test.ts
npm run docs:coverage -- --entry ai
npm run docs:coverage
npm run docs:check
npm run site:build
```

Expected green evidence is a synchronized generated skill module, passing documentation tests, complete public export coverage, compiling Doc Examples, valid Known Model references, and a successful site build.

Correct documentation failures in their source files and regenerate affected outputs. Keep the Docs Baseline unchanged.

- [ ] **Step 6. Run the complete verification gate.**

Dispatch the full suite and checks to the verification worker.

```bash
npm run typecheck
npm run lint
npm run test
npm run build
npm run docs:coverage
npm run docs:check
npm run site:build
npm run verify:package
git diff --check
```

Run the Runtime-specific checks when the corresponding binaries are available.

```bash
bun --bun run test:bun
npm run test:deno
npm run test:runtimes
npm run verify:package -- --runtimes=bun,deno,edge --require-runtimes --runtime-only
```

Expected green evidence:

- TypeScript and ESLint report no errors.
- The full Vitest suite passes, including AI, chat server, security, documentation, and Entry Point boundary tests.
- The built package remains compatible with server-only, React/plain, Solid, and edge consumers.
- Available Bun and Deno checks pass.
- Public TSDoc and documentation synchronization checks pass.
- The site builds successfully.
- `git diff --check` reports no whitespace errors.
- No new runtime dependency, public Entry Point, Node-only import in Web-standard Core, credential fixture containing a real key, or client-visible replay metadata is present.

Record missing Runtime binaries as unavailable checks and retain the corresponding CI verification requirement. Never report skipped checks as passed.

- [ ] **Step 7. Commit the documentation and generated skill content.**

```bash
git commit -m "docs(ai): document native Gemini support and refresh packaged skills"
```

- [ ] **Step 8. Hand off the verified implementation for T3 review.**

Record the seven implementation commit SHAs, final HEAD, focused red/green evidence, complete verification results, Runtime availability, and any unresolved findings.

Submit the same final HEAD to the configured task review and council process. Give reviewers the committed spec, ADR-0021, this plan, and the cumulative diff. Require explicit review of credential precedence, cross-provider header isolation, redirect rejection, sanitized errors, streaming cutoff, reasoning token billing, discovery limits, and tool replay privacy.

Release only run-owned resources under the verification cleanup contract. Leave deployment, version bumping, npm release, and unrelated infrastructure unchanged.
