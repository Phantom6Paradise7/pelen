import { describe, expect, it, vi } from "vitest";

import {
  anthropic,
  createRouter,
  custom,
  DEFAULT_GEMINI_BASE_URL,
  gemini,
  listKnownModels,
  lmstudio,
  openai,
  openaiCompatible,
  opencodeGo,
  pelen,
  PelenError,
} from "../../src/ai/index.js";
import type {
  ProviderConfig,
  Router,
  RouterConfig,
  RouterEvent,
  RouterHooks,
  RouterLadderSettings,
} from "../../src/ai/types.js";
import {
  inspectableCooldownStore,
  recordingUsageLedger,
  testClock,
} from "../../src/testing/index.js";
import { fakeTransport } from "./helpers/fake-transport.js";
import { createRecordingFetch } from "./helpers/fetch.js";
import type { SyntheticResponse } from "./helpers/fetch.js";

interface UrlFetchCall {
  readonly url: string;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
}

interface UrlFetch {
  readonly fetch: typeof globalThis.fetch;
  readonly calls: UrlFetchCall[];
  readonly waitForCalls: (count: number) => Promise<void>;
}

function abortRejection(signal: AbortSignal | null | undefined): Promise<Response> {
  return new Promise<Response>((_resolve, reject) => {
    const abort = (): void => {
      reject(new DOMException("The operation was aborted.", "AbortError"));
    };
    if (signal?.aborted === true) {
      abort();
      return;
    }
    signal?.addEventListener("abort", abort, { once: true });
  });
}

function createUrlFetch(handler: (url: URL) => SyntheticResponse): UrlFetch {
  const calls: UrlFetchCall[] = [];
  const waiters: { count: number; resolve: () => void }[] = [];
  const waitForCalls = (count: number): Promise<void> => {
    if (calls.length >= count) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      waiters.push({ count, resolve });
    });
  };
  const notifyWaiters = (): void => {
    for (let index = waiters.length - 1; index >= 0; index -= 1) {
      const waiter = waiters[index];
      if (waiter !== undefined && calls.length >= waiter.count) {
        waiters.splice(index, 1);
        waiter.resolve();
      }
    }
  };
  const fetchImpl: typeof globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const headers = new Headers(
      init?.headers ?? (input instanceof Request ? input.headers : undefined),
    );
    calls.push({
      url,
      method: (init?.method ?? "GET").toUpperCase(),
      headers: Object.fromEntries(headers.entries()),
    });
    notifyWaiters();

    const entry = handler(new URL(url));
    if ("json" in entry) {
      return new Response(JSON.stringify(entry.json), {
        status: entry.status ?? 200,
        headers: { "content-type": "application/json", ...entry.headers },
      });
    }
    if ("text" in entry) {
      return new Response(entry.text, { status: entry.status ?? 200, headers: entry.headers });
    }
    if ("sse" in entry) {
      return new Response(entry.sse.join(""), {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    }
    if ("pending" in entry) {
      return abortRejection(init?.signal);
    }
    throw new TypeError(entry.networkError);
  };
  return { fetch: fetchImpl, calls, waitForCalls };
}

function anthropicPage(
  models: readonly { id: string; display_name?: string }[],
  options: { hasMore?: boolean; lastId?: string } = {},
): SyntheticResponse {
  return {
    json: {
      data: models.map((model) => ({ type: "model", ...model })),
      ...(options.hasMore !== undefined ? { has_more: options.hasMore } : {}),
      ...(options.lastId !== undefined ? { last_id: options.lastId } : {}),
    },
  };
}

function openaiPage(ids: readonly string[]): SyntheticResponse {
  return { json: { object: "list", data: ids.map((id) => ({ id, object: "model" })) } };
}

function settingsOf(router: Router): RouterLadderSettings {
  const settings = router.ladderSettings;
  if (settings === undefined) {
    throw new Error("router.ladderSettings is not implemented");
  }
  return settings;
}

function buildRouter(
  providers: readonly ProviderConfig[],
  extra: Omit<Partial<RouterConfig>, "providers"> = {},
): Router {
  return pelen({ env: {}, providers, ...extra });
}

function requestAt(requests: readonly { url: string }[], index: number): { url: string } {
  const request = requests[index];
  if (request === undefined) {
    throw new Error(`missing recorded request at index ${index}`);
  }
  return request;
}

function expectInvalidRequest(action: () => void): PelenError {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(PelenError);
    const pelenError = error as PelenError;
    expect(pelenError.code).toBe("invalid_request");
    return pelenError;
  }
  throw new Error("expected an invalid_request PelenError");
}

describe("router.ladderSettings surface", () => {
  it("is exposed by pelen(...) and createRouter with validateLadder and listProviderModels", () => {
    const providers = [
      openai({ apiKey: "sk-surface", defaultModel: "gpt-6-luna", fetch: createRecordingFetch([]).fetch }),
    ];

    const fromPelen = settingsOf(pelen({ providers, env: {} }));
    expect(typeof fromPelen.validateLadder).toBe("function");
    expect(typeof fromPelen.listProviderModels).toBe("function");

    const fromCreateRouter = settingsOf(createRouter({ providers, env: {} }));
    expect(typeof fromCreateRouter.validateLadder).toBe("function");
    expect(typeof fromCreateRouter.listProviderModels).toBe("function");
  });

  it("rejects unknown providers in validateLadder with invalid_request", () => {
    const settings = settingsOf(
      buildRouter([
        openai({ apiKey: "sk-surface", defaultModel: "gpt-6-luna", fetch: createRecordingFetch([]).fetch }),
      ]),
    );

    const error = expectInvalidRequest(() => {
      settings.validateLadder([{ provider: "ghost", model: "gpt-6-luna" }]);
    });
    expect(error.route).toBeUndefined();
  });

  it("rejects registered providers omitted from the deployment Ladder with invalid_request", () => {
    const settings = settingsOf(
      buildRouter(
        [
          openai({ apiKey: "sk-surface", defaultModel: "gpt-6-luna", fetch: createRecordingFetch([]).fetch }),
          custom({ id: "beta", defaultModel: "beta-default", transport: fakeTransport() }),
        ],
        { fallback: ["openai"] },
      ),
    );

    expectInvalidRequest(() => {
      settings.validateLadder([{ provider: "beta", model: "beta-default" }]);
    });
    expect(() => {
      settings.validateLadder([{ provider: "openai", model: "gpt-6-luna" }]);
    }).not.toThrow();
  });
});

describe("listProviderModels OpenAI", () => {
  it("uses the configured fetch, base URL, headers and credential and marks live models", async () => {
    const recording = createRecordingFetch([openaiPage(["gpt-6-luna", "gpt-6.2-sol"])]);
    const settings = settingsOf(
      buildRouter([
        openai({
          apiKey: "sk-openai-live",
          baseURL: "https://openai.test/v1",
          headers: { "x-openai-routing": "discovery" },
          defaultModel: "gpt-6-luna",
          fetch: recording.fetch,
        }),
      ]),
    );

    const result = await settings.listProviderModels("openai", { refresh: true });

    expect(recording.requests).toHaveLength(1);
    const sent = requestAt(recording.requests, 0);
    expect(new URL(sent.url).pathname).toBe("/v1/models");
    const recordedHeaders = recording.requests[0]?.headers ?? {};
    expect(recordedHeaders.authorization).toBe("Bearer sk-openai-live");
    expect(recordedHeaders["x-openai-routing"]).toBe("discovery");

    expect(result.provider).toBe("openai");
    expect(result.issues).toEqual([]);
    expect(result.checkedAt).toEqual(expect.any(String));
    expect(result.models.map((model) => model.id).sort()).toEqual(["gpt-6-luna", "gpt-6.2-sol"]);
    expect(result.models.every((model) => model.source === "live")).toBe(true);
    expect(result.models.every((model) => model.allowed)).toBe(true);
    recording.assertExhausted();
  });

  it("filters known non-chat families unless explicitly declared", async () => {
    const recording = createRecordingFetch([
      openaiPage([
        "gpt-6-luna",
        "text-embedding-3-large",
        "whisper-1",
        "tts-1",
        "dall-e-3",
        "gpt-image-1",
        "omni-moderation-latest",
        "text-moderation-007",
        "babbage-002",
        "davinci-002",
        "sora-2",
        "text-embedding-custom",
        "whisper-mine",
      ]),
    ]);
    const settings = settingsOf(
      buildRouter([
        openai({
          apiKey: "sk-openai-filter",
          defaultModel: "gpt-6-luna",
          models: [{ id: "text-embedding-custom" }, { id: "whisper-mine" }],
          fetch: recording.fetch,
        }),
      ]),
    );

    const result = await settings.listProviderModels("openai", { refresh: true });

    expect(result.models.map((model) => model.id).sort()).toEqual([
      "gpt-6-luna",
      "text-embedding-custom",
      "whisper-mine",
    ]);
    expect(result.issues).toEqual([]);
    recording.assertExhausted();
  });

  it("applies the Allowlist to live models", async () => {
    const recording = createRecordingFetch([openaiPage(["gpt-6-luna", "gpt-4o", "custom-finetune"])]);
    const settings = settingsOf(
      buildRouter([
        openai({
          apiKey: "sk-openai-allow",
          defaultModel: "gpt-6-luna",
          allow: ["gpt-6-*"],
          fetch: recording.fetch,
        }),
      ]),
    );

    const result = await settings.listProviderModels("openai", { refresh: true });

    expect(result.models.map((model) => model.id)).toEqual(["gpt-6-luna"]);
    expect(result.models.every((model) => model.allowed)).toBe(true);
    recording.assertExhausted();
  });

  it.each([null, {}, { data: false }])("falls back for a malformed models envelope (%j)", async (json) => {
    const recording = createRecordingFetch([{ json }]);
    const settings = settingsOf(buildRouter([
      openai({
        apiKey: "sk-openai-malformed",
        baseURL: "https://openai.test/v1",
        defaultModel: "gpt-6-luna",
        fetch: recording.fetch,
      }),
    ]));

    await expect(settings.listProviderModels("openai")).resolves.toMatchObject({
      issues: ["unavailable"],
      checkedAt: null,
      models: [{ id: "gpt-6-luna", source: "catalog" }],
    });
    recording.assertExhausted();
  });

  it("rejects unknown providers with invalid_request", async () => {
    const settings = settingsOf(
      buildRouter([
        openai({ apiKey: "sk-openai-unknown", defaultModel: "gpt-6-luna", fetch: createRecordingFetch([]).fetch }),
      ]),
    );

    const error = await settings.listProviderModels("ghost").catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(PelenError);
    expect((error as PelenError).code).toBe("invalid_request");
  });
});

describe("listProviderModels Anthropic", () => {
  it("returns paginated live models with source live, checkedAt and no issues", async () => {
    const recording = createRecordingFetch([
      anthropicPage([{ id: "claude-sonnet-5-5", display_name: "Claude Sonnet 5.5" }], {
        hasMore: true,
        lastId: "claude-sonnet-5-5",
      }),
      anthropicPage([{ id: "claude-haiku-5-5", display_name: "Claude Haiku 5.5" }], {
        hasMore: false,
      }),
    ]);
    const settings = settingsOf(
      buildRouter([
        anthropic({
          apiKey: "sk-ant-live",
          defaultModel: "claude-sonnet-5-5",
          fetch: recording.fetch,
        }),
      ]),
    );

    const result = await settings.listProviderModels("anthropic", { refresh: true });

    expect(recording.requests).toHaveLength(2);
    expect(new URL(requestAt(recording.requests, 0).url).pathname).toBe("/v1/models");
    expect(new URL(requestAt(recording.requests, 1).url).searchParams.get("after_id")).toBe(
      "claude-sonnet-5-5",
    );
    const headers = recording.requests[0]?.headers ?? {};
    expect(headers["x-api-key"]).toBe("sk-ant-live");
    expect(headers["anthropic-version"]).toBe("2023-06-01");

    expect(result.provider).toBe("anthropic");
    expect(result.issues).toEqual([]);
    expect(result.checkedAt).toEqual(expect.any(String));
    expect(result.models.map((model) => model.id).sort()).toEqual([
      "claude-haiku-5-5",
      "claude-sonnet-5-5",
    ]);
    expect(result.models.every((model) => model.source === "live")).toBe(true);
    expect(
      result.models.find((model) => model.id === "claude-haiku-5-5")?.name,
    ).toBe("Claude Haiku 5.5");
    recording.assertExhausted();
  });
});

describe("listProviderModels Gemini", () => {
  const CURRENT_GEMINI_IDS = ["gemini-3.5-flash", "gemini-3.8-flash", "gemini-4-carbon", "gemini-4-hydrogen"];

  function failingGemini(overrides: {
    id?: string;
    baseURL?: string;
    defaultModel?: string;
    allow?: readonly string[];
    models?: readonly { id: string; name?: string; capabilities?: { tools?: boolean } }[];
  } = {}) {
    const recording = createRecordingFetch([
      { status: 500, json: { error: { status: "INTERNAL", message: "boom" } } },
    ]);
    const settings = settingsOf(
      buildRouter([
        gemini({
          apiKey: "fake-google-key",
          defaultModel: overrides.defaultModel ?? "gemini-4-hydrogen",
          ...(overrides.id !== undefined ? { id: overrides.id } : {}),
          ...(overrides.baseURL !== undefined ? { baseURL: overrides.baseURL } : {}),
          ...(overrides.allow !== undefined ? { allow: overrides.allow } : {}),
          ...(overrides.models !== undefined ? { models: overrides.models } : {}),
          fetch: recording.fetch,
        }),
      ]),
    );
    return { recording, settings };
  }

  it("discovers live Gemini models with the Gemini Protocol and keeps configured metadata", async () => {
    const recording = createRecordingFetch([
      {
        json: {
          models: [
            {
              name: "models/gemini-4-carbon",
              displayName: "Discovered Carbon",
              supportedGenerationMethods: ["generateContent"],
            },
            {
              name: "models/gemini-4-hydrogen",
              supportedGenerationMethods: ["generateContent"],
            },
            {
              name: "models/embedding-001",
              supportedGenerationMethods: ["embedContent"],
            },
          ],
        },
      },
    ]);
    const settings = settingsOf(
      buildRouter([
        gemini({
          apiKey: "fake-google-key",
          defaultModel: "gemini-4-carbon",
          models: [
            { id: "gemini-4-carbon", name: "Configured Carbon", capabilities: { tools: false } },
          ],
          fetch: recording.fetch,
        }),
      ]),
    );

    const result = await settings.listProviderModels("gemini", { refresh: true });

    expect(recording.requests).toHaveLength(1);
    expect(recording.requests[0]?.method).toBe("GET");
    expect(new URL(recording.requests[0]!.url).pathname).toBe("/v1beta/models");
    expect(recording.requests[0]?.headers["x-goog-api-key"]).toBe("fake-google-key");
    expect(result.provider).toBe("gemini");
    expect(result.issues).toEqual([]);
    expect(result.models.map((model) => model.id).sort()).toEqual([
      "gemini-4-carbon",
      "gemini-4-hydrogen",
    ]);
    expect(result.models.every((model) => model.protocol === "google-gemini")).toBe(true);
    expect(result.models.every((model) => model.source === "live")).toBe(true);
    expect(result.models.find((model) => model.id === "gemini-4-carbon")).toMatchObject({
      name: "Configured Carbon",
      capabilities: { tools: false },
    });
    recording.assertExhausted();
  });

  it("falls back to current Gemini Known Models on the default endpoint, excluding deprecated entries", async () => {
    const { recording, settings } = failingGemini();

    const result = await settings.listProviderModels("gemini", { refresh: true });

    expect(result.issues).toEqual(["unavailable"]);
    expect(result.checkedAt).toBeNull();
    expect(result.models.map((model) => model.id).sort()).toEqual(CURRENT_GEMINI_IDS);
    expect(result.models.map((model) => model.id).sort()).toEqual(
      listKnownModels({ provider: "gemini", lifecycle: "current" })
        .map((model) => model.id)
        .sort(),
    );
    expect(result.models.map((model) => model.id)).not.toContain("gemini-2.5-pro");
    expect(result.models.map((model) => model.id)).not.toContain("gemini-2.0-flash");
    expect(result.models.every((model) => model.protocol === "google-gemini")).toBe(true);
    expect(result.models.every((model) => model.source === "catalog")).toBe(true);
    recording.assertExhausted();
  });

  it("applies the same static fallback to an explicit default endpoint with a trailing slash", async () => {
    const { recording, settings } = failingGemini({ baseURL: `${DEFAULT_GEMINI_BASE_URL}/` });

    const result = await settings.listProviderModels("gemini", { refresh: true });

    expect(result.models.map((model) => model.id).sort()).toEqual(CURRENT_GEMINI_IDS);
    expect(result.models.every((model) => model.protocol === "google-gemini")).toBe(true);
    recording.assertExhausted();
  });

  it("never injects Google Known Models for a custom proxy endpoint", async () => {
    const { recording, settings } = failingGemini({ baseURL: "https://proxy.example/v1beta" });

    const result = await settings.listProviderModels("gemini", { refresh: true });

    expect(result.issues).toEqual(["unavailable"]);
    expect(result.models.map((model) => model.id)).toEqual(["gemini-4-hydrogen"]);
    expect(result.models.every((model) => model.source === "catalog")).toBe(true);
    recording.assertExhausted();
  });

  it("honors the Allowlist across the static Known Model fallback", async () => {
    const { recording, settings } = failingGemini({ allow: ["gemini-4-*"] });

    const result = await settings.listProviderModels("gemini", { refresh: true });

    expect(result.models.map((model) => model.id).sort()).toEqual([
      "gemini-4-carbon",
      "gemini-4-hydrogen",
    ]);
    expect(result.models.every((model) => model.allowed)).toBe(true);
    recording.assertExhausted();
  });

  it("labels static fallback entries with a custom Provider ID", async () => {
    const { recording, settings } = failingGemini({ id: "research" });

    const result = await settings.listProviderModels("research", { refresh: true });

    expect(result.provider).toBe("research");
    expect(result.models.map((model) => model.id).sort()).toEqual(CURRENT_GEMINI_IDS);
    expect(result.models.every((model) => model.provider === "research")).toBe(true);
    recording.assertExhausted();
  });
});

describe("listProviderModels OpenCode Go", () => {
  function opencodeFetch(): UrlFetch {
    return createUrlFetch((url) =>
      url.pathname.startsWith("/anthropic/")
        ? anthropicPage([
            { id: "claude-haiku-5-5", display_name: "Claude Haiku 5.5" },
            { id: "shared-model" },
          ])
        : openaiPage(["deepseek-v4.1-flash", "shared-model"]),
    );
  }

  it("queries both configured protocol adapters and deduplicates by model ID", async () => {
    const fetched = opencodeFetch();
    const settings = settingsOf(
      buildRouter([
        opencodeGo({
          apiKey: "oc-key",
          defaultModel: "deepseek-v4.1-flash",
          openaiBaseURL: "https://go.test/openai/v1",
          anthropicBaseURL: "https://go.test/anthropic/v1",
          fetch: fetched.fetch,
        }),
      ]),
    );

    const result = await settings.listProviderModels("opencode-go", { refresh: true });

    expect(fetched.calls).toHaveLength(2);
    expect(fetched.calls.map((call) => new URL(call.url).pathname).sort()).toEqual([
      "/anthropic/v1/models",
      "/openai/v1/models",
    ]);
    const anthropicCall = fetched.calls.find((call) => new URL(call.url).pathname.startsWith("/anthropic/"));
    const openaiCall = fetched.calls.find((call) => new URL(call.url).pathname.startsWith("/openai/"));
    expect(anthropicCall?.headers["x-api-key"]).toBe("oc-key");
    expect(openaiCall?.headers.authorization).toBe("Bearer oc-key");

    const ids = result.models.map((model) => model.id);
    expect(ids.slice().sort()).toEqual([
      "claude-haiku-5-5",
      "deepseek-v4.1-flash",
      "shared-model",
    ]);
    expect(new Set(ids).size).toBe(ids.length);
    expect(result.issues).toEqual([]);
    expect(result.checkedAt).toEqual(expect.any(String));
    expect(result.models.every((model) => model.source === "live")).toBe(true);
    expect(result.models.find((model) => model.id === "claude-haiku-5-5")?.protocol).toBe(
      "anthropic-messages",
    );
    expect(result.models.find((model) => model.id === "deepseek-v4.1-flash")?.protocol).toBe(
      "openai-chat",
    );
  });

  it("honors strictProtocols and the Allowlist across both protocols", async () => {
    const fetched = createUrlFetch((url) =>
      url.pathname.startsWith("/anthropic/")
        ? anthropicPage([{ id: "claude-haiku-5-5" }, { id: "unmapped-model" }])
        : openaiPage(["deepseek-v4.1-flash", "unmapped-model"]),
    );
    const settings = settingsOf(
      buildRouter([
        opencodeGo({
          apiKey: "oc-key",
          defaultModel: "deepseek-v4.1-flash",
          allow: ["deepseek-*"],
          strictProtocols: true,
          protocols: {
            "deepseek-v4.1-flash": "openai-chat",
            "claude-haiku-5-5": "anthropic-messages",
          },
          openaiBaseURL: "https://go.test/openai/v1",
          anthropicBaseURL: "https://go.test/anthropic/v1",
          fetch: fetched.fetch,
        }),
      ]),
    );

    const result = await settings.listProviderModels("opencode-go", { refresh: true });

    expect(result.models.map((model) => model.id)).toEqual(["deepseek-v4.1-flash"]);
    expect(result.models[0]?.protocol).toBe("openai-chat");
    expect(result.issues).toEqual([]);
  });

  it("preserves a successful protocol's models while recording a typed issue for the failing sibling", async () => {
    const fetched = createUrlFetch((url) =>
      url.pathname.startsWith("/anthropic/")
        ? { status: 500, json: { type: "error", error: { type: "api_error", message: "boom" } } }
        : openaiPage(["deepseek-v4.1-flash"]),
    );
    const settings = settingsOf(
      buildRouter([
        opencodeGo({
          apiKey: "oc-key",
          defaultModel: "deepseek-v4.1-flash",
          openaiBaseURL: "https://go.test/openai/v1",
          anthropicBaseURL: "https://go.test/anthropic/v1",
          fetch: fetched.fetch,
        }),
      ]),
    );

    const result = await settings.listProviderModels("opencode-go", { refresh: true });

    expect(result.issues).toEqual(["unavailable"]);
    expect(result.models.map((model) => model.id)).toEqual(["deepseek-v4.1-flash"]);
    expect(result.models.every((model) => model.source === "live")).toBe(true);
  });

  it("bounds both protocol adapters under one shared deadline", async () => {
    vi.useFakeTimers();
    try {
      const fetched = createUrlFetch((url) =>
        url.pathname.startsWith("/anthropic/")
          ? { pending: true }
          : openaiPage(["deepseek-v4.1-flash"]),
      );
      const settings = settingsOf(
        buildRouter([
          opencodeGo({
            apiKey: "oc-key",
            defaultModel: "deepseek-v4.1-flash",
            openaiBaseURL: "https://go.test/openai/v1",
            anthropicBaseURL: "https://go.test/anthropic/v1",
            fetch: fetched.fetch,
          }),
        ]),
      );

      const pending = settings.listProviderModels("opencode-go", { refresh: true });
      await fetched.waitForCalls(2);
      expect(fetched.calls).toHaveLength(2);

      await vi.advanceTimersByTimeAsync(5_000);
      const result = await pending;

      expect(result.issues).toEqual(["timeout"]);
      expect(result.models.map((model) => model.id)).toContain("deepseek-v4.1-flash");
      expect(
        result.models.find((model) => model.id === "deepseek-v4.1-flash")?.source,
      ).toBe("live");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("listProviderModels compatible and custom providers", () => {
  it.each([
    { status: 404 },
    { status: 405 },
  ])(
    "exposes declared models with an unsupported issue on HTTP $status",
    async ({ status }) => {
      const recording = createRecordingFetch([
        { status, json: { error: { message: "listing is not supported" } } },
      ]);
      const settings = settingsOf(
        buildRouter([
          openaiCompatible({
            id: "compat",
            baseURL: "https://compat.test/v1",
            defaultModel: "compat-default",
            models: [{ id: "compat-declared" }],
            fetch: recording.fetch,
          }),
        ]),
      );

      const result = await settings.listProviderModels("compat", { refresh: true });

      expect(result.issues).toEqual(["unsupported"]);
      expect(result.models.map((model) => model.id).sort()).toEqual([
        "compat-declared",
        "compat-default",
      ]);
      expect(result.models.every((model) => model.source === "catalog")).toBe(true);
      recording.assertExhausted();
    },
  );

  it("exposes declared models with an unsupported issue when a Custom Transport cannot list models", async () => {
    const settings = settingsOf(
      buildRouter([
        custom({
          id: "custom-no-listing",
          defaultModel: "custom-default",
          models: [{ id: "custom-declared" }],
          transport: fakeTransport(),
        }),
      ]),
    );

    const result = await settings.listProviderModels("custom-no-listing");

    expect(result.issues).toEqual(["unsupported"]);
    expect(result.models.map((model) => model.id).sort()).toEqual([
      "custom-declared",
      "custom-default",
    ]);
    expect(result.models.every((model) => model.source === "catalog")).toBe(true);
  });

  it("discovers LM Studio models with the local placeholder credential", async () => {
    const recording = createRecordingFetch([openaiPage(["lmstudio-live"])]);
    const settings = settingsOf(
      buildRouter([
        lmstudio({
          defaultModel: "local-model",
          models: [{ id: "declared-model" }],
          fetch: recording.fetch,
        }),
      ]),
    );

    const result = await settings.listProviderModels("lmstudio", { refresh: true });

    expect(recording.requests).toHaveLength(1);
    const sent = requestAt(recording.requests, 0);
    expect(new URL(sent.url).pathname).toBe("/v1/models");
    expect(recording.requests[0]?.headers.authorization).toBe("Bearer local");
    expect(result.models.map((model) => model.id)).toEqual(["lmstudio-live"]);
    expect(result.models.every((model) => model.source === "live")).toBe(true);
    expect(result.issues).toEqual([]);
    recording.assertExhausted();
  });

  it("returns unconfigured plus the catalog fallback when a built-in credential is missing", async () => {
    const recording = createRecordingFetch([]);
    const settings = settingsOf(
      buildRouter([
        openai({
          defaultModel: "gpt-6-luna",
          models: [{ id: "declared-openai" }],
          fetch: recording.fetch,
        }),
      ]),
    );

    const result = await settings.listProviderModels("openai", { refresh: true });

    expect(result.issues).toEqual(["unconfigured"]);
    expect(recording.requests).toHaveLength(0);
    expect(result.models.map((model) => model.id)).toEqual(
      expect.arrayContaining(["declared-openai", "gpt-6-luna"]),
    );
    expect(result.models.every((model) => model.source === "catalog")).toBe(true);
  });

  it("falls back to current Known Models only on built-in default endpoints", async () => {
    const currentOpenAIModels = listKnownModels({
      provider: "openai",
      lifecycle: "current",
    }).map((model) => model.id);
    expect(currentOpenAIModels).toContain("gpt-6-luna");

    const defaultEndpoint = settingsOf(
      buildRouter([
        openai({
          defaultModel: "gpt-6.2-sol",
          allow: ["gpt-6.2-*"],
          fetch: createRecordingFetch([]).fetch,
        }),
      ]),
    );
    const known = await defaultEndpoint.listProviderModels("openai");
    const knownIds = known.models.map((model) => model.id);

    expect(known.issues).toEqual(["unconfigured"]);
    expect(knownIds).toEqual(expect.arrayContaining(["gpt-6.2-sol", "gpt-6.2-astra"]));
    expect(knownIds).not.toContain("gpt-6-luna");
    expect(known.models.every((model) => model.allowed)).toBe(true);
    expect(known.models.every((model) => model.source === "catalog")).toBe(true);

    const customEndpointRecording = createRecordingFetch([
      { status: 500, json: { error: { message: "boom" } } },
    ]);
    const customEndpoint = settingsOf(
      buildRouter([
        openai({
          apiKey: "sk-proxy",
          baseURL: "https://proxy.test/v1",
          defaultModel: "gpt-6.2-sol",
          allow: ["gpt-6.2-*"],
          fetch: customEndpointRecording.fetch,
        }),
      ]),
    );
    const proxied = await customEndpoint.listProviderModels("openai", { refresh: true });

    expect(proxied.issues).toEqual(["unavailable"]);
    expect(proxied.models.map((model) => model.id)).toEqual(["gpt-6.2-sol"]);
    expect(proxied.models.every((model) => model.source === "catalog")).toBe(true);
    customEndpointRecording.assertExhausted();
  });
});

describe("listProviderModels caching and resilience", () => {
  it("serves a fresh cache hit before 5 minutes and refetches after the TTL", async () => {
    const clock = testClock();
    const recording = createRecordingFetch([
      anthropicPage([{ id: "claude-sonnet-5-5" }]),
      anthropicPage([{ id: "claude-haiku-5-5" }]),
    ]);
    const settings = settingsOf(
      buildRouter(
        [
          anthropic({
            apiKey: "sk-ant-cache",
            defaultModel: "claude-sonnet-5-5",
            fetch: recording.fetch,
          }),
        ],
        { clock },
      ),
    );

    const first = await settings.listProviderModels("anthropic", { refresh: true });
    expect(first.models.map((model) => model.id)).toEqual(["claude-sonnet-5-5"]);

    await settings.listProviderModels("anthropic");
    clock.advance(4 * 60_000);
    await settings.listProviderModels("anthropic");
    expect(recording.requests).toHaveLength(1);

    clock.advance(60_001);
    const refreshed = await settings.listProviderModels("anthropic");

    expect(recording.requests).toHaveLength(2);
    expect(refreshed.models.map((model) => model.id)).toEqual(["claude-haiku-5-5"]);
    expect(refreshed.checkedAt).not.toBe(first.checkedAt);
    recording.assertExhausted();
  });

  it("serves stale models within 15 minutes of a success and the catalog after that", async () => {
    const clock = testClock();
    const recording = createRecordingFetch([
      anthropicPage([{ id: "claude-sonnet-5-5" }]),
      { status: 503, json: { error: { type: "overloaded_error", message: "busy" } } },
      { status: 500, json: { error: { type: "api_error", message: "down" } } },
    ]);
    const settings = settingsOf(
      buildRouter(
        [
          anthropic({
            apiKey: "sk-ant-stale",
            defaultModel: "claude-sonnet-5-5",
            models: [{ id: "declared-anthropic" }],
            fetch: recording.fetch,
          }),
        ],
        { clock },
      ),
    );

    const first = await settings.listProviderModels("anthropic", { refresh: true });
    expect(first.issues).toEqual([]);

    clock.advance(6 * 60_000);
    const stale = await settings.listProviderModels("anthropic", { refresh: true });

    expect(stale.issues).toEqual(["unavailable"]);
    expect(stale.checkedAt).toBe(first.checkedAt);
    expect(stale.models.map((model) => model.id)).toEqual(["claude-sonnet-5-5"]);
    expect(stale.models.every((model) => model.source === "stale")).toBe(true);

    clock.advance(10 * 60_000);
    const fallback = await settings.listProviderModels("anthropic", { refresh: true });

    expect(fallback.issues).toEqual(["unavailable"]);
    expect(fallback.checkedAt).toBeNull();
    expect(fallback.models.map((model) => model.id)).toEqual(
      expect.arrayContaining(["claude-sonnet-5-5", "declared-anthropic"]),
    );
    expect(fallback.models.every((model) => model.source === "catalog")).toBe(true);
    recording.assertExhausted();
  });

  it("throttles explicit refreshes to one upstream attempt per 5 seconds", async () => {
    const clock = testClock();
    const recording = createRecordingFetch([
      anthropicPage([{ id: "claude-sonnet-5-5" }]),
      anthropicPage([{ id: "claude-haiku-5-5" }]),
    ]);
    const settings = settingsOf(
      buildRouter(
        [
          anthropic({
            apiKey: "sk-ant-throttle",
            defaultModel: "claude-sonnet-5-5",
            fetch: recording.fetch,
          }),
        ],
        { clock },
      ),
    );

    const first = await settings.listProviderModels("anthropic", { refresh: true });
    const throttled = await settings.listProviderModels("anthropic", { refresh: true });

    expect(recording.requests).toHaveLength(1);
    expect(throttled.models.map((model) => model.id)).toEqual(
      first.models.map((model) => model.id),
    );

    clock.advance(5_001);
    const refreshed = await settings.listProviderModels("anthropic", { refresh: true });

    expect(recording.requests).toHaveLength(2);
    expect(refreshed.models.map((model) => model.id)).toEqual(["claude-haiku-5-5"]);
    recording.assertExhausted();
  });

  it("honors Retry-After on 429 and caps the backoff at 60 seconds", async () => {
    const clock = testClock();
    const recording = createRecordingFetch([
      {
        status: 429,
        headers: { "retry-after": "600" },
        json: { type: "error", error: { type: "rate_limit_error", message: "slow down" } },
      },
      anthropicPage([{ id: "claude-haiku-5-5" }]),
    ]);
    const settings = settingsOf(
      buildRouter(
        [
          anthropic({
            apiKey: "sk-ant-429",
            defaultModel: "claude-sonnet-5-5",
            fetch: recording.fetch,
          }),
        ],
        { clock },
      ),
    );

    const limited = await settings.listProviderModels("anthropic", { refresh: true });
    expect(limited.issues).toEqual(["rate_limited"]);
    expect(limited.checkedAt).toBeNull();
    expect(limited.models.every((model) => model.source === "catalog")).toBe(true);

    clock.advance(10_000);
    const backedOff = await settings.listProviderModels("anthropic", { refresh: true });

    expect(recording.requests).toHaveLength(1);
    expect(backedOff.issues).toEqual(["rate_limited"]);

    clock.advance(51_000);
    const recovered = await settings.listProviderModels("anthropic", { refresh: true });

    expect(recording.requests).toHaveLength(2);
    expect(recovered.issues).toEqual([]);
    expect(recovered.models.map((model) => model.id)).toEqual(["claude-haiku-5-5"]);
    recording.assertExhausted();
  });

  it("defensively clones issues when stale data expires during Retry-After backoff", async () => {
    const clock = testClock();
    const recording = createRecordingFetch([
      anthropicPage([{ id: "claude-sonnet-5-5" }]),
      {
        status: 429,
        headers: { "retry-after": "60" },
        json: { type: "error", error: { type: "rate_limit_error", message: "slow down" } },
      },
    ]);
    const settings = settingsOf(
      buildRouter(
        [
          anthropic({
            apiKey: "sk-ant-stale-backoff-copy",
            defaultModel: "claude-sonnet-5-5",
            fetch: recording.fetch,
          }),
        ],
        { clock },
      ),
    );

    const live = await settings.listProviderModels("anthropic", { refresh: true });
    expect(live.issues).toEqual([]);

    // Trigger a 429 while still inside the 15-minute stale window so lastResult holds stale data.
    clock.advance(14 * 60_000 + 30_000);
    const stale = await settings.listProviderModels("anthropic", { refresh: true });
    expect(stale.issues).toEqual(["rate_limited"]);
    expect(stale.checkedAt).toBe(live.checkedAt);
    expect(stale.models.every((model) => model.source === "stale")).toBe(true);

    // Advance past the 15-minute stale expiry while still inside the 60-second Retry-After backoff.
    clock.advance(35_000);
    const firstExpired = await settings.listProviderModels("anthropic");
    expect(firstExpired.checkedAt).toBeNull();
    expect(firstExpired.issues).toEqual(["rate_limited"]);
    expect(firstExpired.models.every((model) => model.source === "catalog")).toBe(true);

    (firstExpired.issues as string[]).push("unavailable");

    clock.advance(5_000);
    const secondExpired = await settings.listProviderModels("anthropic");
    expect(recording.requests).toHaveLength(2);
    expect(secondExpired.checkedAt).toBeNull();
    expect(secondExpired.issues).toEqual(["rate_limited"]);
    expect(secondExpired.models.every((model) => model.source === "catalog")).toBe(true);
    recording.assertExhausted();
  });
});

describe("listProviderModels deadlines and cancellation", () => {
  it("bounds discovery at 5,000 ms by default", async () => {
    vi.useFakeTimers();
    try {
      const fetched = createUrlFetch(() => ({ pending: true }));
      const settings = settingsOf(
        buildRouter([
          anthropic({
            apiKey: "sk-ant-deadline",
            defaultModel: "claude-sonnet-5-5",
            fetch: fetched.fetch,
          }),
        ]),
      );

      const pending = settings.listProviderModels("anthropic", { refresh: true });
      await fetched.waitForCalls(1);
      expect(fetched.calls).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(5_000);
      const result = await pending;

      expect(result.issues).toEqual(["timeout"]);
      expect(result.checkedAt).toBeNull();
      expect(result.models.map((model) => model.id)).toEqual(
        expect.arrayContaining(["claude-sonnet-5-5", "claude-haiku-5-5"]),
      );
      expect(result.models.every((model) => model.source === "catalog")).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("uses a shorter provider timeout when configured", async () => {
    vi.useFakeTimers();
    try {
      const fetched = createUrlFetch(() => ({ pending: true }));
      const settings = settingsOf(
        buildRouter([
          anthropic({
            apiKey: "sk-ant-deadline-short",
            defaultModel: "claude-sonnet-5-5",
            timeoutMs: 250,
            fetch: fetched.fetch,
          }),
        ]),
      );

      const pending = settings.listProviderModels("anthropic", { refresh: true });
      await fetched.waitForCalls(1);
      expect(fetched.calls).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(250);
      const result = await pending;

      expect(result.issues).toEqual(["timeout"]);
      expect(result.models.every((model) => model.source === "catalog")).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("bounds a non-cooperative Credential Source before starting a fetch", async () => {
    vi.useFakeTimers();
    try {
      const recording = createRecordingFetch([]);
      const settings = settingsOf(buildRouter([
        anthropic({
          credentialSource: () => new Promise<string>(() => undefined),
          defaultModel: "claude-sonnet-5-5",
          timeoutMs: 200,
          fetch: recording.fetch,
        }),
      ]));

      const pending = settings.listProviderModels("anthropic");
      await vi.advanceTimersByTimeAsync(200);
      await expect(pending).resolves.toMatchObject({ issues: ["timeout"], checkedAt: null });
      recording.assertExhausted();
    } finally {
      vi.useRealTimers();
    }
  });

  it("bounds non-cooperative Custom Transports and runs each caller's lookup independently", async () => {
    vi.useFakeTimers();
    try {
      const transport = {
        ...fakeTransport(),
        listModels: vi.fn(() => new Promise<never>(() => undefined)),
      };
      const settings = settingsOf(buildRouter([
        custom({ id: "local", defaultModel: "local-model", timeoutMs: 200, transport }),
      ]));

      const first = settings.listProviderModels("local");
      const second = settings.listProviderModels("local");
      await vi.advanceTimersByTimeAsync(200);

      expect(transport.listModels).toHaveBeenCalledTimes(2);
      for (const result of await Promise.all([first, second])) {
        expect(result).toMatchObject({
          issues: ["timeout"],
          checkedAt: null,
          models: [{ id: "local-model", source: "catalog" }],
        });
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("coalesces concurrent callers and settles only the aborted waiter", async () => {
    let release!: () => void;
    let started!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetchStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    let calls = 0;
    const fetchImpl: typeof globalThis.fetch = async () => {
      calls += 1;
      started();
      await gate;
      return new Response(
        JSON.stringify({ data: [{ id: "claude-sonnet-5-5", type: "model" }], has_more: false }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };
    const settings = settingsOf(
      buildRouter([
        anthropic({
          apiKey: "sk-ant-coalesce",
          defaultModel: "claude-sonnet-5-5",
          fetch: fetchImpl,
        }),
      ]),
    );
    const caller = new AbortController();

    const first = settings.listProviderModels("anthropic", { refresh: true });
    const second = settings.listProviderModels("anthropic", {
      refresh: true,
      signal: caller.signal,
    });

    await fetchStarted;
    expect(calls).toBe(1);

    caller.abort();
    const aborted = await second;
    expect(aborted.issues).toEqual(["timeout"]);
    expect(aborted.checkedAt).toBeNull();
    expect(aborted.models.every((model) => model.source === "catalog")).toBe(true);

    release();
    const live = await first;
    expect(live.issues).toEqual([]);
    expect(live.models.map((model) => model.id)).toEqual(["claude-sonnet-5-5"]);
    expect(live.models.every((model) => model.source === "live")).toBe(true);
    expect(calls).toBe(1);
  });
});

describe("listProviderModels credential isolation and error hygiene", () => {
  it("uses the same credential scope with and without Web Crypto", async () => {
    const recording = createRecordingFetch([anthropicPage([{ id: "claude-live" }])]);
    const settings = settingsOf(buildRouter([
      anthropic({
        apiKey: "sha256-multiblock-credential-".repeat(4),
        defaultModel: "claude-sonnet-5-5",
        fetch: recording.fetch,
      }),
    ]));
    const first = await settings.listProviderModels("anthropic");

    vi.stubGlobal("crypto", undefined);
    try {
      await expect(settings.listProviderModels("anthropic")).resolves.toEqual(first);
      expect(recording.requests).toHaveLength(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps an in-flight lookup from restoring an evicted credential scope", async () => {
    let key = "a";
    let release!: () => void;
    let started!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const firstFetch = new Promise<void>(resolve => { started = resolve; });
    const fetched: string[] = [];
    const fetchImpl: typeof fetch = async (_input, init) => {
      const credential = new Headers(init?.headers).get("x-api-key") ?? "";
      fetched.push(credential);
      const index = fetched.length;
      if (index === 1) {
        started();
        await gate;
      }
      return Response.json({ data: [{ id: `claude-${credential}-${index}` }] });
    };
    const settings = settingsOf(buildRouter([
      anthropic({ credentialSource: async () => key, defaultModel: "claude-sonnet-5-5", fetch: fetchImpl }),
    ]));

    const first = settings.listProviderModels("anthropic");
    await firstFetch;
    key = "b";
    const second = await settings.listProviderModels("anthropic");
    release();
    expect((await first).models.map(model => model.id)).toEqual(["claude-a-1"]);
    expect((await settings.listProviderModels("anthropic"))).toEqual(second);

    key = "a";
    expect((await settings.listProviderModels("anthropic")).models.map(model => model.id)).toEqual(["claude-a-3"]);
    expect(fetched).toEqual(["a", "b", "a"]);
  });

  it("isolates cache entries when the Credential Source rotates from key A to key B", async () => {
    let key = "sk-ant-key-a";
    const recording = createRecordingFetch([
      anthropicPage([{ id: "claude-model-a" }]),
      anthropicPage([{ id: "claude-model-b" }]),
    ]);
    const settings = settingsOf(
      buildRouter([
        anthropic({
          credentialSource: async () => key,
          defaultModel: "claude-shared-default",
          fetch: recording.fetch,
        }),
      ]),
    );

    const first = await settings.listProviderModels("anthropic", { refresh: true });
    expect(first.models.map((model) => model.id)).toContain("claude-model-a");
    expect(recording.requests[0]?.headers["x-api-key"]).toBe("sk-ant-key-a");

    key = "sk-ant-key-b";
    const second = await settings.listProviderModels("anthropic", { refresh: true });

    expect(recording.requests).toHaveLength(2);
    expect(recording.requests[1]?.headers["x-api-key"]).toBe("sk-ant-key-b");
    expect(second.models.map((model) => model.id)).toContain("claude-model-b");
    expect(second.models.map((model) => model.id)).not.toContain("claude-model-a");
    expect(second.models.every((model) => model.source === "live")).toBe(true);
    recording.assertExhausted();
  });

  it("maps 401 to unauthorized and evicts that credential's prior live cache", async () => {
    const clock = testClock();
    const recording = createRecordingFetch([
      anthropicPage([{ id: "claude-live-model" }]),
      {
        status: 401,
        json: { type: "error", error: { type: "authentication_error", message: "bad key" } },
      },
      { status: 500, json: { type: "error", error: { type: "api_error", message: "down" } } },
    ]);
    const settings = settingsOf(
      buildRouter(
        [
          anthropic({
            apiKey: "sk-ant-evict",
            defaultModel: "claude-shared-default",
            fetch: recording.fetch,
          }),
        ],
        { clock },
      ),
    );

    await settings.listProviderModels("anthropic", { refresh: true });
    clock.advance(6 * 60_000);

    const denied = await settings.listProviderModels("anthropic", { refresh: true });

    expect(denied.issues).toEqual(["unauthorized"]);
    expect(denied.checkedAt).toBeNull();
    expect(denied.models.every((model) => model.source === "catalog")).toBe(true);
    expect(denied.models.map((model) => model.id)).not.toContain("claude-live-model");

    clock.advance(6_000);
    const afterEviction = await settings.listProviderModels("anthropic", { refresh: true });

    expect(afterEviction.issues).toEqual(["unavailable"]);
    expect(afterEviction.models.every((model) => model.source === "catalog")).toBe(true);
    expect(afterEviction.models.map((model) => model.id)).not.toContain("claude-live-model");
    expect(recording.requests).toHaveLength(3);
    recording.assertExhausted();
  });

  it("never leaks credentials, secret headers, URLs or raw upstream bodies in the result", async () => {
    const secretKey = "sk-ant-super-secret-discovery-key";
    const secretHeaderValue = "secret-routing-header-value";
    const secretHost = "secret-discovery-host.internal";
    const rawBody = "raw-upstream-error-body";
    const recording = createRecordingFetch([{ status: 500, text: rawBody }]);
    const settings = settingsOf(
      buildRouter([
        anthropic({
          apiKey: secretKey,
          baseURL: `https://${secretHost}/v1`,
          headers: { "x-secret-routing": secretHeaderValue },
          defaultModel: "claude-sonnet-5-5",
          fetch: recording.fetch,
        }),
      ]),
    );

    const result = await settings.listProviderModels("anthropic", { refresh: true });

    expect(result.issues).toEqual(["unavailable"]);
    expect(recording.requests[0]?.headers["x-secret-routing"]).toBe(secretHeaderValue);

    const serialized = [
      JSON.stringify(result),
      String(result.checkedAt),
      result.models.map((model) => model.id).join("\n"),
    ].join("\n");
    expect(serialized).not.toContain(secretKey);
    expect(serialized).not.toContain(secretHeaderValue);
    expect(serialized).not.toContain(secretHost);
    expect(serialized).not.toContain(rawBody);
  });

  it("does not mutate generation cooldowns, provider rate limits or the usage ledger", async () => {
    const clock = testClock();
    const cooldowns = inspectableCooldownStore({ now: clock.now });
    const usage = recordingUsageLedger();
    const events: RouterEvent[] = [];
    const hooks: RouterHooks = {
      onEvent: (event) => {
        events.push(event);
      },
    };
    const recording = createRecordingFetch([
      { status: 500, json: { error: { type: "api_error", message: "down" } } },
    ]);
    const settings = settingsOf(
      buildRouter(
        [
          anthropic({
            apiKey: "sk-ant-isolation",
            defaultModel: "claude-sonnet-5-5",
            fetch: recording.fetch,
          }),
        ],
        { clock, cooldowns, usage, hooks },
      ),
    );

    const result = await settings.listProviderModels("anthropic", { refresh: true });
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });

    expect(result.issues).toEqual(["unavailable"]);
    expect(cooldowns.writes).toEqual([]);
    expect(await cooldowns.list()).toEqual([]);
    expect(usage.records).toEqual([]);
    expect(events).toEqual([]);
    recording.assertExhausted();
  });
});
