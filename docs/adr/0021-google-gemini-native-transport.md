# ADR-0021: Native Google Gemini Transport and Protocol

`@pelen/kit/ai` supports Google Gemini through a first-class `gemini()` provider factory, the `"google-gemini"` Protocol, and an internal Web-standard `fetch`-based `GoogleGeminiTransport` targeting the Gemini Developer API `v1beta` REST endpoints (`:generateContent`, `:streamGenerateContent?alt=sse`, and `/models`), authenticating exclusively via the `x-goog-api-key` header and translating JSON Schemas through native `responseJsonSchema` and `parametersJsonSchema`.

**Status:** accepted

**Considered Options:**
- **Wrap the official `@google/genai` npm SDK:** Offloads wire types, but adds a second hard runtime dependency (violating the `openai`-only core dependency rule), complicates cross-Runtime support on Cloudflare Workers / Vercel Edge / Deno / Bun, and obscures low-level retry, redirect, and ADR-0002 error classification control.
- **Route Gemini through Google's OpenAI-compatible endpoint via `OpenAIChatTransport`:** Minimizes initial transport code, but loses native `supportedGenerationMethods` filtering during model discovery, structured Google RPC `ErrorInfo` / `RetryInfo` error classification, native `thoughtSignature` replay on multi-turn tool calls, and native Gemini multimodal `inlineData`/`fileData` fidelity.
- **Native Web-standard `fetch` `GoogleGeminiTransport` behind the `Transport` seam (chosen):** Preserves zero new runtime dependencies and full Web-standard Core portability while giving Pelen direct control over header-only authentication (`x-goog-api-key`, never `?key=` query strings), manual redirect rejection, native JSON Schema enforcement, SSE streaming, thinking/reasoning parts, thought-signature replay, and conservative ADR-0002 error classification.

**Consequences:**
- `openai` remains the sole hard runtime dependency of `@pelen/kit`, and `@pelen/kit/ai` remains strictly Web-standard Core across Node, Bun, Deno, Cloudflare Workers, and Vercel Edge.
- `OpenCodeGoConfig.protocols` is narrowed to `OpenCodeGoProtocol` (`"openai-chat" | "anthropic-messages"`) so widening `Protocol` to include `"google-gemini"` cannot route OpenCode Go traffic or credentials to a Gemini transport.
- `x-goog-api-key` is added to reserved/blocked headers across the Router and all built-in transports, preventing API key leakage across redirects, error bodies, URLs, or cross-provider fallbacks.
- `ToolCall` gains an optional, immutable, server-side `providerMetadata?: { gemini?: { thoughtSignature?: string; wireId?: string } }` field so Gemini 3/4 multi-turn tool calling echoes opaque thought signatures verbatim without introducing global caches or leaking vendor fields to client chat/RPC schemas.
- Pelen owns and maintains Gemini wire translation, SSE frame normalization, discovery pagination, and static `KNOWN_MODELS.gemini` / `DEFAULT_MODEL_PRICING` metadata.
