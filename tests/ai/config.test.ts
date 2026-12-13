import { describe, expect, it } from "vitest";

import {
  matchesModel,
  mergeHeaders,
  normalizeConfig,
  providerId,
  snapshotConfig,
} from "../../src/ai/config.js";
import type { NormalizedRouterConfig } from "../../src/ai/config.js";
import { PelenError } from "../../src/ai/errors.js";
import { createRouter, gemini, opencodeGo } from "../../src/ai/index.js";
import { AnthropicMessagesTransport } from "../../src/ai/transports/anthropic-messages.js";
import { OpenAIChatTransport } from "../../src/ai/transports/openai-chat.js";
import type {
  ModelDefinition,
  ModelMatcher,
  OpenCodeGoConfig,
  ProviderConfig,
  Route,
  RouterConfig,
  RouterHooks,
  StreamEvent,
  Transport,
} from "../../src/ai/types.js";
import { inspectableCooldownStore } from "../../src/testing/stores.js";
import { createRecordingFetch } from "./helpers/fetch.js";
import type { RecordedRequest, SyntheticResponse } from "./helpers/fetch.js";

async function* emptyStream(): AsyncGenerator<StreamEvent> {
  yield* [] as StreamEvent[];
}

const testTransport: Transport = {
  complete: async () => ({
    route: { provider: "custom", model: "model-1" },
    text: "",
    toolCalls: [],
    finishReason: "stop",
  }),
  stream: () => emptyStream(),
};

const openaiProvider: ProviderConfig = {
  kind: "openai",
  defaultModel: "gpt-6-luna",
  allow: ["gpt-6*"],
};

const anthropicProvider: ProviderConfig = {
  kind: "anthropic",
  defaultModel: "claude-haiku-5-5",
  allow: ["claude-*"],
};

const defaultPolicy = {
  fallbackOn: ["rate_limited", "provider_unavailable", "timeout"],
  cooldownOn: ["rate_limited", "provider_unavailable"],
  defaultCooldownMs: 60_000,
  maxCooldownMs: 86_400_000,
  maxAttempts: 8,
  retry: {
    maxRetries: 0,
    baseDelayMs: 250,
    maxDelayMs: 2_000,
  },
};

// The plan leaves the internal effective-ladder field name unspecified, so read
// whichever of the two documented spellings the normalized config exposes.
function effectiveLadder(config: NormalizedRouterConfig): readonly string[] {
  const record = config as unknown as {
    ladder?: readonly string[];
    fallback?: readonly string[];
  };
  return record.ladder ?? record.fallback ?? [];
}

function expectConfigurationError(config: RouterConfig): void {
  let caught: unknown;
  try {
    normalizeConfig(config);
  } catch (error) {
    caught = error;
  }

  expect(caught).toBeInstanceOf(PelenError);
  if (caught instanceof PelenError) {
    expect(caught.code).toBe("configuration");
    expect(caught.message.length).toBeGreaterThan(0);
  }
}

describe("matchesModel", () => {
  it("supports anchored wildcard prefixes", () => {
    expect(matchesModel("gpt-6-luna", ["gpt-6*"])).toBe(true);
    expect(matchesModel("other-gpt-6-luna", ["gpt-6*"])).toBe(false);
    expect(matchesModel("claude-sonnet-5-5", ["claude-*"])).toBe(true);
    expect(matchesModel("gpt-6.2-sol", ["gpt-6*", "claude-*"])).toBe(true);
  });

  it("treats regex metacharacters as literal except for the wildcard", () => {
    expect(matchesModel("gpt-6x2-sol", ["gpt-6.2-sol"])).toBe(false);
    expect(matchesModel("gpt-6.2-sol", ["gpt-6.2-sol"])).toBe(true);
    expect(matchesModel("gpt-6.2-sol-extra", ["gpt-6.2-sol"])).toBe(false);
  });

  it("distinguishes an omitted allowlist from an empty one", () => {
    expect(matchesModel("any-model")).toBe(true);
    expect(matchesModel("any-model", [])).toBe(false);
  });

  it("supports regular expression matchers", () => {
    expect(matchesModel("gpt-6-test", [/^gpt-6-/])).toBe(true);
    expect(matchesModel("claude-test", [/^gpt-6-/])).toBe(false);
  });

  it("supports deterministic stateful regular expressions", () => {
    const matcher = /^gpt-/g;

    expect(matchesModel("gpt-test", [matcher])).toBe(true);
    expect(matchesModel("gpt-test", [matcher])).toBe(true);
    expect(matchesModel("gpt-test", [matcher])).toBe(true);
    expect(matcher.lastIndex).toBe(0);
  });

  it("supports frozen global and sticky regular expressions without mutating lastIndex", () => {
    const frozenGlobal = Object.freeze(/^gpt-/g);
    const frozenSticky = Object.freeze(/^claude-/y);

    expect(matchesModel("gpt-test", [frozenGlobal])).toBe(true);
    expect(matchesModel("gpt-test", [frozenGlobal])).toBe(true);
    expect(matchesModel("other-test", [frozenGlobal])).toBe(false);
    expect(frozenGlobal.lastIndex).toBe(0);

    expect(matchesModel("claude-test", [frozenSticky])).toBe(true);
    expect(matchesModel("claude-test", [frozenSticky])).toBe(true);
    expect(frozenSticky.lastIndex).toBe(0);
  });

  it("preserves sticky RegExp anchoring semantics without mutating lastIndex", () => {
    const sticky = /gpt-/y;
    const frozenSticky = Object.freeze(/gpt-/y);

    expect(matchesModel("gpt-6-luna", [sticky])).toBe(true);
    expect(matchesModel("gpt-6-luna", [sticky])).toBe(true);
    expect(matchesModel("other-gpt-6-luna", [sticky])).toBe(false);
    expect(matchesModel("other-gpt-6-luna", [sticky])).toBe(false);
    expect(sticky.lastIndex).toBe(0);

    expect(matchesModel("gpt-6-luna", [frozenSticky])).toBe(true);
    expect(matchesModel("gpt-6-luna", [frozenSticky])).toBe(true);
    expect(matchesModel("other-gpt-6-luna", [frozenSticky])).toBe(false);
    expect(matchesModel("other-gpt-6-luna", [frozenSticky])).toBe(false);
    expect(frozenSticky.lastIndex).toBe(0);

    expect(matchesModel("other-gpt-6-luna", [frozenSticky, "other-gpt-6-luna"])).toBe(true);
  });

  it("supports predicate matchers", () => {
    const predicate = (model: string): boolean => model.startsWith("custom-");

    expect(matchesModel("custom-1", [predicate])).toBe(true);
    expect(matchesModel("other-1", [predicate])).toBe(false);
  });
});

describe("providerId", () => {
  it("returns the canonical id for built-in providers", () => {
    expect(providerId({ kind: "opencode-go", defaultModel: "deepseek-v4.1-flash" })).toBe(
      "opencode-go",
    );
    expect(providerId({ kind: "openai", defaultModel: "gpt-6-luna" })).toBe("openai");
    expect(providerId({ kind: "anthropic", defaultModel: "claude-haiku-5-5" })).toBe("anthropic");
    expect(
      providerId({
        kind: "openai-compatible",
        baseURL: "http://127.0.0.1:1234/v1",
        defaultModel: "local-model",
      }),
    ).toBe("openai-compatible");
  });

  it("prefers an explicit id", () => {
    expect(providerId({ kind: "openai", id: "primary-openai", defaultModel: "gpt-6-luna" })).toBe(
      "primary-openai",
    );
    expect(
      providerId({
        kind: "custom",
        id: "my-transport",
        defaultModel: "model-1",
        transport: testTransport,
      }),
    ).toBe("my-transport");
  });
});

describe("mergeHeaders", () => {
  it("normalizes header names case-insensitively", () => {
    expect(mergeHeaders({ "Content-Type": "application/json", "X-Request-Id": "abc" })).toEqual({
      "content-type": "application/json",
      "x-request-id": "abc",
    });
  });

  it("merges every HeadersInit shape with later sources winning", () => {
    expect(
      mergeHeaders(
        { "X-Token": "first" },
        new Headers({ "x-token": "second" }),
        [["X-Extra", "third"]],
        undefined,
      ),
    ).toEqual({
      "x-token": "second",
      "x-extra": "third",
    });
  });

  it("strips reserved authentication headers", () => {
    const merged = mergeHeaders(
      {
        Authorization: "Bearer secret",
        "X-Api-Key": "sk-secret",
        "X-OpenCode-Session": "session-1",
        "X-Safe": "yes",
      },
      { authorization: "Bearer other", "X-API-KEY": "sk-other" },
    );

    expect(merged).toEqual({ "x-safe": "yes" });
  });

  it("strips x-goog-api-key case-insensitively from every header shape", () => {
    const merged = mergeHeaders(
      { "X-Goog-Api-Key": "secret-1", "X-Benign": "keep-1" },
      { "x-GOOG-api-key": "secret-2", "x-benign-2": "keep-2" },
      new Headers({ "x-goog-api-key": "secret-3" }),
    );

    expect(merged).toEqual({ "x-benign": "keep-1", "x-benign-2": "keep-2" });
  });
});

describe("normalizeConfig", () => {
  it("applies the documented defaults", () => {
    const normalized = normalizeConfig({ providers: [openaiProvider, anthropicProvider] });

    expect(effectiveLadder(normalized)).toEqual(["openai", "anthropic"]);
    expect(normalized.providers).toHaveLength(2);
    expect(normalized.timeoutMs).toBe(30_000);
    expect(normalized.policy).toEqual(defaultPolicy);
    expect(normalized.headers).toEqual({});
    expect(normalized.cooldowns).toBeUndefined();
    expect(normalized.hooks).toBeUndefined();
  });

  it("merges a partial policy over the defaults and preserves explicit settings", () => {
    const store = inspectableCooldownStore();
    const hooks: RouterHooks = { onEvent: () => undefined };

    const normalized = normalizeConfig({
      providers: [openaiProvider],
      fallback: ["openai"],
      policy: {
        maxAttempts: 3,
        retry: { maxRetries: 2, baseDelayMs: 10, maxDelayMs: 100 },
      },
      cooldowns: store,
      timeoutMs: 1_234,
      headers: { "X-Trace": "trace-1" },
      hooks,
    });

    expect(effectiveLadder(normalized)).toEqual(["openai"]);
    expect(normalized.timeoutMs).toBe(1_234);
    expect(normalized.policy.maxAttempts).toBe(3);
    expect(normalized.policy.retry).toEqual({ maxRetries: 2, baseDelayMs: 10, maxDelayMs: 100 });
    expect(normalized.policy.fallbackOn).toEqual(defaultPolicy.fallbackOn);
    expect(normalized.policy.cooldownOn).toEqual(defaultPolicy.cooldownOn);
    expect(normalized.policy.defaultCooldownMs).toBe(60_000);
    expect(normalized.policy.maxCooldownMs).toBe(86_400_000);
    expect(normalized.headers).toEqual({ "x-trace": "trace-1" });
    expect(normalized.cooldowns).toBe(store);
    expect(normalized.hooks).toBe(hooks);
  });

  const invalidConfigs: readonly (readonly [string, RouterConfig])[] = [
    ["an empty provider list", { providers: [] }],
    [
      "duplicate provider ids",
      {
        providers: [
          { kind: "openai", id: "duplicate", defaultModel: "gpt-6-luna" },
          { kind: "anthropic", id: "duplicate", defaultModel: "claude-haiku-5-5" },
        ],
      },
    ],
    ["an unknown fallback id", { providers: [openaiProvider], fallback: ["missing"] }],
    ["a zero timeout", { providers: [openaiProvider], timeoutMs: 0 }],
    ["a negative timeout", { providers: [openaiProvider], timeoutMs: -1 }],
    ["a non-finite timeout", { providers: [openaiProvider], timeoutMs: Number.NaN }],
    ["an infinite timeout", { providers: [openaiProvider], timeoutMs: Number.POSITIVE_INFINITY }],
    [
      "a default model outside its own allowlist",
      {
        providers: [{ kind: "openai", id: "openai", defaultModel: "gpt-6-luna", allow: ["claude-*"] }],
      },
    ],
    [
      "a default model outside its own predicate allowlist",
      {
        providers: [
          {
            kind: "openai",
            id: "openai",
            defaultModel: "gpt-6-luna",
            allow: [(model: string) => model.startsWith("claude-")],
          },
        ],
      },
    ],
    ["a zero maxAttempts", { providers: [openaiProvider], policy: { maxAttempts: 0 } }],
    ["a negative maxAttempts", { providers: [openaiProvider], policy: { maxAttempts: -2 } }],
    ["a fractional maxAttempts", { providers: [openaiProvider], policy: { maxAttempts: 1.5 } }],
    [
      "a negative retry count",
      {
        providers: [openaiProvider],
        policy: { retry: { maxRetries: -1, baseDelayMs: 10, maxDelayMs: 100 } },
      },
    ],
    [
      "a negative retry base delay",
      {
        providers: [openaiProvider],
        policy: { retry: { maxRetries: 0, baseDelayMs: -1, maxDelayMs: 100 } },
      },
    ],
    [
      "a retry max delay below the base delay",
      {
        providers: [openaiProvider],
        policy: { retry: { maxRetries: 1, baseDelayMs: 500, maxDelayMs: 100 } },
      },
    ],
    ["a negative default cooldown", { providers: [openaiProvider], policy: { defaultCooldownMs: -1 } }],
    ["a zero max cooldown", { providers: [openaiProvider], policy: { maxCooldownMs: 0 } }],
    [
      "a default cooldown above the max cooldown",
      {
        providers: [openaiProvider],
        policy: { defaultCooldownMs: 10_000, maxCooldownMs: 1_000 },
      },
    ],
  ];

  it.each(invalidConfigs)("rejects %s with a configuration error", (_name, config) => {
    expectConfigurationError(config);
  });
});

describe("gemini config validation", () => {
  const validBaseURLs = [
    undefined,
    "https://generativelanguage.googleapis.com/v1beta/",
    "https://proxy.example/custom/v1beta",
    "http://localhost:8080/v1beta",
  ] as const;

  it.each(validBaseURLs)("accepts the gemini base URL %j", (baseURL) => {
    const normalized = normalizeConfig({
      providers: [
        gemini({
          defaultModel: "gemini-4-hydrogen",
          ...(baseURL === undefined ? {} : { baseURL }),
        }),
      ],
    });

    expect(normalized.providers).toHaveLength(1);
    expect(effectiveLadder(normalized)).toEqual(["gemini"]);
  });

  const invalidBaseURLs = [
    "",
    "  ",
    "relative/path",
    "ftp://example.test/v1beta",
    "https://user:pass@example.test/v1beta",
    "https://example.test/v1beta?key=canary",
    "https://example.test/v1beta#part",
  ] as const;

  it.each(invalidBaseURLs)("rejects the gemini base URL %j", (baseURL) => {
    expectConfigurationError({
      providers: [gemini({ defaultModel: "gemini-4-hydrogen", baseURL })],
    });
  });

  it.each(["openai-chat", "anthropic-messages"] as const)(
    "rejects the gemini model protocol %s",
    (protocol) => {
      expectConfigurationError({
        providers: [
          gemini({
            defaultModel: "gemini-4-hydrogen",
            models: [{ id: "gemini-4-hydrogen", protocol }],
          }),
        ],
      });
    },
  );

  it("accepts the google-gemini model protocol and an omitted protocol", () => {
    for (const models of [
      [{ id: "gemini-4-hydrogen", protocol: "google-gemini" as const }],
      [{ id: "gemini-4-hydrogen" }],
    ]) {
      const normalized = normalizeConfig({
        providers: [gemini({ defaultModel: "gemini-4-hydrogen", models })],
      });
      expect(normalized.providers).toHaveLength(1);
    }
  });

  it("rejects google-gemini protocols on opencode-go", () => {
    expectConfigurationError({
      providers: [
        opencodeGo({
          defaultModel: "deepseek-v4.1-flash",
          protocols: {
            "deepseek-v4.1-flash": "google-gemini",
          } as unknown as OpenCodeGoConfig["protocols"],
        }),
      ],
    });

    expectConfigurationError({
      providers: [
        opencodeGo({
          defaultModel: "deepseek-v4.1-flash",
          models: [{ id: "deepseek-v4.1-flash", protocol: "google-gemini" }],
        }),
      ],
    });
  });
});

describe("x-goog-api-key transport isolation", () => {
  const openaiRoute: Route = { provider: "openai", model: "gpt-test" };
  const anthropicRoute: Route = { provider: "anthropic", model: "claude-test" };

  function requestAt(requests: readonly RecordedRequest[], index: number): RecordedRequest {
    const request = requests[index];
    if (request === undefined) {
      throw new Error(`missing recorded request at index ${index}`);
    }
    return request;
  }

  function chatCompletionResponse(): SyntheticResponse {
    return {
      json: {
        id: "chatcmpl-test",
        object: "chat.completion",
        created: 1,
        model: "gpt-test",
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: "Hello" },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      },
    };
  }

  function anthropicMessageResponse(): SyntheticResponse {
    return {
      json: {
        id: "msg_test",
        type: "message",
        role: "assistant",
        model: "claude-test",
        content: [{ type: "text", text: "Hello" }],
        stop_reason: "end_turn",
        usage: { input_tokens: 1, output_tokens: 1 },
      },
    };
  }

  it("strips x-goog-api-key from OpenAI Chat default and request headers", async () => {
    const recording = createRecordingFetch([chatCompletionResponse()]);
    const transport = new OpenAIChatTransport({
      apiKey: "openai-key",
      baseURL: "https://openai.invalid/v1",
      headers: { "X-Goog-Api-Key": "leak-default", "x-benign": "keep" },
      fetch: recording.fetch,
    });

    await transport.complete({
      route: openaiRoute,
      request: { messages: [{ role: "user", content: "hi" }] },
      signal: new AbortController().signal,
      headers: { "x-GOOG-api-key": "leak-request", "x-request-benign": "keep-request" },
    });

    const headers = requestAt(recording.requests, 0).headers;
    expect(headers["x-goog-api-key"]).toBeUndefined();
    expect(headers["x-benign"]).toBe("keep");
    expect(headers["x-request-benign"]).toBe("keep-request");
    expect(headers.authorization).toBe("Bearer openai-key");
  });

  it("strips x-goog-api-key from Anthropic Messages default and request headers", async () => {
    const recording = createRecordingFetch([anthropicMessageResponse()]);
    const transport = new AnthropicMessagesTransport({
      apiKey: "anthropic-key",
      baseURL: "https://anthropic.invalid/v1",
      headers: { "X-Goog-Api-Key": "leak-default", "x-benign": "keep" },
      fetch: recording.fetch,
    });

    await transport.complete({
      route: anthropicRoute,
      request: { messages: [{ role: "user", content: "hi" }] },
      signal: new AbortController().signal,
      headers: { "x-goog-api-key": "leak-request", "x-request-benign": "keep-request" },
    });

    const headers = requestAt(recording.requests, 0).headers;
    expect(headers["x-goog-api-key"]).toBeUndefined();
    expect(headers["x-benign"]).toBe("keep");
    expect(headers["x-request-benign"]).toBe("keep-request");
    expect(headers["x-api-key"]).toBe("anthropic-key");
  });
});

describe("snapshotConfig", () => {
  it("snapshots containers without cloning caller-owned capabilities", () => {
    const store = inspectableCooldownStore();
    const hooks: RouterHooks = { onEvent: () => undefined };
    const fetchFn: typeof globalThis.fetch = async () => {
      throw new Error("fetch must not be called during snapshotting");
    };
    const predicate: ModelMatcher = (model) => model.startsWith("custom-");
    const allow: ModelMatcher[] = ["custom-*", predicate];
    const capabilities = { tools: true, jsonSchema: false };
    const modelDef: ModelDefinition = { id: "custom-1", name: "Custom 1", capabilities };
    const models: ModelDefinition[] = [modelDef];
    const retry = { maxRetries: 2, baseDelayMs: 10, maxDelayMs: 100 };
    const headers: Record<string, string> = { "x-trace": "trace-1" };
    const fallback: string[] = ["custom"];
    const providers: ProviderConfig[] = [
      {
        kind: "custom",
        id: "custom",
        defaultModel: "custom-1",
        transport: testTransport,
        fetch: fetchFn,
        allow,
        models,
      },
    ];

    const config: RouterConfig = {
      providers,
      fallback,
      policy: { retry },
      cooldowns: store,
      headers,
      hooks,
    };

    const snapshot = snapshotConfig(config);

    providers.push({ kind: "openai", defaultModel: "gpt-6-luna" });
    fallback.push("openai");
    allow.push("gpt-6*");
    modelDef.name = "Mutated";
    capabilities.tools = false;
    capabilities.jsonSchema = true;
    models.push({ id: "custom-2" });
    retry.maxRetries = 99;
    headers["x-trace"] = "mutated";

    expect(snapshot.providers).toHaveLength(1);
    expect(snapshot.fallback).toEqual(["custom"]);
    expect(snapshot.policy?.retry).toEqual({ maxRetries: 2, baseDelayMs: 10, maxDelayMs: 100 });
    expect(snapshot.headers).toEqual({ "x-trace": "trace-1" });

    const provider = snapshot.providers[0] as Extract<ProviderConfig, { kind: "custom" }>;
    expect(provider.allow).toEqual(["custom-*", predicate]);
    expect(provider.allow?.[1]).toBe(predicate);
    expect(provider.models).toEqual([
      { id: "custom-1", name: "Custom 1", capabilities: { tools: true, jsonSchema: false } },
    ]);
    expect(provider.fetch).toBe(fetchFn);
    expect(provider.transport).toBe(testTransport);
    expect(snapshot.cooldowns).toBe(store);
    expect(snapshot.hooks).toBe(hooks);
  });
});

describe("removed OpenCode Go authFile", () => {
  it("rejects authFile at router construction with a value-free migration hint", () => {
    const legacy = {
      ...opencodeGo({ defaultModel: "deepseek-v4.1-flash" }),
      authFile: "/tmp/secret-auth.json",
    } as unknown as ProviderConfig;
    const error = (() => {
      try {
        createRouter({ providers: [legacy] });
      } catch (caught) {
        return caught;
      }
      return undefined;
    })() as PelenError;
    expect(error).toBeInstanceOf(PelenError);
    expect(error.code).toBe("configuration");
    expect(error.message).toContain(
      'credentialSource: openCodeAuthFile({ path }) from "@pelen/kit/ai/fs"',
    );
    expect(error.message).not.toContain("/tmp/secret-auth.json");
  });
});
