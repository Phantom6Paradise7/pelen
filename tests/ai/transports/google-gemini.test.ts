import { describe, expect, it, vi } from "vitest";

import { PelenError } from "../../../src/ai/errors.js";
import { GoogleGeminiTransport } from "../../../src/ai/transports/google-gemini.js";
import type { ProviderRateLimits } from "../../../src/ai/transports/rate-limits.js";
import type {
  CompletionRequest,
  ModelDefinition,
  Route,
  StreamEvent,
  ToolCall,
  ToolDefinition,
  TransportRequest,
} from "../../../src/ai/types.js";

const API_KEY = "synthetic-gemini-key-1234";
const BASE_URL = "https://gemini.invalid/v1beta";
const MODEL = "gemini-4-hydrogen";

const route: Route = { provider: "google", model: MODEL };

const weatherTool: ToolDefinition = {
  name: "weather",
  description: "Get the weather",
  inputSchema: {
    type: "object",
    properties: { city: { type: "string" } },
    required: ["city"],
  },
};

interface RecordedRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body: unknown;
  readonly rawBody: string | undefined;
  readonly redirect: RequestRedirect | undefined;
  readonly signal: AbortSignal | null | undefined;
}

type StubEntry =
  | (() => Response | Promise<Response>)
  | { networkError: string }
  | { pending: true };

interface FetchStub {
  readonly fetch: typeof globalThis.fetch;
  readonly requests: RecordedRequest[];
  assertExhausted(): void;
  waitForRequests(count: number): Promise<void>;
}

function stubFetch(entries: readonly StubEntry[]): FetchStub {
  const queue = [...entries];
  const requests: RecordedRequest[] = [];

  const fetchImpl: typeof globalThis.fetch = async (input, init) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const headers = new Headers(
      init?.headers ?? (input instanceof Request ? input.headers : undefined),
    );
    const rawBody = typeof init?.body === "string" ? init.body : undefined;
    let parsedBody: unknown;
    if (rawBody !== undefined) {
      try {
        parsedBody = JSON.parse(rawBody) as unknown;
      } catch {
        parsedBody = rawBody;
      }
    }

    requests.push({
      url,
      method: (init?.method ?? "GET").toUpperCase(),
      headers: Object.fromEntries(headers.entries()),
      body: parsedBody,
      rawBody,
      redirect: init?.redirect,
      signal: init?.signal,
    });

    const entry = queue.shift();
    if (entry === undefined) {
      throw new Error(`unexpected fetch: ${url}`);
    }
    if (typeof entry === "function") {
      return entry();
    }
    if ("networkError" in entry) {
      throw new TypeError(entry.networkError);
    }
    return new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      const abort = (): void => {
        reject(new DOMException("The operation was aborted.", "AbortError"));
      };
      if (signal?.aborted === true) {
        abort();
        return;
      }
      signal?.addEventListener("abort", abort, { once: true });
    });
  };

  return {
    fetch: fetchImpl,
    requests,
    assertExhausted(): void {
      if (queue.length > 0) {
        throw new Error(`${queue.length} queued stub responses were never consumed`);
      }
    },
    async waitForRequests(count: number): Promise<void> {
      for (let attempt = 0; attempt < 1_000; attempt += 1) {
        if (requests.length >= count) {
          return;
        }
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 0);
        });
      }
      throw new Error(`timed out waiting for ${count} fetch request(s); saw ${requests.length}`);
    },
  };
}

interface SetupOptions {
  apiKey?: string;
  baseURL?: string;
  headers?: HeadersInit;
  models?: readonly ModelDefinition[];
  onRateLimits?: (rateLimits: ProviderRateLimits) => void;
}

function setup(
  entries: readonly StubEntry[],
  options: SetupOptions = {},
): { transport: GoogleGeminiTransport; stub: FetchStub } {
  const stub = stubFetch(entries);
  const transport = new GoogleGeminiTransport({
    apiKey: options.apiKey ?? API_KEY,
    baseURL: options.baseURL ?? BASE_URL,
    fetch: stub.fetch,
    ...(options.headers !== undefined ? { headers: options.headers } : {}),
    ...(options.models !== undefined ? { models: options.models } : {}),
    ...(options.onRateLimits !== undefined ? { onRateLimits: options.onRateLimits } : {}),
  });
  return { transport, stub };
}

const encoder = new TextEncoder();

function jsonEntry(
  payload: unknown,
  options: { status?: number; headers?: Record<string, string> } = {},
): StubEntry {
  return () =>
    new Response(JSON.stringify(payload), {
      status: options.status ?? 200,
      headers: { "content-type": "application/json", ...options.headers },
    });
}

function textEntry(
  body: string,
  options: { status?: number; headers?: Record<string, string> } = {},
): StubEntry {
  return () =>
    new Response(body, {
      status: options.status ?? 200,
      headers: options.headers,
    });
}

function sseEntry(frames: readonly unknown[]): StubEntry {
  return textEntry(
    frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

function rawSseEntry(chunks: readonly string[]): StubEntry {
  return textEntry(chunks.join(""), { headers: { "content-type": "text/event-stream" } });
}

function byteSseEntry(chunks: readonly Uint8Array[], cancel: () => void): StubEntry {
  return () =>
    new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          for (const chunk of chunks) {
            controller.enqueue(chunk);
          }
          controller.close();
        },
        cancel,
      }),
      { status: 200, headers: { "content-type": "text/event-stream" } },
    );
}

interface CancellableStream {
  entry: StubEntry;
  cancel: ReturnType<typeof vi.fn>;
}

function cancellable(
  options: { status?: number; headers?: Record<string, string>; body?: string } = {},
): CancellableStream {
  const cancel = vi.fn();
  const status = options.status ?? 200;
  const entry: StubEntry = () =>
    new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          if (options.body !== undefined) {
            controller.enqueue(encoder.encode(options.body));
          }
        },
        cancel,
      }),
      { status, headers: options.headers },
    );
  return { entry, cancel };
}

function openStreamEntry(cancel: () => void, body: string): StubEntry {
  return () =>
    new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(body));
        },
        cancel,
      }),
      { status: 200, headers: { "content-type": "text/event-stream" } },
    );
}

function pendingBodyEntry(cancel: () => void): StubEntry {
  return () =>
    new Response(
      new ReadableStream<Uint8Array>({
        start() {
          // Never produces data; the consumer aborts.
        },
        cancel,
      }),
      { status: 200, headers: { "content-type": "text/event-stream" } },
    );
}

function opaqueRedirectEntry(cancel: () => void): StubEntry {
  return () => {
    const body = new ReadableStream<Uint8Array>({
      start() {
        // Never produces data.
      },
      cancel,
    });
    const double = {
      type: "opaqueredirect",
      status: 0,
      ok: false,
      redirected: false,
      statusText: "",
      url: "",
      headers: new Headers(),
      body,
      bodyUsed: false,
    };
    return double as unknown as Response;
  };
}

function requestFor(
  request: CompletionRequest,
  options: { route?: Route; signal?: AbortSignal; headers?: Record<string, string> } = {},
): TransportRequest {
  return {
    route: options.route ?? route,
    request,
    signal: options.signal ?? new AbortController().signal,
    headers: options.headers ?? {},
  };
}

function requestAt(stub: FetchStub, index: number): RecordedRequest {
  const request = stub.requests[index];
  if (request === undefined) {
    throw new Error(`missing recorded request at index ${index}`);
  }
  return request;
}

function bodyOf(request: RecordedRequest): Record<string, unknown> {
  if (typeof request.body !== "object" || request.body === null) {
    throw new Error(`request body was not a JSON object: ${request.rawBody ?? "<empty>"}`);
  }
  return request.body as Record<string, unknown>;
}

function pathOf(request: RecordedRequest): string {
  return new URL(request.url).pathname;
}

function searchOf(request: RecordedRequest): URLSearchParams {
  return new URL(request.url).searchParams;
}

async function collect(stream: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> {
  const events: StreamEvent[] = [];
  for await (const event of stream) {
    events.push(event);
  }
  return events;
}

async function drain(
  stream: AsyncIterable<StreamEvent>,
): Promise<{ collected: StreamEvent[]; error: unknown }> {
  const collected: StreamEvent[] = [];
  try {
    for await (const event of stream) {
      collected.push(event);
    }
    return { collected, error: undefined };
  } catch (error) {
    return { collected, error };
  }
}

function textOf(events: readonly StreamEvent[]): string {
  return events.flatMap((event) => (event.type === "text-delta" ? [event.text] : [])).join("");
}

function reasoningOf(events: readonly StreamEvent[]): string {
  return events
    .flatMap((event) => (event.type === "reasoning-delta" ? [event.text] : []))
    .join("");
}

function toolCallsOf(events: readonly StreamEvent[]): readonly ToolCall[] {
  return events.flatMap((event) => (event.type === "tool-call" ? [event.toolCall] : []));
}

function toolDeltasOf(
  events: readonly StreamEvent[],
): readonly Extract<StreamEvent, { type: "tool-call-delta" }>[] {
  return events.filter(
    (event): event is Extract<StreamEvent, { type: "tool-call-delta" }> =>
      event.type === "tool-call-delta",
  );
}

function finishesOf(events: readonly StreamEvent[]): readonly Extract<StreamEvent, { type: "finish" }>[] {
  return events.filter(
    (event): event is Extract<StreamEvent, { type: "finish" }> => event.type === "finish",
  );
}

function startsOf(events: readonly StreamEvent[]): readonly Extract<StreamEvent, { type: "start" }>[] {
  return events.filter(
    (event): event is Extract<StreamEvent, { type: "start" }> => event.type === "start",
  );
}

function codeOf(error: unknown): string | undefined {
  return error instanceof PelenError ? error.code : undefined;
}

const basicCompletion = {
  candidates: [
    { content: { parts: [{ text: "Hello" }] }, finishReason: "STOP" },
  ],
  usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 2 },
};

describe("GoogleGeminiTransport HTTP operations", () => {
  it("POSTs complete to :generateContent with a manual redirect and the Google key header", async () => {
    const { transport, stub } = setup([jsonEntry(basicCompletion)]);
    const result = await transport.complete(
      requestFor({ messages: [{ role: "user", content: "Hello" }], maxTokens: 64 }),
    );

    expect(stub.requests).toHaveLength(1);
    const sent = requestAt(stub, 0);
    expect(sent.method).toBe("POST");
    expect(sent.url).toBe(`${BASE_URL}/models/${MODEL}:generateContent`);
    expect(pathOf(sent)).toBe(`/v1beta/models/${MODEL}:generateContent`);
    expect(sent.redirect).toBe("manual");
    expect(sent.headers["x-goog-api-key"]).toBe(API_KEY);
    expect(sent.headers["content-type"]).toBe("application/json");
    expect(sent.headers["accept"]).toBe("application/json");

    const body = bodyOf(sent);
    expect(body.model).toBeUndefined();
    expect(body.contents).toEqual([{ role: "user", parts: [{ text: "Hello" }] }]);
    expect(body.generationConfig).toEqual({ maxOutputTokens: 64 });

    expect(result.route).toEqual(route);
    expect(result.text).toBe("Hello");
    expect(result.finishReason).toBe("stop");
    expect(result.usage).toEqual({ inputTokens: 3, outputTokens: 2, totalTokens: 5 });
    stub.assertExhausted();
  });

  it("streams from :streamGenerateContent with alt=sse and no stream flag in the body", async () => {
    const { transport, stub } = setup([sseEntry([{ candidates: [{ content: { parts: [{ text: "Hi" }] }, finishReason: "STOP" }] }])]);
    await collect(transport.stream(requestFor({ messages: [{ role: "user", content: "Hi" }] })));

    const sent = requestAt(stub, 0);
    expect(sent.method).toBe("POST");
    expect(pathOf(sent)).toBe(`/v1beta/models/${MODEL}:streamGenerateContent`);
    expect(searchOf(sent).get("alt")).toBe("sse");
    expect(sent.url).toBe(`${BASE_URL}/models/${MODEL}:streamGenerateContent?alt=sse`);
    expect(sent.redirect).toBe("manual");
    expect(sent.headers["accept"]).toBe("text/event-stream");
    expect(sent.headers["content-type"]).toBe("application/json");
    expect(bodyOf(sent).stream).toBeUndefined();
    stub.assertExhausted();
  });

  it("invokes default globalThis.fetch with globalThis as this and custom options.fetch with undefined this", async () => {
    const originalFetch = globalThis.fetch;
    const defaultReceivers: unknown[] = [];
    const defaultFetch = function (this: unknown): Promise<Response> {
      defaultReceivers.push(this);
      return Promise.resolve(
        new Response(JSON.stringify(basicCompletion), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    };

    try {
      globalThis.fetch = defaultFetch as typeof globalThis.fetch;
      const defaultTransport = new GoogleGeminiTransport({
        apiKey: API_KEY,
        baseURL: BASE_URL,
      });
      await defaultTransport.complete(
        requestFor({ messages: [{ role: "user", content: "Hello" }] }),
      );
      expect(defaultReceivers).toHaveLength(1);
      expect(defaultReceivers[0]).toBe(globalThis);
    } finally {
      globalThis.fetch = originalFetch;
    }

    const customReceivers: unknown[] = [];
    const customFetch = function (this: unknown): Promise<Response> {
      customReceivers.push(this);
      return Promise.resolve(
        new Response(JSON.stringify(basicCompletion), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    };
    const customTransport = new GoogleGeminiTransport({
      apiKey: API_KEY,
      baseURL: BASE_URL,
      fetch: customFetch as typeof globalThis.fetch,
    });
    await customTransport.complete(
      requestFor({ messages: [{ role: "user", content: "Hello" }] }),
    );
    expect(customReceivers).toHaveLength(1);
    expect(customReceivers[0]).toBeUndefined();
    expect(customReceivers[0]).not.toBe(customTransport);
  });

  it("rejects circular or non-serializable tool schemas with invalid_request before fetch", async () => {
    const circularSchema: Record<string, unknown> = { type: "object", properties: {} };
    circularSchema.self = circularSchema;
    const circularTool: ToolDefinition = {
      name: "broken",
      inputSchema: circularSchema,
    };

    const { transport, stub } = setup([jsonEntry(basicCompletion)]);
    const completeError = await transport
      .complete(
        requestFor({
          messages: [{ role: "user", content: "hi" }],
          tools: [circularTool],
        }),
      )
      .catch((caught: unknown) => caught);
    expect(codeOf(completeError)).toBe("invalid_request");
    expect(stub.requests).toHaveLength(0);

    const { error: streamError } = await drain(
      transport.stream(
        requestFor({
          messages: [{ role: "user", content: "hi" }],
          tools: [circularTool],
        }),
      ),
    );
    expect(codeOf(streamError)).toBe("invalid_request");
    expect(stub.requests).toHaveLength(0);
  });

  it("passes the attempt signal to every request", async () => {
    const { transport, stub } = setup([jsonEntry(basicCompletion)]);
    const controller = new AbortController();
    await transport.complete(
      requestFor({ messages: [{ role: "user", content: "Hello" }] }, { signal: controller.signal }),
    );
    expect(requestAt(stub, 0).signal).toBe(controller.signal);
  });

  it("strips blocked headers, keeps benign ones, and lets request values win", async () => {
    const transportHeaders = {
      authorization: "Bearer leak",
      "x-api-key": "leak",
      "api-key": "leak",
      "x-goog-api-key": "leak",
      "x-opencode-session": "leak",
      "anthropic-version": "2023-06-01",
      "x-benign": "transport",
      "x-shared": "transport",
    };
    const requestHeaders = {
      "x-goog-api-key": "request-leak",
      "x-api-key": "request-leak",
      "x-opencode-session": "request-leak",
      "x-shared": "request",
      "x-request": "request",
    };

    const { transport, stub } = setup([jsonEntry(basicCompletion)], {
      headers: transportHeaders,
    });
    await transport.complete(
      requestFor({ messages: [{ role: "user", content: "Hello" }] }, { headers: requestHeaders }),
    );

    const sent = requestAt(stub, 0);
    for (const blocked of [
      "authorization",
      "x-api-key",
      "api-key",
      "anthropic-version",
      "x-opencode-session",
    ]) {
      expect(sent.headers[blocked]).toBeUndefined();
    }
    expect(sent.headers["x-goog-api-key"]).toBe(API_KEY);
    expect(sent.headers["x-benign"]).toBe("transport");
    expect(sent.headers["x-shared"]).toBe("request");
    expect(sent.headers["x-request"]).toBe("request");

    const keyHeaders = Object.entries(sent.headers).filter(([name]) =>
      name.toLowerCase().includes("key"),
    );
    expect(keyHeaders).toEqual([["x-goog-api-key", API_KEY]]);
    expect(sent.url.includes(API_KEY)).toBe(false);
    expect((sent.rawBody ?? "").includes(API_KEY)).toBe(false);
  });

  it("normalizes trailing slashes and one models/ prefix while preserving the caller model", async () => {
    const { transport, stub } = setup([jsonEntry(basicCompletion)], {
      baseURL: `${BASE_URL}///`,
    });
    const prefixedRoute: Route = { provider: "google", model: `models/${MODEL}` };
    const result = await transport.complete(
      requestFor({ messages: [{ role: "user", content: "Hello" }] }, { route: prefixedRoute }),
    );

    const sent = requestAt(stub, 0);
    expect(sent.url).toBe(`${BASE_URL}/models/${MODEL}:generateContent`);
    expect(sent.url.includes("//models")).toBe(false);
    expect(result.route.model).toBe(`models/${MODEL}`);
  });

  it.each([
    ["", "empty"],
    ["models/", "prefix only"],
    ["bad/../id", "traversal"],
    ["gemini 4", "space"],
    ["gemini#1", "hash"],
    ["gemini?x", "query"],
    ["gemini\\x", "backslash"],
    ["gemini\nx", "control char"],
  ])("rejects the malformed model ID %s (%s) before fetch", async (model) => {
    const { transport, stub } = setup([jsonEntry(basicCompletion)]);
    const error = await transport
      .complete(requestFor({ messages: [{ role: "user", content: "hi" }] }, { route: { provider: "google", model } }))
      .catch((caught: unknown) => caught);
    expect(codeOf(error)).toBe("invalid_request");
    expect(stub.requests).toHaveLength(0);
  });

  it("rejects a malformed model ID for streaming before fetch", async () => {
    const { transport, stub } = setup([sseEntry([])]);
    const { error } = await drain(
      transport.stream(
        requestFor({ messages: [{ role: "user", content: "hi" }] }, { route: { provider: "google", model: "bad/id" } }),
      ),
    );
    expect(codeOf(error)).toBe("invalid_request");
    expect(stub.requests).toHaveLength(0);
  });

  it.each([301, 302, 307, 308])("cancels the redirect body for HTTP %s on complete and throws invalid_request", async (status) => {
    const { entry, cancel } = cancellable({ status, body: "moved" });
    const { transport, stub } = setup([entry]);
    const error = await transport
      .complete(requestFor({ messages: [{ role: "user", content: "hi" }] }))
      .catch((caught: unknown) => caught);

    expect(codeOf(error)).toBe("invalid_request");
    expect(stub.requests).toHaveLength(1);
    expect(cancel).toHaveBeenCalled();
  });

  it("rejects an opaqueredirect double for complete and cancels its body", async () => {
    const cancel = vi.fn();
    const { transport, stub } = setup([opaqueRedirectEntry(cancel)]);
    const error = await transport
      .complete(requestFor({ messages: [{ role: "user", content: "hi" }] }))
      .catch((caught: unknown) => caught);

    expect(codeOf(error)).toBe("invalid_request");
    expect(stub.requests).toHaveLength(1);
    expect(cancel).toHaveBeenCalled();
  });

  it("rejects redirects for listModels with invalid_request and cancels the body", async () => {
    const { entry, cancel } = cancellable({ status: 302, body: "moved" });
    const { transport, stub } = setup([entry]);
    const error = await transport
      .listModels({ signal: new AbortController().signal })
      .catch((caught: unknown) => caught);

    expect(codeOf(error)).toBe("invalid_request");
    expect(stub.requests).toHaveLength(1);
    expect(cancel).toHaveBeenCalled();
  });

  it("rejects an opaqueredirect double for listModels", async () => {
    const cancel = vi.fn();
    const { transport } = setup([opaqueRedirectEntry(cancel)]);
    const error = await transport
      .listModels({ signal: new AbortController().signal })
      .catch((caught: unknown) => caught);
    expect(codeOf(error)).toBe("invalid_request");
    expect(cancel).toHaveBeenCalled();
  });
});

describe("GoogleGeminiTransport.complete", () => {
  it("normalizes thinking parts and dedicated reasoning", async () => {
    const { transport } = setup([
      jsonEntry({
        candidates: [
          {
            content: { parts: [{ thought: true, text: "plan" }, { text: "Hello" }] },
            finishReason: "STOP",
          },
        ],
        usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 2, thoughtsTokenCount: 1 },
      }),
    ]);

    const result = await transport.complete(
      requestFor({ messages: [{ role: "user", content: "Hello" }] }),
    );

    expect(result.text).toBe("Hello");
    expect(result.reasoning).toBe("plan");
    expect(result.usage).toEqual({
      inputTokens: 3,
      outputTokens: 3,
      reasoningTokens: 1,
      totalTokens: 6,
    });
  });

  it("sends multimodal parts, tools, tool choice, and generation config in one request", async () => {
    const { transport, stub } = setup([jsonEntry(basicCompletion)]);

    await transport.complete(
      requestFor({
        messages: [
          { role: "system", content: "Be terse" },
          {
            role: "user",
            content: [
              { type: "text", text: "Look" },
              {
                type: "image",
                source: { type: "url", url: "https://cdn.example/cat.png" },
                mediaType: "image/png",
              },
              {
                type: "file",
                source: { type: "base64", data: "UERG" },
                mediaType: "application/pdf",
              },
            ],
          },
          {
            role: "assistant",
            content: "Calling",
            toolCalls: [
              {
                id: "call-1",
                name: "weather",
                arguments: '{"city":"Paris"}',
                providerMetadata: { gemini: { wireId: "wire-1", thoughtSignature: "sig-1" } },
              },
            ],
          },
          { role: "tool", toolCallId: "call-1", content: '{"temp":21}' },
        ],
        tools: [weatherTool],
        toolChoice: "auto",
        maxTokens: 64,
        temperature: 0.2,
      }),
    );

    expect(stub.requests).toHaveLength(1);
    const body = bodyOf(requestAt(stub, 0));
    expect(body.contents).toEqual([
      {
        role: "user",
        parts: [
          { text: "Look" },
          { fileData: { fileUri: "https://cdn.example/cat.png", mimeType: "image/png" } },
          { inlineData: { mimeType: "application/pdf", data: "UERG" } },
        ],
      },
      {
        role: "model",
        parts: [
          { text: "Calling" },
          {
            functionCall: { name: "weather", args: { city: "Paris" }, id: "wire-1" },
            thoughtSignature: "sig-1",
          },
        ],
      },
      {
        role: "user",
        parts: [{ functionResponse: { name: "weather", id: "wire-1", response: { temp: 21 } } }],
      },
    ]);
    expect(body.systemInstruction).toEqual({ parts: [{ text: "Be terse" }] });
    expect(body.tools).toEqual([
      {
        functionDeclarations: [
          {
            name: "weather",
            description: "Get the weather",
            parametersJsonSchema: weatherTool.inputSchema,
          },
        ],
      },
    ]);
    expect(body.toolConfig).toEqual({ functionCallingConfig: { mode: "AUTO" } });
    expect(body.generationConfig).toEqual({ maxOutputTokens: 64, temperature: 0.2 });
  });

  it("never fetches remote media URLs and round-trips signed tool calls", async () => {
    const firstResponse = {
      candidates: [
        {
          content: {
            parts: [
              {
                functionCall: { name: "weather", args: { city: "Paris" }, id: "wire-9" },
                thoughtSignature: "sig-9",
              },
            ],
          },
          finishReason: "STOP",
        },
      ],
      usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 2 },
    };
    const { transport, stub } = setup([jsonEntry(firstResponse), jsonEntry(basicCompletion)]);

    const first = await transport.complete(
      requestFor({
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "weather?" },
              { type: "image", source: { type: "url", url: "https://cdn.example/cat.png" } },
            ],
          },
        ],
        tools: [weatherTool],
      }),
    );

    expect(stub.requests).toHaveLength(1);
    expect(first.toolCalls).toHaveLength(1);
    const call = first.toolCalls[0]!;
    expect(call.id).toBe("wire-9");
    expect(call.providerMetadata?.gemini).toEqual({ wireId: "wire-9", thoughtSignature: "sig-9" });

    await transport.complete(
      requestFor({
        messages: [
          { role: "user", content: "weather?" },
          { role: "assistant", content: "", toolCalls: first.toolCalls },
          { role: "tool", toolCallId: call.id, content: '{"temp":21}' },
        ],
        tools: [weatherTool],
      }),
    );

    const replay = bodyOf(requestAt(stub, 1));
    expect(replay.contents).toEqual([
      { role: "user", parts: [{ text: "weather?" }] },
      {
        role: "model",
        parts: [
          {
            functionCall: { name: "weather", args: { city: "Paris" }, id: "wire-9" },
            thoughtSignature: "sig-9",
          },
        ],
      },
      {
        role: "user",
        parts: [{ functionResponse: { name: "weather", id: "wire-9", response: { temp: 21 } } }],
      },
    ]);
    stub.assertExhausted();
  });

  it("classifies ADR-0002 errors and never leaks upstream text or the key", async () => {
    const retryInfo = {
      error: {
        code: 429,
        status: "RESOURCE_EXHAUSTED",
        message: "sensitive upstream message",
        details: [
          { "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "12.5s" },
        ],
      },
    };
    const authError = {
      error: {
        code: 400,
        status: "INVALID_ARGUMENT",
        message: `API key ${API_KEY} was rejected`,
        details: [
          {
            "@type": "type.googleapis.com/google.rpc.ErrorInfo",
            reason: "API_KEY_INVALID",
            domain: "googleapis.com",
          },
        ],
      },
    };
    const unavailable = {
      error: { code: 503, status: "UNAVAILABLE", message: "sensitive upstream message" },
    };

    const cases: Array<{ entry: StubEntry; code: string; retryAfterMs?: number }> = [
      { entry: jsonEntry(retryInfo, { status: 429, headers: { "retry-after": "3" } }), code: "rate_limited", retryAfterMs: 12500 },
      { entry: jsonEntry(authError, { status: 400 }), code: "auth" },
      { entry: jsonEntry(unavailable, { status: 503 }), code: "provider_unavailable" },
    ];

    for (const testCase of cases) {
      const { transport } = setup([testCase.entry]);
      const error = await transport
        .complete(requestFor({ messages: [{ role: "user", content: "hi" }] }))
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(PelenError);
      const pelenError = error as PelenError;
      expect(pelenError.code).toBe(testCase.code);
      if (testCase.retryAfterMs !== undefined) {
        expect(pelenError.retryAfterMs).toBe(testCase.retryAfterMs);
      }
      const serialized = JSON.stringify(pelenError.toJSON());
      expect(serialized.includes(API_KEY)).toBe(false);
      expect(serialized.includes("sensitive upstream message")).toBe(false);
      expect(pelenError.message.includes("sensitive upstream message")).toBe(false);
    }
  });

  it("maps invalid completion JSON and wrong shapes to invalid_output", async () => {
    const cases: StubEntry[] = [
      textEntry("not-json{{{", { headers: { "content-type": "application/json" } }),
      jsonEntry({}),
      jsonEntry({ candidates: "nope" }),
    ];
    for (const entry of cases) {
      const { transport } = setup([entry]);
      const error = await transport
        .complete(requestFor({ messages: [{ role: "user", content: "hi" }] }))
        .catch((caught: unknown) => caught);
      expect(codeOf(error)).toBe("invalid_output");
    }
  });

  it("reports rate limits and swallows a throwing callback", async () => {
    const onRateLimits = vi.fn();
    const withHeaders = jsonEntry(basicCompletion, {
      headers: {
        "x-ratelimit-limit-requests": "60",
        "x-ratelimit-remaining-requests": "12",
        "x-ratelimit-reset-requests": "1s",
      },
    });
    const { transport } = setup([withHeaders], { onRateLimits });
    await transport.complete(requestFor({ messages: [{ role: "user", content: "hi" }] }));
    expect(onRateLimits).toHaveBeenCalledTimes(1);
    expect(onRateLimits.mock.calls[0]?.[0]).toMatchObject({
      limitRequests: 60,
      remainingRequests: 12,
    });

    const throwing = vi.fn(() => {
      throw new Error("rate limit callback boom");
    });
    const { transport: second } = setup([withHeaders], { onRateLimits: throwing });
    await expect(
      second.complete(requestFor({ messages: [{ role: "user", content: "hi" }] })),
    ).resolves.toMatchObject({ text: "Hello" });
    expect(throwing).toHaveBeenCalledTimes(1);
  });

  it("rejects a pre-aborted attempt with aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const { transport, stub } = setup([]);
    const error = await transport
      .complete(
        requestFor({ messages: [{ role: "user", content: "hi" }] }, { signal: controller.signal }),
      )
      .catch((caught: unknown) => caught);
    expect(codeOf(error)).toBe("aborted");
    expect(stub.requests).toHaveLength(0);
  });

  it("matches configured capabilities for raw and models/-prefixed IDs without overwriting false", async () => {
    const { transport, stub } = setup([jsonEntry(basicCompletion)], {
      models: [
        {
          id: MODEL,
          capabilities: { tools: false, temperature: false },
        },
      ],
    });

    const toolError = await transport
      .complete(
        requestFor(
          { messages: [{ role: "user", content: "hi" }], tools: [weatherTool] },
          { route: { provider: "google", model: `models/${MODEL}` } },
        ),
      )
      .catch((caught: unknown) => caught);
    expect(codeOf(toolError)).toBe("unsupported_capability");
    expect(stub.requests).toHaveLength(0);

    await transport.complete(
      requestFor(
        { messages: [{ role: "user", content: "hi" }], temperature: 0.5 },
        { route: { provider: "google", model: `models/${MODEL}` } },
      ),
    );
    expect(bodyOf(requestAt(stub, 0)).generationConfig).toBeUndefined();
  });

  it("reports rate limits on non-2xx generation responses and swallows callback errors", async () => {
    const onRateLimits = vi.fn<(rateLimits: ProviderRateLimits) => void>(() => {
      throw new Error("ignore me");
    });
    const { transport } = setup(
      [
        jsonEntry(
          { error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "quota" } },
          {
            status: 429,
            headers: {
              "x-ratelimit-limit-requests": "60",
              "x-ratelimit-remaining-requests": "0",
            },
          },
        ),
      ],
      { onRateLimits },
    );

    const error = await transport
      .complete(requestFor({ messages: [{ role: "user", content: "hi" }] }))
      .catch((caught: unknown) => caught);
    expect(codeOf(error)).toBe("rate_limited");
    expect(onRateLimits).toHaveBeenCalledTimes(1);
    expect(onRateLimits.mock.calls[0]?.[0]).toMatchObject({
      limitRequests: 60,
      remainingRequests: 0,
    });
  });
});

describe("GoogleGeminiTransport.stream", () => {
  it("emits start, reasoning, text, a signed tool call, and one finish with late usage", async () => {
    const { transport } = setup([
      sseEntry([
        { candidates: [{ content: { parts: [{ thought: true, text: "plan" }] } }] },
        { candidates: [{ content: { parts: [{ text: "Paris" }] } }] },
        {
          candidates: [
            {
              content: {
                parts: [
                  {
                    functionCall: { name: "weather", args: { city: "Paris" } },
                    thoughtSignature: "opaque-signature",
                  },
                ],
              },
              finishReason: "STOP",
            },
          ],
        },
        {
          usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 4, thoughtsTokenCount: 2 },
        },
      ]),
    ]);

    const events = await collect(
      transport.stream(requestFor({ messages: [{ role: "user", content: "weather?" }] })),
    );

    expect(startsOf(events)).toHaveLength(1);
    expect(startsOf(events)[0]?.route).toEqual(route);
    expect(reasoningOf(events)).toBe("plan");
    expect(textOf(events)).toBe("Paris");

    const deltas = toolDeltasOf(events);
    expect(deltas.length).toBeGreaterThan(0);
    expect(deltas[0]).toMatchObject({ index: 0, id: "gemini-call-0", name: "weather" });
    expect(deltas.map((delta) => delta.argumentsDelta ?? "").join("")).toBe('{"city":"Paris"}');

    const calls = toolCallsOf(events);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      id: "gemini-call-0",
      name: "weather",
      arguments: '{"city":"Paris"}',
      providerMetadata: { gemini: { thoughtSignature: "opaque-signature" } },
    });

    const finishes = finishesOf(events);
    expect(finishes).toHaveLength(1);
    expect(finishes[0]).toMatchObject({
      route,
      reason: "tool_calls",
      usage: { inputTokens: 10, outputTokens: 6, reasoningTokens: 2, totalTokens: 16 },
    });
  });

  it("handles frames split across UTF-8 bytes and CRLF boundaries", async () => {
    const frames = [
      { candidates: [{ content: { parts: [{ text: "café " }] } }] },
      { candidates: [{ content: { parts: [{ text: "🚀" }] }, finishReason: "STOP" }] },
    ];
    const raw = frames.map((frame) => `data: ${JSON.stringify(frame)}\r\n\r\n`).join("");
    const bytes = encoder.encode(raw);
    const eAcuteIndex = bytes.indexOf(0xc3);
    const crlfIndex = bytes.indexOf(0x0d);
    const rocketIndex = bytes.indexOf(0xf0);
    expect(eAcuteIndex).toBeGreaterThan(-1);
    expect(crlfIndex).toBeGreaterThan(eAcuteIndex);
    expect(rocketIndex).toBeGreaterThan(crlfIndex + 3);

    // Split mid-UTF-8 ("é" = C3 A9, "🚀" = F0 9F 9A 80) and mid-CRLF ("\r\n\r\n").
    const cuts = [eAcuteIndex + 1, crlfIndex + 1, crlfIndex + 3, rocketIndex + 2];
    const chunks: Uint8Array[] = [];
    let start = 0;
    for (const cut of cuts) {
      chunks.push(bytes.slice(start, cut));
      start = cut;
    }
    chunks.push(bytes.slice(start));

    const cancel = vi.fn();
    const { transport } = setup([byteSseEntry(chunks, cancel)]);

    const events = await collect(
      transport.stream(requestFor({ messages: [{ role: "user", content: "hi" }] })),
    );

    expect(textOf(events)).toBe("café 🚀");
    expect(finishesOf(events)[0]?.reason).toBe("stop");
  });

  it("strips inline think blocks split across consecutive SSE frames when reasoning is strip", async () => {
    const { transport } = setup([
      sseEntry([
        { candidates: [{ content: { parts: [{ text: "a<thi" }] } }] },
        { candidates: [{ content: { parts: [{ text: "nk>sec" }] } }] },
        { candidates: [{ content: { parts: [{ text: "ret</th" }] } }] },
        {
          candidates: [
            {
              content: { parts: [{ text: "ink>b" }] },
              finishReason: "STOP",
            },
          ],
        },
      ]),
    ]);

    const events = await collect(
      transport.stream(
        requestFor({ messages: [{ role: "user", content: "hi" }], reasoning: "strip" }),
      ),
    );

    expect(textOf(events)).toBe("ab");
    expect(reasoningOf(events)).toBe("");
  });

  it("assigns deterministic indices across multiple calls and frames", async () => {
    const { transport } = setup([
      sseEntry([
        { candidates: [{ content: { parts: [{ functionCall: { name: "alpha", args: { a: 1 } } }] } }] },
        {
          candidates: [
            {
              content: { parts: [{ functionCall: { name: "beta", args: { b: 2 } } }] },
              finishReason: "STOP",
            },
          ],
        },
      ]),
    ]);

    const events = await collect(
      transport.stream(requestFor({ messages: [{ role: "user", content: "hi" }] })),
    );

    expect(toolCallsOf(events).map((call) => call.id)).toEqual(["gemini-call-0", "gemini-call-1"]);
    expect(toolCallsOf(events).map((call) => call.name)).toEqual(["alpha", "beta"]);
    expect(toolDeltasOf(events).map((delta) => delta.index)).toEqual([0, 1]);
    expect(finishesOf(events)[0]?.reason).toBe("tool_calls");
  });

  it("updates usage from later frames without accumulating totals", async () => {
    const { transport } = setup([
      sseEntry([
        { candidates: [{ content: { parts: [{ text: "ok" }] }, finishReason: "STOP" }] },
        { usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 1 } },
        { usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 2, thoughtsTokenCount: 1 } },
      ]),
    ]);

    const events = await collect(
      transport.stream(requestFor({ messages: [{ role: "user", content: "hi" }] })),
    );

    expect(finishesOf(events)[0]?.usage).toEqual({
      inputTokens: 5,
      outputTokens: 3,
      reasoningTokens: 1,
      totalTokens: 8,
    });
  });

  it("reports prompt blocking as content_filter without a candidate", async () => {
    const { transport } = setup([
      sseEntry([{ promptFeedback: { blockReason: "SAFETY" } }]),
    ]);

    const events = await collect(
      transport.stream(requestFor({ messages: [{ role: "user", content: "hi" }] })),
    );

    expect(startsOf(events)).toHaveLength(1);
    expect(textOf(events)).toBe("");
    expect(finishesOf(events)).toHaveLength(1);
    expect(finishesOf(events)[0]?.reason).toBe("content_filter");
  });
});

describe("GoogleGeminiTransport.stream failures and cancellation", () => {
  it("maps malformed SSE JSON to invalid_output", async () => {
    const cases: StubEntry[] = [
      rawSseEntry(["data: {oops\n\n"]),
      rawSseEntry(["data: [1,2,3]\n\n"]),
    ];
    for (const entry of cases) {
      const { transport } = setup([entry]);
      const { error } = await drain(
        transport.stream(requestFor({ messages: [{ role: "user", content: "hi" }] })),
      );
      expect(codeOf(error)).toBe("invalid_output");
    }
  });

  it("throws an HTTP 429 before emitting start", async () => {
    const { transport } = setup([
      jsonEntry(
        {
          error: {
            code: 429,
            status: "RESOURCE_EXHAUSTED",
            message: "sensitive upstream message",
          },
        },
        { status: 429 },
      ),
    ]);

    const { collected, error } = await drain(
      transport.stream(requestFor({ messages: [{ role: "user", content: "hi" }] })),
    );
    expect(codeOf(error)).toBe("rate_limited");
    expect(collected).toHaveLength(0);
    expect((error as Error).message.includes("sensitive upstream message")).toBe(false);
  });

  it("classifies a first-frame Google RPC error before start", async () => {
    const { transport } = setup([
      sseEntry([
        { error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "sensitive upstream message" } },
      ]),
    ]);

    const { collected, error } = await drain(
      transport.stream(requestFor({ messages: [{ role: "user", content: "hi" }] })),
    );
    expect(codeOf(error)).toBe("rate_limited");
    expect(startsOf(collected)).toHaveLength(0);
    expect(finishesOf(collected)).toHaveLength(0);
  });

  it("treats empty and truncated streams without a terminal reason as provider_unavailable", async () => {
    const cases: StubEntry[] = [
      rawSseEntry([]),
      sseEntry([{ candidates: [{ content: { parts: [{ text: "partial" }] } }] }]),
    ];
    for (const entry of cases) {
      const { transport } = setup([entry]);
      const { collected, error } = await drain(
        transport.stream(requestFor({ messages: [{ role: "user", content: "hi" }] })),
      );
      expect(codeOf(error)).toBe("provider_unavailable");
      expect(finishesOf(collected)).toHaveLength(0);
    }
  });

  it("propagates a mid-stream error without a successful finish", async () => {
    const { transport } = setup([
      sseEntry([
        { candidates: [{ content: { parts: [{ text: "hi" }] } }] },
        { error: { code: 500, status: "INTERNAL", message: "sensitive upstream message" } },
      ]),
    ]);

    const { collected, error } = await drain(
      transport.stream(requestFor({ messages: [{ role: "user", content: "hi" }] })),
    );
    expect(codeOf(error)).toBe("provider_unavailable");
    expect(textOf(collected)).toBe("hi");
    expect(finishesOf(collected)).toHaveLength(0);
  });

  it("throws aborted for an already-aborted attempt without fetching", async () => {
    const controller = new AbortController();
    controller.abort();
    const { transport, stub } = setup([]);
    const { error } = await drain(
      transport.stream(
        requestFor({ messages: [{ role: "user", content: "hi" }] }, { signal: controller.signal }),
      ),
    );
    expect(codeOf(error)).toBe("aborted");
    expect(stub.requests).toHaveLength(0);
  });

  it("cancels the reader when the attempt aborts during a pending read", async () => {
    const cancel = vi.fn();
    const { transport, stub } = setup([pendingBodyEntry(cancel)]);
    const controller = new AbortController();

    const pending = drain(
      transport.stream(
        requestFor({ messages: [{ role: "user", content: "hi" }] }, { signal: controller.signal }),
      ),
    );
    await stub.waitForRequests(1);
    controller.abort();

    const { error } = await pending;
    expect(codeOf(error)).toBe("aborted");
    expect(cancel).toHaveBeenCalled();
  });

  it("throws aborted before yielding remaining buffered frame events or finish", async () => {
    const frameController = new AbortController();
    const { transport: frameTransport } = setup([
      sseEntry([
        {
          candidates: [
            {
              content: {
                parts: [
                  { functionCall: { name: "weather", args: { city: "Paris" } } },
                ],
              },
              finishReason: "STOP",
            },
          ],
        },
      ]),
    ]);

    const frameIter = frameTransport
      .stream(
        requestFor(
          { messages: [{ role: "user", content: "weather?" }] },
          { signal: frameController.signal },
        ),
      )[Symbol.asyncIterator]();

    expect((await frameIter.next()).value?.type).toBe("start");
    expect((await frameIter.next()).value?.type).toBe("tool-call-delta");
    frameController.abort();
    const midFrameError = await frameIter.next().catch((caught: unknown) => caught);
    expect(codeOf(midFrameError)).toBe("aborted");

    const finishController = new AbortController();
    const { transport: finishTransport } = setup([
      sseEntry([
        {
          candidates: [
            {
              content: { parts: [{ text: "hi<thi" }] },
              finishReason: "STOP",
            },
          ],
        },
      ]),
    ]);

    const finishIter = finishTransport
      .stream(
        requestFor(
          { messages: [{ role: "user", content: "hi" }], reasoning: "strip" },
          { signal: finishController.signal },
        ),
      )[Symbol.asyncIterator]();

    expect((await finishIter.next()).value?.type).toBe("start");
    expect((await finishIter.next()).value).toEqual({ type: "text-delta", text: "hi" });
    expect((await finishIter.next()).value).toEqual({ type: "text-delta", text: "<thi" });
    finishController.abort();
    const beforeFinishError = await finishIter.next().catch((caught: unknown) => caught);
    expect(codeOf(beforeFinishError)).toBe("aborted");
  });

  it("cancels unread stream data on early iterator return", async () => {
    const cancel = vi.fn();
    const frame = { candidates: [{ content: { parts: [{ text: "hi" }] } }] };
    const { transport } = setup([
      openStreamEntry(cancel, `data: ${JSON.stringify(frame)}\n\n`),
    ]);

    const stream = transport.stream(
      requestFor({ messages: [{ role: "user", content: "hi" }] }),
    );
    const iterator = stream[Symbol.asyncIterator]();
    const first = await iterator.next();
    expect(first.value?.type).toBe("start");
    await iterator.return?.(undefined);

    expect(cancel).toHaveBeenCalled();
  });

  it("fails a stream response with no body", async () => {
    const { transport } = setup([
      () => new Response(null, { status: 200, headers: { "content-type": "text/event-stream" } }),
    ]);
    const { error } = await drain(
      transport.stream(requestFor({ messages: [{ role: "user", content: "hi" }] })),
    );
    expect(error).toBeInstanceOf(PelenError);
    expect(["invalid_output", "provider_unavailable"]).toContain(codeOf(error));
  });

  it("rejects redirects and opaqueredirect on stream before start and cancels body", async () => {
    const redirect = cancellable({ status: 307, body: "moved" });
    const opaqueCancel = vi.fn();
    for (const [entry, cancel] of [
      [redirect.entry, redirect.cancel],
      [opaqueRedirectEntry(opaqueCancel), opaqueCancel],
    ] as const) {
      const { transport } = setup([entry]);
      const { collected, error } = await drain(
        transport.stream(requestFor({ messages: [{ role: "user", content: "hi" }] })),
      );
      expect(codeOf(error)).toBe("invalid_request");
      expect(collected).toHaveLength(0);
      expect(cancel).toHaveBeenCalled();
    }
  });
});

describe("GoogleGeminiTransport.listModels", () => {
  it("follows an encoded page token, filters, strips models/, and dedupes", async () => {
    const { transport, stub } = setup([
      jsonEntry({
        models: [
          {
            name: "models/gemini-2.5-flash",
            displayName: "Gemini 2.5 Flash",
            supportedGenerationMethods: ["generateContent", "countTokens"],
          },
          {
            name: "models/text-embedding-004",
            displayName: "Embedding",
            supportedGenerationMethods: ["embedContent"],
          },
          {
            name: "gemini-2.5-flash",
            displayName: "Duplicate flash",
            supportedGenerationMethods: ["generateContent"],
          },
          { name: "models/no-methods", displayName: "No methods" },
          null,
          { name: "", supportedGenerationMethods: ["generateContent"] },
        ],
        nextPageToken: "a+b/?=",
      }),
      jsonEntry({
        models: [
          {
            name: "models/gemini-2.5-pro",
            displayName: "Gemini 2.5 Pro",
            supportedGenerationMethods: ["generateContent"],
          },
        ],
      }),
    ]);

    const models = await transport.listModels({ signal: new AbortController().signal });

    expect(models.map((model) => model.id)).toEqual(["gemini-2.5-flash", "gemini-2.5-pro"]);
    expect(models.map((model) => model.protocol)).toEqual(["google-gemini", "google-gemini"]);
    expect(models[0]?.name).toBe("Gemini 2.5 Flash");

    expect(stub.requests).toHaveLength(2);
    expect(requestAt(stub, 0).method).toBe("GET");
    expect(pathOf(requestAt(stub, 0))).toBe("/v1beta/models");
    expect(requestAt(stub, 0).headers["x-goog-api-key"]).toBe(API_KEY);
    expect(searchOf(requestAt(stub, 1)).get("pageToken")).toBe("a+b/?=");
    expect(requestAt(stub, 1).url).toContain("pageToken=a%2Bb%2F%3F%3D");
  });

  it("lets configured metadata override the display name and keep tools false", async () => {
    const { transport } = setup(
      [
        jsonEntry({
          models: [
            {
              name: "models/gemini-custom",
              displayName: "Wire Name",
              supportedGenerationMethods: ["generateContent"],
            },
          ],
        }),
      ],
      {
        models: [
          { id: "gemini-custom", name: "Configured Name", capabilities: { tools: false } },
        ],
      },
    );

    const models = await transport.listModels({ signal: new AbortController().signal });

    expect(models).toHaveLength(1);
    expect(models[0]?.id).toBe("gemini-custom");
    expect(models[0]?.name).toBe("Configured Name");
    expect(models[0]?.protocol).toBe("google-gemini");
    expect(models[0]?.capabilities?.tools).toBe(false);
  });

  it("throws invalid_output on a repeated continuation token", async () => {
    const { transport, stub } = setup([
      jsonEntry({
        models: [
          { name: "models/a", supportedGenerationMethods: ["generateContent"] },
        ],
        nextPageToken: "dup",
      }),
      jsonEntry({
        models: [
          { name: "models/b", supportedGenerationMethods: ["generateContent"] },
        ],
        nextPageToken: "dup",
      }),
    ]);

    const error = await transport
      .listModels({ signal: new AbortController().signal })
      .catch((caught: unknown) => caught);
    expect(codeOf(error)).toBe("invalid_output");
    expect(stub.requests).toHaveLength(2);
  });

  it("stops after ten pages", async () => {
    const pages: StubEntry[] = Array.from({ length: 11 }, (_unused, index) =>
      jsonEntry({
        models: [
          { name: `models/page-${index}`, supportedGenerationMethods: ["generateContent"] },
        ],
        nextPageToken: `token-${index}`,
      }),
    );
    const { transport, stub } = setup(pages);

    const models = await transport.listModels({ signal: new AbortController().signal });

    expect(stub.requests).toHaveLength(10);
    expect(models).toHaveLength(10);
  });

  it("stops scanning after 1,000 items even when every entry is filtered out", async () => {
    const items = Array.from({ length: 1_000 }, (_unused, index) => ({
      name: `models/embed-${index}`,
      supportedGenerationMethods: ["embedContent"],
    }));
    const { transport, stub } = setup([
      jsonEntry({ models: items, nextPageToken: "more" }),
      jsonEntry({ models: [] }),
    ]);

    const models = await transport.listModels({ signal: new AbortController().signal });

    expect(stub.requests).toHaveLength(1);
    expect(models).toEqual([]);
  });

  it("throws invalid_output on a malformed payload", async () => {
    const cases: StubEntry[] = [
      jsonEntry({}),
      jsonEntry({ models: "nope" }),
      jsonEntry({ models: [], nextPageToken: 123 }),
    ];
    for (const entry of cases) {
      const { transport } = setup([entry]);
      const error = await transport
        .listModels({ signal: new AbortController().signal })
        .catch((caught: unknown) => caught);
      expect(codeOf(error)).toBe("invalid_output");
    }
  });

  it("classifies non-2xx errors during listModels without leaking upstream text", async () => {
    const { transport } = setup([
      jsonEntry(
        {
          error: {
            code: 403,
            status: "PERMISSION_DENIED",
            message: "sensitive upstream message",
          },
        },
        { status: 403 },
      ),
    ]);
    const error = await transport
      .listModels({ signal: new AbortController().signal })
      .catch((caught: unknown) => caught);
    expect(codeOf(error)).toBe("auth");
    expect((error as Error).message.includes("sensitive upstream message")).toBe(false);
  });

  it("rejects an already-aborted listing", async () => {
    const controller = new AbortController();
    controller.abort();
    const { transport, stub } = setup([]);
    const error = await transport
      .listModels({ signal: controller.signal })
      .catch((caught: unknown) => caught);
    expect(codeOf(error)).toBe("aborted");
    expect(stub.requests).toHaveLength(0);
  });
});

describe("GoogleGeminiTransport.probe", () => {
  it("returns ready for a 2xx response and cancels the body", async () => {
    const { entry, cancel } = cancellable({ status: 200, body: '{"models":[]}' });
    const { transport, stub } = setup([entry]);

    await expect(transport.probe({ signal: new AbortController().signal })).resolves.toBe("ready");

    expect(stub.requests).toHaveLength(1);
    expect(requestAt(stub, 0).method).toBe("GET");
    expect(requestAt(stub, 0).url).toBe(`${BASE_URL}/models?pageSize=1`);
    expect(requestAt(stub, 0).headers["x-goog-api-key"]).toBe(API_KEY);
    expect(requestAt(stub, 0).redirect).toBe("manual");
    expect(cancel).toHaveBeenCalled();
  });

  it("returns unreachable for a non-2xx response and cancels the body", async () => {
    const { entry, cancel } = cancellable({ status: 500, body: "boom" });
    const { transport } = setup([entry]);
    await expect(transport.probe({ signal: new AbortController().signal })).resolves.toBe(
      "unreachable",
    );
    expect(cancel).toHaveBeenCalled();
  });

  it("returns unreachable for a redirect and cancels the body", async () => {
    const { entry, cancel } = cancellable({ status: 302, body: "moved" });
    const { transport } = setup([entry]);
    await expect(transport.probe({ signal: new AbortController().signal })).resolves.toBe(
      "unreachable",
    );
    expect(cancel).toHaveBeenCalled();
  });

  it("returns unreachable for an opaqueredirect response double", async () => {
    const cancel = vi.fn();
    const { transport } = setup([opaqueRedirectEntry(cancel)]);
    await expect(transport.probe({ signal: new AbortController().signal })).resolves.toBe(
      "unreachable",
    );
    expect(cancel).toHaveBeenCalled();
  });

  it("returns unreachable when the network rejects", async () => {
    const { transport } = setup([{ networkError: "fetch failed" }]);
    await expect(transport.probe({ signal: new AbortController().signal })).resolves.toBe(
      "unreachable",
    );
  });

  it("returns unreachable for an already-aborted signal without fetching", async () => {
    const controller = new AbortController();
    controller.abort();
    const { transport, stub } = setup([]);
    await expect(transport.probe({ signal: controller.signal })).resolves.toBe("unreachable");
    expect(stub.requests).toHaveLength(0);
  });
});

