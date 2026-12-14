import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  anthropic,
  createRouter,
  custom,
  gemini,
  pelen,
  PelenError,
  lmstudio,
  openai,
  openaiCompatible,
  opencodeGo,
  RoutesExhaustedError,
} from "../../src/ai/index.js";
import type { FallbackEvent, RouterEvent, StreamEvent } from "../../src/ai/index.js";
import { currentRuntime, runtimeChildEnv, scriptRunnerArgs } from "../helpers/runtime.js";
import { createRecordingFetch, sseData } from "./helpers/fetch.js";
import { fakeTransport } from "./helpers/fake-transport.js";

const execFileAsync = promisify(execFile);

const CANARIES = {
  opencodeKey: "CANARY_OCG_KEY_9f2a",
  openaiKey: "CANARY_OAI_KEY_7b3c",
  anthropicKey: "CANARY_ANT_KEY_4d8e",
  opencodeSession: "CANARY_OCG_SESSION_1a5b",
  requestSession: "CANARY_REQ_SESSION_2c6d",
  routerAuthHeader: "CANARY_ROUTER_AUTH_3e7f",
  providerAuthHeader: "CANARY_PROVIDER_AUTH_4g8h",
  requestAuthHeader: "CANARY_REQ_AUTH_5i9j",
  routerApiKeyHeader: "CANARY_ROUTER_XAPI_6k0l",
  providerApiKeyHeader: "CANARY_PROVIDER_XAPI_7m1n",
  requestApiKeyHeader: "CANARY_REQ_XAPI_8o2p",
  forgedSessionHeader: "CANARY_FORGED_SESSION_9q3r",
  urlUserPass: "CANARY_URL_SECRET_0s4t",
  urlQueryToken: "CANARY_QUERY_TOKEN_1u5v",
  upstreamBodySecret: "CANARY_UPSTREAM_BODY_2w6x",
  validatorSecret: "CANARY_VALIDATOR_ERR_3y7z",
  customHeaderSecret: "CANARY_CUSTOM_HDR_4a8b",
  openaiProviderSecretHeader: "CANARY_OAI_PROVIDER_SECRET_5c9d",
  anthropicProviderSecretHeader: "CANARY_ANT_PROVIDER_SECRET_6e0f",
  requestSecretHeader: "CANARY_REQ_SECRET_7g1h",
  geminiKey: "CANARY_GEM_KEY_9z8y",
  geminiRouterKeyHeader: "CANARY_ROUTER_GKEY_7x6w",
  geminiProviderKeyHeader: "CANARY_PROVIDER_GKEY_5v4u",
  geminiRequestKeyHeader: "CANARY_REQ_GKEY_3t2s",
} as const;

const ALL_CANARIES: readonly string[] = Object.values(CANARIES);

const ALLOWED_ERROR_JSON_KEYS = new Set([
  "name",
  "message",
  "code",
  "route",
  "status",
  "retryAfterMs",
]);

const ALLOWED_ERROR_OWN_KEYS = new Set([
  ...ALLOWED_ERROR_JSON_KEYS,
  "stack",
  "attempts",
  // Standard JavaScriptCore (Bun) Error metadata own properties
  "line",
  "column",
  "sourceURL",
  "originalLine",
  "originalColumn",
]);

function assertNoCanary(text: string, label: string): void {
  for (const canary of ALL_CANARIES) {
    expect(text, `${label} leaked canary ${canary}`).not.toContain(canary);
  }
}

function assertCleanPelenError(error: unknown): void {
  expect(error).toBeInstanceOf(PelenError);
  const err = error as PelenError & { cause?: unknown };
  expect(err.cause).toBeUndefined();
  expect("response" in err).toBe(false);
  expect("body" in err).toBe(false);
  expect("headers" in err).toBe(false);
  expect("request" in err).toBe(false);
  expect("error" in err).toBe(false);

  for (const key of Object.getOwnPropertyNames(err)) {
    expect(ALLOWED_ERROR_OWN_KEYS.has(key), `unexpected error property: ${key}`).toBe(true);
  }

  const serialized = err.toJSON();
  for (const key of Object.keys(serialized)) {
    expect(ALLOWED_ERROR_JSON_KEYS.has(key), `unexpected error.toJSON() key: ${key}`).toBe(true);
  }

  assertNoCanary(err.message, "error.message");
  assertNoCanary(JSON.stringify(err), "JSON.stringify(error)");
  assertNoCanary(JSON.stringify(serialized), "error.toJSON()");
  if (err instanceof RoutesExhaustedError) {
    assertNoCanary(JSON.stringify(err.attempts), "RoutesExhaustedError.attempts");
  }
}

function openAiCompletionJson(content: string, model: string): unknown {
  return {
    id: "chatcmpl-sec",
    object: "chat.completion",
    created: 1_700_000_000,
    model,
    choices: [
      {
        index: 0,
        message: { role: "assistant", content },
        finish_reason: "stop",
      },
    ],
  };
}

function anthropicCompletionJson(text: string, model: string): unknown {
  return {
    id: "msg-sec",
    type: "message",
    role: "assistant",
    model,
    content: [{ type: "text", text }],
    stop_reason: "end_turn",
    usage: { input_tokens: 10, output_tokens: 5 },
  };
}

function anthropicSse(text: string): readonly string[] {
  return [
    `event: message_start\ndata: ${JSON.stringify({
      type: "message_start",
      message: { id: "msg-sse", usage: { input_tokens: 5, output_tokens: 1 } },
    })}\n\n`,
    `event: content_block_start\ndata: ${JSON.stringify({
      type: "content_block_start",
      index: 0,
      content_block: { type: "text", text: "" },
    })}\n\n`,
    `event: content_block_delta\ndata: ${JSON.stringify({
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text },
    })}\n\n`,
    `event: content_block_stop\ndata: ${JSON.stringify({
      type: "content_block_stop",
      index: 0,
    })}\n\n`,
    `event: message_delta\ndata: ${JSON.stringify({
      type: "message_delta",
      delta: { stop_reason: "end_turn" },
      usage: { output_tokens: 3 },
    })}\n\n`,
    `event: message_stop\ndata: ${JSON.stringify({ type: "message_stop" })}\n\n`,
  ];
}

describe("security and redaction regressions", () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("isolates per-provider credentials across fallback and blocks reserved header case variants", async () => {
    const recording = createRecordingFetch([
      // OpenCode Go (openai-chat) 429 -> OpenAI 429 -> Anthropic succeeds
      { status: 429, json: { error: { type: "rate_limit_error" } } },
      { status: 429, json: { error: { type: "rate_limit_error" } } },
      { json: anthropicCompletionJson("isolated ok", "claude-haiku-5-5") },
      // Reverse fallback: Anthropic 429 -> OpenAI succeeds
      { status: 429, json: { error: { type: "rate_limit_error" } } },
      { json: openAiCompletionJson("openai isolated ok", "gpt-6-luna") },
    ]);

    const router = createRouter({
      headers: [
        ["AUTHORIZATION", `Bearer ${CANARIES.routerAuthHeader}`],
        ["X-API-KEY", CANARIES.routerApiKeyHeader],
        ["X-OpenCode-Session", CANARIES.forgedSessionHeader],
        ["x-app-trace", CANARIES.customHeaderSecret],
      ],
      providers: [
        opencodeGo({
          apiKey: CANARIES.opencodeKey,
          defaultModel: "deepseek-v4.1-flash",
          session: CANARIES.opencodeSession,
          headers: new Headers({
            Authorization: `Bearer ${CANARIES.providerAuthHeader}`,
            "x-api-key": CANARIES.providerApiKeyHeader,
            "X-OpenCode-Session": CANARIES.forgedSessionHeader,
          }),
          fetch: recording.fetch,
        }),
        openai({
          apiKey: CANARIES.openaiKey,
          defaultModel: "gpt-6-luna",
          headers: {
            AUTHORIZATION: `Bearer ${CANARIES.providerAuthHeader}`,
            "X-API-KEY": CANARIES.providerApiKeyHeader,
            "X-OpenCode-Session": CANARIES.forgedSessionHeader,
          },
          fetch: recording.fetch,
        }),
        anthropic({
          apiKey: CANARIES.anthropicKey,
          defaultModel: "claude-haiku-5-5",
          headers: {
            AUTHORIZATION: `Bearer ${CANARIES.providerAuthHeader}`,
            "X-API-KEY": CANARIES.providerApiKeyHeader,
            "X-OpenCode-Session": CANARIES.forgedSessionHeader,
          },
          fetch: recording.fetch,
        }),
      ],
    });

    const res1 = await router.complete({
      session: CANARIES.requestSession,
      headers: {
        AUTHORIZATION: `Bearer ${CANARIES.requestAuthHeader}`,
        "X-API-KEY": CANARIES.requestApiKeyHeader,
        "X-OpenCode-Session": CANARIES.forgedSessionHeader,
      },
      messages: [{ role: "user", content: "Check auth isolation 1" }],
    });
    expect(res1.text).toBe("isolated ok");

    // Second router with Anthropic primary -> OpenAI fallback to test reverse direction.
    const reverseRouter = createRouter({
      headers: new Headers({
        AUTHORIZATION: `Bearer ${CANARIES.routerAuthHeader}`,
        "X-API-KEY": CANARIES.routerApiKeyHeader,
        "X-OpenCode-Session": CANARIES.forgedSessionHeader,
      }),
      providers: [
        anthropic({
          apiKey: CANARIES.anthropicKey,
          defaultModel: "claude-haiku-5-5",
          fetch: recording.fetch,
        }),
        openai({
          apiKey: CANARIES.openaiKey,
          defaultModel: "gpt-6-luna",
          fetch: recording.fetch,
        }),
      ],
    });

    const res2 = await reverseRouter.complete({
      session: CANARIES.requestSession,
      headers: [
        ["AUTHORIZATION", `Bearer ${CANARIES.requestAuthHeader}`],
        ["X-API-KEY", CANARIES.requestApiKeyHeader],
        ["X-OpenCode-Session", CANARIES.forgedSessionHeader],
      ],
      messages: [{ role: "user", content: "Check auth isolation 2" }],
    });
    expect(res2.text).toBe("openai isolated ok");

    expect(recording.requests).toHaveLength(5);
    const [ocgReq, oaiReq1, antReq1, antReq2, oaiReq2] = recording.requests;

    // OpenCode Go gets ONLY its own key and legitimate request session
    expect(ocgReq?.headers.authorization).toBe(`Bearer ${CANARIES.opencodeKey}`);
    expect(ocgReq?.headers["x-api-key"]).toBeUndefined();
    expect(ocgReq?.headers["x-opencode-session"]).toBe(CANARIES.requestSession);

    // OpenAI gets ONLY its own key and NEVER x-opencode-session or Anthropic key
    for (const oaiReq of [oaiReq1, oaiReq2]) {
      expect(oaiReq?.headers.authorization).toBe(`Bearer ${CANARIES.openaiKey}`);
      expect(oaiReq?.headers["x-api-key"]).toBeUndefined();
      expect(oaiReq?.headers["x-opencode-session"]).toBeUndefined();
      const serialized = JSON.stringify(oaiReq?.headers);
      expect(serialized).not.toContain(CANARIES.opencodeKey);
      expect(serialized).not.toContain(CANARIES.anthropicKey);
      expect(serialized).not.toContain(CANARIES.opencodeSession);
      expect(serialized).not.toContain(CANARIES.requestSession);
      expect(serialized).not.toContain(CANARIES.forgedSessionHeader);
      expect(serialized).not.toContain(CANARIES.routerAuthHeader);
      expect(serialized).not.toContain(CANARIES.providerAuthHeader);
      expect(serialized).not.toContain(CANARIES.requestAuthHeader);
    }

    // Anthropic gets ONLY its own x-api-key and NEVER authorization or x-opencode-session
    for (const antReq of [antReq1, antReq2]) {
      expect(antReq?.headers["x-api-key"]).toBe(CANARIES.anthropicKey);
      expect(antReq?.headers.authorization).toBeUndefined();
      expect(antReq?.headers["x-opencode-session"]).toBeUndefined();
      const serialized = JSON.stringify(antReq?.headers);
      expect(serialized).not.toContain(CANARIES.opencodeKey);
      expect(serialized).not.toContain(CANARIES.openaiKey);
      expect(serialized).not.toContain(CANARIES.opencodeSession);
      expect(serialized).not.toContain(CANARIES.requestSession);
      expect(serialized).not.toContain(CANARIES.forgedSessionHeader);
      expect(serialized).not.toContain(CANARIES.routerApiKeyHeader);
      expect(serialized).not.toContain(CANARIES.providerApiKeyHeader);
      expect(serialized).not.toContain(CANARIES.requestApiKeyHeader);
    }

    recording.assertExhausted();
  });

  it("redacts all secret canaries from errors, attempts, hooks, credential URLs, malformed bodies, and validators across both transports", async () => {
    const events: RouterEvent[] = [];
    const fallbacks: FallbackEvent[] = [];

    const recording = createRecordingFetch([
      // 1) OpenAI Chat returns 429 with structured body containing secret canaries
      {
        status: 429,
        json: {
          error: {
            type: "rate_limit_error",
            message: `upstream leak ${CANARIES.upstreamBodySecret} key=${CANARIES.openaiKey} session=${CANARIES.opencodeSession}`,
          },
        },
      },
      // 2) Anthropic Messages returns 500 with malformed non-JSON HTML/text containing secret canaries
      {
        status: 500,
        text: `<html>500 secret=${CANARIES.upstreamBodySecret} x-api-key=${CANARIES.anthropicKey} url=https://user:${CANARIES.urlUserPass}@api.example.test/?token=${CANARIES.urlQueryToken}</html>`,
      },
      // 3) Anthropic Messages stream fails with 401 containing secret canaries
      {
        status: 401,
        json: {
          error: {
            type: "authentication_error",
            message: `bad key ${CANARIES.anthropicKey} ${CANARIES.upstreamBodySecret}`,
          },
        },
      },
      // 4) OpenAI Chat returns valid JSON, then caller validator throws message containing secret canary
      {
        json: openAiCompletionJson('{"value":"ok"}', "gpt-6-luna"),
      },
      // 5) Anthropic Messages returns 400 with secret canary in body
      {
        status: 400,
        json: {
          error: {
            type: "invalid_request_error",
            message: `rejected ${CANARIES.upstreamBodySecret}`,
          },
        },
      },
    ]);

    const credUrlProviderId = `https://user:${CANARIES.urlUserPass}@openai.example.test/v1?api_key=${CANARIES.urlQueryToken}`;
    const credUrlAnthropicId = `https://user:${CANARIES.urlUserPass}@anthropic.example.test/v1?token=${CANARIES.urlQueryToken}`;

    const router = createRouter({
      headers: {
        AUTHORIZATION: `Bearer ${CANARIES.routerAuthHeader}`,
        "X-API-KEY": CANARIES.routerApiKeyHeader,
        "X-OpenCode-Session": CANARIES.forgedSessionHeader,
      },
      hooks: {
        onEvent(event) {
          events.push(event);
        },
        onFallback(event) {
          fallbacks.push(event);
        },
      },
      providers: [
        openai({
          id: credUrlProviderId,
          apiKey: CANARIES.openaiKey,
          baseURL: `https://user:${CANARIES.urlUserPass}@openai.example.test/v1?api_key=${CANARIES.urlQueryToken}`,
          defaultModel: "gpt-6-luna",
          headers: { "x-provider-secret": CANARIES.openaiProviderSecretHeader },
          fetch: recording.fetch,
        }),
        anthropic({
          id: credUrlAnthropicId,
          apiKey: CANARIES.anthropicKey,
          baseURL: `https://user:${CANARIES.urlUserPass}@anthropic.example.test/v1?token=${CANARIES.urlQueryToken}`,
          defaultModel: "claude-haiku-5-5",
          headers: { "x-provider-secret": CANARIES.anthropicProviderSecretHeader },
          fetch: recording.fetch,
        }),
      ],
    });

    // Scenario A: Both providers fail -> RoutesExhaustedError + hooks must redact all canaries
    let caughtExhausted: unknown;
    try {
      await router.complete({
        session: CANARIES.requestSession,
        headers: { "x-request-secret": CANARIES.requestSecretHeader },
        messages: [{ role: "user", content: "Trigger full exhaustion" }],
      });
    } catch (error) {
      caughtExhausted = error;
    }
    expect(caughtExhausted).toBeInstanceOf(RoutesExhaustedError);
    assertCleanPelenError(caughtExhausted);

    // Scenario B: Anthropic stream 401 auth failure -> clean PelenError (fresh router, no prior cooldown)
    const validatorRouter = createRouter({
      hooks: {
        onEvent(event) {
          events.push(event);
        },
        onFallback(event) {
          fallbacks.push(event);
        },
      },
      providers: [
        openai({
          apiKey: CANARIES.openaiKey,
          defaultModel: "gpt-6-luna",
          headers: { "x-provider-secret": CANARIES.openaiProviderSecretHeader },
          fetch: recording.fetch,
        }),
        anthropic({
          id: credUrlAnthropicId,
          apiKey: CANARIES.anthropicKey,
          baseURL: `https://user:${CANARIES.urlUserPass}@anthropic.example.test/v1?token=${CANARIES.urlQueryToken}`,
          defaultModel: "claude-haiku-5-5",
          headers: { "x-provider-secret": CANARIES.anthropicProviderSecretHeader },
          fetch: recording.fetch,
        }),
      ],
    });

    let caughtStreamAuth: unknown;
    try {
      for await (const _event of validatorRouter.stream({
        provider: credUrlAnthropicId,
        headers: { "x-request-secret": CANARIES.requestSecretHeader },
        messages: [{ role: "user", content: "Trigger anthropic stream auth failure" }],
      })) {
        void _event;
      }
    } catch (error) {
      caughtStreamAuth = error;
    }
    assertCleanPelenError(caughtStreamAuth);
    expect((caughtStreamAuth as PelenError).code).toBe("auth");

    // Scenario C: Validator throws secret canary in completeObject
    let caughtValidator: unknown;
    try {
      await validatorRouter.completeObject({
        provider: "openai",
        headers: { "x-request-secret": CANARIES.requestSecretHeader },
        messages: [{ role: "user", content: "Trigger validator failure" }],
        schema: {
          name: "secret_check",
          jsonSchema: { type: "object", properties: { value: { type: "string" } } },
          validate() {
            throw new Error(`validation leaked ${CANARIES.validatorSecret} ${CANARIES.openaiKey}`);
          },
        },
      });
    } catch (error) {
      caughtValidator = error;
    }
    assertCleanPelenError(caughtValidator);
    expect((caughtValidator as PelenError).code).toBe("invalid_output");

    // Scenario D: Anthropic 400 error body containing secret canary
    let caughtAnthropic400: unknown;
    try {
      await validatorRouter.complete({
        provider: credUrlAnthropicId,
        headers: { "x-request-secret": CANARIES.requestSecretHeader },
        messages: [{ role: "user", content: "Trigger anthropic 400" }],
      });
    } catch (error) {
      caughtAnthropic400 = error;
    }
    assertCleanPelenError(caughtAnthropic400);
    expect((caughtAnthropic400 as PelenError).code).toBe("invalid_request");

    // Confirm provider-level and request-level secret headers were actually sent on failing requests
    expect(recording.requests).toHaveLength(5);
    expect(recording.requests[0]?.headers["x-provider-secret"]).toBe(
      CANARIES.openaiProviderSecretHeader,
    );
    expect(recording.requests[0]?.headers["x-request-secret"]).toBe(CANARIES.requestSecretHeader);
    expect(recording.requests[1]?.headers["x-provider-secret"]).toBe(
      CANARIES.anthropicProviderSecretHeader,
    );
    expect(recording.requests[1]?.headers["x-request-secret"]).toBe(CANARIES.requestSecretHeader);
    expect(recording.requests[2]?.headers["x-provider-secret"]).toBe(
      CANARIES.anthropicProviderSecretHeader,
    );
    expect(recording.requests[2]?.headers["x-request-secret"]).toBe(CANARIES.requestSecretHeader);
    expect(recording.requests[3]?.headers["x-provider-secret"]).toBe(
      CANARIES.openaiProviderSecretHeader,
    );
    expect(recording.requests[3]?.headers["x-request-secret"]).toBe(CANARIES.requestSecretHeader);
    expect(recording.requests[4]?.headers["x-provider-secret"]).toBe(
      CANARIES.anthropicProviderSecretHeader,
    );
    expect(recording.requests[4]?.headers["x-request-secret"]).toBe(CANARIES.requestSecretHeader);

    // Verify all captured diagnostic hooks contain zero secret canaries
    expect(events.length).toBeGreaterThan(0);
    expect(fallbacks.length).toBeGreaterThan(0);
    assertNoCanary(JSON.stringify(events), "onEvent payloads");
    assertNoCanary(JSON.stringify(fallbacks), "onFallback payloads");

    recording.assertExhausted();
  });

  it("performs zero credential file reads and zero HTTP calls on cold import and Router construction", async (ctx) => {
    const tempDir = await mkdtemp(join(tmpdir(), "pelen-cold-import-"));
    tempDirs.push(tempDir);
    const authFile = join(tempDir, "auth.json");
    const cooldownPath = join(tempDir, "cooldowns.json");
    await writeFile(authFile, JSON.stringify({ "opencode-go": { key: CANARIES.opencodeKey } }), "utf8");
    // Positive control: a sentinel read through a named `node:fs/promises` import, the same binding
    // style `dist/ai/fs/*` uses. If the child's interceptors miss it, they would miss a credential read too.
    const sentinelFile = join(tempDir, "sentinel.txt");
    const sentinelReaderPath = join(tempDir, "sentinel-reader.mjs");
    await writeFile(sentinelFile, "sentinel", "utf8");
    await writeFile(
      sentinelReaderPath,
      `import { readFile } from "node:fs/promises";\nexport const readSentinel = (path) => readFile(path, "utf8");\n`,
      "utf8",
    );

    const distEntryUrl = pathToFileURL(resolve(process.cwd(), "dist/index.js")).href;
    const distAiFsUrl = pathToFileURL(resolve(process.cwd(), "dist/ai/fs/index.js")).href;

    const script = `
      import fs from "node:fs";
      import fsp from "node:fs/promises";
      import http from "node:http";
      import https from "node:https";
      import module from "node:module";

      const fsReads = [];
      const httpCalls = [];
      // Record path reads only: a numeric fd read always follows an open() that was already recorded.
      const record = (kind, target) => {
        if (typeof target === "number") return;
        fsReads.push([kind, String(target)]);
      };

      const origFspReadFile = fsp.readFile;
      fsp.readFile = async (...args) => {
        record("fsp.readFile", args[0]);
        return origFspReadFile(...args);
      };
      const origFspOpen = fsp.open;
      fsp.open = async (...args) => {
        record("fsp.open", args[0]);
        return origFspOpen(...args);
      };
      const origReadFileSync = fs.readFileSync;
      fs.readFileSync = (...args) => {
        record("fs.readFileSync", args[0]);
        return origReadFileSync(...args);
      };
      const origOpenSync = fs.openSync;
      fs.openSync = (...args) => {
        record("fs.openSync", args[0]);
        return origOpenSync(...args);
      };

      globalThis.fetch = async (input) => {
        httpCalls.push(["fetch", String(input)]);
        throw new Error("unexpected fetch");
      };
      http.request = (...args) => {
        httpCalls.push(["http.request", String(args[0])]);
        throw new Error("unexpected http.request");
      };
      https.request = (...args) => {
        httpCalls.push(["https.request", String(args[0])]);
        throw new Error("unexpected https.request");
      };

      module.syncBuiltinESMExports?.();

      const sentinelFile = ${JSON.stringify(sentinelFile)};
      const { readSentinel } = await import(${JSON.stringify(pathToFileURL(sentinelReaderPath).href)});
      await readSentinel(sentinelFile);
      const readControlIntercepted = fsReads.some(([, p]) => p === sentinelFile);

      const sdk = await import(${JSON.stringify(distEntryUrl)});
      const fsKit = await import(${JSON.stringify(distAiFsUrl)});

      const r1 = sdk.createRouter({
        cooldowns: fsKit.fileCooldownStore({ path: ${JSON.stringify(cooldownPath)} }),
        providers: [
          sdk.opencodeGo({ defaultModel: "deepseek-v4.1-flash", credentialSource: fsKit.openCodeAuthFile({ path: ${JSON.stringify(authFile)} }) }),
          sdk.openai({ defaultModel: "gpt-6-luna" }),
          sdk.anthropic({ defaultModel: "claude-haiku-5-5" }),
          sdk.gemini({ defaultModel: "gemini-4-hydrogen" }),
          sdk.lmstudio({ defaultModel: "local-model" }),
          sdk.openaiCompatible({ id: "compat", baseURL: "http://127.0.0.1:8080/v1", defaultModel: "m" }),
        ],
      });

      const r2 = sdk.pelen()
        .use(sdk.opencodeGo({ defaultModel: "deepseek-v4.1-flash", credentialSource: fsKit.openCodeAuthFile({ path: ${JSON.stringify(authFile)} }) }))
        .use(sdk.openai({ defaultModel: "gpt-6-luna" }))
        .use(sdk.anthropic({ defaultModel: "claude-haiku-5-5" }))
        .use(sdk.gemini({ defaultModel: "gemini-4-hydrogen" }))
        .build();

      // Exclude Node's own ESM loader reads of package dist/ or node_modules/ source files.
      const distRoot = ${JSON.stringify(resolve(process.cwd(), "dist"))};
      const nodeModulesRoot = ${JSON.stringify(resolve(process.cwd(), "node_modules"))};
      const packageJsonPath = ${JSON.stringify(resolve(process.cwd(), "package.json"))};
      const nonModuleReads = fsReads.filter(([, p]) => {
        const normalized = p.startsWith("file://") ? new URL(p).pathname : p;
        if (
          normalized.startsWith(distRoot) ||
          normalized.startsWith(nodeModulesRoot) ||
          normalized === packageJsonPath ||
          normalized === sentinelFile ||
          normalized === ${JSON.stringify(sentinelReaderPath)}
        ) {
          return false;
        }
        return true;
      });

      console.log(JSON.stringify({
        hasRouters: typeof r1.complete === "function" && typeof r2.complete === "function",
        readControlIntercepted,
        nonModuleReads,
        httpCalls,
      }));
    `;

    const scriptPath = join(tempDir, "cold-import.mjs");
    await writeFile(scriptPath, script, "utf8");
    const runtime = currentRuntime();
    const { command, args } = scriptRunnerArgs(scriptPath, runtime);
    const { stdout } = await execFileAsync(command, args, {
      cwd: process.cwd(),
      env: { PATH: process.env.PATH ?? "", HOME: tempDir, ...runtimeChildEnv(runtime) },
      timeout: 30_000,
    });

    const parsed = JSON.parse(stdout.trim()) as {
      hasRouters: boolean;
      readControlIntercepted: boolean;
      nonModuleReads: unknown[];
      httpCalls: unknown[];
    };

    expect(parsed.hasRouters).toBe(true);
    expect(parsed.httpCalls).toEqual([]);
    // Node is the authoritative zero-credential-read check: syncBuiltinESMExports rebinds named
    // ESM imports there, so the control must be intercepted and the read assertion is never vacuous.
    if (runtime === "node") expect(parsed.readControlIntercepted).toBe(true);
    // Bun/Deno do not rebind named `node:fs` imports after patching, so a missed control read proves
    // nothing off Node; any read that is still recorded is a violation on every Runtime.
    if (!parsed.readControlIntercepted) {
      await ctx.annotate(`zero-credential-read control unobserved on ${runtime}: fs interceptors cannot observe named imports`);
    }
    expect(parsed.nonModuleReads).toEqual([]);
  }, 40_000);

  it("honors custom fetch for every built-in provider HTTP operation (complete, stream, listModels, probe)", async () => {
    const globalFetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("global fetch must never be used"));

    const ocgRecording = createRecordingFetch([
      // opencode-go (openai-chat) complete + stream
      { json: openAiCompletionJson("ocg-oai", "deepseek-v4.1-flash") },
      {
        sse: [
          sseData({
            id: "c1",
            object: "chat.completion.chunk",
            created: 1_700_000_000,
            model: "deepseek-v4.1-flash",
            choices: [{ index: 0, delta: { content: "s1" }, finish_reason: "stop" }],
          }),
          sseData("[DONE]"),
        ],
      },
      // opencode-go (anthropic-messages) complete + stream
      { json: anthropicCompletionJson("ocg-ant", "claude-haiku-5-5") },
      { sse: anthropicSse("s2") },
      // listModels + probe
      { json: { object: "list", data: [{ id: "deepseek-v4.1-flash" }] } },
      { json: { object: "list", data: [] } },
    ]);

    const oaiRecording = createRecordingFetch([
      { json: openAiCompletionJson("oai", "gpt-6-luna") },
      {
        sse: [
          sseData({
            id: "c2",
            object: "chat.completion.chunk",
            created: 1_700_000_000,
            model: "gpt-6-luna",
            choices: [{ index: 0, delta: { content: "s3" }, finish_reason: "stop" }],
          }),
          sseData("[DONE]"),
        ],
      },
      { json: { object: "list", data: [{ id: "gpt-6-luna" }] } },
      { json: { object: "list", data: [] } },
    ]);

    const antRecording = createRecordingFetch([
      { json: anthropicCompletionJson("ant", "claude-haiku-5-5") },
      { sse: anthropicSse("s4") },
      { json: { data: [{ id: "claude-haiku-5-5" }] } },
      { json: { data: [] } },
    ]);

    const compatRecording = createRecordingFetch([
      { json: openAiCompletionJson("compat", "compat-model") },
      {
        sse: [
          sseData({
            id: "c3",
            object: "chat.completion.chunk",
            created: 1_700_000_000,
            model: "compat-model",
            choices: [{ index: 0, delta: { content: "s5" }, finish_reason: "stop" }],
          }),
          sseData("[DONE]"),
        ],
      },
      { json: { object: "list", data: [{ id: "compat-model" }] } },
      { json: { object: "list", data: [] } },
    ]);

    const lmsRecording = createRecordingFetch([
      { json: openAiCompletionJson("lms", "lms-model") },
      {
        sse: [
          sseData({
            id: "c4",
            object: "chat.completion.chunk",
            created: 1_700_000_000,
            model: "lms-model",
            choices: [{ index: 0, delta: { content: "s6" }, finish_reason: "stop" }],
          }),
          sseData("[DONE]"),
        ],
      },
      { json: { object: "list", data: [{ id: "lms-model" }] } },
      { json: { object: "list", data: [] } },
    ]);

    const gemRecording = createRecordingFetch([
      {
        json: {
          candidates: [{ content: { parts: [{ text: "gem" }] }, finishReason: "STOP" }],
        },
      },
      {
        sse: [
          sseData({
            candidates: [{ content: { parts: [{ text: "s7" }] }, finishReason: "STOP" }],
          }),
        ],
      },
      {
        json: {
          models: [
            {
              name: "models/gemini-4-hydrogen",
              supportedGenerationMethods: ["generateContent"],
            },
          ],
        },
      },
      { json: { models: [] } },
    ]);

    const router = pelen({
      providers: [
        opencodeGo({
          apiKey: CANARIES.opencodeKey,
          defaultModel: "deepseek-v4.1-flash",
          allow: ["deepseek-v4.1-flash", "claude-haiku-5-5"],
          fetch: ocgRecording.fetch,
        }),
        openai({
          apiKey: CANARIES.openaiKey,
          defaultModel: "gpt-6-luna",
          fetch: oaiRecording.fetch,
        }),
        anthropic({
          apiKey: CANARIES.anthropicKey,
          defaultModel: "claude-haiku-5-5",
          fetch: antRecording.fetch,
        }),
        gemini({
          apiKey: CANARIES.geminiKey,
          defaultModel: "gemini-4-hydrogen",
          fetch: gemRecording.fetch,
        }),
        openaiCompatible({
          id: "compat",
          baseURL: "http://127.0.0.1:9001/v1",
          defaultModel: "compat-model",
          fetch: compatRecording.fetch,
        }),
        lmstudio({
          defaultModel: "lms-model",
          fetch: lmsRecording.fetch,
        }),
      ],
    });

    const targets: Array<{ provider: string; model?: string; expected: string }> = [
      { provider: "opencode-go", model: "deepseek-v4.1-flash", expected: "ocg-oai" },
      { provider: "opencode-go", model: "claude-haiku-5-5", expected: "ocg-ant" },
      { provider: "openai", expected: "oai" },
      { provider: "anthropic", expected: "ant" },
      { provider: "gemini", expected: "gem" },
      { provider: "compat", expected: "compat" },
      { provider: "lmstudio", expected: "lms" },
    ];

    for (const target of targets) {
      const completed = await router.complete({
        provider: target.provider,
        ...(target.model !== undefined ? { model: target.model } : {}),
        messages: [{ role: "user", content: "ping" }],
      });
      expect(completed.text).toBe(target.expected);

      const events: StreamEvent[] = [];
      for await (const event of router.stream({
        provider: target.provider,
        ...(target.model !== undefined ? { model: target.model } : {}),
        messages: [{ role: "user", content: "stream ping" }],
      })) {
        events.push(event);
      }
      expect(events.some((e) => e.type === "finish")).toBe(true);
    }

    const catalog = await router.listModels({ refresh: true });
    expect(catalog.models.length).toBeGreaterThanOrEqual(5);

    const status = await router.status({ probe: true });
    expect(status.providers.every((p) => p.health === "ready")).toBe(true);

    expect(globalFetchSpy).not.toHaveBeenCalled();
    const totalRequests =
      ocgRecording.requests.length +
      oaiRecording.requests.length +
      antRecording.requests.length +
      gemRecording.requests.length +
      compatRecording.requests.length +
      lmsRecording.requests.length;
    expect(totalRequests).toBe(26);
    ocgRecording.assertExhausted();
    oaiRecording.assertExhausted();
    antRecording.assertExhausted();
    gemRecording.assertExhausted();
    compatRecording.assertExhausted();
    lmsRecording.assertExhausted();
  });

  it("isolates Gemini credentials from OpenAI during fallback and keeps Google keys out of hooks, status and errors", async () => {
    const events: RouterEvent[] = [];
    const fallbacks: FallbackEvent[] = [];
    const googleHeaderCanaries = [
      CANARIES.geminiKey,
      CANARIES.geminiRouterKeyHeader,
      CANARIES.geminiProviderKeyHeader,
      CANARIES.geminiRequestKeyHeader,
    ];

    const geminiRecording = createRecordingFetch([
      {
        status: 429,
        json: {
          error: {
            code: 429,
            status: "RESOURCE_EXHAUSTED",
            message: `upstream leak ${CANARIES.geminiKey} ${CANARIES.geminiRouterKeyHeader} ${CANARIES.geminiProviderKeyHeader} ${CANARIES.geminiRequestKeyHeader}`,
          },
        },
      },
    ]);
    const oaiRecording = createRecordingFetch([
      { json: openAiCompletionJson("oai after gemini", "gpt-6-luna") },
    ]);

    const router = createRouter({
      headers: { "X-Goog-Api-Key": CANARIES.geminiRouterKeyHeader },
      hooks: {
        onEvent(event) {
          events.push(event);
        },
        onFallback(event) {
          fallbacks.push(event);
        },
      },
      providers: [
        gemini({
          apiKey: CANARIES.geminiKey,
          defaultModel: "gemini-4-hydrogen",
          baseURL: "https://gemini.invalid/v1beta",
          headers: new Headers({ "x-GOOG-api-KEY": CANARIES.geminiProviderKeyHeader }),
          fetch: geminiRecording.fetch,
        }),
        openai({
          apiKey: CANARIES.openaiKey,
          defaultModel: "gpt-6-luna",
          fetch: oaiRecording.fetch,
        }),
      ],
    });

    const completion = await router.complete({
      headers: [["x-goog-API-key", CANARIES.geminiRequestKeyHeader]],
      messages: [{ role: "user", content: "Gemini then OpenAI" }],
    });
    expect(completion.text).toBe("oai after gemini");

    expect(geminiRecording.requests).toHaveLength(1);
    const geminiReq = geminiRecording.requests[0];
    expect(geminiReq?.headers["x-goog-api-key"]).toBe(CANARIES.geminiKey);
    expect(geminiReq?.headers.authorization).toBeUndefined();
    const geminiHeaders = JSON.stringify(geminiReq?.headers);
    const geminiUrl = geminiReq?.url ?? "";
    for (const canary of googleHeaderCanaries) {
      if (canary !== CANARIES.geminiKey) expect(geminiHeaders).not.toContain(canary);
      expect(geminiUrl).not.toContain(canary);
    }
    expect(geminiHeaders).not.toContain(CANARIES.openaiKey);

    expect(oaiRecording.requests).toHaveLength(1);
    const oaiReq = oaiRecording.requests[0];
    expect(oaiReq?.headers.authorization).toBe(`Bearer ${CANARIES.openaiKey}`);
    expect(oaiReq?.headers["x-goog-api-key"]).toBeUndefined();
    const oaiHeaders = JSON.stringify(oaiReq?.headers);
    const oaiUrl = oaiReq?.url ?? "";
    for (const canary of googleHeaderCanaries) {
      expect(oaiHeaders).not.toContain(canary);
      expect(oaiUrl).not.toContain(canary);
    }

    const status = await router.status();
    assertNoCanary(JSON.stringify(status), "router.status()");
    assertNoCanary(JSON.stringify(events), "onEvent payloads");
    assertNoCanary(JSON.stringify(fallbacks), "onFallback payloads");

    const errorRecording = createRecordingFetch([
      {
        status: 400,
        json: {
          error: {
            code: 400,
            status: "INVALID_ARGUMENT",
            message: `rejected ${CANARIES.geminiKey} ${CANARIES.geminiRouterKeyHeader}`,
          },
        },
      },
    ]);
    const errorRouter = createRouter({
      headers: { "X-Goog-Api-Key": CANARIES.geminiRouterKeyHeader },
      providers: [
        gemini({
          apiKey: CANARIES.geminiKey,
          defaultModel: "gemini-4-hydrogen",
          baseURL: "https://gemini.invalid/v1beta",
          fetch: errorRecording.fetch,
        }),
      ],
    });
    let caughtError: unknown;
    try {
      await errorRouter.complete({
        headers: [["X-Goog-Api-Key", CANARIES.geminiRequestKeyHeader]],
        messages: [{ role: "user", content: "Gemini error surface" }],
      });
    } catch (error) {
      caughtError = error;
    }
    expect((caughtError as PelenError).code).toBe("invalid_request");
    assertCleanPelenError(caughtError);
    expect(errorRecording.requests[0]?.headers["x-goog-api-key"]).toBe(CANARIES.geminiKey);

    geminiRecording.assertExhausted();
    oaiRecording.assertExhausted();
    errorRecording.assertExhausted();
  });

  it("isolates Gemini credentials from Anthropic with tuple, Headers and object header forms", async () => {
    const geminiRecording = createRecordingFetch([
      {
        status: 429,
        json: { error: { code: 429, status: "RESOURCE_EXHAUSTED" } },
      },
    ]);
    const antRecording = createRecordingFetch([
      { json: anthropicCompletionJson("anthropic after gemini", "claude-haiku-5-5") },
    ]);

    const router = createRouter({
      headers: new Headers({ "X-Goog-Api-Key": CANARIES.geminiRouterKeyHeader }),
      providers: [
        gemini({
          apiKey: CANARIES.geminiKey,
          defaultModel: "gemini-4-hydrogen",
          baseURL: "https://gemini.invalid/v1beta",
          headers: [["x-Goog-API-Key", CANARIES.geminiProviderKeyHeader]],
          fetch: geminiRecording.fetch,
        }),
        anthropic({
          apiKey: CANARIES.anthropicKey,
          defaultModel: "claude-haiku-5-5",
          fetch: antRecording.fetch,
        }),
      ],
    });

    const completion = await router.complete({
      headers: { "X-GOOG-API-KEY": CANARIES.geminiRequestKeyHeader },
      messages: [{ role: "user", content: "Gemini then Anthropic" }],
    });
    expect(completion.text).toBe("anthropic after gemini");

    const geminiReq = geminiRecording.requests[0];
    expect(geminiReq?.headers["x-goog-api-key"]).toBe(CANARIES.geminiKey);
    const geminiHeaders = JSON.stringify(geminiReq?.headers);
    expect(geminiHeaders).not.toContain(CANARIES.geminiRouterKeyHeader);
    expect(geminiHeaders).not.toContain(CANARIES.geminiProviderKeyHeader);
    expect(geminiHeaders).not.toContain(CANARIES.geminiRequestKeyHeader);
    expect(geminiHeaders).not.toContain(CANARIES.anthropicKey);

    const antReq = antRecording.requests[0];
    expect(antReq?.headers["x-api-key"]).toBe(CANARIES.anthropicKey);
    expect(antReq?.headers.authorization).toBeUndefined();
    expect(antReq?.headers["x-goog-api-key"]).toBeUndefined();
    const antHeaders = JSON.stringify(antReq?.headers);
    const antUrl = antReq?.url ?? "";
    for (const canary of [
      CANARIES.geminiKey,
      CANARIES.geminiRouterKeyHeader,
      CANARIES.geminiProviderKeyHeader,
      CANARIES.geminiRequestKeyHeader,
    ]) {
      expect(antHeaders).not.toContain(canary);
      expect(antUrl).not.toContain(canary);
    }

    geminiRecording.assertExhausted();
    antRecording.assertExhausted();
  });

  it("keeps Google keys out of OpenCode Go session headers during Gemini fallback", async () => {
    const geminiRecording = createRecordingFetch([
      {
        status: 429,
        json: { error: { code: 429, status: "RESOURCE_EXHAUSTED" } },
      },
    ]);
    const ocgRecording = createRecordingFetch([
      { json: openAiCompletionJson("ocg after gemini", "deepseek-v4.1-flash") },
    ]);

    const router = createRouter({
      headers: { "X-Goog-Api-Key": CANARIES.geminiRouterKeyHeader },
      providers: [
        gemini({
          apiKey: CANARIES.geminiKey,
          defaultModel: "gemini-4-hydrogen",
          baseURL: "https://gemini.invalid/v1beta",
          fetch: geminiRecording.fetch,
        }),
        opencodeGo({
          apiKey: CANARIES.opencodeKey,
          defaultModel: "deepseek-v4.1-flash",
          session: CANARIES.opencodeSession,
          fetch: ocgRecording.fetch,
        }),
      ],
    });

    const completion = await router.complete({
      session: CANARIES.requestSession,
      headers: [["X-Goog-Api-Key", CANARIES.geminiRequestKeyHeader]],
      messages: [{ role: "user", content: "Gemini then OpenCode Go" }],
    });
    expect(completion.text).toBe("ocg after gemini");

    const geminiReq = geminiRecording.requests[0];
    expect(geminiReq?.headers["x-goog-api-key"]).toBe(CANARIES.geminiKey);
    expect(geminiReq?.headers["x-opencode-session"]).toBeUndefined();
    const geminiHeaders = JSON.stringify(geminiReq?.headers);
    expect(geminiHeaders).not.toContain(CANARIES.opencodeSession);
    expect(geminiHeaders).not.toContain(CANARIES.requestSession);
    expect(geminiHeaders).not.toContain(CANARIES.opencodeKey);

    const ocgReq = ocgRecording.requests[0];
    expect(ocgReq?.headers.authorization).toBe(`Bearer ${CANARIES.opencodeKey}`);
    expect(ocgReq?.headers["x-opencode-session"]).toBe(CANARIES.requestSession);
    expect(ocgReq?.headers["x-goog-api-key"]).toBeUndefined();
    const ocgHeaders = JSON.stringify(ocgReq?.headers);
    const ocgUrl = ocgReq?.url ?? "";
    for (const canary of [
      CANARIES.geminiKey,
      CANARIES.geminiRouterKeyHeader,
      CANARIES.geminiRequestKeyHeader,
    ]) {
      expect(ocgHeaders).not.toContain(canary);
      expect(ocgUrl).not.toContain(canary);
    }

    geminiRecording.assertExhausted();
    ocgRecording.assertExhausted();
  });

  it("never forwards the resolved Gemini key to a custom transport during fallback", async () => {
    const geminiRecording = createRecordingFetch([
      {
        status: 429,
        json: { error: { code: 429, status: "RESOURCE_EXHAUSTED" } },
      },
    ]);
    const secondary = fakeTransport({ completions: [{ text: "custom after gemini" }] });

    const router = createRouter({
      headers: { "X-Goog-Api-Key": CANARIES.geminiRouterKeyHeader },
      providers: [
        gemini({
          apiKey: CANARIES.geminiKey,
          defaultModel: "gemini-4-hydrogen",
          baseURL: "https://gemini.invalid/v1beta",
          headers: new Headers({ "x-GOOG-api-KEY": CANARIES.geminiProviderKeyHeader }),
          fetch: geminiRecording.fetch,
        }),
        custom({ id: "secondary", defaultModel: "secondary-default", transport: secondary }),
      ],
    });

    const completion = await router.complete({
      headers: {
        "x-request-secret": CANARIES.requestSecretHeader,
        "X-Goog-API-Key": CANARIES.geminiRequestKeyHeader,
      },
      messages: [{ role: "user", content: "Gemini then custom" }],
    });
    expect(completion.text).toBe("custom after gemini");

    const geminiReq = geminiRecording.requests[0];
    expect(geminiReq?.headers["x-goog-api-key"]).toBe(CANARIES.geminiKey);
    expect(geminiReq?.headers["x-request-secret"]).toBe(CANARIES.requestSecretHeader);
    expect(JSON.stringify(geminiReq?.headers)).not.toContain(CANARIES.geminiRouterKeyHeader);
    expect(JSON.stringify(geminiReq?.headers)).not.toContain(CANARIES.geminiProviderKeyHeader);
    expect(JSON.stringify(geminiReq?.headers)).not.toContain(CANARIES.geminiRequestKeyHeader);
    expect(JSON.stringify(geminiReq?.headers)).not.toContain(CANARIES.openaiKey);

    expect(secondary.requests).toHaveLength(1);
    const customRequest = secondary.requests[0];
    const customHeaders = JSON.stringify(customRequest?.headers ?? {});
    expect(customRequest?.headers["x-request-secret"]).toBe(CANARIES.requestSecretHeader);
    expect(customHeaders).not.toContain(CANARIES.geminiKey);
    expect(customHeaders).not.toContain(CANARIES.geminiRouterKeyHeader);
    expect(customHeaders).not.toContain(CANARIES.geminiProviderKeyHeader);
    expect(customHeaders).not.toContain(CANARIES.geminiRequestKeyHeader);
    expect(customRequest?.headers["x-goog-api-key"]).toBeUndefined();
    expect(new Headers(customRequest?.request?.headers).get("x-goog-api-key")).toBeNull();

    geminiRecording.assertExhausted();
  });

  it("isolates OpenAI and Anthropic credentials when falling back to Gemini", async () => {
    const oaiRecording = createRecordingFetch([
      { status: 429, json: { error: { type: "rate_limit_error" } } },
    ]);
    const antRecording = createRecordingFetch([
      { status: 429, json: { error: { type: "rate_limit_error" } } },
    ]);
    const geminiRecording = createRecordingFetch([
      {
        json: {
          candidates: [
            { content: { parts: [{ text: "gemini after others" }] }, finishReason: "STOP" },
          ],
        },
      },
    ]);

    const router = createRouter({
      headers: [
        ["AUTHORIZATION", `Bearer ${CANARIES.routerAuthHeader}`],
        ["X-API-KEY", CANARIES.routerApiKeyHeader],
        ["X-Goog-Api-Key", CANARIES.geminiRouterKeyHeader],
      ],
      providers: [
        openai({
          apiKey: CANARIES.openaiKey,
          defaultModel: "gpt-6-luna",
          fetch: oaiRecording.fetch,
        }),
        anthropic({
          apiKey: CANARIES.anthropicKey,
          defaultModel: "claude-haiku-5-5",
          fetch: antRecording.fetch,
        }),
        gemini({
          apiKey: CANARIES.geminiKey,
          defaultModel: "gemini-4-hydrogen",
          baseURL: "https://gemini.invalid/v1beta",
          headers: {
            Authorization: `Bearer ${CANARIES.providerAuthHeader}`,
            "x-api-key": CANARIES.providerApiKeyHeader,
            "X-Goog-Api-Key": CANARIES.geminiProviderKeyHeader,
          },
          fetch: geminiRecording.fetch,
        }),
      ],
    });

    const completion = await router.complete({
      session: CANARIES.requestSession,
      headers: {
        Authorization: `Bearer ${CANARIES.requestAuthHeader}`,
        "X-API-KEY": CANARIES.requestApiKeyHeader,
        "x-goog-api-key": CANARIES.geminiRequestKeyHeader,
      },
      messages: [{ role: "user", content: "OpenAI and Anthropic then Gemini" }],
    });
    expect(completion.text).toBe("gemini after others");

    const geminiReq = geminiRecording.requests[0];
    expect(geminiReq?.headers["x-goog-api-key"]).toBe(CANARIES.geminiKey);
    expect(geminiReq?.headers.authorization).toBeUndefined();
    expect(geminiReq?.headers["x-api-key"]).toBeUndefined();
    expect(geminiReq?.headers["x-opencode-session"]).toBeUndefined();
    const serialized = JSON.stringify(geminiReq?.headers);
    for (const canary of [
      CANARIES.openaiKey,
      CANARIES.anthropicKey,
      CANARIES.requestSession,
      CANARIES.routerAuthHeader,
      CANARIES.providerAuthHeader,
      CANARIES.requestAuthHeader,
      CANARIES.routerApiKeyHeader,
      CANARIES.providerApiKeyHeader,
      CANARIES.requestApiKeyHeader,
      CANARIES.geminiRouterKeyHeader,
      CANARIES.geminiProviderKeyHeader,
      CANARIES.geminiRequestKeyHeader,
    ]) {
      expect(serialized).not.toContain(canary);
    }

    oaiRecording.assertExhausted();
    antRecording.assertExhausted();
    geminiRecording.assertExhausted();
  });
});
