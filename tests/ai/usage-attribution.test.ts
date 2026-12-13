import { describe, expect, it } from "vitest";

import {
  createRouter,
  custom,
  defineAgent,
  memoryUsageLedger,
  opencodeGo,
  PelenError,
} from "../../src/ai/index.js";
import type { Completion, StreamEvent, Transport, TransportRequest } from "../../src/ai/index.js";
import { createRecordingFetch } from "./helpers/fetch.js";
import { fakeTransport } from "./helpers/fake-transport.js";

const T0 = Date.UTC(2026, 0, 1);
const at = (index: number): number => T0 + index * 1_000;

const REQUEST = { messages: [{ role: "user" as const, content: "hello" }] };

const CHAT_MODEL = "deepseek-v4.1-flash";
const CHAT_RESPONSE = {
  id: "chatcmpl-usage-attribution",
  object: "chat.completion",
  created: 1,
  model: CHAT_MODEL,
  choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
  usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
};

function completionOf(request: TransportRequest, usage?: Completion["usage"]): Completion {
  return {
    route: request.route,
    text: "ok",
    toolCalls: [],
    finishReason: "stop",
    ...(usage !== undefined ? { usage } : {}),
  };
}

function transportThat(complete: (request: TransportRequest) => Promise<Completion>): Transport {
  return {
    complete,
    stream(): AsyncIterable<StreamEvent> {
      throw new Error("stream is not stubbed by this transport");
    },
  };
}

describe("usage attribution normalization", () => {
  it("copies own trimmed values and ignores inherited tag properties", async () => {
    const ledger = memoryUsageLedger();
    const tags = Object.assign(Object.create({ inherited: "nope" }) as Record<string, string>, {
      " label ": "  primary  ",
    });

    await ledger.record({
      provider: "openai",
      model: "gpt-4o-mini",
      inputTokens: 10,
      outputTokens: 5,
      estimatedCostUsd: 0,
      timestamp: at(1),
      attribution: { scope: "  chat  ", sessionId: "  s-1  ", tags },
    });

    const matched = await ledger.query({ scope: "chat", sessionId: "s-1", tags: { label: "primary" } });
    expect(matched.totals.requests).toBe(1);

    const inherited = await ledger.query({ tags: { inherited: "nope" } });
    expect(inherited.totals.requests).toBe(0);
  });

  it("drops blank scopes and dangerous prototype tag keys", async () => {
    const ledger = memoryUsageLedger();
    // JSON.parse creates a real own "__proto__" data property, unlike an object literal.
    const tags = JSON.parse('{"__proto__":"p","constructor":"c","prototype":"pr","safe":"yes"}') as Record<
      string,
      string
    >;

    await ledger.record({
      provider: "openai",
      model: "gpt-4o-mini",
      inputTokens: 10,
      outputTokens: 5,
      estimatedCostUsd: 0,
      timestamp: at(1),
      attribution: { scope: "   ", tags },
    });

    const report = await ledger.query();
    expect(report.totals.requests).toBe(1);
    expect(report.byScope?.map((row) => row.key)).toStrictEqual([null]);
    expect((await ledger.query({ tags: { safe: "yes" } })).totals.requests).toBe(1);
    expect((await ledger.query({ tags: { constructor: "c" } })).totals.requests).toBe(0);
    expect((await ledger.query({ tags: { prototype: "pr" } })).totals.requests).toBe(0);
    expect((await ledger.query({ tags: { ["__proto__"]: "p" } })).totals.requests).toBe(0);
  });

  it("enforces length bounds on scope, sessionId, tag keys and tag values", async () => {
    const ledger = memoryUsageLedger();
    const longScope = "s".repeat(65);
    const longSession = "x".repeat(257);
    const longKey = "k".repeat(65);
    const longValue = "v".repeat(257);

    await ledger.record({
      provider: "openai",
      model: "gpt-4o-mini",
      inputTokens: 10,
      outputTokens: 5,
      estimatedCostUsd: 0,
      timestamp: at(1),
      attribution: {
        scope: longScope,
        sessionId: longSession,
        tags: { [longKey]: longValue, fine: "ok" },
      },
    });

    const report = await ledger.query();
    expect(report.totals.requests).toBe(1);
    expect(report.byScope?.every((row) => row.key === null || row.key.length <= 64)).toBe(true);

    // An overlong value is never stored verbatim, whether it is trimmed or dropped.
    expect((await ledger.query({ sessionId: longSession })).totals.requests).toBe(0);
    expect((await ledger.query({ tags: { [longKey]: longValue } })).totals.requests).toBe(0);
    expect((await ledger.query({ tags: { fine: "ok" } })).totals.requests).toBe(1);
  });

  it("caps accepted tags at sixteen per record", async () => {
    const ledger = memoryUsageLedger();
    const tags = Object.fromEntries(
      Array.from({ length: 20 }, (_unused, index) => [`tag${String(index).padStart(2, "0")}`, "v"]),
    );

    await ledger.record({
      provider: "openai",
      model: "gpt-4o-mini",
      inputTokens: 10,
      outputTokens: 5,
      estimatedCostUsd: 0,
      timestamp: at(1),
      attribution: { tags },
    });

    expect((await ledger.query({ tags: { tag00: "v" } })).totals.requests).toBe(1);
    expect((await ledger.query({ tags: { tag15: "v" } })).totals.requests).toBe(1);
    expect((await ledger.query({ tags: { tag16: "v" } })).totals.requests).toBe(0);
    expect((await ledger.query({ tags: { tag19: "v" } })).totals.requests).toBe(0);
  });
});

describe("usage attribution immutability", () => {
  it("keeps recorded entries intact when the caller mutates attribution after record()", async () => {
    const ledger = memoryUsageLedger();
    const tags: Record<string, string> = { feature: "a" };
    const attribution: { scope?: string; sessionId?: string; tags?: Record<string, string> } = {
      scope: "chat",
      sessionId: "s1",
      tags,
    };

    await ledger.record({
      provider: "openai",
      model: "gpt-4o-mini",
      inputTokens: 10,
      outputTokens: 5,
      estimatedCostUsd: 0,
      timestamp: at(1),
      attribution,
    });

    attribution.scope = "eval";
    tags.feature = "b";
    tags.extra = "c";

    expect(
      (await ledger.query({ scope: "chat", sessionId: "s1", tags: { feature: "a" } })).totals.requests,
    ).toBe(1);
    expect((await ledger.query({ scope: "eval" })).totals.requests).toBe(0);
    expect((await ledger.query({ tags: { extra: "c" } })).totals.requests).toBe(0);
  });

  it("returns reports that cannot mutate stored records", async () => {
    const ledger = memoryUsageLedger();
    await ledger.record({
      provider: "openai",
      model: "gpt-4o-mini",
      inputTokens: 10,
      outputTokens: 5,
      estimatedCostUsd: 0,
      timestamp: at(1),
      attribution: { scope: "chat", tags: { feature: "a" } },
    });

    const first = await ledger.query();
    (first.totals as { requests: number }).requests = 99;
    const scopeRow = first.byScope?.[0];
    if (scopeRow !== undefined) {
      (scopeRow as { key: string | null }).key = "tampered";
    }

    const second = await ledger.query();
    expect(second.totals.requests).toBe(1);
    expect(second.totals.inputTokens).toBe(10);
    expect(second.byScope?.map((row) => row.key)).toStrictEqual(["chat"]);
  });

  it("captures attribution at request start so transport-time mutation cannot change the record", async () => {
    const ledger = memoryUsageLedger();
    const tags: Record<string, string> = { feature: "a" };
    const attribution: { scope?: string; tags?: Record<string, string> } = {
      scope: "chat",
      tags,
    };

    let sent: TransportRequest | undefined;
    const transport = transportThat(async (request) => {
      sent = request;
      attribution.scope = "eval";
      tags.feature = "mutated";
      return completionOf(request, { inputTokens: 10, outputTokens: 5 });
    });

    const router = createRouter({
      providers: [custom({ id: "openai", defaultModel: "gpt-4o-mini", transport })],
      usage: ledger,
    });

    await router.complete({ ...REQUEST, attribution });

    expect("attribution" in sent!.request).toBe(false);

    const report = await ledger.query();
    expect(report.totals.requests).toBe(1);
    expect(report.byScope?.map((row) => row.key)).toStrictEqual(["chat"]);
    expect((await ledger.query({ tags: { feature: "a" } })).totals.requests).toBe(1);
    expect((await ledger.query({ tags: { feature: "mutated" } })).totals.requests).toBe(0);
  });
});

describe("usage attribution transport stripping", () => {
  it("strips attribution from complete() transport requests while recording it", async () => {
    const ledger = memoryUsageLedger();
    const transport = fakeTransport({
      completions: [{ text: "ok", usage: { inputTokens: 10, outputTokens: 5 } }],
    });
    const router = createRouter({
      providers: [custom({ id: "openai", defaultModel: "gpt-4o-mini", transport })],
      usage: ledger,
    });

    await router.complete({
      ...REQUEST,
      attribution: { scope: "chat", sessionId: "sess-1", tags: { feature: "chat" } },
    });

    const sent = transport.completionRequests[0]!;
    expect("attribution" in sent.request).toBe(false);
    expect(JSON.stringify(sent.request)).not.toContain("attribution");

    expect(
      (await ledger.query({ scope: "chat", sessionId: "sess-1", tags: { feature: "chat" } }))
        .totals.requests,
    ).toBe(1);
  });

  it("strips attribution from stream() transport requests while recording the finished turn", async () => {
    const ledger = memoryUsageLedger();
    const transport = fakeTransport({
      streamScripts: [
        [
          { type: "start" },
          { type: "text-delta", text: "hi" },
          { type: "finish", reason: "stop", usage: { inputTokens: 10, outputTokens: 5 } },
        ],
      ],
    });
    const router = createRouter({
      providers: [custom({ id: "openai", defaultModel: "gpt-4o-mini", transport })],
      usage: ledger,
    });

    let text = "";
    for await (const event of router.stream({
      ...REQUEST,
      attribution: { scope: "chat", tags: { feature: "stream" } },
    })) {
      if (event.type === "text-delta") {
        text += event.text;
      }
    }

    expect(text).toBe("hi");
    const sent = transport.streamRequests[0]!;
    expect("attribution" in sent.request).toBe(false);
    expect((await ledger.query({ scope: "chat", tags: { feature: "stream" } })).totals.requests).toBe(1);
  });

  it("records attribution and unreported tokens when a committed stream ends without a finish event", async () => {
    const ledger = memoryUsageLedger();
    const transport = fakeTransport({
      streamScripts: [[{ type: "start" }, { type: "text-delta", text: "partial" }]],
    });
    const router = createRouter({
      providers: [custom({ id: "openai", defaultModel: "gpt-4o-mini", transport })],
      usage: ledger,
    });

    const events: StreamEvent[] = [];
    for await (const event of router.stream({
      ...REQUEST,
      attribution: { scope: "chat", tags: { feature: "no-finish" } },
    })) {
      events.push(event);
    }

    expect(events.map((event) => event.type)).toStrictEqual(["start", "text-delta"]);
    const report = await ledger.query({ scope: "chat", tags: { feature: "no-finish" } });
    expect(report.totals.requests).toBe(1);
    expect(report.totals.unreportedRequests).toBe(1);
    expect(report.totals.unpricedRequests).toBe(0);
  });

  it("keeps the captured attribution across Provider fallback without leaking it to either transport", async () => {
    const ledger = memoryUsageLedger();
    const primary = fakeTransport({ completions: [{ error: new PelenError("rate_limited") }] });
    const secondary = fakeTransport({
      completions: [{ text: "fallback-ok", usage: { inputTokens: 20, outputTokens: 10 } }],
    });
    const router = createRouter({
      providers: [
        custom({ id: "primary", defaultModel: "gpt-4o-mini", transport: primary }),
        custom({ id: "secondary", defaultModel: "claude-sonnet-4-5", transport: secondary }),
      ],
      usage: ledger,
    });

    const completion = await router.complete({
      ...REQUEST,
      attribution: { scope: "chat", sessionId: "sess-fallback", tags: { role: "fallback" } },
    });

    expect(completion.route.provider).toBe("secondary");
    expect("attribution" in primary.completionRequests[0]!.request).toBe(false);
    expect("attribution" in secondary.completionRequests[0]!.request).toBe(false);

    const recorded = await ledger.query({
      provider: "secondary",
      scope: "chat",
      sessionId: "sess-fallback",
      tags: { role: "fallback" },
    });
    expect(recorded.totals.requests).toBe(1);
    expect((await ledger.query({ provider: "primary" })).totals.requests).toBe(0);
  });

  it("keeps the captured attribution across completeObject() structured-output retries", async () => {
    const ledger = memoryUsageLedger();
    const transport = fakeTransport({
      completions: [
        { error: new PelenError("unsupported_capability") },
        { text: '{"ok":true}', usage: { inputTokens: 30, outputTokens: 15 } },
      ],
    });
    const router = createRouter({
      providers: [custom({ id: "structured", defaultModel: "gpt-4o-mini", transport })],
      usage: ledger,
    });

    const result = await router.completeObject({
      ...REQUEST,
      schema: {
        name: "Sample",
        jsonSchema: { type: "object", properties: { ok: { type: "boolean" } } },
        validate: (value) => value as { ok: boolean },
      },
      modes: ["json_schema", "json_object"],
      attribution: { scope: "eval", tags: { role: "target", runId: "run-1" } },
    });

    expect(result.value).toStrictEqual({ ok: true });
    expect(transport.completionRequests).toHaveLength(2);
    for (const sent of transport.completionRequests) {
      expect("attribution" in sent.request).toBe(false);
    }

    expect(
      (await ledger.query({ scope: "eval", tags: { role: "target", runId: "run-1" } })).totals
        .requests,
    ).toBe(1);
  });

  it("leaves the OpenCode Go session untouched while stripping attribution", async () => {
    const ledger = memoryUsageLedger();
    const recording = createRecordingFetch([{ json: CHAT_RESPONSE }]);
    const router = createRouter({
      providers: [
        opencodeGo({ apiKey: "synthetic", defaultModel: CHAT_MODEL, fetch: recording.fetch }),
      ],
      usage: ledger,
    });

    await router.complete({
      ...REQUEST,
      session: "sess-opencode",
      attribution: { scope: "chat", sessionId: "sess-opencode" },
    });

    const sent = recording.requests[0]!;
    expect(sent.headers["x-opencode-session"]).toBe("sess-opencode");
    expect(JSON.stringify(sent.body)).not.toContain("attribution");
    expect((await ledger.query({ sessionId: "sess-opencode" })).totals.requests).toBe(1);
  });
});

describe("defineAgent usage attribution", () => {
  it("preserves normalized and isolated usageAttribution on the resulting Agent Definition", () => {
    const tags: Record<string, string> = { role: "copilot" };
    const input = { scope: "eval", tags };
    const agent = defineAgent({
      name: "usage-copilot",
      systemPrompt: "Be concise.",
      usageAttribution: input,
    });

    input.scope = "chat";
    tags.role = "mutated";

    expect(agent.usageAttribution).toStrictEqual({ scope: "eval", tags: { role: "copilot" } });
  });

  it("leaves usageAttribution undefined when not configured", () => {
    const agent = defineAgent({ name: "plain", systemPrompt: "Be concise." });

    expect(agent.usageAttribution).toBeUndefined();
  });
});
