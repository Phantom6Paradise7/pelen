import { providerId } from "../config.js";
import { envAccessDenied, readEnv, type EnvSource } from "../env.js";
import type { ProviderConfig } from "../types.js";

const LOCAL_PLACEHOLDER_KEY = "local";

function nonEmpty(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/** Environment variables read for single-variable keyed providers. */
export const CREDENTIAL_ENV_VARS = {
  "opencode-go": "OPENCODE_API_KEY",
  openai: "OPENAI_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
} as const;

const GEMINI_CREDENTIAL_ENV_VARS = ["GEMINI_API_KEY", "GOOGLE_API_KEY"] as const;

/** @internal Options for {@link resolveCredential}. */
export interface ResolveCredentialOptions {
  /**
   * Router-level Env Source; the provider's own `env` wins when both are set.
   *
   * @default undefined (the Runtime environment is detected)
   */
  readonly env?: EnvSource;
}

async function fromCredentialSource(
  config: ProviderConfig,
  env: EnvSource | undefined,
): Promise<string | undefined> {
  const source = config.credentialSource;
  if (typeof source !== "function") {
    return undefined;
  }
  try {
    return nonEmpty(await source({ provider: providerId(config), kind: config.kind, env }));
  } catch {
    // A failing Credential Source counts as "no key"; its message never surfaces.
    return undefined;
  }
}

/**
 * Resolves a provider key: explicit `apiKey`, then the Env Source (the
 * provider's `env`, else `options.env`, else the detected Runtime
 * environment), then the Credential Source. `openai-compatible` falls back to
 * the `"local"` placeholder; `custom` providers have no key.
 *
 * @param config - Provider registration.
 * @param options - Router-level Env Source.
 * @returns The trimmed key, or `undefined` when none resolved. Never throws.
 * @internal Not part of the public `@pelen/kit/ai` API.
 */
export async function resolveCredential(
  config: ProviderConfig,
  options?: ResolveCredentialOptions,
): Promise<string | undefined> {
  const env = config.env ?? options?.env;
  switch (config.kind) {
    case "custom":
      return undefined;

    case "openai-compatible":
      return (
        nonEmpty(config.apiKey) ??
        (await fromCredentialSource(config, env)) ??
        LOCAL_PLACEHOLDER_KEY
      );

    case "gemini":
      return (
        nonEmpty(config.apiKey) ??
        readEnv("GEMINI_API_KEY", env) ??
        readEnv("GOOGLE_API_KEY", env) ??
        (await fromCredentialSource(config, env))
      );

    case "opencode-go":
    case "openai":
    case "anthropic":
      return (
        nonEmpty(config.apiKey) ??
        readEnv(CREDENTIAL_ENV_VARS[config.kind], env) ??
        (await fromCredentialSource(config, env))
      );
  }
}

/**
 * @internal Static, value-free diagnostic for a keyed provider whose key did
 * not resolve. Names the checked sources and variables, never their values.
 */
export function describeMissingCredential(
  config: ProviderConfig,
  options?: ResolveCredentialOptions,
): string | undefined {
  if (
    config.kind !== "openai" &&
    config.kind !== "anthropic" &&
    config.kind !== "opencode-go" &&
    config.kind !== "gemini"
  ) {
    return undefined;
  }
  const env = config.env ?? options?.env;
  const variables: readonly string[] =
    config.kind === "gemini" ? GEMINI_CREDENTIAL_ENV_VARS : [CREDENTIAL_ENV_VARS[config.kind]];
  const envLabel = env === undefined ? "detected runtime environment" : "explicit Env Source";
  const sourceLabel =
    config.credentialSource === undefined
      ? "no credentialSource is configured"
      : "the configured credentialSource";
  let hint = `Checked apiKey, the ${envLabel} (${variables.join(", ")}) and ${sourceLabel}.`;
  if (env === undefined) {
    const denied = variables.filter((variable) => envAccessDenied(variable));
    if (denied.length > 0) {
      hint += ` Deno denied environment access; run with --allow-env=${denied.join(",")}.`;
    }
  }
  if (config.kind === "opencode-go" && config.credentialSource === undefined) {
    hint +=
      ' On Node, Bun or Deno, read OpenCode\'s auth.json with credentialSource: openCodeAuthFile() from "@pelen/kit/ai/fs".';
  }
  return hint;
}
