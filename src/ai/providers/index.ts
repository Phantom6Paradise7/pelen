import { mergeHeaders, providerId } from "../config.js";
import type { EnvSource } from "../env.js";
import { PelenError } from "../errors.js";
import { AnthropicMessagesTransport } from "../transports/anthropic-messages.js";
import { GoogleGeminiTransport } from "../transports/google-gemini.js";
import { OpenAIChatTransport } from "../transports/openai-chat.js";
import type { ProviderRateLimits } from "../transports/rate-limits.js";
import type { Protocol, ProviderConfig, ProviderId, Route, Transport } from "../types.js";
import { DEFAULT_ANTHROPIC_BASE_URL, anthropic } from "./anthropic.js";
import { DEFAULT_LMSTUDIO_BASE_URL, lmstudio, openaiCompatible } from "./compatible.js";
import { describeMissingCredential, resolveCredential } from "./credentials.js";
import { custom } from "./custom.js";
import { DEFAULT_GEMINI_BASE_URL, gemini } from "./gemini.js";
import { DEFAULT_OPENAI_BASE_URL, openai } from "./openai.js";
import {
  DEFAULT_OPENCODE_GO_ANTHROPIC_BASE_URL,
  DEFAULT_OPENCODE_GO_OPENAI_BASE_URL,
  PELEN_USER_AGENT,
  opencodeGo,
  resolveOpenCodeProtocol,
} from "./opencode-go.js";

export {
  DEFAULT_ANTHROPIC_BASE_URL,
  DEFAULT_GEMINI_BASE_URL,
  DEFAULT_LMSTUDIO_BASE_URL,
  DEFAULT_OPENAI_BASE_URL,
  DEFAULT_OPENCODE_GO_ANTHROPIC_BASE_URL,
  DEFAULT_OPENCODE_GO_OPENAI_BASE_URL,
  anthropic,
  custom,
  gemini,
  lmstudio,
  openai,
  openaiCompatible,
  opencodeGo,
  resolveCredential,
  resolveOpenCodeProtocol,
};

export interface RuntimeProvider {
  readonly id: ProviderId;
  readonly config: ProviderConfig;
  isConfigured(): Promise<boolean>;
  credential(): Promise<string | undefined>;
  discoveryAdapters(apiKey: string | undefined): readonly (() => Transport)[];
  transportFor(route: Route, options?: { session?: string }): Promise<Transport>;
}

function nonEmpty(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export interface RuntimeProviderOptions {
  /**
   * Opaque OpenCode Go session owned by the enclosing Router lifetime. Used only
   * when neither the request nor the provider config supplies a session.
   */
  readonly defaultSession?: string;
  readonly onRateLimits?: (rateLimits: ProviderRateLimits) => void;
  /** Router-level Env Source; the provider's own `env` wins when both are set. */
  readonly env?: EnvSource;
}

export function createRuntimeProvider(
  config: ProviderConfig,
  runtimeOptions?: RuntimeProviderOptions,
): RuntimeProvider {
  const id = providerId(config);
  const credentialOptions =
    runtimeOptions?.env !== undefined ? { env: runtimeOptions.env } : {};

  const credential = (): Promise<string | undefined> => resolveCredential(config, credentialOptions);

  function adapter(
    apiKey: string,
    baseURL: string,
    protocol: Protocol,
    generation?: { session?: string },
  ): Transport {
    if (config.kind === "custom") return config.transport;

    const headers = mergeHeaders(config.headers);
    if (config.kind === "opencode-go") {
      const session =
        nonEmpty(generation?.session) ??
        nonEmpty(config.session) ??
        nonEmpty(runtimeOptions?.defaultSession);
      if (session !== undefined) headers["x-opencode-session"] = session;
      if (!Object.hasOwn(headers, "user-agent")) headers["user-agent"] = PELEN_USER_AGENT;
    }

    const onRateLimits = generation === undefined ? undefined : runtimeOptions?.onRateLimits;
    const baseInit = {
      apiKey,
      baseURL,
      ...(config.fetch !== undefined ? { fetch: config.fetch } : {}),
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
      ...(config.models !== undefined ? { models: config.models } : {}),
      ...(onRateLimits !== undefined ? { onRateLimits } : {}),
    };
    switch (protocol) {
      case "google-gemini":
        return new GoogleGeminiTransport(baseInit);
      case "anthropic-messages":
        return new AnthropicMessagesTransport({
          ...baseInit,
          ...(config.kind === "opencode-go" ? { providerKind: config.kind } : {}),
          ...(config.kind === "anthropic" && config.anthropicVersion !== undefined
            ? { anthropicVersion: config.anthropicVersion }
            : {}),
        });
      case "openai-chat":
        return new OpenAIChatTransport({
          ...baseInit,
          ...(config.kind === "opencode-go" ? { providerKind: config.kind } : {}),
        });
      default: {
        const unreachable: never = protocol;
        return unreachable;
      }
    }
  }

  function adapterFor(
    apiKey: string,
    protocol: Protocol,
    generation?: { session?: string },
  ): Transport {
    switch (config.kind) {
      case "custom":
        return config.transport;
      case "openai":
        return adapter(apiKey, nonEmpty(config.baseURL) ?? DEFAULT_OPENAI_BASE_URL, protocol, generation);
      case "anthropic":
        return adapter(apiKey, nonEmpty(config.baseURL) ?? DEFAULT_ANTHROPIC_BASE_URL, protocol, generation);
      case "gemini":
        return adapter(apiKey, nonEmpty(config.baseURL) ?? DEFAULT_GEMINI_BASE_URL, protocol, generation);
      case "opencode-go": {
        const baseURL = protocol === "anthropic-messages"
          ? nonEmpty(config.anthropicBaseURL) ?? DEFAULT_OPENCODE_GO_ANTHROPIC_BASE_URL
          : nonEmpty(config.openaiBaseURL) ?? DEFAULT_OPENCODE_GO_OPENAI_BASE_URL;
        return adapter(apiKey, baseURL, protocol, generation);
      }
      case "openai-compatible": {
        const baseURL = nonEmpty(config.baseURL);
        if (baseURL === undefined) throw new PelenError("configuration");
        return adapter(apiKey, baseURL, protocol, generation);
      }
    }
  }

  return {
    id,
    config,
    credential,

    async isConfigured(): Promise<boolean> {
      if (config.kind === "custom" || config.kind === "openai-compatible") return true;
      return (await credential()) !== undefined;
    },

    discoveryAdapters(apiKey): readonly (() => Transport)[] {
      if (config.kind === "custom") return [() => config.transport];
      if (apiKey === undefined) return [];
      if (config.kind === "opencode-go") {
        return [
          () => adapterFor(apiKey, "openai-chat"),
          () => adapterFor(apiKey, "anthropic-messages"),
        ];
      }
      return [
        () =>
          adapterFor(
            apiKey,
            config.kind === "anthropic"
              ? "anthropic-messages"
              : config.kind === "gemini"
                ? "google-gemini"
                : "openai-chat",
          ),
      ];
    },

    async transportFor(route: Route, options?: { session?: string }): Promise<Transport> {
      if (config.kind === "custom") return config.transport;
      if (config.kind === "openai-compatible" && nonEmpty(config.baseURL) === undefined) {
        throw new PelenError("configuration", { route });
      }
      const protocol: Protocol = config.kind === "opencode-go"
        ? resolveOpenCodeProtocol(config, route.model)
        : config.kind === "anthropic"
          ? "anthropic-messages"
          : config.kind === "gemini"
            ? "google-gemini"
            : "openai-chat";
      const apiKey = await credential();
      if (apiKey === undefined) {
        throw new PelenError("auth", {
          route,
          hint: describeMissingCredential(config, credentialOptions),
        });
      }
      return adapterFor(apiKey, protocol, options ?? {});
    },
  };
}
