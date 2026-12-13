import type { GeminiConfig } from "../types.js";

/**
 * Default Google Gemini REST API base URL.
 */
export const DEFAULT_GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta";

/**
 * Creates a Google Gemini Provider config that uses the native Gemini REST API.
 *
 * @param config - Default Model, Allowlist, credentials and optional base URL.
 * @returns A Provider config for {@link RouterBuilder.use} or {@link RouterConfig.providers}.
 * @remarks The Router checks `apiKey`, then `GEMINI_API_KEY`, then `GOOGLE_API_KEY` in the Env
 * Source, then `credentialSource`. Without a key, an unpinned request skips the Provider.
 * @example
 * ```ts
 * import { gemini, pelen } from "@pelen/kit/ai";
 *
 * const router = pelen()
 *   .use(gemini({ defaultModel: "gemini-4-hydrogen", allow: ["gemini-*"] }))
 *   .build();
 * ```
 */
export function gemini(config: Omit<GeminiConfig, "kind">): GeminiConfig {
  return {
    ...config,
    kind: "gemini",
  };
}
