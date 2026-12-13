import { providerId } from "../config.js";
import { PelenError } from "../errors.js";
import type { OpenCodeGoConfig, OpenCodeGoProtocol } from "../types.js";

export const DEFAULT_OPENCODE_GO_OPENAI_BASE_URL = "https://opencode.ai/inference/go/openai/v1";
export const DEFAULT_OPENCODE_GO_ANTHROPIC_BASE_URL =
  "https://opencode.ai/inference/go/anthropic/v1";

/** Version of `@pelen/kit`, sent to OpenCode Go in the default user agent. */
export const PELEN_VERSION = "0.2.0";
/** Default `user-agent` sent to OpenCode Go unless the request or Provider headers set one. */
export const PELEN_USER_AGENT = `Pelen/${PELEN_VERSION}`;

function stripProviderPrefix(model: string, id: string): string {
  const idPrefix = `${id}/`;
  if (model.startsWith(idPrefix)) {
    return model.slice(idPrefix.length);
  }
  if (id !== "opencode-go" && model.startsWith("opencode-go/")) {
    return model.slice("opencode-go/".length);
  }
  return model;
}

function assertOpenCodeGoProtocol(protocol: unknown): OpenCodeGoProtocol {
  if (protocol === "openai-chat" || protocol === "anthropic-messages") {
    return protocol;
  }
  throw new PelenError("configuration");
}

function lookupExplicitProtocol(
  protocols: OpenCodeGoConfig["protocols"],
  model: string,
  bareModel: string,
  id: string,
): OpenCodeGoProtocol | undefined {
  if (protocols === undefined) {
    return undefined;
  }

  const candidates = [model, bareModel, `${id}/${bareModel}`, `opencode-go/${bareModel}`];
  for (const key of candidates) {
    if (Object.hasOwn(protocols, key)) {
      return assertOpenCodeGoProtocol(protocols[key]);
    }
  }

  return undefined;
}

function lookupCatalogProtocol(
  models: OpenCodeGoConfig["models"],
  model: string,
  bareModel: string,
  id: string,
): OpenCodeGoProtocol | undefined {
  if (models === undefined) {
    return undefined;
  }

  const match =
    models.find((entry) => entry.id === model && entry.protocol !== undefined) ??
    models.find(
      (entry) => stripProviderPrefix(entry.id, id) === bareModel && entry.protocol !== undefined,
    );
  return match?.protocol !== undefined ? assertOpenCodeGoProtocol(match.protocol) : undefined;
}

/**
 * Creates an OpenCode Go Provider config that serves `openai-chat` and `anthropic-messages`
 * Models through one subscription.
 *
 * @param config - Default Model, credentials, base URLs, Session and Protocol mapping.
 * @returns A Provider config for {@link RouterBuilder.use} or {@link RouterConfig.providers}.
 * @remarks The Router checks `apiKey`, then `OPENCODE_API_KEY` in the Env Source, then
 * `credentialSource`. To read OpenCode's auth file, set `credentialSource` to
 * {@link openCodeAuthFile} from `@pelen/kit/ai/fs`.
 * Requests carry an `x-opencode-session` Session and a
 * `Pelen/<version>` user agent unless you set `user-agent`.
 * @example
 * ```ts
 * import { opencodeGo, pelen } from "@pelen/kit/ai";
 *
 * const router = pelen()
 *   .use(
 *     opencodeGo({
 *       defaultModel: "deepseek-v4.1-flash",
 *       allow: ["deepseek-*", "claude-*", "kimi-*"],
 *       protocols: { "kimi-k3": "anthropic-messages" },
 *     }),
 *   )
 *   .build();
 * ```
 */
export function opencodeGo(config: Omit<OpenCodeGoConfig, "kind">): OpenCodeGoConfig {
  return {
    ...config,
    kind: "opencode-go",
  };
}

export function resolveOpenCodeProtocol(
  config: OpenCodeGoConfig,
  model: string,
): OpenCodeGoProtocol {
  const id = providerId(config);
  const bareModel = stripProviderPrefix(model, id);

  const explicit = lookupExplicitProtocol(config.protocols, model, bareModel, id);
  if (explicit !== undefined) {
    return explicit;
  }

  const fromCatalog = lookupCatalogProtocol(config.models, model, bareModel, id);
  if (fromCatalog !== undefined) {
    return fromCatalog;
  }

  if (config.strictProtocols === true) {
    throw new PelenError("configuration");
  }

  if (bareModel.startsWith("claude-") || bareModel.includes("/claude-")) {
    return "anthropic-messages";
  }

  return "openai-chat";
}
