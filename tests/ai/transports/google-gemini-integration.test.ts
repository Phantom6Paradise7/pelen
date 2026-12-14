import { describe, expect, it } from "vitest";

import {
  createRouter,
  custom,
  DEFAULT_MODEL_PRICING,
  estimateUsageCostUsd,
  gemini,
  memoryUsageLedger,
  pelen,
} from "../../../src/ai/index.js";
import { PelenError } from "../../../src/ai/errors.js";
import { createAiSettingsService, memoryLadderStore } from "../../../src/chat/server/index.js";
import {
  createTestRouter,
  expectRoutes,
  reply,
  runChatTurn,
  scriptedProvider,
  testClock,
} from "../../../src/testing/index.js";
import type {
  ModelDefinition,
  RouterEvent,
  StreamEvent,
  Transport,
  TransportRequest,
} from "../../../src/ai/types.js";
import type { RecordedRequest } from "../helpers/fetch.js";
import { createRecordingFetch, sseData } from "../helpers/fetch.js";
import { fakeTransport } from "../helpers/fake-transport.js";

const GEMINI_KEY = "gemini-key-canary";
const GEMINI_PROVIDER_ID = "google";
const MODEL = "gemini-4-hydrogen";
const BASE_URL = "https://gemini.invalid/v1beta";
const MESSAGES = [{ role: "user" as const, content: "Hello" }];

const USAGE_METADATA = {
  promptTokenCount: 100,
  cachedContentTokenCount: 30,
  candidatesTokenCount: 20,
  thoughtsTokenCount: 5,
};

const EXPECTED_COST_USD = (70 * 1.5 + 30 * 0.075 + 25 * 7.5) / 1_000_000;

interface GeminiWirePart {
  text?: string;
  thoughtSignature?: string;
  inlineData?: { mimeType?: string; data?: string };
  functionCall?: { name?: string; args?: Record<string, unknown>; id?: string };
  functionResponse?: { name?: string; id?: string; response?: Record<string, unknown> };
}

interface GeminiWireContent {
  role?: string;
  parts?: GeminiWirePart[];
}

interface GeminiBody {
  contents?: GeminiWireContent[];
  systemInstruction?: { parts: { text: string }[] };
  tools?: { functionDeclarations: { name: string }[] }[];
  generationConfig?: Record<string, unknown>;
}

function geminiBody(request: RecordedRequest | undefined): GeminiBody {
  return (request?.body ?? {}) as GeminiBody;
}

function partsOf(body: GeminiBody): GeminiWirePart[] {
  return (body.contents ?? []).flatMap((content) => content.parts ?? []);
}

function completionJson(text: string, usageMetadata: unknown = USAGE_METADATA): unknown {
  return {
    candidates: [
      {
        content: { parts: [{ text }] },
        finishReason: "STOP",
      },
    ],
    usageMetadata,
  };
}

function errorJson(
  status: number,
  options: { rpcStatus?: string; reason?: string; retryDelay?: string } = {},
): unknown {
  const details: Record<string, unknown>[] = [];
  if (options.reason !== undefined) {
    details.push({
      "@type": "type.googleapis.com/google.rpc.ErrorInfo",
      reason: options.reason,
    });
  }
  if (options.retryDelay !== undefined) {
    details.push({
      "@type": "type.googleapis.com/google.rpc.RetryInfo",
      retryDelay: options.retryDelay,
    });
  }
  return {
    error: {
      code: status,
      ...(options.rpcStatus !== undefined ? { status: options.rpcStatus } : {}),
      message: `upstream failure ${status}`,
      ...(details.length > 0 ? { details } : {}),
    },
  };
}

function geminiProvider(
  fetch: typeof globalThis.fetch,
  overrides: Partial<Parameters<typeof gemini>[0]> = {},
): ReturnType<typeof gemini> {
  return gemini({
    id: GEMINI_PROVIDER_ID,
    defaultModel: MODEL,
    apiKey: GEMINI_KEY,
    baseURL: BASE_URL,
    fetch,
    ...overrides,
  });
}

function callbackTransport(
  handlers: {
    complete?: (request: TransportRequest) => Promise<{ text: string }>;
  },
  seen: string[],
): Transport {
  return {
    async complete(request) {
      const format = request.request.responseFormat?.type ?? "none";
      seen.push(format);
      if (handlers.complete !== undefined) {
        const result = await handlers.complete(request);
        return {
          route: request.route,
          text: result.text,
          toolCalls: [],
          finishReason: "stop",
        };
      }
      return { route: request.route, text: "{}", toolCalls: [], finishReason: "stop" };
    },
    // eslint-disable-next-line require-yield
    async *stream() {
      throw new Error("stream is not used by structured tests");
    },
  };
}

async function rejection(promise: Promise<unknown>): Promise<PelenError> {
  try {
    await promise;
  } catch (error) {
    return error as PelenError;
  }
  throw new Error("expected the promise to reject");
}

async function drain(
  iterable: AsyncIterable<StreamEvent>,
): Promise<{ events: StreamEvent[]; error?: PelenError }> {
  const events: StreamEvent[] = [];
  try {
    for await (const event of iterable) {
      events.push(event);
    }
  } catch (error) {
    return { events, error: error as PelenError };
  }
  return { events };
}

const structuredSchema = {
  name: "answer",
  jsonSchema: {
    type: "object",
    properties: { ok: { type: "boolean" } },
    required: ["ok"],
  },
  validate(value: unknown) {
    if (
      typeof value !== "object" ||
      value === null ||
      !("ok" in value) ||
      typeof value.ok !== "boolean"
    ) {
      throw new Error("Expected { ok: boolean }");
    }
    return { ok: value.ok };
  },
};

describe("Google Gemini Router integration", () => {
  describe("complete, stream and usage accounting", () => {
    it("completes end to end with a custom provider id, signed calls and accounted usage", async () => {
      const recording = createRecordingFetch([{ json: completionJson("Hello from Gemini") }]);
      const usage = memoryUsageLedger();
      const router = pelen({
        env: {},
        providers: [
          gemini({
            id: "google-gemini-eu",
            defaultModel: MODEL,
            apiKey: GEMINI_KEY,
            baseURL: BASE_URL,
            fetch: recording.fetch,
          }),
        ],
        usage,
      });

      const completion = await router.complete({ messages: MESSAGES });

      expect(completion.route).toEqual({ provider: "google-gemini-eu", model: MODEL });
      expect(completion.text).toBe("Hello from Gemini");
      expect(completion.finishReason).toBe("stop");
      expect(completion.usage).toEqual({
        inputTokens: 100,
        outputTokens: 25,
        totalTokens: 125,
        cachedInputTokens: 30,
        reasoningTokens: 5,
      });

      expect(recording.requests).toHaveLength(1);
      const request = recording.requests[0];
      expect(request?.method).toBe("POST");
      expect(request?.url).toBe(`${BASE_URL}/models/${MODEL}:generateContent`);
      expect(request?.headers["x-goog-api-key"]).toBe(GEMINI_KEY);
      expect(request?.headers["content-type"]).toBe("application/json");
      expect(request?.headers.accept).toBe("application/json");
      expect(request?.headers.authorization).toBeUndefined();
      expect(JSON.stringify(request?.headers)).not.toContain("Bearer");

      const body = geminiBody(request);
      expect(body.contents).toEqual([{ role: "user", parts: [{ text: "Hello" }] }]);

      expect(
        estimateUsageCostUsd(MODEL, 100, 25, DEFAULT_MODEL_PRICING, 30),
      ).toBe(EXPECTED_COST_USD);

      const summary = await usage.summary();
      expect(summary).toEqual({
        requests: 1,
        inputTokens: 100,
        outputTokens: 25,
        estimatedCostUsd: EXPECTED_COST_USD,
      });

      const status = await router.status();
      expect(status.providers[0]?.provider).toBe("google-gemini-eu");
      expect(status.providers[0]?.usage).toMatchObject({
        requests: 1,
        inputTokens: 100,
        outputTokens: 25,
        estimatedCostUsd: EXPECTED_COST_USD,
      });

      recording.assertExhausted();
    });

    it("streams end to end preserving the route and reporting finish usage", async () => {
      const recording = createRecordingFetch([
        {
          sse: [
            sseData({ candidates: [{ content: { parts: [{ text: "Hi " }] } }] }),
            sseData({
              candidates: [{ content: { parts: [{ text: "there" }] }, finishReason: "STOP" }],
              usageMetadata: USAGE_METADATA,
            }),
          ],
        },
      ]);
      const router = createRouter({
        env: {},
        providers: [geminiProvider(recording.fetch)],
      });

      const { events, error } = await drain(router.stream({ messages: MESSAGES }));

      expect(error).toBeUndefined();
      expect(events.map((event) => event.type)).toEqual([
        "start",
        "text-delta",
        "text-delta",
        "finish",
      ]);
      expect(events[0]).toMatchObject({
        type: "start",
        route: { provider: GEMINI_PROVIDER_ID, model: MODEL },
      });
      expect(events.at(-1)).toMatchObject({
        type: "finish",
        route: { provider: GEMINI_PROVIDER_ID, model: MODEL },
      });
      expect(events.flatMap((event) => (event.type === "text-delta" ? [event.text] : []))).toEqual([
        "Hi ",
        "there",
      ]);
      const finish = events.at(-1);
      expect(finish).toMatchObject({
        type: "finish",
        reason: "stop",
        usage: {
          inputTokens: 100,
          outputTokens: 25,
          cachedInputTokens: 30,
          reasoningTokens: 5,
        },
      });

      expect(recording.requests).toHaveLength(1);
      expect(recording.requests[0]?.url).toBe(
        `${BASE_URL}/models/${MODEL}:streamGenerateContent?alt=sse`,
      );
      expect(recording.requests[0]?.headers.accept).toBe("text/event-stream");
      expect(recording.requests[0]?.headers["x-goog-api-key"]).toBe(GEMINI_KEY);

      recording.assertExhausted();
    });

    it("preserves default provider id, models/ prefix and signed tool calls across complete and stream", async () => {
      const prefixedModel = `models/${MODEL}`;
      const signedToolPayload = {
        candidates: [
          {
            content: {
              parts: [
                {
                  functionCall: { id: "wire-call-1", name: "lookup", args: { city: "Paris" } },
                  thoughtSignature: "sig-roundtrip-abc",
                },
              ],
            },
            finishReason: "STOP",
          },
        ],
        usageMetadata: USAGE_METADATA,
      };
      const recording = createRecordingFetch([
        { json: signedToolPayload },
        { sse: [sseData(signedToolPayload)] },
      ]);
      const router = pelen({
        env: {},
        providers: [
          gemini({
            defaultModel: prefixedModel,
            apiKey: GEMINI_KEY,
            baseURL: BASE_URL,
            fetch: recording.fetch,
          }),
        ],
      });

      const completion = await router.complete({ messages: MESSAGES });
      expect(completion.route).toEqual({ provider: "gemini", model: prefixedModel });
      expect(completion.finishReason).toBe("tool_calls");
      expect(completion.toolCalls).toEqual([
        {
          id: "wire-call-1",
          name: "lookup",
          arguments: '{"city":"Paris"}',
          providerMetadata: {
            gemini: { wireId: "wire-call-1", thoughtSignature: "sig-roundtrip-abc" },
          },
        },
      ]);
      expect(completion.usage).toEqual({
        inputTokens: 100,
        outputTokens: 25,
        totalTokens: 125,
        cachedInputTokens: 30,
        reasoningTokens: 5,
      });

      const { events, error } = await drain(router.stream({ messages: MESSAGES }));
      expect(error).toBeUndefined();
      expect(events[0]).toMatchObject({
        type: "start",
        route: { provider: "gemini", model: prefixedModel },
      });
      expect(events.find((event) => event.type === "tool-call")).toEqual({
        type: "tool-call",
        toolCall: {
          id: "wire-call-1",
          name: "lookup",
          arguments: '{"city":"Paris"}',
          providerMetadata: {
            gemini: { wireId: "wire-call-1", thoughtSignature: "sig-roundtrip-abc" },
          },
        },
      });
      expect(events.at(-1)).toMatchObject({
        type: "finish",
        route: { provider: "gemini", model: prefixedModel },
        reason: "tool_calls",
      });

      expect(recording.requests).toHaveLength(2);
      expect(recording.requests[0]?.url).toBe(`${BASE_URL}/models/${MODEL}:generateContent`);
      expect(recording.requests[1]?.url).toBe(
        `${BASE_URL}/models/${MODEL}:streamGenerateContent?alt=sse`,
      );
      recording.assertExhausted();
    });
  });

  describe("structured output", () => {
    it("sends a native JSON schema when the model declares jsonSchema support", async () => {
      const models: readonly ModelDefinition[] = [
        { id: MODEL, capabilities: { jsonSchema: true, jsonObject: true } },
      ];
      const recording = createRecordingFetch([{ json: completionJson('{"ok":true}') }]);
      const router = createRouter({
        env: {},
        providers: [geminiProvider(recording.fetch, { models })],
      });

      const structured = await router.completeObject({
        messages: MESSAGES,
        schema: structuredSchema,
      });

      expect(structured.mode).toBe("json_schema");
      expect(structured.value).toEqual({ ok: true });

      const config = geminiBody(recording.requests[0]).generationConfig;
      expect(config?.responseMimeType).toBe("application/json");
      expect(config?.responseJsonSchema).toEqual(structuredSchema.jsonSchema);

      recording.assertExhausted();
    });

    it("falls back to a JSON object response format when jsonSchema is unsupported", async () => {
      const models: readonly ModelDefinition[] = [
        { id: MODEL, capabilities: { jsonSchema: false, jsonObject: true } },
      ];
      const recording = createRecordingFetch([{ json: completionJson('{"ok":true}') }]);
      const router = createRouter({
        env: {},
        providers: [geminiProvider(recording.fetch, { models })],
      });

      const structured = await router.completeObject({
        messages: MESSAGES,
        schema: structuredSchema,
      });

      expect(structured.mode).toBe("json_object");
      expect(structured.value).toEqual({ ok: true });
      const config = geminiBody(recording.requests[0]).generationConfig;
      expect(config?.responseMimeType).toBe("application/json");
      expect(config).not.toHaveProperty("responseJsonSchema");

      recording.assertExhausted();
    });

    it("falls back to prompt-only JSON when neither JSON capability is supported", async () => {
      const models: readonly ModelDefinition[] = [
        { id: MODEL, capabilities: { jsonSchema: false, jsonObject: false } },
      ];
      const recording = createRecordingFetch([{ json: completionJson('{"ok":true}') }]);
      const router = createRouter({
        env: {},
        providers: [geminiProvider(recording.fetch, { models })],
      });

      const structured = await router.completeObject({
        messages: MESSAGES,
        schema: structuredSchema,
      });

      expect(structured.mode).toBe("prompt");
      expect(structured.value).toEqual({ ok: true });
      const body = geminiBody(recording.requests[0]);
      expect(body.generationConfig).toBeUndefined();
      const lastMessage = body.contents?.at(-1);
      expect(lastMessage?.role).toBe("user");
      expect(lastMessage?.parts?.[0]?.text).toContain(
        "Return only valid JSON matching this schema:",
      );

      recording.assertExhausted();
    });

    it("memoizes a rejected mode per route while keeping it available on another route", async () => {
      const routeASeen: string[] = [];
      const routeBSeen: string[] = [];
      const rejecting = callbackTransport(
        {
          complete: async (request) => {
            if (request.request.responseFormat?.type === "json_schema") {
              throw new PelenError("unsupported_capability");
            }
            return { text: '{"ok":true}' };
          },
        },
        routeASeen,
      );
      const accepting = callbackTransport(
        { complete: async () => ({ text: '{"ok":true}' }) },
        routeBSeen,
      );

      const router = createRouter({
        env: {},
        providers: [
          custom({ id: "route-a", defaultModel: "model-a", transport: rejecting }),
          custom({ id: "route-b", defaultModel: "model-b", transport: accepting }),
        ],
      });

      const first = await router.completeObject({
        provider: "route-a",
        messages: MESSAGES,
        schema: structuredSchema,
      });
      expect(first.mode).toBe("json_object");
      expect(routeASeen).toEqual(["json_schema", "json_object"]);

      const second = await router.completeObject({
        provider: "route-a",
        messages: MESSAGES,
        schema: structuredSchema,
      });
      expect(second.mode).toBe("json_object");
      expect(routeASeen).toEqual(["json_schema", "json_object", "json_object"]);

      const other = await router.completeObject({
        provider: "route-b",
        messages: MESSAGES,
        schema: structuredSchema,
      });
      expect(other.mode).toBe("json_schema");
      expect(routeBSeen).toEqual(["json_schema"]);
    });

    it("memoizes rejected json_schema per Gemini route while preserving it on another Gemini model", async () => {
      const events: RouterEvent[] = [];
      const models: readonly ModelDefinition[] = [
        { id: "gemini-3.5-flash", capabilities: { jsonSchema: false, jsonObject: true } },
        { id: MODEL, capabilities: { jsonSchema: true, jsonObject: true } },
      ];
      const recording = createRecordingFetch([
        { json: completionJson('{"ok":true}') },
        { json: completionJson('{"ok":true}') },
        { json: completionJson('{"ok":true}') },
      ]);
      const router = createRouter({
        env: {},
        hooks: {
          onEvent(event) {
            events.push(event);
          },
        },
        providers: [geminiProvider(recording.fetch, { models })],
      });

      const first = await router.completeObject({
        provider: GEMINI_PROVIDER_ID,
        model: "gemini-3.5-flash",
        messages: MESSAGES,
        schema: structuredSchema,
      });
      expect(first.mode).toBe("json_object");
      expect(first.value).toEqual({ ok: true });
      const failuresAfterFirst = events.filter(
        (event) => event.type === "attempt-failed" && event.code === "unsupported_capability",
      );
      expect(failuresAfterFirst).toHaveLength(1);

      events.length = 0;
      const second = await router.completeObject({
        provider: GEMINI_PROVIDER_ID,
        model: "gemini-3.5-flash",
        messages: MESSAGES,
        schema: structuredSchema,
      });
      expect(second.mode).toBe("json_object");
      expect(
        events.filter((event) => event.type === "attempt-start"),
      ).toHaveLength(1);
      expect(
        events.filter((event) => event.type === "attempt-failed"),
      ).toHaveLength(0);

      const otherModel = await router.completeObject({
        provider: GEMINI_PROVIDER_ID,
        model: MODEL,
        messages: MESSAGES,
        schema: structuredSchema,
      });
      expect(otherModel.mode).toBe("json_schema");
      expect(otherModel.value).toEqual({ ok: true });
      expect(
        geminiBody(recording.requests[2]).generationConfig?.responseJsonSchema,
      ).toEqual(structuredSchema.jsonSchema);

      recording.assertExhausted();
    });

    it("does not let unsupported images or tools poison the JSON capability memo", async () => {
      const models: readonly ModelDefinition[] = [
        { id: MODEL, capabilities: { images: false, tools: false, jsonSchema: true } },
      ];
      const recording = createRecordingFetch([{ json: completionJson('{"ok":true}') }]);
      const router = createRouter({
        env: {},
        providers: [geminiProvider(recording.fetch, { models })],
      });

      const imageError = await rejection(
        router.completeObject({
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: "describe" },
                { type: "image", source: { type: "base64", data: "aGk=" }, mediaType: "image/png" },
              ],
            },
          ],
          schema: structuredSchema,
        }),
      );
      expect(imageError.code).toBe("unsupported_capability");

      const toolError = await rejection(
        router.complete({
          messages: MESSAGES,
          tools: [{ name: "echo", inputSchema: { type: "object" } }],
        }),
      );
      expect(toolError.code).toBe("unsupported_capability");
      expect(recording.requests).toHaveLength(0);

      const structured = await router.completeObject({
        messages: MESSAGES,
        schema: structuredSchema,
      });
      expect(structured.mode).toBe("json_schema");
      expect(recording.requests).toHaveLength(1);
      expect(
        geminiBody(recording.requests[0]).generationConfig?.responseJsonSchema,
      ).toEqual(structuredSchema.jsonSchema);

      recording.assertExhausted();
    });

    it("rejects invalid JSON and failed validators as invalid_output", async () => {
      const models: readonly ModelDefinition[] = [
        { id: MODEL, capabilities: { jsonSchema: true } },
      ];
      const recording = createRecordingFetch([
        { json: completionJson("not json at all") },
        { json: completionJson('{"ok":true}') },
      ]);
      const router = createRouter({
        env: {},
        providers: [geminiProvider(recording.fetch, { models })],
      });

      const invalidJson = await rejection(
        router.completeObject({ messages: MESSAGES, schema: structuredSchema }),
      );
      expect(invalidJson.code).toBe("invalid_output");

      const invalidValue = await rejection(
        router.completeObject({
          messages: MESSAGES,
          schema: {
            ...structuredSchema,
            validate() {
              throw new Error("validator rejected");
            },
          },
        }),
      );
      expect(invalidValue.code).toBe("invalid_output");

      recording.assertExhausted();
    });

    it("keeps a generic INVALID_ARGUMENT failure as invalid_request without fallback", async () => {
      const recording = createRecordingFetch([
        { status: 400, json: errorJson(400, { rpcStatus: "INVALID_ARGUMENT" }) },
        {
          status: 400,
          json: {
            error: {
              code: 400,
              status: "INVALID_ARGUMENT",
              message: "responseJsonSchema is not supported by this model",
            },
          },
        },
      ]);
      const secondary = fakeTransport({ completions: [{ text: "unused" }] });
      const router = createRouter({
        env: {},
        providers: [
          geminiProvider(recording.fetch),
          custom({ id: "secondary", defaultModel: "secondary-default", transport: secondary }),
        ],
      });

      const plain = await rejection(router.complete({ messages: MESSAGES }));
      expect(plain.code).toBe("invalid_request");

      const structured = await rejection(
        router.completeObject({ messages: MESSAGES, schema: structuredSchema }),
      );
      expect(structured.code).toBe("invalid_request");
      expect(recording.requests).toHaveLength(2);
      expect(secondary.completionRequests).toHaveLength(0);
      recording.assertExhausted();
    });
  });

  describe("ADR-0002 fallback, cooldowns and stream cutoff", () => {
    it("honors a RetryInfo retryDelay as a cooldown and resumes the provider afterwards", async () => {
      const clock = testClock();
      const events: RouterEvent[] = [];
      const recording = createRecordingFetch([
        { status: 429, json: errorJson(429, { rpcStatus: "RESOURCE_EXHAUSTED", retryDelay: "12.5s" }) },
        { json: completionJson("gemini resumed") },
      ]);
      const secondary = fakeTransport({ completions: [{ text: "secondary" }, { text: "secondary" }] });
      const router = createRouter({
        clock,
        env: {},
        hooks: {
          onEvent(event) {
            events.push(event);
          },
        },
        providers: [
          geminiProvider(recording.fetch),
          custom({ id: "secondary", defaultModel: "secondary-default", transport: secondary }),
        ],
      });

      const first = await router.complete({ messages: MESSAGES });
      expect(first.route.provider).toBe("secondary");
      expect(first.text).toBe("secondary");

      const status = await router.status();
      const cooldown = status.providers[0]?.cooldowns[0];
      expect(cooldown?.provider).toBe(GEMINI_PROVIDER_ID);
      expect(cooldown?.reason).toBe("rate_limited");
      expect(cooldown?.until).toBe(clock.now() + 12_500);

      const second = await router.complete({ messages: MESSAGES });
      expect(second.route.provider).toBe("secondary");
      expect(secondary.completionRequests).toHaveLength(2);
      expect(events).toContainEqual({
        type: "route-skipped",
        route: { provider: GEMINI_PROVIDER_ID, model: MODEL },
        reason: "cooldown",
      });

      clock.advance(12_500);
      const third = await router.complete({ messages: MESSAGES });
      expect(third.route).toEqual({ provider: GEMINI_PROVIDER_ID, model: MODEL });
      expect(third.text).toBe("gemini resumed");
      expect(secondary.completionRequests).toHaveLength(2);

      recording.assertExhausted();
    });

    it("caps oversized RetryInfo retryDelay cooldowns at 24 hours", async () => {
      const clock = testClock();
      const TWENTY_FOUR_HOURS_MS = 86_400_000;
      const recording = createRecordingFetch([
        {
          status: 429,
          json: errorJson(429, { rpcStatus: "RESOURCE_EXHAUSTED", retryDelay: "999999s" }),
        },
        { json: completionJson("gemini resumed after 24h") },
      ]);
      const secondary = fakeTransport({
        completions: [{ text: "secondary-1" }, { text: "secondary-2" }],
      });
      const router = createRouter({
        clock,
        env: {},
        policy: { maxCooldownMs: TWENTY_FOUR_HOURS_MS * 2 },
        providers: [
          geminiProvider(recording.fetch),
          custom({ id: "secondary", defaultModel: "secondary-default", transport: secondary }),
        ],
      });

      const first = await router.complete({ messages: MESSAGES });
      expect(first.route.provider).toBe("secondary");

      const status = await router.status();
      const cooldown = status.providers[0]?.cooldowns[0];
      expect(cooldown?.until).toBe(clock.now() + TWENTY_FOUR_HOURS_MS);

      clock.advance(TWENTY_FOUR_HOURS_MS - 1);
      const stillCooling = await router.complete({ messages: MESSAGES });
      expect(stillCooling.route.provider).toBe("secondary");

      clock.advance(1);
      const resumed = await router.complete({ messages: MESSAGES });
      expect(resumed.route).toEqual({ provider: GEMINI_PROVIDER_ID, model: MODEL });
      expect(resumed.text).toBe("gemini resumed after 24h");
      recording.assertExhausted();
    });

    it("falls back on a 503 provider_unavailable response", async () => {
      const recording = createRecordingFetch([
        { status: 503, json: errorJson(503, { rpcStatus: "UNAVAILABLE" }) },
      ]);
      const secondary = fakeTransport({ completions: [{ text: "secondary" }] });
      const router = createRouter({
        env: {},
        providers: [
          geminiProvider(recording.fetch),
          custom({ id: "secondary", defaultModel: "secondary-default", transport: secondary }),
        ],
      });

      const completion = await router.complete({ messages: MESSAGES });

      expect(completion.route.provider).toBe("secondary");
      expect(secondary.completionRequests).toHaveLength(1);
      recording.assertExhausted();
    });

    it("falls back on a 504 deadline response without setting a cooldown", async () => {
      const recording = createRecordingFetch([
        { status: 504, json: errorJson(504, { rpcStatus: "DEADLINE_EXCEEDED" }) },
      ]);
      const secondary = fakeTransport({ completions: [{ text: "secondary" }] });
      const router = createRouter({
        env: {},
        providers: [
          geminiProvider(recording.fetch),
          custom({ id: "secondary", defaultModel: "secondary-default", transport: secondary }),
        ],
      });

      const completion = await router.complete({ messages: MESSAGES });
      expect(completion.route.provider).toBe("secondary");

      const status = await router.status();
      expect(status.providers[0]?.cooldowns).toEqual([]);
      recording.assertExhausted();
    });

    it("reports an API_KEY_INVALID ErrorInfo as auth without falling back", async () => {
      const recording = createRecordingFetch([
        {
          status: 400,
          json: errorJson(400, { rpcStatus: "INVALID_ARGUMENT", reason: "API_KEY_INVALID" }),
        },
      ]);
      const secondary = fakeTransport({ completions: [{ text: "unused" }] });
      const router = createRouter({
        env: {},
        providers: [
          geminiProvider(recording.fetch),
          custom({ id: "secondary", defaultModel: "secondary-default", transport: secondary }),
        ],
      });

      const error = await rejection(router.complete({ messages: MESSAGES }));

      expect(error.code).toBe("auth");
      expect(secondary.completionRequests).toHaveLength(0);
      recording.assertExhausted();
    });

    it("names every Gemini credential source when a pinned request has no key", async () => {
      const recording = createRecordingFetch([]);
      const router = createRouter({
        env: {},
        providers: [geminiProvider(recording.fetch, { apiKey: undefined, env: {} })],
      });

      const error = await rejection(
        router.complete({ provider: GEMINI_PROVIDER_ID, messages: MESSAGES }),
      );

      expect(error.code).toBe("auth");
      expect(error.route?.provider).toBe(GEMINI_PROVIDER_ID);
      expect(error.hint).toContain("apiKey");
      expect(error.hint).toContain("GEMINI_API_KEY");
      expect(error.hint).toContain("GOOGLE_API_KEY");
      expect(error.hint).toContain("credentialSource");
      expect(recording.requests).toHaveLength(0);
    });

    it("skips an unconfigured Gemini provider cleanly on an unpinned request", async () => {
      const recording = createRecordingFetch([]);
      const events: RouterEvent[] = [];
      const secondary = fakeTransport({ completions: [{ text: "secondary" }] });
      const router = createRouter({
        env: {},
        hooks: {
          onEvent(event) {
            events.push(event);
          },
        },
        providers: [
          geminiProvider(recording.fetch, { apiKey: undefined, env: {} }),
          custom({ id: "secondary", defaultModel: "secondary-default", transport: secondary }),
        ],
      });

      const completion = await router.complete({ messages: MESSAGES });

      expect(completion.route.provider).toBe("secondary");
      expect(events).toContainEqual({
        type: "route-skipped",
        route: { provider: GEMINI_PROVIDER_ID, model: MODEL },
        reason: "unconfigured",
      });
      expect(recording.requests).toHaveLength(0);
    });

    it("falls back when the first SSE frame is an error before any output", async () => {
      const recording = createRecordingFetch([
        { sse: [sseData(errorJson(503, { rpcStatus: "UNAVAILABLE" }))] },
      ]);
      const secondary = fakeTransport({
        streamScripts: [
          [
            { type: "start" },
            { type: "text-delta", text: "secondary stream" },
            { type: "finish", reason: "stop" },
          ],
        ],
      });
      const router = createRouter({
        env: {},
        providers: [
          geminiProvider(recording.fetch),
          custom({ id: "secondary", defaultModel: "secondary-default", transport: secondary }),
        ],
      });

      const { events, error } = await drain(router.stream({ messages: MESSAGES }));

      expect(error).toBeUndefined();
      expect(events.some((event) => event.type === "start" && event.route.provider === GEMINI_PROVIDER_ID))
        .toBe(false);
      expect(events.flatMap((event) => (event.type === "text-delta" ? [event.text] : []))).toEqual([
        "secondary stream",
      ]);
      expect(secondary.streamRequests).toHaveLength(1);
      recording.assertExhausted();
    });

    it("cuts a stream after output and never calls the secondary route", async () => {
      const recording = createRecordingFetch([
        {
          sse: [
            sseData({ candidates: [{ content: { parts: [{ text: "partial" }] } }] }),
            sseData(errorJson(503, { rpcStatus: "UNAVAILABLE" })),
          ],
        },
      ]);
      const secondary = fakeTransport({
        streamScripts: [
          [
            { type: "start" },
            { type: "text-delta", text: "unused" },
            { type: "finish", reason: "stop" },
          ],
        ],
      });
      const router = createRouter({
        env: {},
        providers: [
          geminiProvider(recording.fetch),
          custom({ id: "secondary", defaultModel: "secondary-default", transport: secondary }),
        ],
      });

      const { events, error } = await drain(router.stream({ messages: MESSAGES }));

      expect(error?.code).toBe("provider_unavailable");
      expect(events.map((event) => event.type)).toEqual(["start", "text-delta"]);
      expect(events.some((event) => event.type === "finish")).toBe(false);
      expect(secondary.streamRequests).toHaveLength(0);
      recording.assertExhausted();
    });

    it("aborts without falling back when the caller aborts the request", async () => {
      const recording = createRecordingFetch([{ pending: true }]);
      const secondary = fakeTransport({ completions: [{ text: "unused" }] });
      const router = createRouter({
        env: {},
        providers: [
          geminiProvider(recording.fetch),
          custom({ id: "secondary", defaultModel: "secondary-default", transport: secondary }),
        ],
      });
      const controller = new AbortController();

      const pending = router.complete({ messages: MESSAGES, signal: controller.signal });
      await recording.waitForRequests(1);
      controller.abort();

      const error = await rejection(pending);

      expect(error.code).toBe("aborted");
      expect(secondary.completionRequests).toHaveLength(0);
      recording.assertExhausted();
    });
  });

  describe("AI settings, discovery and status", () => {
    it("probes Gemini health through GET /models?pageSize=1", async () => {
      const recording = createRecordingFetch([{ json: { models: [] } }]);
      const router = createRouter({
        env: {},
        providers: [geminiProvider(recording.fetch)],
      });

      const status = await router.status({ probe: true });

      expect(status.providers).toHaveLength(1);
      expect(status.providers[0]).toMatchObject({
        provider: GEMINI_PROVIDER_ID,
        configured: true,
        defaultModel: MODEL,
        health: "ready",
        cooldowns: [],
      });
      expect(recording.requests).toHaveLength(1);
      expect(recording.requests[0]?.method).toBe("GET");
      expect(recording.requests[0]?.url).toBe(`${BASE_URL}/models?pageSize=1`);
      expect(recording.requests[0]?.headers["x-goog-api-key"]).toBe(GEMINI_KEY);

      const configuredOnly = await router.status();
      expect(configuredOnly.providers[0]?.configured).toBe(true);
      expect(configuredOnly.providers[0]?.health).toBe("unknown");
      expect(recording.requests).toHaveLength(1);
      recording.assertExhausted();
    });

    it("lists eligible Gemini models with configured names and capabilities, caching until refresh", async () => {
      const models: readonly ModelDefinition[] = [
        {
          id: MODEL,
          name: "Hydrogen Config",
          capabilities: { jsonSchema: true, images: true },
        },
      ];
      const livePayload = {
        models: [
          {
            name: `models/${MODEL}`,
            displayName: "Gemini 4 Hydrogen (live)",
            supportedGenerationMethods: ["generateContent"],
          },
          {
            name: "models/gemini-4-carbon",
            displayName: "Gemini 4 Carbon (live)",
            supportedGenerationMethods: ["generateContent"],
          },
          {
            name: "models/text-embedding-999",
            supportedGenerationMethods: ["embedContent"],
          },
        ],
      };
      const recording = createRecordingFetch([{ json: livePayload }, { json: livePayload }]);
      const router = createRouter({
        env: {},
        providers: [geminiProvider(recording.fetch, { models })],
      });

      const settings = router.ladderSettings;
      if (settings === undefined) throw new Error("expected ladder settings");

      const first = await settings.listProviderModels(GEMINI_PROVIDER_ID);

      expect(first.provider).toBe(GEMINI_PROVIDER_ID);
      expect(first.issues).toEqual([]);
      expect(first.checkedAt).toEqual(expect.any(String));
      expect(first.models.map((model) => model.id).sort()).toEqual([
        "gemini-4-carbon",
        MODEL,
      ]);
      const hydrogen = first.models.find((model) => model.id === MODEL);
      expect(hydrogen).toMatchObject({
        provider: GEMINI_PROVIDER_ID,
        id: MODEL,
        allowed: true,
        protocol: "google-gemini",
        source: "live",
        name: "Hydrogen Config",
        capabilities: { jsonSchema: true, images: true },
      });
      const carbon = first.models.find((model) => model.id === "gemini-4-carbon");
      expect(carbon).toMatchObject({
        protocol: "google-gemini",
        source: "live",
        name: "Gemini 4 Carbon (live)",
      });

      expect(recording.requests).toHaveLength(1);
      expect(recording.requests[0]?.url).toBe(`${BASE_URL}/models`);

      const cached = await settings.listProviderModels(GEMINI_PROVIDER_ID);
      expect(cached.models.map((model) => model.id).sort()).toEqual(
        first.models.map((model) => model.id).sort(),
      );
      expect(recording.requests).toHaveLength(1);

      const refreshed = await settings.listProviderModels(GEMINI_PROVIDER_ID, {
        refresh: true,
      });
      expect(refreshed.models.map((model) => model.id).sort()).toEqual(
        first.models.map((model) => model.id).sort(),
      );
      expect(recording.requests).toHaveLength(2);

      recording.assertExhausted();
    });

    it("reflects a saved ladder override on a discovered Gemini model and routes with it", async () => {
      const livePayload = {
        models: [
          {
            name: "models/gemini-4-carbon",
            displayName: "Gemini 4 Carbon (live)",
            supportedGenerationMethods: ["generateContent"],
          },
        ],
      };
      const recording = createRecordingFetch([
        { json: livePayload },
        { json: completionJson("carbon ok") },
      ]);
      const router = createRouter({
        env: {},
        providers: [geminiProvider(recording.fetch)],
      });
      const service = createAiSettingsService({
        router,
        ladderStore: memoryLadderStore(),
      });

      const before = await service.get(undefined);
      expect(before.providers.find((provider) => provider.id === GEMINI_PROVIDER_ID)).toMatchObject({
        id: GEMINI_PROVIDER_ID,
        state: "ready",
      });
      expect(
        before.catalog.some(
          (model) => model.provider === GEMINI_PROVIDER_ID && model.model === MODEL,
        ),
      ).toBe(true);

      const ladder = service.ladder;
      if (ladder === undefined) throw new Error("expected ladder operations");

      const discovered = await ladder.models(undefined, GEMINI_PROVIDER_ID);
      expect(discovered.provider).toBe(GEMINI_PROVIDER_ID);
      expect(discovered.models.map((model) => model.model)).toContain("gemini-4-carbon");
      expect(discovered.models.every((model) => model.source === "live")).toBe(true);

      const saved = await ladder.save(undefined, {
        expectedRevision: "0",
        routes: [{ provider: GEMINI_PROVIDER_ID, model: "gemini-4-carbon" }],
      });
      expect(saved.effective).toEqual({ provider: GEMINI_PROVIDER_ID, model: "gemini-4-carbon" });
      expect(saved.ladderSettings?.saved).toEqual([
        { provider: GEMINI_PROVIDER_ID, model: "gemini-4-carbon" },
      ]);

      const after = await service.get(undefined);
      expect(after.effective).toEqual({ provider: GEMINI_PROVIDER_ID, model: "gemini-4-carbon" });
      expect(after.ladderSettings?.saved).toEqual([
        { provider: GEMINI_PROVIDER_ID, model: "gemini-4-carbon" },
      ]);

      const routing = await ladder.resolveRouting(undefined);
      expect(routing).toEqual({
        ladder: [{ provider: GEMINI_PROVIDER_ID, model: "gemini-4-carbon" }],
      });
      if (routing.ladder === undefined) throw new Error("expected a resolved ladder");

      const completion = await router.complete({ ladder: routing.ladder, messages: MESSAGES });
      expect(completion.route).toEqual({ provider: GEMINI_PROVIDER_ID, model: "gemini-4-carbon" });
      expect(completion.text).toBe("carbon ok");
      expect(recording.requests.at(-1)?.url).toBe(
        `${BASE_URL}/models/gemini-4-carbon:generateContent`,
      );

      recording.assertExhausted();
    });
  });

  describe("testing kit and chat turns", () => {
    it("drives a scripted Gemini provider through runChatTurn with an Attempt Trace", async () => {
      const t = createTestRouter({
        providers: [
          scriptedProvider("gemini", [reply.text("from scripted gemini")], {
            defaultModel: MODEL,
          }),
        ],
      });

      const turn = await runChatTurn({ router: t.router, heartbeatMs: 0 }, {
        message: { content: "hi" },
      });

      expect(turn.status).toBe(200);
      expect(turn.text).toBe("from scripted gemini");
      expect(turn.done).toBeDefined();

      const trace = t.trace.last();
      expect(trace.status).toBe("succeeded");
      expectRoutes(trace).toHaveSucceededOn(`gemini/${MODEL}`);
      expect(t.provider("gemini").calls[0]?.route).toEqual({
        provider: "gemini",
        model: MODEL,
      });
      t.verify();
    });

    it("streams a native Gemini chat turn through runChatTurn", async () => {
      const recording = createRecordingFetch([
        {
          sse: [
            sseData({ candidates: [{ content: { parts: [{ text: "Gemini " }] } }] }),
            sseData({
              candidates: [
                { content: { parts: [{ text: "chat says hi" }] }, finishReason: "STOP" },
              ],
            }),
          ],
        },
      ]);
      const router = createRouter({
        env: {},
        providers: [geminiProvider(recording.fetch)],
      });

      const turn = await runChatTurn({ router, heartbeatMs: 0 }, { message: { content: "hi" } });

      expect(turn.status).toBe(200);
      expect(turn.text).toBe("Gemini chat says hi");
      expect(turn.done).toBeDefined();
      expect(turn.error).toBeUndefined();

      expect(recording.requests).toHaveLength(1);
      const request = recording.requests[0];
      expect(request?.url).toBe(`${BASE_URL}/models/${MODEL}:streamGenerateContent?alt=sse`);
      expect(request?.headers["x-goog-api-key"]).toBe(GEMINI_KEY);
      expect(geminiBody(request).contents).toEqual([
        { role: "user", parts: [{ text: "hi" }] },
      ]);

      recording.assertExhausted();
    });

    it("replays a signed Gemini tool call in the tool round of a chat turn", async () => {
      const recording = createRecordingFetch([
        {
          sse: [
            sseData({
              candidates: [
                {
                  content: {
                    parts: [
                      {
                        functionCall: { name: "echo", args: { value: "signed" } },
                        thoughtSignature: "sig-canary-123",
                      },
                    ],
                  },
                  finishReason: "STOP",
                },
              ],
            }),
          ],
        },
        {
          sse: [
            sseData({
              candidates: [
                { content: { parts: [{ text: "tool ok" }] }, finishReason: "STOP" },
              ],
            }),
          ],
        },
      ]);
      const router = createRouter({
        env: {},
        providers: [geminiProvider(recording.fetch)],
      });
      const echoTool = {
        name: "echo",
        description: "Echo the request.",
        parameters: {
          type: "object",
          properties: { value: { type: "string" } },
        },
        execute: async (args: unknown) => ({ ok: true, args }),
      };

      const turn = await runChatTurn(
        { router, tools: [echoTool], heartbeatMs: 0 },
        { message: { content: "use the tool" } },
      );

      expect(turn.status).toBe(200);
      expect(turn.text).toBe("tool ok");
      expect(turn.done).toBeDefined();

      expect(recording.requests).toHaveLength(2);
      const firstParts = partsOf(geminiBody(recording.requests[0]));
      expect(firstParts.some((part) => part.thoughtSignature !== undefined)).toBe(false);

      const replayBody = geminiBody(recording.requests[1]);
      const replayParts = partsOf(replayBody);
      const callPart = replayParts.find((part) => part.functionCall !== undefined);
      expect(callPart?.thoughtSignature).toBe("sig-canary-123");
      expect(callPart?.functionCall?.name).toBe("echo");

      const responsePart = replayParts.find((part) => part.functionResponse !== undefined);
      expect(responsePart?.functionResponse?.name).toBe("echo");
      expect(responsePart?.functionResponse?.response).toMatchObject({ ok: true });

      const clientOutput = JSON.stringify({ events: turn.events, done: turn.done });
      expect(clientOutput).not.toContain("sig-canary-123");
      expect(clientOutput).not.toContain("thoughtSignature");
      expect(clientOutput).not.toContain("providerMetadata");

      recording.assertExhausted();
    });
  });
});
