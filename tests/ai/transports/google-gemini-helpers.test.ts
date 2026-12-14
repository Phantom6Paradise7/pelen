import { describe, expect, it, vi } from "vitest";
import { isNonResponseFormatCapabilityError, PelenError } from "../../../src/ai/errors.js";
import type { Route, TransportRequest } from "../../../src/ai/types.js";
import { createToolCallAssembler } from "../../../src/ai/streams/assemble-tools.js";
import {
  classifyGeminiFailure,
  mapGeminiTransportError,
  parseGeminiRetryDelayMs,
  readGeminiErrorBody,
} from "../../../src/ai/transports/google-gemini-errors.js";
import { buildGeminiRequest, normalizeGeminiModelId } from "../../../src/ai/transports/google-gemini-content.js";
import {
  createGeminiStreamNormalizer,
  normalizeGeminiCompletion,
  normalizeGeminiFinishReason,
  normalizeGeminiUsage,
} from "../../../src/ai/transports/google-gemini-response.js";

const route: Route = { provider: "google", model: "gemini-2.5-flash" };
function request(messages: TransportRequest["request"]["messages"] = [{ role: "user", content: "hello" }], extra: Record<string, unknown> = {}): TransportRequest {
  return {
    route,
    request: { messages, ...extra } as TransportRequest["request"],
    signal: new AbortController().signal,
    headers: {},
  };
}
const errorPayload = (status: string, type = "type.googleapis.com/google.rpc.ErrorInfo", extras: Record<string, unknown> = {}) => ({
  error: { code: 400, status, message: "sensitive upstream message", details: [{ "@type": type, ...extras }] },
});

describe("Gemini error normalization", () => {
  it.each([
    ["abort takes precedence", 429, "RESOURCE_EXHAUSTED", true, "aborted"],
    ["invalid API key", 400, "", false, "auth", "API_KEY_INVALID"],
    ["blocked API key", 400, "", false, "auth", "API_KEY_SERVICE_BLOCKED"],
    ["expired API key", 400, "", false, "auth", "API_KEY_EXPIRED"],
    ["unrelated detail type", 400, "", false, "invalid_request", "API_KEY_INVALID", "type.googleapis.com/google.rpc.Other"],
    ["prose is not auth metadata", 400, "", false, "invalid_request", "API_KEY_INVALID", undefined, true],
    ["429", 429, "", false, "rate_limited"],
    ["resource exhausted", 400, "RESOURCE_EXHAUSTED", false, "rate_limited"],
    ["401", 401, "", false, "auth"], ["403", 403, "", false, "auth"],
    ["unauthenticated", 400, "UNAUTHENTICATED", false, "auth"], ["permission denied", 400, "PERMISSION_DENIED", false, "auth"],
    ["408", 408, "", false, "timeout"], ["504", 504, "", false, "timeout"], ["deadline", 400, "DEADLINE_EXCEEDED", false, "timeout"],
    ["500", 500, "", false, "provider_unavailable"], ["502", 502, "", false, "provider_unavailable"], ["503", 503, "", false, "provider_unavailable"],
    ["internal", 400, "INTERNAL", false, "provider_unavailable"], ["unavailable", 400, "UNAVAILABLE", false, "provider_unavailable"],
    ["400", 400, "", false, "invalid_request"], ["404", 404, "", false, "invalid_request"], ["413", 413, "", false, "invalid_request"], ["422", 422, "", false, "invalid_request"],
    ["invalid argument", 400, "INVALID_ARGUMENT", false, "invalid_request"], ["not found", 400, "NOT_FOUND", false, "invalid_request"],
    ["failed precondition", 400, "FAILED_PRECONDITION", false, "invalid_request"], ["out of range", 400, "OUT_OF_RANGE", false, "invalid_request"],
  ] as const)("%s", (_label, status, rpcStatus, aborted, expected, reason?, detailType?, prose?) => {
    const controller = new AbortController();
    if (aborted) controller.abort();
    const payload = errorPayload(rpcStatus, detailType ?? "type.googleapis.com/google.rpc.ErrorInfo", prose ? {} : { reason });
    if (prose) (payload.error as { message: string }).message = "API_KEY_INVALID appeared in prose";
    expect(classifyGeminiFailure({ status, payload, signal: controller.signal }).code).toBe(expected);
  });

  it.each([
    ["3", "12.5s", 12500], ["20", "12.5s", 20000], [null, "0.0001s", 1],
    [null, "999999s", 86400000], ["7", "invalid", 7000], [null, "-4s", undefined], [null, "0s", 0],
  ])("uses maximum valid RetryInfo/Retry-After delay %s %s", (header, retry, expected) => {
    expect(classifyGeminiFailure({ status: 429, retryAfterHeader: header, payload: { error: { status: "RESOURCE_EXHAUSTED", details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: retry }] } } }).retryAfterMs).toBe(expected);
  });
  it("parses RetryInfo duration safely", () => {
    expect(parseGeminiRetryDelayMs("12.5s")).toBe(12500);
    expect(parseGeminiRetryDelayMs("bad")).toBeUndefined();
  });
  it("reads JSON and non-JSON error bodies and cancels oversized bodies", async () => {
    await expect(readGeminiErrorBody(new Response('{"error":true}'))).resolves.toEqual({ error: true });
    await expect(readGeminiErrorBody(new Response("not json"))).resolves.toBeUndefined();
    const bytes = new Uint8Array(64 * 1024 + 1);
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(bytes); }, cancel });
    await expect(readGeminiErrorBody(new Response(body))).resolves.toBeUndefined();
    expect(cancel).toHaveBeenCalled();
  });
  it("returns undefined cleanly when error response body is already locked", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"error":true}'));
        controller.close();
      },
    });
    const response = new Response(body);
    const reader = response.body!.getReader();
    try {
      await expect(readGeminiErrorBody(response)).resolves.toBeUndefined();
    } finally {
      await reader.cancel();
      reader.releaseLock();
    }
  });
  it("maps network and abort failures", () => {
    expect(mapGeminiTransportError(new TypeError("network"), {}).code).toBe("provider_unavailable");
    const controller = new AbortController(); controller.abort();
    expect(mapGeminiTransportError(new Error("fetch failed"), { signal: controller.signal }).code).toBe("aborted");
  });
  it("redacts upstream canaries from every error surface", () => {
    const secrets = [
      "UPSTREAM_CANARY",
      "AIzaFakeKey123",
      "https://generativelanguage.googleapis.com/v1beta/secret",
    ] as const;
    const err = classifyGeminiFailure({
      status: 400,
      payload: {
        error: {
          status: "INVALID_ARGUMENT",
          message: secrets.join(" "),
          details: [
            {
              "@type": "type.googleapis.com/google.rpc.ErrorInfo",
              reason: "BAD_REQUEST",
              metadata: {
                canary: secrets[0],
                apiKey: secrets[1],
                url: secrets[2],
              },
            },
          ],
        },
      },
      route: { provider: "gemini", model: "gemini-4-hydrogen" },
    });
    const cause = (err as Error & { cause?: unknown }).cause;
    expect(cause).toBeUndefined();
    const surfaces = [
      err.message,
      err.hint ?? "",
      JSON.stringify(err.toJSON()),
      String(cause ?? ""),
    ];
    for (const secret of secrets) {
      for (const surface of surfaces) {
        expect(surface).not.toContain(secret);
      }
    }
  });
});

describe("Gemini request translation", () => {
  it("normalizes exactly one model namespace and rejects unsafe identifiers", () => {
    expect(normalizeGeminiModelId("models/gemini-2.5-flash")).toBe("gemini-2.5-flash");
    expect(normalizeGeminiModelId("gemini-2.5-flash")).toBe("gemini-2.5-flash");
    for (const model of ["", " ", "models/", "models/models/x", "../x", "a/b", "a\\b", "a?b", "a#b"]) expect(() => normalizeGeminiModelId(model)).toThrowError(expect.objectContaining({ code: "invalid_request" }));
  });
  it("translates system messages, multimodal parts and generation settings", () => {
    const built = buildGeminiRequest(request([
      { role: "system", content: "first" }, { role: "system", content: "second" },
      { role: "user", content: [
        { type: "text", text: "caption" },
        { type: "image", source: { type: "base64", data: "aW1n" } },
        { type: "image", mediaType: "image/png", source: { type: "url", url: "https://img.test/a" } },
        { type: "image", source: { type: "url", url: "https://img.test/b" } },
        { type: "file", mediaType: "application/pdf", source: { type: "base64", data: "cGRm" } },
        { type: "file", mediaType: "audio/mpeg", source: { type: "url", url: "https://audio.test/a" } },
        { type: "file", mediaType: "video/mp4", source: { type: "base64", data: "dmlk" } },
      ] },
    ], { maxTokens: 42, temperature: 0, responseFormat: { type: "json_schema", name: "answer", schema: { type: "object" } } }));
    expect(built.systemInstruction).toEqual({ parts: [{ text: "first" }, { text: "second" }] });
    expect(built.contents).toEqual([
      {
        role: "user",
        parts: [
          { text: "caption" },
          { inlineData: { mimeType: "image/jpeg", data: "aW1n" } },
          { fileData: { fileUri: "https://img.test/a", mimeType: "image/png" } },
          { fileData: { fileUri: "https://img.test/b" } },
          { inlineData: { mimeType: "application/pdf", data: "cGRm" } },
          { fileData: { fileUri: "https://audio.test/a", mimeType: "audio/mpeg" } },
          { inlineData: { mimeType: "video/mp4", data: "dmlk" } },
        ],
      },
    ]);
    expect(built.generationConfig).toMatchObject({ maxOutputTokens: 42, temperature: 0, responseMimeType: "application/json", responseJsonSchema: { type: "object" } });
    let systemErr: unknown;
    try {
      buildGeminiRequest(request([{ role: "system", content: [{ type: "image", source: { type: "base64", data: "a" } }] }]));
    } catch (err) {
      systemErr = err;
    }
    expect(systemErr).toMatchObject({ code: "unsupported_capability" });
    expect(isNonResponseFormatCapabilityError(systemErr)).toBe(true);
  });
  it.each([
    ["auto", { functionCallingConfig: { mode: "AUTO" } }],
    ["none", { functionCallingConfig: { mode: "NONE" } }],
    ["required", { functionCallingConfig: { mode: "ANY" } }],
  ] as const)("maps tool choice %s", (choice, expected) => {
    const result = buildGeminiRequest(request([{ role: "user", content: "go" }], { tools: [{ name: "weather", inputSchema: { type: "object" } }], toolChoice: choice }));
    expect(result.toolConfig).toEqual(expected);
  });
  it("maps named tool choice and rejects missing declarations", () => {
    expect(
      buildGeminiRequest(request([{ role: "user", content: "go" }], { tools: [{ name: "weather", inputSchema: {} }], toolChoice: { name: "weather" } })).toolConfig,
    ).toEqual({ functionCallingConfig: { mode: "ANY", allowedFunctionNames: ["weather"] } });
    expect(() => buildGeminiRequest(request([{ role: "user", content: "go" }], { toolChoice: { name: "missing" } }))).toThrowError(expect.objectContaining({ code: "invalid_request" }));
  });
  it("rejects duplicate assistant tool call IDs using exact raw IDs (including padded IDs)", () => {
    expect(() => buildGeminiRequest(request([
      { role: "assistant", toolCalls: [
        { id: "dup", name: "a", arguments: "{}" },
        { id: "dup", name: "b", arguments: "{}" },
      ] },
    ]))).toThrowError(expect.objectContaining({ code: "invalid_request" }));
    expect(() => buildGeminiRequest(request([
      { role: "assistant", toolCalls: [
        { id: " dup ", name: "a", arguments: "{}" },
        { id: " dup ", name: "b", arguments: "{}" },
      ] },
    ]))).toThrowError(expect.objectContaining({ code: "invalid_request" }));
    const distinctPadded = buildGeminiRequest(request([
      { role: "assistant", toolCalls: [
        { id: "dup", name: "first", arguments: "{}" },
        { id: " dup ", name: "second", arguments: "{}" },
      ] },
      { role: "tool", toolCallId: " dup ", content: "padded-result" },
      { role: "tool", toolCallId: "dup", content: "unpadded-result" },
    ]));
    expect(distinctPadded.contents[1]).toEqual({
      role: "user",
      parts: [
        { functionResponse: { name: "first", response: { result: "unpadded-result" } } },
        { functionResponse: { name: "second", response: { result: "padded-result" } } },
      ],
    });
  });
  it("replays signed calls in call order and validates results", () => {
    const replay = buildGeminiRequest(request([
      { role: "assistant", toolCalls: [
        { id: "local-1", name: "a", arguments: "{}", providerMetadata: { gemini: { wireId: "wire-1", thoughtSignature: "opaque-signature" } } },
        { id: "gemini-call-1", name: "b", arguments: "{}" },
      ] },
      { role: "tool", toolCallId: "gemini-call-1", content: "second" },
      { role: "tool", toolCallId: "local-1", content: [{ type: "text", text: "first" }] },
    ]));
    expect(replay.contents).toHaveLength(2);
    expect(JSON.stringify(replay.contents[0])).toContain("opaque-signature");
    expect(JSON.stringify(replay.contents[0])).toContain("wire-1");
    expect(replay.contents[1]).toEqual({
      role: "user",
      parts: [
        { functionResponse: { name: "a", id: "wire-1", response: { result: "first" } } },
        { functionResponse: { name: "b", response: { result: "second" } } },
      ],
    });
    expect(() => buildGeminiRequest(request([{ role: "assistant", toolCalls: [{ id: "x", name: "x", arguments: "[]" }] }]))).toThrowError(expect.objectContaining({ code: "invalid_request" }));
    expect(() => buildGeminiRequest(request([{ role: "tool", toolCallId: "unknown", content: "x" }]))).toThrowError(expect.objectContaining({ code: "invalid_request" }));
  });
  it("rejects empty media, unsupported capabilities and response formats", () => {
    for (const content of [
      [{ type: "image", source: { type: "base64", data: "" } }],
      [{ type: "image", source: { type: "url", url: "" } }],
      [{ type: "file", mediaType: "", source: { type: "base64", data: "x" } }],
    ]) expect(() => buildGeminiRequest(request([{ role: "user", content: content as never }]))).toThrowError(expect.objectContaining({ code: "invalid_request" }));
    expect(() => buildGeminiRequest(request([{ role: "user", content: [{ type: "image", source: { type: "base64", data: "x" } }] }]), { images: false })).toThrowError(expect.objectContaining({ code: "unsupported_capability" }));
    expect(() => buildGeminiRequest(request([{ role: "user", content: "x" }], { tools: [{ name: "x", inputSchema: {} }] }), { tools: false })).toThrowError(expect.objectContaining({ code: "unsupported_capability" }));
    expect(() => buildGeminiRequest(request([{ role: "user", content: "x" }], { responseFormat: { type: "json_schema", name: "x", schema: {} } }), { jsonSchema: false })).toThrowError(expect.objectContaining({ code: "unsupported_capability" }));
    expect(() => buildGeminiRequest(request([{ role: "user", content: "x" }], { responseFormat: { type: "json_object" } }), { jsonObject: false })).toThrowError(expect.objectContaining({ code: "unsupported_capability" }));
  });
});

describe("Gemini completion normalization", () => {
  it("normalizes mixed candidate text, reasoning, signed call and usage", () => {
    const result = normalizeGeminiCompletion({ candidates: [{ content: { parts: [{ thought: true, text: "private reasoning" }, { text: "Paris" }, { functionCall: { id: "wire-call", name: "lookup", args: { q: "Paris" } }, thoughtSignature: "sig" }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20, thoughtsTokenCount: 5, cachedContentTokenCount: 30, totalTokenCount: 125 } }, request());
    expect(result).toMatchObject({ text: "Paris", reasoning: "private reasoning", finishReason: "tool_calls", usage: { inputTokens: 100, outputTokens: 25, reasoningTokens: 5, cachedInputTokens: 30, totalTokens: 125 } });
    expect(result.toolCalls[0]?.providerMetadata?.gemini).toMatchObject({ wireId: "wire-call", thoughtSignature: "sig" });
  });
  it("selects candidate zero, synthesizes missing IDs and rejects invalid function calls", () => {
    const result = normalizeGeminiCompletion({ candidates: [{ content: { parts: [{ functionCall: { name: "a" } }, { functionCall: { name: "b", args: {} } }] } }, { content: { parts: [{ text: "wrong candidate" }] } }] }, request());
    expect(result.toolCalls.map((call) => [call.id, call.arguments])).toEqual([["gemini-call-0", "{}"], ["gemini-call-1", "{}"]]);
    for (const call of [{ name: " " }, { name: "a", args: [] }, { id: "dup", name: "b" }]) {
      const parts = call.name === "b" ? [{ functionCall: { ...call, name: "a" } }, { functionCall: call }] : [{ functionCall: call }];
      expect(() => normalizeGeminiCompletion({ candidates: [{ content: { parts } }] }, request())).toThrowError(expect.objectContaining({ code: "invalid_output" }));
    }
  });
  it("strips thought content when reasoning is strip", () => {
    const result = normalizeGeminiCompletion({ candidates: [{ content: { parts: [{ thought: true, text: "private" }, { text: "before <think>hidden</think> after" }] } }] }, request(undefined, { reasoning: "strip" }));
    expect(result.text).toBe("before  after"); expect(result.reasoning).toBeUndefined();
  });
  it("normalizes finite nonnegative integer usage and derives total", () => {
    expect(normalizeGeminiUsage({ promptTokenCount: 3, candidatesTokenCount: 4 })).toEqual({ inputTokens: 3, outputTokens: 4, totalTokens: 7 });
    expect(normalizeGeminiUsage({ promptTokenCount: 0, candidatesTokenCount: -1, thoughtsTokenCount: 1.5, totalTokenCount: NaN })).toEqual({ inputTokens: 0 });
  });
  it.each([
    ["STOP", false, "stop"],
    ["STOP", true, "tool_calls"],
    ["MAX_TOKENS", false, "length"],
    ["SAFETY", true, "content_filter"],
    ["RECITATION", true, "content_filter"],
    ["BLOCKLIST", true, "content_filter"],
    ["PROHIBITED_CONTENT", true, "content_filter"],
    ["SPII", true, "content_filter"],
    ["IMAGE_SAFETY", true, "content_filter"],
    ["IMAGE_PROHIBITED_CONTENT", true, "content_filter"],
    ["IMAGE_RECITATION", true, "content_filter"],
    ["MODEL_ARMOR", true, "unknown"],
    ["OTHER", false, "unknown"],
    ["MALFORMED_FUNCTION_CALL", false, "unknown"],
    ["UNEXPECTED_TOOL_CALL", false, "unknown"],
    ["NEW_REASON", false, "unknown"],
  ] as const)("finish reason %s", (reason, hasCalls, expected) => {
    expect(normalizeGeminiFinishReason(reason, hasCalls)).toBe(expected);
  });
  it("uses prompt feedback block reason with no candidates", () => {
    expect(normalizeGeminiCompletion({ promptFeedback: { blockReason: "SAFETY" } }, request())).toMatchObject({ text: "", finishReason: "content_filter" });
  });
});

describe("tool call stream assembly metadata", () => {
  it("preserves provider metadata, ordering and duplicate ID validation", () => {
    const assembler = createToolCallAssembler();
    assembler.push({ type: "tool-call-delta", index: 1, id: "unsigned", name: "plain", argumentsDelta: "{}" });
    assembler.push({ type: "tool-call-delta", index: 0, id: "signed", name: "signed", argumentsDelta: "{", providerMetadata: { gemini: { wireId: "wire" } } });
    assembler.push({ type: "tool-call-delta", index: 0, argumentsDelta: "}", providerMetadata: { gemini: { thoughtSignature: "signature" } } });
    expect(assembler.finish()).toEqual([
      { id: "signed", name: "signed", arguments: "{}", providerMetadata: { gemini: { wireId: "wire", thoughtSignature: "signature" } } },
      { id: "unsigned", name: "plain", arguments: "{}" },
    ]);
    const duplicates = createToolCallAssembler();
    duplicates.push({ type: "tool-call-delta", index: 0, id: "same", name: "a" });
    duplicates.push({ type: "tool-call-delta", index: 1, id: "same", name: "b" });
    expect(() => duplicates.finish()).toThrowError(expect.objectContaining({ code: "invalid_output" }));
  });

  it("retains metadata when later deltas omit it and omits key for unsigned calls", () => {
    const assembler = createToolCallAssembler();
    assembler.push({ type: "tool-call-delta", index: 0, id: "s1", name: "fn", argumentsDelta: '{"a":', providerMetadata: { gemini: { thoughtSignature: "sig-1" } } });
    assembler.push({ type: "tool-call-delta", index: 0, argumentsDelta: "1}" });
    assembler.push({ type: "tool-call-delta", index: 1, id: "u1", name: "plain", argumentsDelta: "{}", providerMetadata: { gemini: {} } });
    const [signed, unsigned] = assembler.finish();
    expect(signed).toEqual({ id: "s1", name: "fn", arguments: '{"a":1}', providerMetadata: { gemini: { thoughtSignature: "sig-1" } } });
    expect(unsigned).toEqual({ id: "u1", name: "plain", arguments: "{}" });
    expect("providerMetadata" in (unsigned ?? {})).toBe(false);
  });
});

describe("Gemini helper edge cases", () => {
  it("handles malformed error envelopes, exact 64 KiB bodies, and transport error mapping", async () => {
    expect(classifyGeminiFailure({ status: 400, payload: null }).code).toBe("invalid_request");
    expect(classifyGeminiFailure({ status: 400, payload: { error: { details: "not-array" } } }).code).toBe("invalid_request");
    expect(classifyGeminiFailure({ status: 418, payload: "plain" }).code).toBe("invalid_request");
    expect(parseGeminiRetryDelayMs("1.14s")).toBe(1140);
    expect(parseGeminiRetryDelayMs(null)).toBeUndefined();

    const exactLimit = JSON.stringify({ pad: "a".repeat(65_536 - 10) });
    expect(new TextEncoder().encode(exactLimit).byteLength).toBe(65_536);
    await expect(readGeminiErrorBody(new Response(exactLimit))).resolves.toEqual(JSON.parse(exactLimit));
    await expect(readGeminiErrorBody(new Response(null))).resolves.toBeUndefined();

    const existing = new PelenError("rate_limited", { status: 429, retryAfterMs: 5000 });
    expect(mapGeminiTransportError(existing, { route })).toMatchObject({ code: "rate_limited", route, status: 429, retryAfterMs: 5000 });
    const abortErr = Object.assign(new Error("aborted"), { name: "AbortError" });
    expect(mapGeminiTransportError(abortErr, { route }).code).toBe("aborted");
    const socketErr = Object.assign(new Error("reset"), { code: "ECONNRESET" });
    expect(mapGeminiTransportError(socketErr, { route }).code).toBe("provider_unavailable");
    const unknown = mapGeminiTransportError(new Error("SECRET_MESSAGE"), { route });
    expect(unknown.code).toBe("internal");
    expect(unknown.message).not.toContain("SECRET_MESSAGE");
  });

  it("distinguishes response-format vs non-response-format capabilities and normalizes tool results", () => {
    const capture = (fn: () => unknown): unknown => {
      try {
        fn();
        return undefined;
      } catch (err) {
        return err;
      }
    };

    expect(isNonResponseFormatCapabilityError(capture(() =>
      buildGeminiRequest(request([{ role: "user", content: "x" }], { responseFormat: { type: "json_schema", name: "x", schema: {} } }), { jsonSchema: false }),
    ))).toBe(false);
    expect(isNonResponseFormatCapabilityError(capture(() =>
      buildGeminiRequest(request([{ role: "user", content: "x" }], { responseFormat: { type: "json_object" } }), { jsonObject: false }),
    ))).toBe(false);
    expect(isNonResponseFormatCapabilityError(capture(() =>
      buildGeminiRequest(request([{ role: "user", content: [{ type: "image", source: { type: "base64", data: "x" } }] }]), { images: false }),
    ))).toBe(true);
    expect(isNonResponseFormatCapabilityError(capture(() =>
      buildGeminiRequest(request([{ role: "user", content: "x" }], { tools: [{ name: "t", inputSchema: {} }] }), { tools: false }),
    ))).toBe(true);
    expect(isNonResponseFormatCapabilityError(capture(() =>
      buildGeminiRequest(request([
        { role: "assistant", toolCalls: [{ id: "c1", name: "t", arguments: "{}" }] },
        { role: "tool", toolCallId: "c1", content: [{ type: "image", source: { type: "base64", data: "x" } }] },
      ])),
    ))).toBe(true);

    const req = request([
      { role: "assistant", toolCalls: [
        { id: "c1", name: "t1", arguments: "{}" },
        { id: "c2", name: "t2", arguments: "{}" },
        { id: "c3", name: "t3", arguments: "{}" },
        { id: "c4", name: "t4", arguments: "{}" },
        { id: "c5", name: "t5", arguments: "{}" },
      ] },
      { role: "tool", toolCallId: "c1", content: '{"ok":true}' },
      { role: "tool", toolCallId: "c2", content: "[1,2]" },
      { role: "tool", toolCallId: "c3", content: "null" },
      { role: "tool", toolCallId: "c4", content: "boom", isError: true },
      { role: "tool", toolCallId: "c5", content: '{"code":"E"}', isError: true },
    ], {
      tools: [{ name: "t1", description: "desc", inputSchema: { type: "object" } }],
      toolChoice: { name: "t1" },
      temperature: 0.5,
      responseFormat: { type: "json_object" },
    });
    const built = buildGeminiRequest(req, { temperature: false });
    expect(built.generationConfig).toEqual({ responseMimeType: "application/json" });
    expect(built.tools).toEqual([{ functionDeclarations: [{ name: "t1", description: "desc", parametersJsonSchema: { type: "object" } }] }]);
    expect(built.toolConfig).toEqual({ functionCallingConfig: { mode: "ANY", allowedFunctionNames: ["t1"] } });
    expect(built.contents).toEqual([
      { role: "model", parts: [
        { functionCall: { name: "t1", args: {} } },
        { functionCall: { name: "t2", args: {} } },
        { functionCall: { name: "t3", args: {} } },
        { functionCall: { name: "t4", args: {} } },
        { functionCall: { name: "t5", args: {} } },
      ] },
      { role: "user", parts: [
        { functionResponse: { name: "t1", response: { ok: true } } },
        { functionResponse: { name: "t2", response: { result: "[1,2]" } } },
        { functionResponse: { name: "t3", response: { result: "null" } } },
        { functionResponse: { name: "t4", response: { error: "boom" } } },
        { functionResponse: { name: "t5", response: { error: { code: "E" } } } },
      ] },
    ]);

    expect(() => buildGeminiRequest(request([{ role: "user", content: "go" }], { toolChoice: "required" }))).toThrowError(expect.objectContaining({ code: "invalid_request" }));
    expect(() => buildGeminiRequest(request([
      { role: "assistant", toolCalls: [{ id: "c1", name: "t1", arguments: "{}" }] },
      { role: "tool", toolCallId: "c1", content: "a" },
      { role: "tool", toolCallId: "c1", content: "b" },
    ]))).toThrowError(expect.objectContaining({ code: "invalid_request" }));
    expect(buildGeminiRequest(request([{ role: "user", content: "plain" }], { responseFormat: { type: "text" } })).generationConfig).toBeUndefined();
  });

  it("handles MALFORMED_FUNCTION_CALL and multi-frame stream normalization", () => {
    expect(() => normalizeGeminiCompletion({ candidates: [{ finishReason: "MALFORMED_FUNCTION_CALL" }] }, request())).toThrowError(expect.objectContaining({ code: "invalid_output" }));
    expect(normalizeGeminiCompletion({ candidates: [{ content: { parts: [{ text: "partial" }] }, finishReason: "MALFORMED_FUNCTION_CALL" }] }, request())).toMatchObject({ text: "partial", finishReason: "unknown" });
    expect(() => normalizeGeminiCompletion({}, request())).toThrowError(expect.objectContaining({ code: "invalid_output" }));

    const normalizer = createGeminiStreamNormalizer(route, "strip");
    const e1 = normalizer.pushFrame({ candidates: [{ content: { parts: [{ thought: true, text: "hidden" }, { text: "hi <thi" }] } }] });
    const e2 = normalizer.pushFrame({ candidates: [{ content: { parts: [{ text: "nk>secret</think> there" }] } }] });
    const e3 = normalizer.pushFrame({ candidates: [{ content: { parts: [{ functionCall: { name: "lookup", args: { q: "x" } }, thoughtSignature: "sig" }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 2 } });
    const e4 = normalizer.pushFrame({ usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 4, thoughtsTokenCount: 2 } });
    const end = normalizer.finish();

    const allEvents = [...e1, ...e2, ...e3, ...e4, ...end.events];
    const text = allEvents.filter((e) => e.type === "text-delta").map((e) => e.text).join("");
    expect(text).toBe("hi  there");
    expect(allEvents.some((e) => e.type === "reasoning-delta")).toBe(false);
    expect(end.finishReason).toBe("tool_calls");
    expect(end.hasTerminalSignal).toBe(true);
    expect(end.usage).toEqual({ inputTokens: 10, outputTokens: 6, reasoningTokens: 2, totalTokens: 16 });
    expect(end.toolCalls).toEqual([{ id: "gemini-call-0", name: "lookup", arguments: '{"q":"x"}', providerMetadata: { gemini: { thoughtSignature: "sig" } } }]);
  });
});
