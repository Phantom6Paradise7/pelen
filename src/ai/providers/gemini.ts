import type { GeminiConfig } from "../types.js";

/**
 * Default Google Gemini Developer API (`v1beta`) base URL.
 *
 * @see {@link gemini}
 */
export const DEFAULT_GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta";

/**
 * Creates a Google Gemini Provider config that uses the native Gemini Developer API (`google-gemini` Protocol).
 *
 * @param config - Default Model, Allowlist, credentials and optional base URL.
 * @returns A Provider config for {@link RouterBuilder.use} or {@link RouterConfig.providers}.
 * @remarks Authenticates with the `x-goog-api-key` header (never URL query parameters). The Router
 * checks `apiKey`, then `GEMINI_API_KEY`, then `GOOGLE_API_KEY` in the Env Source, then
 * `credentialSource`. Without a key, an unpinned request skips the Provider.
 * @example
 * ```ts
 * import { gemini, pelen } from "@pelen/kit/ai";
 *
 * const router = pelen()
 *   .use(gemini({ defaultModel: "gemini-4-hydrogen", allow: ["gemini-*"] }))
 *   .build();
 * ```
 * @see {@link DEFAULT_GEMINI_BASE_URL}
 */
export function gemini(config: Omit<GeminiConfig, "kind">): GeminiConfig {
  return {
    ...config,
    kind: "gemini",
  };
}
