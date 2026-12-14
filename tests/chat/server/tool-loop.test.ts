import { describe, expect, it, vi } from "vitest";
import { gemini, pelen } from "../../../src/ai/index.js";
import type { ChatModelTurn } from "../../../src/chat/server/router-adapter.js";
import type { ChatTool, StoredChatMessage } from "../../../src/chat/server/types.js";
import { runToolLoop } from "../../../src/chat/server/tool-loop.js";
import { createRecordingFetch, sseData } from "../../ai/helpers/fetch.js";
import { fakeAdapter, fakeRouter } from "./fakes.js";
const turn = (patch: Partial<ChatModelTurn> = {}): ChatModelTurn => ({ text: "answer", reasoning: "", toolCalls: [], finish: "stop", ...patch });
const setup = (turns: ChatModelTurn[] | ((i: number) => ChatModelTurn), tools: ChatTool<undefined>[] = [], maxToolSteps = 4) => {
  const { adapter, calls } = fakeAdapter(turns); const events: { type: string; [key: string]: unknown }[] = []; let id = 0;
  return { calls, events, run: (signal = new AbortController().signal) => runToolLoop({ router: fakeRouter, adapter, ctx: undefined, messages: [], tools, maxToolSteps, signal, emit: (e) => events.push(e), newId: () => `id${++id}` }) };
};
describe("runToolLoop", () => {
  it("returns a final assistant message without tools", async () => { const s = setup([turn()]); const result = await s.run(); expect(result.finishReason).toBe("stop"); expect(result.produced).toHaveLength(1); expect(result.produced[0]).toMatchObject({ role: "assistant", content: "answer" }); });
  it("runs tools and adds their messages to the next model turn", async () => {
    const s = setup([turn({ text: "before", toolCalls: [{ id: "t", name: "echo", args: { x: 1 } }], finish: "tool_calls" }), turn({ text: "after" })], [{ name: "echo", description: "", parameters: {}, execute: async () => ({ ok: 1 }) }]);
    await s.run(); expect(s.events.map((e) => e.type)).toEqual(["delta", "tool_call", "tool_result", "delta"]); expect(s.calls[1]!.messages.slice(-2)).toMatchObject([{ role: "assistant", toolCalls: [{ id: "t" }] }, { role: "tool", toolCallId: "t" }]);
  });
  it("uses summarize or truncates JSON, keeps going after unknown and failed tools", async () => {
    const summarizer = vi.fn(() => "custom"); const s = setup([turn({ toolCalls: [{ id: "a", name: "x", args: null }, { id: "b", name: "bad", args: null }], finish: "tool_calls" }), turn()], [{ name: "x", description: "", parameters: {}, execute: async () => ({ ok: true }), summarize: summarizer }, { name: "bad", description: "", parameters: {}, execute: async () => { throw new Error("db password=hunter2"); } }]);
    await s.run(); expect(summarizer).toHaveBeenCalled(); expect(s.events).toContainEqual(expect.objectContaining({ type: "tool_result", id: "b", ok: false, summary: "Tool execution failed" })); expect(JSON.stringify(s.events)).not.toContain("hunter2");
    const unknown = setup([turn({ toolCalls: [{ id: "u", name: "missing", args: {} }], finish: "tool_calls" }), turn()]); await unknown.run(); expect(unknown.events).toContainEqual(expect.objectContaining({ type: "tool_result", id: "u", ok: false, summary: "Unknown tool: missing" }));
    const long = "x".repeat(500); const trunc = setup([turn({ toolCalls: [{ id: "l", name: "long", args: {} }], finish: "tool_calls" }), turn()], [{ name: "long", description: "", parameters: {}, execute: async () => long }]); await trunc.run(); expect((trunc.events.find((e) => e.type === "tool_result") as unknown as { summary: string }).summary).toHaveLength(200); expect((trunc.events.find((e) => e.type === "tool_result") as unknown as { summary: string }).summary.endsWith("…")).toBe(true);
  });
  it("enforces the tool-step limit", async () => { const s = setup(() => turn({ toolCalls: [{ id: "t", name: "x", args: {} }], finish: "tool_calls" }), [{ name: "x", description: "", parameters: {}, execute: async () => null }], 2); expect((await s.run()).finishReason).toBe("tool_limit"); expect(s.calls).toHaveLength(2); });
  it("rejects non-integer or negative maxToolSteps before calling the model", async () => {
    for (const bad of [Infinity, Number.NaN, -1]) {
      const s = setup(() => turn({ toolCalls: [{ id: "t", name: "x", args: {} }], finish: "tool_calls" }), [{ name: "x", description: "", parameters: {}, execute: async () => null }], bad);
      await expect(s.run()).rejects.toThrow(new RangeError("maxToolSteps must be a non-negative integer"));
      expect(s.calls).toHaveLength(0);
    }
  });
  it("passes abort signal into tools and rejects on abort", async () => { const c = new AbortController(); let seen!: AbortSignal; const s = setup([turn({ toolCalls: [{ id: "t", name: "x", args: {} }], finish: "tool_calls" })], [{ name: "x", description: "", parameters: {}, execute: async (_a, o) => { seen = o.signal; c.abort(); return null; } }]); await expect(s.run(c.signal)).rejects.toMatchObject({ name: "AbortError" }); expect(seen.aborted).toBe(true); });
});
describe("runToolLoop Gemini tool replay continuity", () => {
  const geminiFrame = (parts: readonly unknown[]) => ({ sse: [sseData({ candidates: [{ content: { parts }, finishReason: "STOP" }] })] });
  const textFrame = (text: string) => geminiFrame([{ text }]);
  const weather: ChatTool<undefined> = {
    name: "weather", description: "Weather", parameters: {},
    execute: async (args) => ({ temperature: (args as { city?: string }).city === "Paris" ? 18 : -3 }),
  };
  const clock: ChatTool<undefined> = {
    name: "clock", description: "Clock", parameters: {},
    execute: async () => ({ now: "12:00" }),
  };
  type WireContent = { role: string; parts: Record<string, unknown>[] };
  const contentsOf = (body: unknown): WireContent[] => (body as { contents: WireContent[] }).contents;
  const partsOf = (body: unknown, role: string) => contentsOf(body).filter((content) => content.role === role).flatMap((content) => content.parts);
  const cityOf = (part: Record<string, unknown>) => (part.functionCall as { args?: { city?: string } } | undefined)?.args?.city;
  const signatures = ["opaque-signature-1", "opaque-signature-2", "opaque-signature-3"];
  const expectNoReplayData = (value: unknown) => {
    const serialized = JSON.stringify(value);
    expect(serialized).not.toContain("providerMetadata");
    expect(serialized).not.toContain("thoughtSignature");
    for (const signature of signatures) expect(serialized).not.toContain(signature);
  };
  const user: StoredChatMessage = { id: "m1", role: "user", content: "Weather in Paris and Oslo, then the time?", createdAt: 1 };

  it("echoes each round's thought signature with its own wire id and keeps stored data clean", async () => {
    const fetch = createRecordingFetch([
      geminiFrame([
        { functionCall: { id: "wire-1", name: "weather", args: { city: "Paris" } }, thoughtSignature: "opaque-signature-1" },
        { functionCall: { name: "weather", args: { city: "Oslo" } }, thoughtSignature: "opaque-signature-2" },
      ]),
      geminiFrame([
        { functionCall: { id: "wire-3", name: "clock", args: { zone: "UTC" } }, thoughtSignature: "opaque-signature-3" },
      ]),
      textFrame("All set."),
      textFrame("Second turn complete."),
    ]);
    const router = pelen({
      env: {},
      providers: [gemini({ defaultModel: "gemini-4-hydrogen", apiKey: "fake-google-key", fetch: fetch.fetch })],
    });
    const tools = [weather, clock];
    const events: { type: string; [key: string]: unknown }[] = [];
    let id = 0;

    const result = await runToolLoop({
      router, ctx: undefined, messages: [user], tools,
      signal: new AbortController().signal,
      emit: (event) => events.push(event),
      newId: () => `id-${++id}`,
    });

    expect(result.finishReason).toBe("stop");
    expect(result.produced.filter((message) => message.role === "assistant" && (message.toolCalls?.length ?? 0) > 0)
      .map((message) => message.toolCalls!.map((call) => call.id))).toEqual([["wire-1", "gemini-call-1"], ["wire-3"]]);
    expect(events.filter((event) => event.type === "tool_call").map((event) => event.id)).toEqual(["wire-1", "gemini-call-1", "wire-3"]);
    expect(events.filter((event) => event.type === "tool_result").map((event) => event.id)).toEqual(["wire-1", "gemini-call-1", "wire-3"]);

    const secondModel = partsOf(fetch.requests[1]?.body, "model");
    expect(secondModel).toContainEqual({
      functionCall: { id: "wire-1", name: "weather", args: { city: "Paris" } },
      thoughtSignature: "opaque-signature-1",
    });
    expect(secondModel).toContainEqual({
      functionCall: { name: "weather", args: { city: "Oslo" } },
      thoughtSignature: "opaque-signature-2",
    });
    expect((secondModel.find((part) => cityOf(part) === "Oslo")!.functionCall as { id?: string }).id).toBeUndefined();
    expect(secondModel.some((part) => part.thoughtSignature === "opaque-signature-3")).toBe(false);

    const secondResponses = partsOf(fetch.requests[1]?.body, "user").filter((part) => "functionResponse" in part);
    expect(secondResponses).toContainEqual({
      functionResponse: { id: "wire-1", name: "weather", response: { temperature: 18 } },
    });
    expect(secondResponses).toContainEqual({
      functionResponse: { name: "weather", response: { temperature: -3 } },
    });
    expect((secondResponses.find((part) => (part.functionResponse as { response?: { temperature?: number } }).response?.temperature === -3)!
      .functionResponse as { id?: string }).id).toBeUndefined();

    const thirdModel = partsOf(fetch.requests[2]?.body, "model");
    expect(thirdModel).toContainEqual({
      functionCall: { id: "wire-1", name: "weather", args: { city: "Paris" } },
      thoughtSignature: "opaque-signature-1",
    });
    expect(thirdModel).toContainEqual({
      functionCall: { name: "weather", args: { city: "Oslo" } },
      thoughtSignature: "opaque-signature-2",
    });
    expect(thirdModel).toContainEqual({
      functionCall: { id: "wire-3", name: "clock", args: { zone: "UTC" } },
      thoughtSignature: "opaque-signature-3",
    });
    const thirdResponses = partsOf(fetch.requests[2]?.body, "user").filter((part) => "functionResponse" in part);
    expect(thirdResponses).toContainEqual({
      functionResponse: { id: "wire-1", name: "weather", response: { temperature: 18 } },
    });
    expect(thirdResponses).toContainEqual({
      functionResponse: { name: "weather", response: { temperature: -3 } },
    });
    expect(thirdResponses).toContainEqual({
      functionResponse: { id: "wire-3", name: "clock", response: { now: "12:00" } },
    });

    expectNoReplayData(result.produced);
    expectNoReplayData(events);

    const secondEvents: { type: string; [key: string]: unknown }[] = [];
    let secondId = 0;
    const second = await runToolLoop({
      router, ctx: undefined, messages: [user, ...result.produced], tools,
      signal: new AbortController().signal,
      emit: (event) => secondEvents.push(event),
      newId: () => `second-${++secondId}`,
    });

    expect(second.finishReason).toBe("stop");
    expect(second.produced.at(-1)).toMatchObject({ role: "assistant", content: "Second turn complete." });
    const secondTurn = JSON.stringify(fetch.requests[3]?.body);
    expect(secondTurn).not.toContain("thoughtSignature");
    for (const signature of signatures) expect(secondTurn).not.toContain(signature);
    expectNoReplayData(secondEvents);
    fetch.assertExhausted();
  });

  it("keeps distinct thought signatures when synthesized call ids repeat across assistant rounds", async () => {
    const fetch = createRecordingFetch([
      geminiFrame([
        { functionCall: { name: "weather", args: { city: "Paris" } }, thoughtSignature: "opaque-signature-1" },
      ]),
      geminiFrame([
        { functionCall: { name: "weather", args: { city: "Oslo" } }, thoughtSignature: "opaque-signature-2" },
      ]),
      textFrame("Done."),
    ]);
    const router = pelen({
      env: {},
      providers: [gemini({ defaultModel: "gemini-4-hydrogen", apiKey: "fake-google-key", fetch: fetch.fetch })],
    });
    const guardrailInputs: unknown[] = [];
    let id = 0;

    const result = await runToolLoop({
      router, ctx: undefined, messages: [user], tools: [weather],
      toolGuardrails: [{
        name: "capture",
        check: (input) => { guardrailInputs.push(input); return { action: "allow" }; },
      }],
      signal: new AbortController().signal,
      emit: () => {},
      newId: () => `id-${++id}`,
    });

    expect(result.finishReason).toBe("stop");
    expect(result.produced.filter((m) => m.role === "assistant" && (m.toolCalls?.length ?? 0) > 0)
      .map((m) => m.toolCalls!.map((c) => c.id))).toEqual([["gemini-call-0"], ["gemini-call-0"]]);

    const thirdModel = partsOf(fetch.requests[2]?.body, "model");
    expect(thirdModel).toEqual([
      { functionCall: { name: "weather", args: { city: "Paris" } }, thoughtSignature: "opaque-signature-1" },
      { functionCall: { name: "weather", args: { city: "Oslo" } }, thoughtSignature: "opaque-signature-2" },
    ]);
    expectNoReplayData(result.produced);
    expectNoReplayData(guardrailInputs);
    fetch.assertExhausted();
  });
});
