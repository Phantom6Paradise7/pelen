# Native Google Gemini Provider Design Spec

**Date:** 2026-12-13  
**Status:** auto-approve: true ("full auto / full approval mode (auto-approve: true)")  
**Risk Tier:** T3 (escalated from T2: credential resolution / secret non-leakage boundary and core public `Protocol`/transport interface)  
**ADR:** [ADR-0021](../adr/0021-google-gemini-native-transport.md)

---

## 1. Goal & Scope

Add first-class native Google Gemini support to `@pelen/kit/ai` (and root `@pelen/kit`) via the `gemini()` provider factory, `"google-gemini"` protocol, and internal Web-standard `fetch`-based `GoogleGeminiTransport` — with zero new hard runtime dependencies, full compatibility across Node, Bun, Deno, Cloudflare Workers, and Vercel Edge, and seamless integration with `@pelen/kit/testing`, `router.status()`, `router.ladderSettings.listProviderModels`, `<FallbackLadderEditor>`, and `<AiSettingsPanel>`.

Out of scope:
- Vertex AI / OAuth2 / service-account authentication (separate future provider).
- Gemini Files API upload management or client-side URL fetching/re-encoding.
- Audio/video-specific `ContentPart` variants (audio and video already travel through the existing `file` `ContentPart` with their MIME types).
- Package version bump or npm release.

---

## 2. Approaches Considered (auto-approved)

| Approach | Advantages | Trade-offs |
|---|---|---|
| **A. Native `fetch` `GoogleGeminiTransport` (chosen)** | Zero new runtime dependencies; runs on Node, Bun, Deno, Cloudflare Workers, Vercel Edge; full control over `x-goog-api-key` auth, `v1beta` `*JsonSchema`, `thought` / `thoughtSignature`, pagination, and ADR-0002 error classification. | Pelen maintains Gemini wire translation and response normalization (~4 small internal modules). |
| **B. Wrap `@google/genai` SDK** | Vendor-maintained wire types. | Adds a hard runtime dependency violating `AGENTS.md` Rule 1 (`openai` is the sole hard runtime dependency); obscures retry/timeout/redirect/error control across edge runtimes. |
| **C. Route through Google's OpenAI-compatible endpoint** | Minimal code via `OpenAIChatTransport`. | Loses native `listModels()` `supportedGenerationMethods` filtering, structured Google RPC `RetryInfo`/error classification, native `thoughtSignature` replay, and Gemini multimodal `fileData`/`inlineData` fidelity. |

**Chosen:** Approach A (deep module behind the existing `Transport` seam, mirroring `AnthropicMessagesTransport`).

---

## 3. Architecture & Module Structure (auto-approved)

`GoogleGeminiTransport` is a deep internal module behind the existing `Transport` interface (`complete`, `stream`, `listModels`, `probe`), preserving Router ownership of routing, retries, cooldowns, structured output fallback/validation, discovery caching, and usage accounting.

```text
src/ai/
  providers/
    gemini.ts                     # gemini() factory + DEFAULT_GEMINI_BASE_URL
  transports/
    google-gemini.ts              # GoogleGeminiTransport (HTTP, complete, stream, listModels, probe)
    google-gemini-content.ts      # Request translation: messages, ContentPart, tools, ToolChoice, generationConfig
    google-gemini-response.ts     # Response normalization: candidates, thought/reasoning, ToolCall, usage, finishReason
    google-gemini-errors.ts       # Google RPC + HTTP error classification, RetryInfo.retryDelay, redaction
```

No new Entry Points are added; `GoogleGeminiTransport` remains internal (matching `OpenAIChatTransport` and `AnthropicMessagesTransport`).

---

## 4. Public API Surface (auto-approved)

### 4.1 Types (`src/ai/types.ts`)

1. Widen `Protocol`:
   ```ts
   export type Protocol = "openai-chat" | "anthropic-messages" | "google-gemini";
   ```
2. Add `OpenCodeGoProtocol = "openai-chat" | "anthropic-messages"` and narrow `OpenCodeGoConfig.protocols?: Record<string, OpenCodeGoProtocol>` so OpenCode Go cannot accept `"google-gemini"` at compile time (and reject invalid runtime mappings with `PelenError("configuration")` in `normalizeConfig`).
3. Add `GeminiConfig`:
   ```ts
   export interface GeminiConfig extends SharedProviderConfig {
     readonly kind: "gemini";
     readonly defaultModel: ModelId<"gemini">;
     readonly apiKey?: string;
     readonly baseURL?: string;
   }
   ```
   Add `GeminiConfig` to the `ProviderConfig` union.
4. Add optional opaque replay metadata on `ToolCall` (`src/ai/types.ts`):
   ```ts
   export interface GeminiToolCallMetadata {
     readonly thoughtSignature?: string;
     readonly wireId?: string;
   }

   export interface ToolCallProviderMetadata {
     readonly gemini?: GeminiToolCallMetadata;
   }
   ```
   Add `readonly providerMetadata?: ToolCallProviderMetadata;` to `ToolCall`. This stays optional, immutable, server-side-only (never added to `StoredToolCall` in `src/chat/stored-types.ts` or client RPC schemas), and is preserved across `ToolCallAssembler`, `GoogleGeminiTransport`, and in-turn tool execution in `src/chat/server/tool-loop.ts`.

### 4.2 Factory & Exports (`src/ai/providers/gemini.ts`, `src/ai/providers/index.ts`, `src/ai/index.ts`, `src/index.ts`)

- `DEFAULT_GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta"`
- `gemini(config: Omit<GeminiConfig, "kind">): GeminiConfig` returning `{ ...config, kind: "gemini" }`
- Export `gemini`, `DEFAULT_GEMINI_BASE_URL`, `GeminiConfig`, `GeminiKnownModels`, `OpenCodeGoProtocol`, `GeminiToolCallMetadata`, `ToolCallProviderMetadata` from `@pelen/kit/ai` (and automatically from `@pelen/kit` via `src/index.ts`).

---

## 5. Credentials, Config, and Header Security (auto-approved)

### 5.1 Credential Resolution (`src/ai/providers/credentials.ts`)

Precedence order for `kind: "gemini"`:
1. Trimmed nonblank explicit `config.apiKey`.
2. Trimmed nonblank `GEMINI_API_KEY` from effective `EnvSource` (provider `env` -> router `env` -> detected runtime env).
3. Trimmed nonblank `GOOGLE_API_KEY` from the same effective `EnvSource`.
4. Lazy `config.credentialSource` (error, rejection, or blank value treated as missing).
5. Missing credential (`undefined`).

When an explicit `EnvSource` is provided (even `{}`), never fall back to `process.env`. Missing credentials on a pinned request throw `PelenError("auth")` with a static hint naming `apiKey`, `GEMINI_API_KEY`, `GOOGLE_API_KEY`, and `credentialSource` (and preserving Deno permission hints when `envAccessDenied` is true).

### 5.2 Config Normalization & Header Sanitization (`src/ai/config.ts`, transports)

- Add `"x-goog-api-key"` to `RESERVED_HEADERS` in `src/ai/config.ts` and to `TRANSPORT_BLOCKED_HEADERS` / `REQUEST_BLOCKED_HEADERS` in `OpenAIChatTransport`, `AnthropicMessagesTransport`, and `GoogleGeminiTransport` so cross-provider fallback never leaks API keys.
- Validate `gemini` config in `normalizeConfig`: validate `baseURL` (if provided) as `http:` or `https:` with no embedded credentials (`username`/`password`), query string, or hash; reject `models[].protocol` entries with any protocol other than `"google-gemini"`.
- For `opencode-go`, reject any `protocols` entry or `models[].protocol` set to `"google-gemini"` with `PelenError("configuration")`.

---

## 6. Wire Protocol & Transport (`GoogleGeminiTransport`) (auto-approved)

### 6.1 Endpoints & HTTP Hygiene

| Operation | Method | URL |
|---|---|---|
| `complete()` | `POST` | `{baseUrl}/models/{encodedModel}:generateContent` |
| `stream()` | `POST` | `{baseUrl}/models/{encodedModel}:streamGenerateContent?alt=sse` |
| `listModels()` | `GET` | `{baseUrl}/models` (subsequent pages: `?pageToken={encodedToken}`) |
| `probe()` | `GET` | `{baseUrl}/models?pageSize=1` |

- Normalize trailing slashes on `baseUrl`.
- Normalize a single optional leading `models/` prefix from `model` before `encodeURIComponent(modelId)`; reject blank IDs or path-traversal segments (`..`, `/`, `\`, `?`, `#`) with `PelenError("invalid_request")`. Keep the caller's original route `model` in normalized responses.
- Always authenticate via `x-goog-api-key: <apiKey>` header set **last** after sanitized custom headers; **never** put API keys in URL query parameters.
- Always pass `redirect: "manual"` and reject 3xx / `opaqueredirect` responses (cancelling their body) with sanitized `PelenError("invalid_request")`.
- Pass the attempt `AbortSignal` to `fetch` and `parseSse`; cancel unread streams on early consumer exit or abort.
- Strictly Web-standard APIs only (`fetch`, `Headers`, `URL`, `URLSearchParams`, `ReadableStream`, `TextDecoder`, `AbortSignal`).

### 6.2 Message & Multimodal Translation (`google-gemini-content.ts`)

- **System messages:** Collect all `role: "system"` messages in order into `systemInstruction: { parts: [...] }`. Reject non-text parts in system messages with marked non-response-format `PelenError("unsupported_capability")`.
- **User & assistant messages:** Map `user` -> `role: "user"`, `assistant` -> `role: "model"`. Consecutive same-role wire turns may be merged or kept in valid order; parallel `tool` result messages following an assistant turn are grouped into one `role: "user"` turn containing their `functionResponse` parts in call order.
- **`ContentPart` mapping:**
  - `{ type: "text", text }` -> `{ text }`
  - `{ type: "image", source: { type: "base64", data, mediaType? } }` -> `{ inlineData: { mimeType: mediaType ?? "image/jpeg", data } }`
  - `{ type: "image", source: { type: "url", url, mediaType? } }` -> `{ fileData: { fileUri: url, ...(mediaType ? { mimeType: mediaType } : {}) } }` (never fetches/downloads URLs in transport)
  - `{ type: "file", source: { type: "base64", data, mediaType } }` -> `{ inlineData: { mimeType: mediaType, data } }` (supports PDF, audio/*, video/*, etc.)
  - `{ type: "file", source: { type: "url", url, mediaType } }` -> `{ fileData: { mimeType: mediaType, fileUri: url } }`
  - Reject blank base64 data, blank URLs, or blank file `mediaType` with `PelenError("invalid_request")`. Reject disallowed capabilities (`images: false` when image parts present, `tools: false` when tools present) with marked non-response-format `PelenError("unsupported_capability")`.
- **Tools & ToolChoice:**
  - `tools` -> `[{ functionDeclarations: tools.map(t => ({ name: t.name, ...(t.description ? { description: t.description } : {}), parametersJsonSchema: t.parameters })) }]`.
  - `toolChoice`: `"auto"` -> `{ functionCallingConfig: { mode: "AUTO" } }`, `"none"` -> `{ mode: "NONE" }`, `"required"` -> `{ mode: "ANY" }`, `{ name }` -> `{ mode: "ANY", allowedFunctionNames: [name] }`. Reject `"required"` or `{ name }` when no matching tool is declared with `PelenError("invalid_request")`.
- **Multi-turn tool call replay:**
  - Assistant `toolCalls`: parse each `call.arguments` as a JSON object (else `PelenError("invalid_request")`); emit `{ functionCall: { name: call.name, args, ...(wireId ? { id: wireId } : {}) }, ...(thoughtSignature ? { thoughtSignature } : {}) }`.
  - Tool result messages (`role: "tool"`): match `toolCallId` against pending calls from the preceding assistant turn (unknown/duplicate `toolCallId` -> `PelenError("invalid_request")`). Emit `{ functionResponse: { name: matchedCall.name, ...(wireId ? { id: wireId } : {}), response: normalizedPayload } }`.
  - Tool result payload normalization: if `isError` is true -> `{ error: textOrObject }`; else if `content` is a JSON object string (non-null, non-array) -> parsed object; else -> `{ result: content }`. If `content` contains non-text parts, reject with marked non-response-format `PelenError("unsupported_capability")`.
- **Generation config & Structured Output:**
  - `maxTokens` -> `generationConfig.maxOutputTokens`
  - `temperature` -> `generationConfig.temperature` (omitted when capability `temperature === false`)
  - `responseFormat`:
    - `{ type: "text" }` -> omit JSON fields
    - `{ type: "json_object" }` -> `generationConfig.responseMimeType = "application/json"` (check `capabilities.jsonObject !== false`)
    - `{ type: "json_schema", schema }` -> `generationConfig.responseMimeType = "application/json"` and `generationConfig.responseJsonSchema = schema` (check `capabilities.jsonSchema !== false`)
  - `completeObject()` works automatically through existing `completeStructured` (`json_schema` -> `json_object` -> `prompt` ladder + validation + per-route capability memoization).

### 6.3 Response Normalization, Streaming, Usage, & Finish Reasons (`google-gemini-response.ts`)

- **Parts traversal (candidate 0):**
  - `part.thought === true` with `typeof part.text === "string"`: route to reasoning channel (`Completion.reasoning` / `reasoning-delta` stream events), omitted when `request.reasoning === "strip"`.
  - Ordinary `part.text` (`!part.thought`): pass through existing inline `<think>` reasoning filter (consistent with other transports) so `text` and `reasoning` behave uniformly.
  - `part.functionCall`: require nonblank `name` and plain-object `args` (default `{}` when omitted; malformed -> `PelenError("invalid_output")`). Preserve nonblank wire `id` (also store in `providerMetadata.gemini.wireId`); otherwise synthesize deterministic ID `gemini-call-${callIndex}`. Preserve nonblank `part.thoughtSignature` in `providerMetadata.gemini.thoughtSignature`.
- **Usage normalization (`usageMetadata`):**
  - `inputTokens = promptTokenCount` (non-negative finite integer)
  - `reasoningTokens = thoughtsTokenCount` (optional, when present and valid)
  - `outputTokens = candidatesTokenCount + (thoughtsTokenCount ?? 0)` (because Gemini REST `candidatesTokenCount` excludes `thoughtsTokenCount`, while `thoughtsTokenCount` is billed at the output token rate!)
  - `cachedInputTokens = cachedContentTokenCount` (optional, subset of `inputTokens`)
  - `totalTokens = totalTokenCount ?? (inputTokens + outputTokens)`
- **Finish reason mapping:**
  - `STOP` -> `"tool_calls"` if complete function calls were emitted, else `"stop"`
  - `MAX_TOKENS` -> `"length"`
  - `SAFETY`, `RECITATION`, `BLOCKLIST`, `PROHIBITED_CONTENT`, `SPII`, `IMAGE_SAFETY`, `IMAGE_PROHIBITED_CONTENT`, `IMAGE_RECITATION` -> `"content_filter"` (takes precedence over partial calls)
  - `MALFORMED_FUNCTION_CALL`, `UNEXPECTED_TOOL_CALL`, other unknown values -> `"unknown"` (and `MALFORMED_FUNCTION_CALL` without usable output throws `PelenError("invalid_output")` if malformed call parts are present; if no candidate and `promptFeedback.blockReason` is present -> return completion with `text: ""`, `finishReason: "content_filter"`).
- **Streaming (`stream()`):**
  - Uses existing `parseSse(response.body, signal)`.
  - Pre-output validation: reject non-2xx HTTP status and redirects before yielding `start` (preserving ADR-0002 pre-output fallback).
  - For each SSE `data` frame: parse JSON (malformed JSON -> `PelenError("invalid_output")`). If frame contains top-level `error` object -> classify via `google-gemini-errors.ts` and throw.
  - Emit `start` once on first valid frame, stream `text-delta`, `reasoning-delta`, `tool-call-delta` + `tool-call` (with `providerMetadata` preserved), accumulate latest `usageMetadata`, and emit a single `finish` at end of stream with final `usage` and `finishReason`.
  - Unexpected EOF with zero terminal finish reason / zero usable output throws `PelenError("provider_unavailable")` (pre-output) or terminates post-output stream per ADR-0002.

### 6.4 ADR-0002 Error Classification & Non-Leakage (`google-gemini-errors.ts`)

- Parse Google error envelope `{ error: { code, message, status, details } }` defensively (capped read, never echoed in `PelenError.message` or `PelenError.hint`).
- Extract `retryAfterMs`:
  1. HTTP `Retry-After` header via existing `parseRetryAfter`.
  2. `error.details[]` entry with `@type === "type.googleapis.com/google.rpc.RetryInfo"` and protobuf duration string `retryDelay` (e.g. `"12.5s"` -> `Math.ceil(12500)` ms, capped at 24h = `86_400_000` ms).
  3. If both present and valid, pick `Math.max(headerMs, detailMs)`.
- Classification precedence (structured fields only — no prose substring matching):
  1. Local `signal.aborted` / `AbortError` -> `aborted` (router translates deadline timeouts).
  2. Google `error.details[]` `ErrorInfo` (`@type === "type.googleapis.com/google.rpc.ErrorInfo"`) with `reason === "API_KEY_INVALID"` or `"API_KEY_SERVICE_BLOCKED"` or `"API_KEY_EXPIRED"` -> `auth` (even on HTTP 400!).
  3. HTTP `429` or `error.status === "RESOURCE_EXHAUSTED"` -> `rate_limited`.
  4. HTTP `401`/`403` or `error.status === "UNAUTHENTICATED"` / `"PERMISSION_DENIED"` -> `auth`.
  5. HTTP `408`/`504` or `error.status === "DEADLINE_EXCEEDED"` -> `timeout`.
  6. HTTP `500`/`502`/`503` or `error.status === "INTERNAL"` / `"UNAVAILABLE"` or network error -> `provider_unavailable`.
  7. HTTP `400`/`404`/`413`/`422` or `error.status === "INVALID_ARGUMENT"` / `"NOT_FOUND"` / `"FAILED_PRECONDITION"` / `"OUT_OF_RANGE"` -> `invalid_request`.
  8. Fallback to `classifyHttpFailure` for any other HTTP status.
- Never include raw upstream error text, request URLs, headers, or API keys in `PelenError` fields.

---

## 7. Discovery, Catalog, Known Models, Pricing, & UI/Testing Compatibility (auto-approved)

### 7.1 Model Discovery (`listModels()` & `src/ai/discovery.ts` & `src/ai/catalog.ts`)

- `GoogleGeminiTransport.listModels(signal)`:
  - `GET {baseUrl}/models`, following `nextPageToken` via `?pageToken=...`.
  - Defensive caps: max 10 pages, max 1,000 scanned items, repeated-token loop detection (`invalid_output`).
  - Filter to entries where `Array.isArray(supportedGenerationMethods)` and it includes `"generateContent"`.
  - Strip leading `models/` prefix from `name`, deduplicate by normalized ID, set `protocol: "google-gemini"`, use configured display name or wire `displayName`, and attach capabilities from configured `models` (falling back to known Gemini capability defaults where appropriate without clobbering explicit `false`).
- `probe(signal)`: `GET {baseUrl}/models?pageSize=1` with `redirect: "manual"`, cancel response body; 2xx returns `"ready"`, otherwise `"unreachable"`.
- `src/ai/discovery.ts`:
  - Add `case "gemini"` in `knownCatalog()` gated on default base URL (`DEFAULT_GEMINI_BASE_URL`), so custom proxy endpoints never inherit Google's static `KNOWN_MODELS.gemini`.
  - Allow `"google-gemini"` in `eligibleModels()` protocol check.
- `src/ai/catalog.ts`:
  - Resolve `protocol: "google-gemini"` for `kind: "gemini"` providers.

### 7.2 `KNOWN_MODELS.gemini` & `DEFAULT_MODEL_PRICING`

Add `GeminiKnownModels` and `KNOWN_MODELS.gemini` (`src/ai/models.ts`):
- **Current:**
  - `gemini-4-carbon` (`label: "Gemini 4 Carbon"`, `family: "gemini-4"`, `note: "Flagship reasoning."`)
  - `gemini-4-hydrogen` (`label: "Gemini 4 Hydrogen"`, `family: "gemini-4"`, `note: "Fast general-purpose and coding."`)
  - `gemini-3.8-flash` (`label: "Gemini 3.8 Flash"`, `family: "gemini-3"`, `note: "1M-context workhorse."`)
  - `gemini-3.5-flash` (`label: "Gemini 3.5 Flash"`, `family: "gemini-3"`)
- **Deprecated:**
  - `gemini-4-argon` (`replacement: "gemini-4-carbon"`, `retiresOn: "2026-12-15"`, `family: "gemini-4"`)
  - `gemini-2.5-pro` (`replacement: "gemini-4-carbon"`, `family: "gemini-2.5"`)
  - `gemini-2.5-flash` (`replacement: "gemini-4-hydrogen"`, `family: "gemini-2.5"`)
  - `gemini-2.5-flash-lite` (`replacement: "gemini-3.8-flash"`, `family: "gemini-2.5"`)
  - `gemini-2.0-flash` (`replacement: "gemini-3.8-flash"`, `family: "gemini-2.0"`)

Add `KNOWN_MODEL_PATTERNS.gemini = /\bgemini-\d(?:[\w.-]*\w)?/` so `docs:check` catches deprecated/unknown concrete Gemini model IDs while ignoring `"google-gemini"` and `"gemini-*"`.

Add `DEFAULT_MODEL_PRICING` entries (`src/ai/usage/pricing.ts`, all matching keys in `KNOWN_MODELS.gemini`, standard paid tier baseline):
- `gemini-4-hydrogen`: `{ inputPerMillionUsd: 1.5, outputPerMillionUsd: 7.5, cachedInputPerMillionUsd: 0.075 }`
- `gemini-3.8-flash`: `{ inputPerMillionUsd: 1.5, outputPerMillionUsd: 7.5, cachedInputPerMillionUsd: 0.15 }`
- `gemini-3.5-flash`: `{ inputPerMillionUsd: 1.5, outputPerMillionUsd: 9, cachedInputPerMillionUsd: 0.15 }`
- `gemini-4-argon`: `{ inputPerMillionUsd: 4, outputPerMillionUsd: 20, cachedInputPerMillionUsd: 0.2 }`
- `gemini-2.5-pro`: `{ inputPerMillionUsd: 1.25, outputPerMillionUsd: 10 }`
- `gemini-2.5-flash`: `{ inputPerMillionUsd: 0.3, outputPerMillionUsd: 2.5 }`
- `gemini-2.5-flash-lite`: `{ inputPerMillionUsd: 0.1, outputPerMillionUsd: 0.4, cachedInputPerMillionUsd: 0.01 }`

### 7.3 Chat, RPC, UI, Testing Kit & Docs Sync

- `src/testing/`, `src/rpc/schemas.ts`, `src/chat/server/ai-settings-service.ts`, and `src/ui/ai/*` are already provider-ID generic (verified by scout). Add integration tests verifying `gemini()` through `router.status()`, `router.ladderSettings.listProviderModels`, `createAiSettingsService`, and `@pelen/kit/testing` (`createTestRouter` / `runChatTurn`).
- Update `src/chat/server/tool-loop.ts` so in-turn `ToolCall.providerMetadata` is preserved when replaying assistant tool calls within a single chat turn (never leaking to `StoredToolCall` or client events).
- Update docs & skills (using only `current` `KNOWN_MODELS` IDs per `AGENTS.md` Rule 8):
  - `GLOSSARY.md` (`Protocol` definition)
  - `docs/adr/0021-google-gemini-native-transport.md`
  - `AGENTS.md` (Rule 4 API keys list)
  - `README.md`
  - `site/content/ai.md`
  - `skills/pelen-ai/SKILL.md` + regenerate `src/skills/data.ts` via `npm run skills:write`
  - 100% TSDoc coverage on all new public exports (`npm run docs:coverage`, `npm run docs:check`).

---

## 8. Assumptions (auto-approve: true)

1. Target API is the Gemini Developer API (`https://generativelanguage.googleapis.com/v1beta`) with API-key auth via `x-goog-api-key`; Vertex AI is out of scope.
2. Default provider ID and `kind` are both `"gemini"`; custom `id` overrides work identically to `openai()` and `anthropic()`.
3. `GoogleGeminiTransport` remains internal; `gemini()`, `GeminiConfig`, `DEFAULT_GEMINI_BASE_URL`, `GeminiKnownModels`, `OpenCodeGoProtocol`, `GeminiToolCallMetadata`, and `ToolCallProviderMetadata` are public exports from `@pelen/kit/ai` and `@pelen/kit`.
4. `ErrorCode`, `FinishReason`, and `StructuredMode` unions remain unchanged (`auth` and `policy` are the existing error codes; `content_filter` is the existing finish reason).
5. Multimodal audio/video inputs use the existing `ContentPart` `{ type: "file", source: ... }` variant.
6. `outputTokens` equals `candidatesTokenCount + (thoughtsTokenCount ?? 0)` so `estimateUsageCostUsd` accurately bills thinking tokens at the output rate while `reasoningTokens` reports the `thoughtsTokenCount` subset.
7. `ToolCall.providerMetadata?.gemini` stays strictly server-side and optional; existing callers and `StoredToolCall` / RPC schemas do not change.
8. Static `DEFAULT_MODEL_PRICING` reflects standard paid-tier rates; long-context/batch/negotiated deployments override via `RouterConfig.pricing`.
